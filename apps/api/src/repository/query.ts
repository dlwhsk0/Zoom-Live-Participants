import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";

import type { getDb } from "../db/client.ts";
import {
	adminActions,
	nameAliases,
	participantEvents,
	participants,
	webhookEvents,
} from "../db/schema.ts";
import { dayStart } from "../domain/day.ts";
import {
	firstEntryOfDay,
	type Interval,
	mergeReconnections,
	type ParticipantState,
	sortForDisplay,
	trimToDay,
	unifyNamesByDevice,
	unionSeconds,
} from "../domain/presence.ts";
import { findSessionEnds } from "./session-end.ts";

type Db = ReturnType<typeof getDb>;

export interface SessionParticipant {
	participantUuid: string;
	displayName: string | null;
	firstJoinedAt: Date | null;
	/** 현재 접속 중인지 */
	isPresent: boolean;
	/** 마지막으로 반영된 이벤트 시각. 퇴장자의 경우 나간 시각이다. */
	lastOccurredAt: Date;
	/** 몇 번 접속했는지. 1보다 크면 재접속한 사람이다. */
	connectionCount: number;
	/**
	 * 오늘(아침 6시부터) 실제로 머문 시간의 합(초). 회의가 다시 열려도 이어진다.
	 *
	 * 나갔다 들어온 공백은 빠진다. firstJoinedAt 부터의 경과 시간과 다르다.
	 * **진행 중인 구간은 포함하지 않는다.** 지금 접속 중인 사람은
	 * 화면이 lastOccurredAt 부터 흐른 시간을 더해서 보여준다
	 * (접속 중이면 lastOccurredAt 이 곧 마지막 입장 시각이다).
	 */
	onlineSeconds: number;
	/** 참가자가 적은 상태 메시지 */
	statusMessage: string | null;
	/**
	 * firstJoinedAt 을 믿을 수 없는가.
	 * 서버가 꺼져 있어 입장 이벤트를 놓친 경우다. 화면은 경과 시간을 숨긴다.
	 */
	joinTimeUncertain: boolean;
	/**
	 * 요청한 브라우저의 IP 와 이 참가자의 Zoom 접속 IP 가 같은가.
	 *
	 * 같은 IP 를 여러 명이 쓰면(같은 사무실/집) 아무에게도 표시하지 않는다.
	 * 권한이 아니라 힌트다. 상세는 http/client-ip.ts 주석 참고.
	 */
	isYou: boolean;
}

/**
 * 지금 호스트 권한을 쥔 사람.
 *
 * Zoom 은 `meeting.participant_role_changed` 로 그 시점의 역할을 알려준다.
 * `old_role` 과 `new_role` 이 같은 경우가 대부분인데(실측 258건 중 247건),
 * 변화량이 아니라 **그 순간의 역할**을 말하는 것이라 그래도 쓸 수 있다.
 */
export interface HostPresence {
	displayName: string;
	/** 그 사람이 호스트로 확인된 시각. */
	since: Date | null;
	/** 지금 접속해 있는가. */
	isPresent: boolean;
	/**
	 * 무엇을 근거로 정했는가.
	 *
	 * - `role_event` — 역할 이벤트가 직접 지목했다. 가장 확실하다
	 * - `only_one_left` — 호스트가 나갔고 남은 사람이 한 명뿐이라 그 사람이다
	 * - `opener` — 역할 이벤트가 없는 세션이라 문 연 사람으로 물러섰다(추정)
	 */
	source: "role_event" | "only_one_left" | "opener";
}

export interface PresenceSnapshot {
	meetingId: string;
	meetingUuid: string | null;
	/** 현재 접속 중인 인원 */
	count: number;
	/** 오늘(아침 6시부터) 한 번이라도 들어온 총 인원 */
	totalCount: number;
	/**
	 * 오늘 처음 누가 들어온 시각.
	 *
	 * 전에는 회의 세션의 시작 시각이었다. 화면이 하루 단위가 되면서 뜻이
	 * 바뀌었고, 이름은 화면과 따로 배포되느라 그대로 뒀다.
	 * 6시를 넘겨 이어 있던 사람뿐이면 null 이다.
	 */
	startedAt: Date | null;
	/** 오늘 처음 들어온 사람. startedAt 과 짝이다. */
	openedBy: string | null;
	/** 늘 false. 세션 시작 시각을 추정하던 때의 흔적이고, 옛 화면을 위해 남긴다. */
	startedAtEstimated: boolean;
	updatedAt: Date | null;
	/** 오늘 온 사람 전부. 접속 중인 사람이 앞, 나간 사람이 뒤다. */
	participants: SessionParticipant[];
	/** 지금 호스트. 알 수 없으면 null 이다. */
	host: HostPresence | null;
}

/**
 * 회의방의 현재 세션을 찾는다.
 *
 * meeting_uuid 는 회의를 새로 열 때마다 바뀌므로,
 * 가장 최근 이벤트가 속한 세션이 현재 세션이다.
 */
/**
 * 별칭을 전부 읽어 이름 치환표로 만든다.
 *
 * 조회 경로가 매 요청 부른다. 별칭은 몇십 개를 넘지 않으므로 통째로 읽는다.
 */
export async function loadAliasMap(db: Db): Promise<Map<string, string>> {
	const rows = await db
		.select({ alias: nameAliases.alias, canonical: nameAliases.canonical })
		.from(nameAliases);

	return new Map(rows.map((r) => [r.alias, r.canonical]));
}

export async function findCurrentSession(
	db: Db,
	meetingId: string,
): Promise<{ meetingUuid: string; lastOccurredAt: Date } | null> {
	const rows = await db
		.select({
			meetingUuid: participants.meetingUuid,
			lastOccurredAt: participants.lastOccurredAt,
		})
		.from(participants)
		.where(eq(participants.meetingId, meetingId))
		.orderBy(desc(participants.lastOccurredAt))
		.limit(1);

	return rows[0] ?? null;
}

/**
 * 그 참가자 행이 속한 회의 세션.
 *
 * 상태 메시지를 고칠 때 쓴다. 전에는 "지금 세션" 이라고 가정했는데, 목록이
 * 하루 단위가 되면서 앞서 열렸던 회의의 행도 화면에 나온다.
 */
export async function findParticipantSession(
	db: Db,
	meetingId: string,
	participantUuid: string,
): Promise<string | null> {
	const rows = await db
		.select({ meetingUuid: participants.meetingUuid })
		.from(participants)
		.where(
			and(
				eq(participants.meetingId, meetingId),
				eq(participants.participantUuid, participantUuid),
			),
		)
		.orderBy(desc(participants.lastOccurredAt))
		.limit(1);

	return rows[0]?.meetingUuid ?? null;
}

/** 하루치 행을 읽을 때 쓰는 컬럼. 홈 목록과 어드민이 같은 것을 본다. */
const DAY_ROW_COLUMNS = {
	meetingId: participants.meetingId,
	meetingUuid: participants.meetingUuid,
	meetingStartedAt: participants.meetingStartedAt,
	participantUuid: participants.participantUuid,
	displayName: participants.displayName,
	publicIp: participants.publicIp,
	privateIp: participants.privateIp,
	statusMessage: participants.statusMessage,
	statusUpdatedAt: participants.statusUpdatedAt,
	firstJoinedAt: participants.firstJoinedAt,
	isPresent: participants.isPresent,
	lastEventType: participants.lastEventType,
	lastOccurredAt: participants.lastOccurredAt,
};

/**
 * 오늘(아침 6시부터)의 참가자 행을 세션을 가리지 않고 읽는다.
 *
 * 전에는 가장 최근 세션의 행만 읽었다. 호스트가 회의를 다시 열면 세션이
 * 바뀌므로 목록과 누적 시간이 그때마다 0 으로 돌아갔다.
 *
 * 두 부류를 읽는다.
 *
 *   - 오늘 이벤트가 있었던 행
 *   - 지금 세션에 접속 중인 행 — 6시 전에 들어와 아직 안 나간 사람이다.
 *     마지막 이벤트가 어제여도 오늘 목록에 있어야 한다.
 *
 * 옛 세션에 접속 중으로 남은 행은 읽지 않는다. 퇴장을 못 받은 것이다.
 */
export async function findDayRows(
	db: Db,
	meetingId: string,
	now: Date = new Date(),
) {
	const session = await findCurrentSession(db, meetingId);
	const start = new Date(dayStart(now.getTime()));

	if (!session) return { session: null, start, rows: [] };

	const rows = await db
		.select(DAY_ROW_COLUMNS)
		.from(participants)
		.where(
			and(
				eq(participants.meetingId, meetingId),
				or(
					gte(participants.lastOccurredAt, start),
					and(
						eq(participants.meetingUuid, session.meetingUuid),
						eq(participants.isPresent, true),
					),
				),
			),
		);

	return { session, start, rows };
}

export async function getPresenceSnapshot(
	db: Db,
	meetingId: string,
	clientIp?: string | null,
	/**
	 * 진행 중인 구간까지 포함해 이 시점의 누적 시간을 낸다.
	 * 화면이 더 보태지 않아도 되도록 서버가 끝까지 계산한다 —
	 * 구간이 겹칠 수 있어 화면에서는 제대로 합칠 수 없기 때문이다.
	 *
	 * 어느 날을 볼지도 이 값이 정한다. 옛 기록을 재생해 확인할 때만 넘긴다.
	 */
	now: Date = new Date(),
): Promise<PresenceSnapshot> {
	const { session, start, rows } = await findDayRows(db, meetingId, now);

	if (!session || rows.length === 0) {
		return {
			meetingId,
			meetingUuid: session?.meetingUuid ?? null,
			count: 0,
			totalCount: 0,
			startedAt: null,
			startedAtEstimated: false,
			openedBy: null,
			updatedAt: session?.lastOccurredAt ?? null,
			participants: [],
			host: null,
		};
	}

	const sessions = [...new Set(rows.map((row) => row.meetingUuid))];

	const [uncertain, intervals, aliases, firstJoin, lastHost, pinned] = await Promise.all([
		findUncertainJoinTimes(db, sessions),
		findIntervals(db, sessions),
		loadAliasMap(db),
		// 호스트는 하루가 아니라 **지금 열린 회의**의 것이다
		findFirstJoin(db, session.meetingUuid),
		findLastHostEvent(db, session.meetingUuid),
		findPinnedNames(db, sessions),
	]);

	// event_type 은 text 컬럼이라 넓은 타입으로 돌아온다. 도메인 타입으로 좁힌다.
	//
	// 별칭은 여기서 이름을 갈아 끼운다. 병합이 이름으로 판단하므로,
	// 합치기 전에 대표 이름으로 바꿔 두면 그대로 한 사람이 된다.
	// 원본 행은 그대로다 — 바뀌는 것은 이 조회의 결과뿐이다.
	const raw: ParticipantState[] = rows.map((row) => ({
		...row,
		displayName: row.displayName
			? (aliases.get(row.displayName) ?? row.displayName)
			: row.displayName,
		lastEventType: row.lastEventType === "joined" ? "joined" : "left",
		joinTimeUncertain: uncertain.has(row.participantUuid),
		intervals: intervals.get(row.participantUuid) ?? [],
	}));

	// 퇴장을 못 받은 구간이 있을 때만 세션 종료 시각을 찾는다. 대개는 없고,
	// 찾는 쿼리는 웹훅 원본을 훑어서 몇 초마다 돌리기엔 무겁다.
	const dangling = raw.some(
		(state) =>
			!(state.isPresent && state.meetingUuid === session.meetingUuid) &&
			state.intervals.some((interval) => interval.end === null),
	);
	const closeAt = new Map<string, Date>();
	if (dangling) {
		for (const [uuid, end] of await findSessionEnds(db, sessions)) {
			closeAt.set(uuid, end.endedAt ?? end.lastEventAt);
		}
	}

	// 오늘 몫만 남긴다. 옛 세션의 행은 나간 것으로, 6시 전의 시간은 잘라낸다.
	const states = trimToDay(raw, {
		dayStart: start,
		currentMeetingUuid: session.meetingUuid,
		closeAt,
	});

	// 같은 기기의 행은 이름이 달라도 한 사람이다. 이름을 먼저 맞춰 두면
	// 아래 이름 병합이 그대로 처리한다. 상세는 unifyNamesByDevice 주석.
	const unified = unifyNamesByDevice(states, pinned);

	// participant_uuid 는 접속마다 새로 발급되므로 같은 사람이 여러 행으로 쪼개진다.
	// 조회 시점에 합친다. 상세는 presence.ts 의 mergeReconnections 주석 참고.
	const people = sortForDisplay(mergeReconnections(unified), now);

	// 브라우저가 알려주는 것은 공인 IP 뿐이다. 그 IP 뒤에 **기기가 하나**일 때만
	// "당신" 으로 본다. 상세는 resolveYou 주석.
	const youUuid = resolveYou(people, clientIp);

	// 지금 열린 회의의 문을 연 사람. 호스트를 정할 때만 쓴다 — 역할 이벤트가
	// 없는 세션에서는 문 연 사람이 호스트일 가능성이 높다.
	// 이름은 통일된 쪽을 쓴다. 목록은 "Techeer" 인데 여기만 "Kevin" 이면
	// 같은 사람인 줄 모른다.
	const current = unified.filter((u) => u.meetingUuid === session.meetingUuid);
	const unifiedName = firstJoin
		? (current.find((u) => u.participantUuid === firstJoin.participantUuid)
				?.displayName ?? firstJoin.displayName)
		: null;
	const sessionOpener = resolveOpener(
		current,
		firstJoin ? { ...firstJoin, displayName: unifiedName } : null,
		aliases,
	);

	// 화면 윗줄의 "시작 / 연 사람" 은 오늘 기준이다. 회의를 다시 열어도
	// 안 바뀐다. 필드 이름은 그대로 둔다 — 화면과 따로 배포되기 때문이다.
	const first = firstEntryOfDay(people, start, now);

	return {
		meetingId,
		meetingUuid: session.meetingUuid,
		count: people.filter((p) => p.isPresent).length,
		totalCount: people.length,
		startedAt: first?.at ?? null,
		startedAtEstimated: false,
		openedBy: first?.displayName ?? null,
		updatedAt: session.lastOccurredAt,
		participants: people.map((p) => ({
			participantUuid: p.participantUuid,
			displayName: p.displayName,
			firstJoinedAt: p.firstJoinedAt,
			isPresent: p.isPresent,
			lastOccurredAt: p.lastOccurredAt,
			connectionCount: p.connectionCount,
			onlineSeconds: unionSeconds(p.intervals, now),
			statusMessage: p.statusMessage,
			// firstJoinedAt 이 null 이어도 알 수 없는 것은 마찬가지다
			joinTimeUncertain: p.joinTimeUncertain || p.firstJoinedAt === null,
			// publicIp 는 응답에 넣지 않는다. 일치 여부만 알린다.
			isYou: youUuid !== null && p.participantUuid === youUuid,
		})),
		host: resolveHost(lastHost, people, sessionOpener, aliases),
	};
}

/**
 * 화면을 보고 있는 사람이 참가자 중 누구인가.
 *
 * 브라우저가 서버에 알려주는 것은 **공인 IP 하나**다. 그래서 같은 와이파이를
 * 여럿이 쓰면 원칙적으로 특정할 수 없다.
 *
 * 다만 **기기 단위**로 좁히면 얘기가 달라진다. 사설 IP(`private_ip`)는 공유기가
 * 기기마다 다르게 주므로, 같은 공인 IP 라도 기기를 가른다.
 *
 * 지난 규칙("이름이 정확히 하나")은 **한 사람이 이름을 바꾸면 여러 명으로 세어
 * 포기했다.** 실측에서 한 기기가 이름 셋을 쓴 경우가 있었다
 * (`이용욱 / 이 용욱 / 이용욱-컴퓨터공학전공`). 기기로 묶으면 그런 가짜
 * 모호함이 사라진다.
 *
 * 판정:
 *   1. 공인 IP 가 같은 사람이 하나뿐이면 그 사람이다(지금까지와 같다).
 *   2. 여럿이면 사설 IP 를 본다. 전부 같은 기기면 그중 가장 최근 사람이다.
 *   3. 기기가 여럿이거나, 사설 IP 를 모르는 사람이 섞여 있으면 **포기한다.**
 *      틀린 사람에게 "(나)" 를 붙이느니 아무에게도 안 붙이는 쪽이다.
 */
export function resolveYou(
	people: readonly {
		participantUuid: string;
		publicIp: string | null;
		privateIp: string | null;
		lastOccurredAt: Date;
	}[],
	clientIp: string | null | undefined,
): string | null {
	if (!clientIp) return null;

	const matches = people.filter((p) => p.publicIp && p.publicIp === clientIp);
	if (matches.length === 0) return null;
	if (matches.length === 1) return matches[0]?.participantUuid ?? null;

	// 아직 한 번도 안 나간 사람은 사설 IP 가 없다. 그가 다른 기기일 수 있으므로
	// 하나라도 섞여 있으면 판단하지 않는다.
	if (matches.some((p) => !p.privateIp)) return null;

	const devices = new Set(matches.map((p) => p.privateIp));
	if (devices.size !== 1) return null;

	// 같은 기기에서 이름만 바뀐 경우다. 가장 최근 기록을 그 사람으로 본다.
	const latest = matches.reduce((a, b) =>
		b.lastOccurredAt.getTime() > a.lastOccurredAt.getTime() ? b : a,
	);

	return latest.participantUuid;
}

/**
 * 어드민이 손으로 이름을 고친 행들.
 *
 * 기기 기준 이름 통일에서 이 행들은 건드리지 않는다. "이름을 달리 주어
 * 떼어내기" 가 어드민의 분리 수단인데, 기기 통일이 도로 덮으면 그 수단이
 * 사라진다.
 */
export async function findPinnedNames(
	db: Db,
	/**
	 * 이 세션들의 행만 본다. 비우면 전부 — 통계는 기간 전체를 본다.
	 *
	 * 기록에 적힌 세션으로 거르지 않고 **대상 행이 속한 세션**으로 거른다.
	 * 하루치를 한 화면에서 고치게 되면서 한 번의 이름 변경이 여러 세션의
	 * 행을 건드릴 수 있고, 기록에는 세션이 하나만 적힌다.
	 */
	meetingUuids?: readonly string[],
): Promise<Set<string>> {
	if (meetingUuids && meetingUuids.length === 0) return new Set();

	const rows = await db
		.select({ detail: adminActions.detail })
		.from(adminActions)
		.where(eq(adminActions.action, "rename"));

	const pinned = new Set<string>();
	for (const row of rows) {
		const detail = row.detail as { targets?: { participantUuid?: string }[] };
		for (const target of detail?.targets ?? []) {
			if (target.participantUuid) pinned.add(target.participantUuid);
		}
	}

	if (!meetingUuids || pinned.size === 0) return pinned;

	const owned = await db
		.select({ participantUuid: participants.participantUuid })
		.from(participants)
		.where(
			and(
				inArray(participants.meetingUuid, [...meetingUuids]),
				inArray(participants.participantUuid, [...pinned]),
			),
		);

	return new Set(owned.map((row) => row.participantUuid));
}

/**
 * 이 세션에서 마지막으로 호스트로 지목된 사람.
 *
 * `webhook_events` 원본을 직접 읽는다. 역할 이벤트는 정규화 대상이 아니라
 * `participant_events` 에는 없다.
 *
 * 정렬 기준은 `date_time`(이벤트가 말하는 시각)이다. 수신 시각은 도착
 * 순서가 뒤바뀌므로 쓸 수 없다 — 입퇴장 판정이 `occurred_at` 을 쓰는 것과
 * 같은 이유다.
 */
async function findLastHostEvent(
	db: Db,
	meetingUuid: string,
): Promise<{ displayName: string; at: Date | null } | null> {
	const rows = await db
		.select({
			name: sql<string | null>`${webhookEvents.payload}->'payload'->'object'->'participant'->>'user_name'`,
			at: sql<string | null>`${webhookEvents.payload}->'payload'->'object'->'participant'->>'date_time'`,
		})
		.from(webhookEvents)
		.where(
			and(
				sql`${webhookEvents.payload}->>'event' = 'meeting.participant_role_changed'`,
				sql`${webhookEvents.payload}->'payload'->'object'->>'uuid' = ${meetingUuid}`,
				sql`${webhookEvents.payload}->'payload'->'object'->'participant'->>'new_role' = 'host'`,
			),
		)
		.orderBy(
			desc(sql`${webhookEvents.payload}->'payload'->'object'->'participant'->>'date_time'`),
		)
		.limit(1);

	const row = rows[0];
	if (!row?.name) return null;

	const at = row.at ? new Date(row.at) : null;
	return {
		displayName: row.name,
		at: at && !Number.isNaN(at.getTime()) ? at : null,
	};
}

/**
 * 지금 호스트를 정한다.
 *
 * 실측(31개 세션)으로 확인한 것:
 *
 * - 30개는 호스트가 끝까지 남아 있거나, 나갈 때 방이 비어 세션이 끝났다.
 * - 1개만 남은 사람이 있는데 호스트가 나갔고, 그때 남은 사람은 한 명이었다.
 * - 17개 세션에는 역할 이벤트가 아예 없다(이양이 없었던 세션).
 *
 * 그래서 세 단계로 닫힌다. 마지막까지 못 정하면 **null 이다** — 틀린 사람을
 * 호스트라고 부르느니 모른다고 한다. `resolveOpener` 와 같은 원칙이다.
 */
export function resolveHost(
	last: { displayName: string; at: Date | null } | null,
	people: readonly { displayName: string | null; isPresent: boolean }[],
	openedBy: string | null,
	aliases: Map<string, string>,
): HostPresence | null {
	const alias = (name: string): string => aliases.get(name) ?? name;
	const present = people.filter((p) => p.isPresent);

	if (last) {
		const name = alias(last.displayName);
		const stillHere = present.some((p) => p.displayName === name);
		if (stillHere) {
			return { displayName: name, since: last.at, isPresent: true, source: "role_event" };
		}

		// 호스트가 나갔다. 남은 사람이 한 명뿐이면 그 사람일 수밖에 없다.
		const only = present.length === 1 ? present[0]?.displayName : null;
		if (only) {
			return { displayName: only, since: null, isPresent: true, source: "only_one_left" };
		}

		// 여럿이 남았는데 누구에게 넘어갔는지는 알 수 없다.
		return null;
	}

	// 역할 이벤트가 없는 세션이다. 문 연 사람이 그대로 쥐고 있을 가능성이 높지만
	// 확인된 것은 아니므로 source 로 밝힌다.
	if (openedBy && present.some((p) => p.displayName === openedBy)) {
		return { displayName: openedBy, since: null, isPresent: true, source: "opener" };
	}

	return null;
}

/**
 * 세션에서 가장 이른 입장 이벤트.
 *
 * 회의를 연 사람을 찾는 데 쓴다. 같은 시각에 여럿이면 아무나 하나다.
 */
async function findFirstJoin(
	db: Db,
	meetingUuid: string,
): Promise<{
	displayName: string | null;
	occurredAt: Date;
	participantUuid: string;
} | null> {
	const rows = await db
		.select({
			displayName: participantEvents.displayName,
			occurredAt: participantEvents.occurredAt,
			participantUuid: participantEvents.participantUuid,
		})
		.from(participantEvents)
		.where(
			and(
				eq(participantEvents.meetingUuid, meetingUuid),
				eq(participantEvents.eventType, "joined"),
			),
		)
		.orderBy(participantEvents.occurredAt)
		.limit(1);

	return rows[0] ?? null;
}

/** 회의를 연 사람과 시작 시각 사이에 허용하는 간격. */
const OPENER_WINDOW_MS = 60_000;

/**
 * 회의를 연 사람을 정한다.
 *
 * 시작 시각 무렵에 처음 들어온 사람이다. 실측에서 둘은 같은 초였다.
 *
 * `host_id` 는 쓸 수 없다. 회의방을 소유한 계정이라 방마다 고정이고
 * 참가자의 user_id 와 이어지지 않는다. 오늘 누가 문을 열었는지는
 * 그 값으로 알 수 없다.
 *
 * 시작 시각을 모르거나(추정) 첫 입장이 시작보다 한참 뒤면 null 이다.
 * 서버가 늦게 켜져 진짜 첫 사람을 놓친 경우이므로, 그때 목록의 첫
 * 사람을 문 연 사람이라고 부르면 틀린 사람을 지목하게 된다.
 */
function resolveOpener(
	states: readonly ParticipantState[],
	firstJoin: { displayName: string | null; occurredAt: Date } | null,
	aliases: Map<string, string>,
): string | null {
	if (!firstJoin?.displayName) return null;

	const startedAt = states.find((s) => s.meetingStartedAt)?.meetingStartedAt;
	if (!startedAt) return null;

	const gap = firstJoin.occurredAt.getTime() - startedAt.getTime();
	if (gap > OPENER_WINDOW_MS) return null;

	return aliases.get(firstJoin.displayName) ?? firstJoin.displayName;
}

/**
 * 세션 시작 시각을 정한다.
 *
 * start_time 은 세션 상수라 어느 행에서 읽어도 같다. 한 행만 있으면 충분하다.
 * 그 값이 없는 것은 이 컬럼이 생기기 전에 쌓인 데이터뿐이고,
 * 그때는 가장 이른 기록 시각으로 물러선다. 서버가 늦게 켜졌다면
 * 이 추정값은 실제 시작보다 늦으므로 화면에 "부터 기록" 이라고 밝힌다.
 */
export function resolveSessionStart(
	states: readonly ParticipantState[],
	people: readonly { firstJoinedAt: Date | null; lastOccurredAt: Date }[],
): { startedAt: Date | null; startedAtEstimated: boolean } {
	for (const state of states) {
		if (state.meetingStartedAt) {
			return { startedAt: state.meetingStartedAt, startedAtEstimated: false };
		}
	}

	let earliest: Date | null = null;
	for (const person of people) {
		const at = person.firstJoinedAt ?? person.lastOccurredAt;
		if (!earliest || at.getTime() < earliest.getTime()) earliest = at;
	}

	return { startedAt: earliest, startedAtEstimated: earliest !== null };
}

export interface LogEntry {
	id: string;
	occurredAt: Date;
	receivedAt: Date;
	eventType: string;
	displayName: string | null;
	participantUuid: string;
	userId: string | null;
	publicIp: string | null;
	leaveReason: string | null;
	/**
	 * 어디서 온 이벤트인가.
	 *
	 * `webhook` 은 Zoom 이 그때그때 보낸 것, `report` 는 웹훅을 놓쳐서 회의가
	 * 끝난 뒤 Report API 로 채운 보정값이다(jobs/backfill.ts). 보정값은
	 * 시각이 초 단위로 맞지만 IP 가 없고, 나중에 들어왔다.
	 */
	source: "webhook" | "report";
	/** 같은 참가자·같은 발생 시각에 반대 이벤트가 있으면 소회의실 이동이다. */
	isRoomMove: boolean;
	/**
	 * 이 시각에 같은 사람의 **다른 접속**이 살아 있었는가.
	 *
	 * 노트북과 폰으로 동시에 들어온 경우다. 로그만 보면 한 사람이 두 번
	 * 들어오고 한 번만 나간 것처럼 보여 헷갈린다. 그 상황임을 표시한다.
	 *
	 * 재접속 인수인계(새 연결의 joined 가 옛 연결의 left 보다 먼저 오는
	 * 구간)도 여기에 걸린다. 기록상 실제로 겹치는 것이 맞다.
	 */
	isConcurrent: boolean;
	/** raw=true 로 요청했을 때만 담는다. */
	payload?: unknown;
}

export interface LogPage {
	meetingId: string;
	meetingUuid: string | null;
	entries: LogEntry[];
	/** 다음 페이지 요청에 쓸 값. 없으면 마지막 페이지다. */
	nextCursor: string | null;
}

/** 들어온 웹훅 요청 한 건. 정규화 전 원본이다. */
export interface WebhookLogEntry {
	id: string;
	receivedAt: Date;
	/** `meeting.participant_joined` 같은 이벤트 이름. 없으면 null. */
	event: string | null;
	/** 어느 회의 세션의 것인가. 회의와 무관한 이벤트면 null. */
	meetingUuid: string | null;
	/** Zoom 이 보낸 그대로. */
	payload: unknown;
}

export interface WebhookLogPage {
	entries: WebhookLogEntry[];
	nextCursor: string | null;
	/**
	 * 이벤트 종류별 건수. 첫 페이지에만 담는다.
	 *
	 * 소회의실 이벤트가 수천 건이라 그냥 최신순으로 보면 다른 이벤트가
	 * 묻힌다. 화면이 종류로 거를 수 있도록 목록을 같이 준다.
	 */
	counts?: { event: string; count: number }[];
}

/**
 * 들어온 웹훅을 **정규화하지 않고** 최신순으로 읽는다.
 *
 * `/api/logs` 는 참가자 입퇴장만 보여준다 — 그 경로는 participant_events 를
 * 읽으므로 역할 변경이나 소회의실 이벤트는 아예 보이지 않는다.
 * 이 조회는 webhook_events 를 직접 읽어 **들어온 것 전부**를 보여준다.
 *
 * 세션으로 자르지 않는다. 지금 세션이 아니어도 들어온 것은 들어온 것이다.
 *
 * 커서는 received_at 이다. 같은 시각이 여러 건일 수 있어 id 를 보조
 * 정렬키로 쓴다.
 */
export async function getWebhookLog(
	db: Db,
	options: { limit: number; cursor?: string | null; event?: string | null },
): Promise<WebhookLogPage> {
	const limit = Math.min(Math.max(options.limit, 1), 200);
	const cursorDate = options.cursor ? new Date(options.cursor) : null;
	const validCursor =
		cursorDate && !Number.isNaN(cursorDate.getTime()) ? cursorDate : null;

	const filters = [
		validCursor ? lt(webhookEvents.receivedAt, validCursor) : undefined,
		options.event
			? sql`${webhookEvents.payload}->>'event' = ${options.event}`
			: undefined,
	].filter((f) => f !== undefined);

	const rows = await db
		.select({
			id: webhookEvents.id,
			receivedAt: webhookEvents.receivedAt,
			payload: webhookEvents.payload,
		})
		.from(webhookEvents)
		.where(filters.length > 0 ? and(...filters) : undefined)
		.orderBy(desc(webhookEvents.receivedAt), desc(webhookEvents.id))
		// 다음 페이지가 있는지 알기 위해 하나 더 가져온다
		.limit(limit + 1);

	const hasMore = rows.length > limit;
	const page = hasMore ? rows.slice(0, limit) : rows;

	const entries: WebhookLogEntry[] = page.map((row) => {
		// payload 는 Zoom 이 보낸 그대로라 모양을 보장할 수 없다. 조심해서 읽는다.
		const body = row.payload as {
			event?: unknown;
			payload?: { object?: { uuid?: unknown } };
		};

		return {
			id: row.id,
			receivedAt: row.receivedAt,
			event: typeof body?.event === "string" ? body.event : null,
			meetingUuid:
				typeof body?.payload?.object?.uuid === "string"
					? body.payload.object.uuid
					: null,
			payload: row.payload,
		};
	});

	const nextCursor =
		hasMore && page.length > 0
			? (page[page.length - 1]?.receivedAt.toISOString() ?? null)
			: null;

	// 종류 목록은 첫 페이지에만 실어 보낸다. 페이지마다 셀 이유가 없다.
	if (validCursor) return { entries, nextCursor };

	const counted = await db
		.select({
			event: sql<string>`coalesce(${webhookEvents.payload}->>'event', '(없음)')`,
			count: sql<number>`count(*)::int`,
		})
		.from(webhookEvents)
		.groupBy(sql`${webhookEvents.payload}->>'event'`)
		.orderBy(desc(sql`count(*)`));

	return { entries, nextCursor, counts: counted };
}

/**
 * **오늘(아침 6시부터)의** 입퇴장 로그를 최신순으로 읽는다.
 *
 * 세션으로 자르지 않는다. 회의가 다시 열려도 그날의 로그는 한 줄로 이어진다.
 *
 * 커서는 occurred_at 이다. 같은 시각의 이벤트가 여러 개일 수 있으므로
 * id 를 보조 정렬키로 써서 페이지 경계에서 빠지거나 겹치지 않게 한다.
 */
export async function getLogs(
	db: Db,
	meetingId: string,
	options: { limit: number; cursor?: string | null; raw?: boolean },
): Promise<LogPage> {
	// 세션은 화면에 "지금 회의" 를 알려 주려고만 찾는다. 로그는 하루로 자른다.
	const session = await findCurrentSession(db, meetingId);

	if (!session) {
		return { meetingId, meetingUuid: null, entries: [], nextCursor: null };
	}

	const limit = Math.min(Math.max(options.limit, 1), 200);
	const cursorDate = options.cursor ? new Date(options.cursor) : null;
	const validCursor =
		cursorDate && !Number.isNaN(cursorDate.getTime()) ? cursorDate : null;

	const start = new Date(dayStart(Date.now()));
	const inDay = and(
		eq(participantEvents.meetingId, meetingId),
		gte(participantEvents.occurredAt, start),
	);

	const rows = await db
		.select({
			id: participantEvents.id,
			meetingUuid: participantEvents.meetingUuid,
			occurredAt: participantEvents.occurredAt,
			receivedAt: participantEvents.createdAt,
			eventType: participantEvents.eventType,
			displayName: participantEvents.displayName,
			participantUuid: participantEvents.participantUuid,
			userId: participantEvents.userId,
			publicIp: participantEvents.publicIp,
			leaveReason: participantEvents.leaveReason,
			// 백필한 원본은 event 가 backfill. 로 시작한다. 컬럼을 따로 두지 않는다 —
			// 원본이 이미 출처를 말하고 있다.
			source: sql<"webhook" | "report">`case when ${webhookEvents.payload}->>'event' like 'backfill.%' then 'report' else 'webhook' end`,
			payload: webhookEvents.payload,
		})
		.from(participantEvents)
		.leftJoin(
			webhookEvents,
			eq(participantEvents.webhookEventId, webhookEvents.id),
		)
		.where(
			validCursor ? and(inDay, lt(participantEvents.occurredAt, validCursor)) : inDay,
		)
		.orderBy(desc(participantEvents.occurredAt), desc(participantEvents.id))
		// 다음 페이지가 있는지 알기 위해 하나 더 가져온다
		.limit(limit + 1);

	const hasMore = rows.length > limit;
	const page = hasMore ? rows.slice(0, limit) : rows;

	const concurrent = await findConcurrentTimes(
		db,
		[...new Set(page.map((row) => row.meetingUuid))],
		page,
	);

	// 방 이동 판정: 같은 페이지 안에서 같은 참가자·같은 시각의 반대 이벤트를 찾는다.
	// 페이지 경계에 쌍이 걸치면 놓칠 수 있으나, 쌍은 항상 같은 시각이라 드물다.
	const pairKeys = new Set(
		page.map(
			(r) => `${r.participantUuid}|${r.occurredAt.getTime()}|${r.eventType}`,
		),
	);

	const entries: LogEntry[] = page.map((r) => {
		const opposite = r.eventType === "joined" ? "left" : "joined";
		return {
			id: r.id,
			occurredAt: r.occurredAt,
			receivedAt: r.receivedAt,
			eventType: r.eventType,
			displayName: r.displayName,
			participantUuid: r.participantUuid,
			userId: r.userId,
			publicIp: r.publicIp,
			leaveReason: r.leaveReason,
			source: r.source,
			isRoomMove: pairKeys.has(
				`${r.participantUuid}|${r.occurredAt.getTime()}|${opposite}`,
			),
			isConcurrent: concurrent.has(r.id),
			...(options.raw ? { payload: r.payload } : {}),
		};
	});

	return {
		meetingId,
		meetingUuid: session.meetingUuid,
		entries,
		nextCursor: hasMore
			? (page.at(-1)?.occurredAt.toISOString() ?? null)
			: null,
	};
}

/** 구간이 그 시각을 덮는가. 끝나는 순간은 덮지 않는 것으로 본다. */
function covers(interval: Interval, at: number): boolean {
	if (interval.start.getTime() > at) return false;
	return interval.end === null || interval.end.getTime() > at;
}

/**
 * 같은 사람의 다른 접속이 살아 있던 이벤트를 찾는다.
 *
 * 사람은 이름으로 묶는다. 병합 규칙과 같은 기준이어야 로그와 화면이
 * 어긋나지 않는다. 별칭도 같이 적용한다.
 *
 * 같은 participant_uuid 는 제외한다. 소회의실 이동은 같은 uuid 에서
 * left 와 joined 가 같은 시각에 나는 것이라 동시 접속이 아니다.
 */
async function findConcurrentTimes(
	db: Db,
	meetingUuids: readonly string[],
	page: readonly { id: string; participantUuid: string; occurredAt: Date }[],
): Promise<Set<string>> {
	if (page.length === 0) return new Set();

	const [intervals, aliases, owners] = await Promise.all([
		findIntervals(db, meetingUuids),
		loadAliasMap(db),
		db
			.select({
				participantUuid: participants.participantUuid,
				displayName: participants.displayName,
			})
			.from(participants)
			.where(inArray(participants.meetingUuid, [...meetingUuids])),
	]);

	/** participant_uuid → 사람 이름(별칭 적용) */
	const personOf = new Map<string, string>();
	for (const owner of owners) {
		if (!owner.displayName) continue;
		personOf.set(
			owner.participantUuid,
			aliases.get(owner.displayName) ?? owner.displayName,
		);
	}

	/** 사람 → 그 사람의 접속들 */
	const byPerson = new Map<string, { uuid: string; intervals: Interval[] }[]>();
	for (const [uuid, list] of intervals) {
		const person = personOf.get(uuid);
		if (!person) continue;
		const connections = byPerson.get(person) ?? [];
		connections.push({ uuid, intervals: list });
		byPerson.set(person, connections);
	}

	const flagged = new Set<string>();

	for (const entry of page) {
		const person = personOf.get(entry.participantUuid);
		if (!person) continue;

		const connections = byPerson.get(person);
		if (!connections || connections.length < 2) continue;

		const at = entry.occurredAt.getTime();
		const overlapped = connections.some(
			(c) => c.uuid !== entry.participantUuid && c.intervals.some((i) => covers(i, at)),
		);

		if (overlapped) flagged.add(entry.id);
	}

	return flagged;
}

/** 원시 SQL 의 `in (...)` 에 넣을 목록. */
function uuidList(meetingUuids: readonly string[]) {
	return sql.join(
		meetingUuids.map((uuid) => sql`${uuid}`),
		sql`, `,
	);
}

/**
 * 접속마다 회의에 머문 구간을 뽑는다.
 *
 * joined 다음에 오는 left 까지가 한 구간이다. 마지막이 joined 로 끝나면
 * 아직 접속 중이므로 end 를 null 로 둔다.
 *
 * 같은 시각의 left + joined 쌍(소회의실 이동)은 길이 0 인 구간을 만들고
 * 곧바로 다음 구간이 열리므로 이동 때문에 시간이 끊기지 않는다.
 * 정렬에서 left 를 먼저 두는 이유가 이것이다.
 *
 * joined 가 연달아 오면(left 를 놓친 경우) 앞엣것은 버린다.
 * 실제보다 적게 잡히지만 없는 시간을 만들어내지는 않는다.
 *
 * 구간을 그대로 돌려주는 이유는 합칠 때 겹침을 눌러야 하기 때문이다.
 * 노트북과 폰으로 동시에 접속하면 구간이 겹친다. 상세는
 * presence.ts 의 unionSeconds 주석 참고.
 */
async function findIntervals(
	db: Db,
	/** 하루에 회의가 여러 번 열리면 세션도 여럿이다. */
	meetingUuids: readonly string[],
): Promise<Map<string, Interval[]>> {
	if (meetingUuids.length === 0) return new Map();

	const rows = await db.execute<{
		participant_uuid: string;
		started_at: string | Date;
		ended_at: string | Date | null;
	}>(sql`
		select participant_uuid, started_at, ended_at
		from (
			select
				participant_uuid,
				occurred_at as started_at,
				event_type,
				lead(event_type) over w as next_type,
				case
					when lead(event_type) over w = 'left'
					then lead(occurred_at) over w
				end as ended_at
			from participant_events
			where meeting_uuid in (${uuidList(meetingUuids)})
			window w as (
				partition by meeting_uuid, participant_uuid
				order by occurred_at, case when event_type = 'left' then 0 else 1 end
			)
		) t
		where event_type = 'joined'
			and (next_type is null or next_type = 'left')
	`);

	const byUuid = new Map<string, Interval[]>();

	for (const row of rows) {
		const list = byUuid.get(row.participant_uuid) ?? [];
		list.push({
			start: new Date(row.started_at),
			end: row.ended_at === null ? null : new Date(row.ended_at),
		});
		byUuid.set(row.participant_uuid, list);
	}

	return byUuid;
}

/**
 * 입장 시각을 믿을 수 없는 참가자를 찾는다.
 *
 * 규칙: 그 참가자의 **가장 이른 이벤트에 `left` 가 포함되면** 불확실하다.
 *
 * - `left` 만 있다 → 입장을 못 봤다
 * - 같은 시각에 `left` + `joined` → 방 이동이다. 이미 회의에 있었다는 뜻
 * - `joined` 만 있다 → 정확하다
 *
 * 둘 다 실제 입장은 우리가 아는 시각보다 이르다.
 */
async function findUncertainJoinTimes(
	db: Db,
	meetingUuids: readonly string[],
): Promise<Set<string>> {
	if (meetingUuids.length === 0) return new Set();

	const rows = await db.execute<{ participant_uuid: string }>(sql`
		select participant_uuid
		from (
			select
				participant_uuid,
				event_type,
				occurred_at,
				min(occurred_at) over (partition by meeting_uuid, participant_uuid) as first_at
			from participant_events
			where meeting_uuid in (${uuidList(meetingUuids)})
		) t
		where occurred_at = first_at and event_type = 'left'
		group by participant_uuid
	`);

	return new Set(rows.map((r) => r.participant_uuid));
}
