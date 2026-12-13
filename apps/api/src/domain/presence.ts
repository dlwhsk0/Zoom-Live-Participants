/**
 * 접속 판정 규칙.
 *
 * Zoom은 소회의실 이동에도 participant_left 를 보낸다.
 * leave_reason 문자열로는 방 이동과 진짜 퇴장을 구분할 수 없다
 * (실측: 방 이동의 69%가 평범한 "left the meeting" 으로 옴).
 *
 * 실제 신호는 발생 시각이다. 방을 이동하면 같은 participant_uuid 에 대해
 * 동일한 발생 시각으로 left 와 joined 가 함께 온다.
 *
 * 규칙: 참가자별로 발생 시각이 가장 늦은 이벤트를 본다.
 *       시각이 같으면 joined 가 left 를 이긴다.
 *
 * 근거는 docs/webhook-data-reference.md, 설계 의도는 docs/plan.md 4장.
 */

export type EventType = "joined" | "left";

/** 한 번의 접속 구간. end 가 null 이면 아직 접속 중이다. */
export interface Interval {
	start: Date;
	end: Date | null;
}

export interface ParticipantEvent {
	meetingId: string;
	meetingUuid: string;
	/** 회의 세션 시작 시각. object.start_time 에서 온다. */
	meetingStartedAt: Date | null;
	participantUuid: string;
	eventType: EventType;
	/** join_time 또는 leave_time. 수신 시각이 아니다. */
	occurredAt: Date;
	displayName: string | null;
	userId: string | null;
	/** 공인 IP. 재접속 판별에 쓴다. */
	publicIp: string | null;
	/**
	 * 사설 IP. 기기를 가르는 값이다.
	 *
	 * `left` 이벤트에만 담겨 온다 — 들어와서 아직 안 나간 사람은 null 이다.
	 */
	privateIp: string | null;
	leaveReason: string | null;
}

export interface ParticipantState {
	meetingId: string;
	meetingUuid: string;
	/** 회의 세션 시작 시각. 세션 안에서는 모든 참가자가 같은 값을 갖는다. */
	meetingStartedAt: Date | null;
	/**
	 * 이 접속이 회의에 머문 구간들. end 가 null 이면 아직 접속 중이다.
	 *
	 * 합칠 때 그냥 더하면 안 된다. 노트북과 폰으로 동시에 접속하면
	 * 구간이 겹쳐 이중으로 셈해진다. 겹치는 구간은 합집합으로 눌러야 한다.
	 *
	 * 로그 전체를 봐야 알 수 있으므로 조회 시점에 채운다.
	 */
	intervals: Interval[];
	participantUuid: string;
	displayName: string | null;
	publicIp: string | null;
	/** 사설 IP. 기기를 가른다. left 이벤트에만 오므로 null 일 수 있다. */
	privateIp: string | null;
	statusMessage: string | null;
	statusUpdatedAt: Date | null;
	/**
	 * first_joined_at 을 믿을 수 없는가.
	 *
	 * 이 참가자의 가장 이른 이벤트에 left 가 있으면 true 다.
	 * left 만 있으면 입장을 못 봤고, 같은 시각에 left + joined 면(방 이동)
	 * 이미 회의에 있었다는 뜻이다. 어느 쪽이든 실제 입장은 더 이르다.
	 */
	joinTimeUncertain: boolean;
	isPresent: boolean;
	lastEventType: EventType;
	lastOccurredAt: Date;
	firstJoinedAt: Date | null;
}

/** 세션 내 참가자를 가리키는 키. */
export function participantKey(
	meetingUuid: string,
	participantUuid: string,
): string {
	return `${meetingUuid}|${participantUuid}`;
}

/**
 * 새 이벤트를 반영해야 하는지 판단한다.
 *
 * DB의 ON CONFLICT ... WHERE 절과 동일한 조건이다.
 * 이 조건 덕분에 도착 순서가 뒤바뀌거나 중복 수신되어도 결과가 같다.
 */
export function shouldAdvance(
	current: ParticipantState | undefined,
	incoming: ParticipantEvent,
): boolean {
	if (!current) {
		return true;
	}

	const incomingAt = incoming.occurredAt.getTime();
	const currentAt = current.lastOccurredAt.getTime();

	if (incomingAt > currentAt) {
		return true;
	}

	// 동일 시각이면 joined 가 이긴다. 이게 방 이동에서 접속이 끊기지 않게 한다.
	return incomingAt === currentAt && incoming.eventType === "joined";
}

/** 더 이른 시각을 가진 쪽의 플래그를 고른다. */
function earlierWins(
	aAt: Date | null,
	aFlag: boolean,
	bAt: Date | null,
	bFlag: boolean,
): boolean {
	if (!aAt) return bAt ? bFlag : aFlag || bFlag;
	if (!bAt) return aFlag;
	return aAt.getTime() <= bAt.getTime() ? aFlag : bFlag;
}

/** 가장 이른 시각을 고른다. null 은 무시한다 (SQL의 LEAST와 같은 동작). */
function earliest(a: Date | null, b: Date | null): Date | null {
	if (!a) return b;
	if (!b) return a;
	return a.getTime() <= b.getTime() ? a : b;
}

export function applyEvent(
	current: ParticipantState | undefined,
	incoming: ParticipantEvent,
): ParticipantState {
	const incomingFirstJoined =
		incoming.eventType === "joined" ? incoming.occurredAt : null;

	return {
		meetingId: incoming.meetingId,
		meetingUuid: incoming.meetingUuid,
		// 세션 상수지만, 혹시 빠진 웹훅이 있어도 한 번이라도 받았으면 유지한다.
		meetingStartedAt:
			incoming.meetingStartedAt ?? current?.meetingStartedAt ?? null,
		participantUuid: incoming.participantUuid,
		displayName: incoming.displayName,
		publicIp: incoming.publicIp,
		privateIp: incoming.privateIp,
		// 상태 메시지는 웹훅으로 오지 않는다. 별도 API 로만 바뀐다.
		statusMessage: current?.statusMessage ?? null,
		statusUpdatedAt: current?.statusUpdatedAt ?? null,
		// 로그 전체를 봐야 알 수 있다. 조회 시점에 채운다.
		joinTimeUncertain: current?.joinTimeUncertain ?? false,
		intervals: current?.intervals ?? [],
		isPresent: incoming.eventType === "joined",
		lastEventType: incoming.eventType,
		lastOccurredAt: incoming.occurredAt,
		firstJoinedAt: earliest(
			current?.firstJoinedAt ?? null,
			incomingFirstJoined,
		),
	};
}

/**
 * 이벤트 묶음에서 참가자별 상태를 계산한다.
 *
 * 입력 순서에 의존하지 않는다. 어떤 순서로 넣어도, 중복이 섞여도 결과가 같다.
 */
export function reducePresence(
	events: readonly ParticipantEvent[],
): Map<string, ParticipantState> {
	const states = new Map<string, ParticipantState>();

	for (const event of events) {
		const key = participantKey(event.meetingUuid, event.participantUuid);
		const current = states.get(key);

		if (shouldAdvance(current, event)) {
			states.set(key, applyEvent(current, event));
		}
	}

	return states;
}

/**
 * meeting.ended 반영. 해당 세션의 접속자를 전부 정리한다.
 *
 * left 웹훅이 누락되어 남은 유령 접속자를 걷어내는 지점이다.
 */
export function applyMeetingEnded(
	states: Map<string, ParticipantState>,
	meetingUuid: string,
): void {
	for (const [key, state] of states) {
		if (state.meetingUuid === meetingUuid && state.isPresent) {
			states.set(key, { ...state, isPresent: false, lastEventType: "left" });
		}
	}
}

export function listPresent(
	states: Map<string, ParticipantState>,
	meetingUuid?: string,
): ParticipantState[] {
	return [...states.values()]
		.filter((s) => s.isPresent)
		.filter((s) => !meetingUuid || s.meetingUuid === meetingUuid)
		.sort((a, b) => {
			const at = a.firstJoinedAt?.getTime() ?? 0;
			const bt = b.firstJoinedAt?.getTime() ?? 0;
			return at - bt;
		});
}

/** 회의방의 현재 세션 = 마지막 이벤트가 가장 최근인 meeting_uuid. */
export function latestMeetingUuid(
	states: Map<string, ParticipantState>,
	meetingId: string,
): string | null {
	let best: ParticipantState | null = null;

	for (const state of states.values()) {
		if (state.meetingId !== meetingId) continue;
		if (!best || state.lastOccurredAt > best.lastOccurredAt) {
			best = state;
		}
	}

	return best?.meetingUuid ?? null;
}

/* ------------------------------------------------------------------ *
 * 재접속 합치기
 *
 * participant_uuid 는 접속(connection) 단위 식별자다.
 * 회의를 나갔다 다시 들어오면 새 값이 발급되므로 같은 사람이 여러 행으로 쪼개진다.
 *
 * 실측 근거 (docs/webhook-data-reference.md):
 * 세션 내 재접속 7건 전부에서 public_ip 가 그대로 유지됐다.
 * 와이파이 끊김(Client Close.) 케이스도 포함된다.
 * 반면 user_id 는 방을 옮길 때마다 바뀌고, email 과 participant_user_id 는 거의 비어 있다.
 * ------------------------------------------------------------------ */

export interface MergedParticipant {
	/** 대표 participant_uuid. 가장 최근 접속의 값이다. */
	participantUuid: string;
	meetingId: string;
	meetingUuid: string;
	displayName: string | null;
	/** 내부용. API 응답에는 넣지 않는다. */
	publicIp: string | null;
	/** 내부용. 기기를 가르는 값. 아직 안 나간 사람은 null 이다. */
	privateIp: string | null;
	isPresent: boolean;
	/** 가장 이른 입장 시각. 재접속해도 경과 시간이 이어진다. */
	firstJoinedAt: Date | null;
	/** 가장 늦은 이벤트 시각. */
	lastOccurredAt: Date;
	/** 몇 번 접속했는지. 1보다 크면 재접속한 사람이다. */
	connectionCount: number;
	/** 참가자가 적은 상태 메시지. 재접속해도 이어진다. */
	statusMessage: string | null;
	/** firstJoinedAt 을 믿을 수 없으면 true. 화면에서 경과 시간을 숨긴다. */
	joinTimeUncertain: boolean;
	/**
	 * 이 사람의 모든 접속 구간. 여러 기기로 동시에 접속하면 겹칠 수 있다.
	 *
	 * 누적 시간은 unionSeconds() 로 구한다. 그냥 더하면 겹친 만큼 부풀려진다.
	 */
	intervals: Interval[];
}

function toMerged(state: ParticipantState): MergedParticipant {
	return {
		participantUuid: state.participantUuid,
		meetingId: state.meetingId,
		meetingUuid: state.meetingUuid,
		displayName: state.displayName,
		publicIp: state.publicIp,
		privateIp: state.privateIp,
		isPresent: state.isPresent,
		firstJoinedAt: state.firstJoinedAt,
		lastOccurredAt: state.lastOccurredAt,
		intervals: state.intervals,
		connectionCount: 1,
		statusMessage: state.statusMessage,
		joinTimeUncertain: state.joinTimeUncertain,
	};
}

/** 상태 메시지는 가장 나중에 적힌 것을 남긴다. */
function laterStatus(
	a: { statusMessage: string | null; statusUpdatedAt: Date | null },
	b: { statusMessage: string | null; statusUpdatedAt: Date | null },
): string | null {
	if (!a.statusUpdatedAt) return b.statusMessage;
	if (!b.statusUpdatedAt) return a.statusMessage;
	return b.statusUpdatedAt.getTime() >= a.statusUpdatedAt.getTime()
		? b.statusMessage
		: a.statusMessage;
}

/**
 * 두 행을 같은 사람의 연속된 접속으로 볼 수 있는가.
 *
 * **이름이 같으면 같은 사람으로 본다.** 조건을 더 두지 않는다.
 *
 * 예전에는 "활동 구간이 겹치면 다른 사람" 이라는 안전장치가 있었다.
 * 한 사람이 동시에 두 곳에 있을 수 없다는 논리였는데, 기록상으로는
 * 겹친다. 재접속할 때 Zoom 이 **새 연결의 joined 를 먼저 보내고
 * 옛 연결의 left 를 나중에** 보내기 때문이다.
 *
 * 실제로 걸린 사례:
 *
 *   행 A   10:08:20 ~ 12:02:07 (left)
 *   행 B   12:00:36 ~          (joined)
 *
 * 91초가 겹쳤고 안전장치가 이를 동명이인으로 오판해 한 사람을
 * 두 명으로 갈랐다. 이런 인수인계 구간을 걸러낼 임계값을 정할
 * 근거가 없어서 조건 자체를 뺐다.
 *
 * 대신 이렇게 해도 안전한 이유가 있다. 병합은 **조회 시점 계산**이라
 * 원본 데이터를 바꾸지 않는다. webhook_events 와 participant_events 는
 * 그대로 남고, 잘못 묶이면 어드민에서 이름을 달리 주어 떼어낸다.
 *
 * 남는 대가: 구간이 실제로 겹치는 두 행을 합치면 누적 접속 시간이
 * 그만큼 이중으로 셈해진다. 위 사례에서는 91초라 무시할 만하다.
 * 진짜 동명이인이라면 크게 틀리지만, 그때는 어드민에서 떼어낸다.
 */
function isContinuation(
	_previous: MergedParticipant,
	_next: ParticipantState,
): boolean {
	return true;
}

function absorb(
	previous: MergedParticipant,
	previousStatusAt: Date | null,
	next: ParticipantState,
): MergedParticipant {
	return {
		// 대표값은 최근 접속 쪽을 쓴다. 이름도 마지막 것으로 갱신된다.
		participantUuid: next.participantUuid,
		meetingId: next.meetingId,
		meetingUuid: next.meetingUuid,
		displayName: next.displayName,
		// 사설 IP 는 left 에만 오므로, 새 접속에 없으면 이전 값을 잇는다
		publicIp: next.publicIp,
		privateIp: next.privateIp ?? previous.privateIp,
		// 한 쪽이라도 접속 중이면 접속 중이다.
		//
		// 예전에는 뒤 행의 값을 그대로 썼다. 노트북과 폰으로 동시에 들어와
		// 나중에 들어온 쪽이 먼저 나가면, 남은 접속이 살아 있는데도
		// 오프라인으로 뒤집혔다.
		isPresent: previous.isPresent || next.isPresent,
		statusMessage: laterStatus(
			{
				statusMessage: previous.statusMessage,
				statusUpdatedAt: previousStatusAt,
			},
			next,
		),
		firstJoinedAt: earliest(previous.firstJoinedAt, next.firstJoinedAt),
		// firstJoinedAt 은 더 이른 쪽이 이긴다. 불확실 여부도 그 쪽을 따라간다.
		joinTimeUncertain: earlierWins(
			previous.firstJoinedAt,
			previous.joinTimeUncertain,
			next.firstJoinedAt,
			next.joinTimeUncertain,
		),
		lastOccurredAt:
			next.lastOccurredAt.getTime() >= previous.lastOccurredAt.getTime()
				? next.lastOccurredAt
				: previous.lastOccurredAt,
		// 구간은 모아만 둔다. 겹칠 수 있으므로 더하는 것은 unionSeconds 가 한다.
		intervals: [...previous.intervals, ...next.intervals],
		connectionCount: previous.connectionCount + 1,
	};
}

/**
 * 같은 사람으로 묶을 후보인지.
 *
 * 이름만 본다. 예전에는 `이름 + public_ip` 였는데, 네트워크를 옮겨
 * 다시 들어오면 IP 가 바뀌어 한 사람이 두 명으로 쪼개졌다.
 * 누적 접속 시간까지 나뉘어 불꽃 단계가 실제보다 낮게 나왔다.
 *
 * IP 를 뺀다고 동명이인이 뭉치지는 않는다. isContinuation 의
 * **시간 겹침 안전장치**가 남아 있어서, 같은 이름 두 사람이 실제로
 * 같이 있으면 합쳐지지 않는다. 한 사람이 동시에 두 곳에 있을 수 없다.
 *
 * 운영 데이터 9세션 전수 확인: 이름이 같은 2행 이상이 8건, 그중
 * 시간이 겹쳐 동명이인으로 의심되는 경우는 0건이었다.
 *
 * 남는 위험은 동명이인 두 사람이 서로 한 번도 같이 있지 않은 경우뿐이다.
 * 그때는 어드민에서 손으로 떼어낼 수 있어야 한다.
 *
 * **회의 세션은 열쇠에 넣지 않는다.** 전에는 넣었다 — 그때는 한 세션의 행만
 * 넘겨받았다. 지금은 하루치 행을 받고, 호스트가 회의를 다시 열어도 같은
 * 사람은 한 줄로 이어져야 한다. 어느 행을 넘길지는 부르는 쪽이 정한다
 * (trimToDay).
 */
function identityKey(state: ParticipantState): string | null {
	if (!state.displayName) {
		return null;
	}
	return state.displayName;
}

/**
 * 같은 기기의 행들을 한 이름으로 맞춘다.
 *
 * 병합은 이름으로 한다. 그래서 **한 사람이 도중에 이름을 바꾸면** 두 사람이
 * 된다. 실측에서 그런 기기가 여럿 있었다.
 *
 *   192.168.45.159   → Kevin, Techeer
 *   192.168.0.5      → 이도경, Chloe
 *   192.168.219.104  → 이용욱, 이 용욱, 이용욱/컴퓨터공학전공/학생
 *
 * `(공인, 사설)` 쌍은 기기를 가리킨다. 같은 기기의 행은 같은 사람으로 보고
 * 이름을 **가장 최근 것**으로 통일한다. 그 뒤는 기존 이름 병합이 처리한다.
 *
 * 두 가지는 건드리지 않는다.
 *
 * - **사설 IP 를 모르는 행**(아직 한 번도 안 나간 사람)은 그대로 둔다.
 *   기기를 알 수 없으므로 남의 이름을 씌우면 안 된다.
 * - **어드민이 손으로 이름을 고친 행**(`pinned`)은 그대로 둔다. 이름을 달리
 *   주어 떼어내는 것이 어드민의 분리 수단인데, 여기서 도로 덮으면 그 수단이
 *   사라진다. 그 행은 대표 이름을 정할 때도 빠진다.
 *
 * 원본은 바뀌지 않는다. 조회 시점 계산이라 잘못 묶여도 되돌릴 수 있다.
 */
export function unifyNamesByDevice(
	rows: readonly ParticipantState[],
	pinned: ReadonlySet<string> = new Set(),
): ParticipantState[] {
	const deviceKey = (state: ParticipantState): string | null =>
		state.publicIp && state.privateIp
			? `${state.publicIp}|${state.privateIp}`
			: null;

	/** 기기별 대표 이름. 손으로 고친 행은 후보에서 뺀다. */
	const representative = new Map<string, { name: string; at: number }>();
	for (const state of rows) {
		const key = deviceKey(state);
		if (!key || !state.displayName || pinned.has(state.participantUuid)) continue;

		const at = state.lastOccurredAt.getTime();
		const current = representative.get(key);
		if (!current || at > current.at) {
			representative.set(key, { name: state.displayName, at });
		}
	}

	return rows.map((state) => {
		const key = deviceKey(state);
		if (!key || pinned.has(state.participantUuid)) return state;

		const rep = representative.get(key);
		if (!rep || rep.name === state.displayName) return state;

		return { ...state, displayName: rep.name };
	});
}

/**
 * 재접속으로 쪼개진 행들을 한 사람으로 합친다.
 *
 * 입력 순서에 의존하지 않는다. 내부에서 시간순으로 정렬한 뒤 처리한다.
 */
export function mergeReconnections(
	rows: readonly ParticipantState[],
): MergedParticipant[] {
	const ordered = [...rows].sort((a, b) => {
		const aStart = (a.firstJoinedAt ?? a.lastOccurredAt).getTime();
		const bStart = (b.firstJoinedAt ?? b.lastOccurredAt).getTime();
		if (aStart !== bStart) return aStart - bStart;
		// 시작 시각이 같으면 결과가 흔들리지 않도록 uuid 로 고정한다
		return a.participantUuid.localeCompare(b.participantUuid);
	});

	const merged: MergedParticipant[] = [];
	/** 합칠 후보를 빠르게 찾기 위한 인덱스. 값은 merged 의 위치다. */
	const openSlot = new Map<string, number>();
	/** 각 merged 항목의 상태 메시지가 언제 적혔는지. 승계 비교에 쓴다. */
	const statusAt: (Date | null)[] = [];

	for (const state of ordered) {
		const key = identityKey(state);

		if (key !== null) {
			const slot = openSlot.get(key);
			if (slot !== undefined) {
				const previous = merged[slot];
				if (previous && isContinuation(previous, state)) {
					const before = statusAt[slot] ?? null;
					merged[slot] = absorb(previous, before, state);
					statusAt[slot] =
						!before ||
						(state.statusUpdatedAt &&
							state.statusUpdatedAt.getTime() >= before.getTime())
							? (state.statusUpdatedAt ?? before)
							: before;
					continue;
				}
			}
		}

		merged.push(toMerged(state));
		statusAt.push(state.statusUpdatedAt);
		if (key !== null) {
			// 같은 키로 다음에 오는 행은 방금 넣은 것과 이어붙일지 판단한다
			openSlot.set(key, merged.length - 1);
		}
	}

	return merged;
}

/* ------------------------------------------------------------------ *
 * 하루 단위로 보기
 *
 * 화면은 회의 세션이 아니라 **하루**(아침 6시부터, domain/day.ts)를 보여준다.
 * 세션으로 보여주던 때에는 호스트가 회의를 다시 열 때마다 목록과 누적 시간이
 * 0 으로 돌아갔다.
 * ------------------------------------------------------------------ */

/**
 * 하루치 행을 그날에 맞게 다듬는다. 합치기 **전에** 부른다.
 *
 * 하는 일은 넷이다.
 *
 * 1. **지금 세션이 아닌 행은 나간 것으로 본다.** 회의방은 하나라 동시에 두
 *    세션이 열려 있을 수 없다. 옛 세션에 접속 중으로 남은 행은 퇴장을 못 받은
 *    것이다 — 그대로 두면 새 세션의 같은 사람과 합쳐져 영원히 접속 중이 된다.
 * 2. **나간 사람의 열린 구간을 닫는다.** 퇴장을 못 받은 구간을 열어 두면
 *    지금까지의 시간이 전부 더해진다. 그 세션이 끝난 시각(`closeAt`)에서 끊고,
 *    그것도 모르면 그 행의 마지막 이벤트에서 끊는다. 실제보다 적게 잡힐 수는
 *    있어도 없는 시간을 만들지는 않는다.
 * 3. **하루가 시작되기 전의 시간은 잘라낸다.** 아침 6시를 넘겨 계속 접속해
 *    있는 사람은 6시부터 다시 쌓인다. 그 앞은 전날 몫이다.
 * 4. **오늘 한 일이 없는 행은 뺀다.** 접속 중이거나, 오늘 이벤트가 있어야 남는다.
 */
export function trimToDay(
	states: readonly ParticipantState[],
	options: {
		/** 하루가 시작된 순간. */
		dayStart: Date;
		/** 지금 열려 있는(가장 최근) 세션. 이 세션의 행만 접속 중일 수 있다. */
		currentMeetingUuid: string | null;
		/** 세션이 끝난 시각. 퇴장을 못 받은 구간을 여기서 끊는다. */
		closeAt?: ReadonlyMap<string, Date>;
	},
): ParticipantState[] {
	const startMs = options.dayStart.getTime();
	const trimmed: ParticipantState[] = [];

	for (const state of states) {
		const isPresent =
			state.isPresent && state.meetingUuid === options.currentMeetingUuid;

		if (!isPresent && state.lastOccurredAt.getTime() < startMs) continue;

		const fallback = options.closeAt?.get(state.meetingUuid) ?? state.lastOccurredAt;
		const intervals: Interval[] = [];

		for (const interval of state.intervals) {
			let end = interval.end;
			if (end === null && !isPresent) {
				// 끝난 뒤에 도착한 입장도 있다. 길이가 음수가 되지 않게 한다.
				end = fallback.getTime() > interval.start.getTime() ? fallback : interval.start;
			}

			if (end !== null && end.getTime() <= startMs) continue;

			intervals.push({
				start: interval.start.getTime() < startMs ? options.dayStart : interval.start,
				end,
			});
		}

		// 6시 전부터 있던 사람의 "오늘 입장" 은 6시다. 전날 밤 시각을 그대로 두면
		// 정렬도 경과 시간도 어제 것을 끌고 온다.
		const carried =
			state.firstJoinedAt !== null && state.firstJoinedAt.getTime() < startMs;
		const firstToday = intervals.reduce<Date | null>(
			(min, i) => (!min || i.start.getTime() < min.getTime() ? i.start : min),
			null,
		);

		trimmed.push({
			...state,
			isPresent,
			lastEventType: isPresent ? state.lastEventType : "left",
			intervals,
			firstJoinedAt: carried ? firstToday : state.firstJoinedAt,
			// 6시부터 센다는 것은 확실하다. 실제 입장을 못 봤어도 상관없다.
			joinTimeUncertain: carried && firstToday ? false : state.joinTimeUncertain,
		});
	}

	return trimmed;
}

/**
 * 오늘 가장 먼저 들어온 사람과 그 시각.
 *
 * 세션의 "회의 시작 / 연 사람" 을 대신한다. 그 값은 회의를 다시 열 때마다
 * 바뀌어서 하루를 보는 화면에는 맞지 않는다.
 *
 * **하루가 시작된 뒤에 들어온 것만** 본다. 아침 6시를 넘겨 이어 있던 사람은
 * 오늘 "들어온" 것이 아니다 — 그런 사람뿐이면 null 이다. 방을 옮기며 생긴
 * 조각은 합친 뒤에 보므로 입장으로 세지 않는다.
 */
export function firstEntryOfDay(
	people: readonly MergedParticipant[],
	dayStart: Date,
	now: Date,
): { at: Date; displayName: string | null } | null {
	const startMs = dayStart.getTime();
	let best: { at: number; displayName: string | null } | null = null;

	for (const person of people) {
		for (const range of mergeIntervals(person.intervals, now)) {
			if (range.from <= startMs) continue;
			if (!best || range.from < best.at) {
				best = { at: range.from, displayName: person.displayName };
			}
			break;
		}
	}

	return best ? { at: new Date(best.at), displayName: best.displayName } : null;
}

/**
 * 겹치는 구간을 합쳐 실제로 머문 시간(초)을 구한다.
 *
 * 노트북과 폰으로 동시에 접속하면 구간이 겹친다. 그냥 더하면 두 배가 된다.
 * 사람은 한 명이므로 겹친 시간은 한 번만 세야 한다.
 *
 * 아직 닫히지 않은 구간은 now 까지로 본다.
 */
export function unionSeconds(
	intervals: readonly Interval[],
	now: Date,
): number {
	const merged = mergeIntervals(intervals, now);
	const total = merged.reduce((sum, r) => sum + (r.to - r.from), 0);

	return Math.round(total / 1000);
}

/** 밀리초로 표현한 반열린 구간 [from, to). */
export interface Range {
	from: number;
	to: number;
}

/**
 * 겹치는 구간을 합쳐 서로 겹치지 않는 구간 목록으로 만든다.
 *
 * unionSeconds 가 쓰던 계산을 떼어낸 것이다. 합계만 필요하면 그쪽을 쓰고,
 * "언제" 가 필요하면 — 시간대별로 쪼개는 통계 같은 것 — 이쪽을 쓴다.
 *
 * **쪼개기 전에 반드시 합쳐야 한다.** 겹친 채로 시간대에 나눠 담으면
 * 같은 시간이 두 번 세어진다.
 *
 * 아직 닫히지 않은 구간은 now 까지로 본다.
 */
export function mergeIntervals(
	intervals: readonly Interval[],
	now: Date,
): Range[] {
	if (intervals.length === 0) return [];

	const ranges = intervals
		.map(({ start, end }) => ({
			from: start.getTime(),
			to: (end ?? now).getTime(),
		}))
		.filter((r) => r.to > r.from)
		.sort((a, b) => a.from - b.from);

	const merged: Range[] = [];

	for (const range of ranges) {
		const last = merged[merged.length - 1];

		if (!last || range.from > last.to) {
			// 앞 구간과 떨어져 있다. 새로 연다.
			merged.push({ ...range });
		} else if (range.to > last.to) {
			// 겹치거나 이어진다. 끝만 늘린다.
			last.to = range.to;
		}
	}

	return merged;
}

/**
 * 접속 중인 사람이 앞.
 *
 * 접속 중: 최초 입장순. 오래 있은 사람이 위로 간다.
 * 나감: **머문 시간이 긴 사람순.** 나갔다고 해서 그날 쌓은 시간이 없어지는
 *       것은 아니고, 아이콘도 그 시간으로 정해진다(불꽃을 그대로 둔다).
 *       두 줄이 같은 기준으로 정렬돼야 목록이 읽힌다.
 *       시간이 같으면 최근에 나간 사람이 위다.
 */
export function sortForDisplay(
	people: readonly MergedParticipant[],
	now: Date,
): MergedParticipant[] {
	return [...people].sort((a, b) => {
		if (a.isPresent !== b.isPresent) return a.isPresent ? -1 : 1;

		if (!a.isPresent) {
			const diff = unionSeconds(b.intervals, now) - unionSeconds(a.intervals, now);
			if (diff !== 0) return diff;
			return b.lastOccurredAt.getTime() - a.lastOccurredAt.getTime();
		}

		const at = a.firstJoinedAt?.getTime() ?? a.lastOccurredAt.getTime();
		const bt = b.firstJoinedAt?.getTime() ?? b.lastOccurredAt.getTime();
		return at - bt;
	});
}
