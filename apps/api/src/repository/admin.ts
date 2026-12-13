import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type { getDb } from "../db/client.ts";
import {
	adminActions,
	aliasRejections,
	nameAliases,
	participants,
} from "../db/schema.ts";

import {
	findDayRows,
	findPinnedNames,
	loadAliasMap,
} from "./query.ts";

type Db = ReturnType<typeof getDb>;

export interface Identity {
	participantUuid: string;
	displayName: string | null;
	publicIp: string | null;
	isPresent: boolean;
	firstJoinedAt: Date | null;
	lastOccurredAt: Date;
}

/**
 * 오늘(아침 6시부터)의 참가자 행을 손대지 않은 그대로 보여준다.
 *
 * 화면의 목록은 재접속을 합친 결과라 어느 행을 고쳐야 할지 알 수 없다.
 * 어드민은 합치기 전의 원본 행을 봐야 한다.
 *
 * 홈 목록과 **같은 행**을 읽는다(findDayRows). 홈에서 보이는 사람을 여기서
 * 고칠 수 없으면 안 된다 — 세션 단위였을 때는 회의가 다시 열리면 앞 회의의
 * 행이 사라져 그랬다.
 *
 * 입장·마지막 시각은 자르지 않는다. 여기는 원본을 보는 곳이다.
 */
export async function listIdentities(
	db: Db,
	meetingId: string,
): Promise<{ meetingUuid: string | null; identities: Identity[] }> {
	const { session, rows } = await findDayRows(db, meetingId);
	if (!session) return { meetingUuid: null, identities: [] };

	const identities = rows
		.map((row) => ({
			participantUuid: row.participantUuid,
			displayName: row.displayName,
			publicIp: row.publicIp,
			// 옛 세션에 접속 중으로 남은 행은 퇴장을 못 받은 것이다
			isPresent: row.isPresent && row.meetingUuid === session.meetingUuid,
			firstJoinedAt: row.firstJoinedAt,
			lastOccurredAt: row.lastOccurredAt,
		}))
		.sort((a, b) => b.lastOccurredAt.getTime() - a.lastOccurredAt.getTime());

	return { meetingUuid: session.meetingUuid, identities };
}

export interface RenameResult {
	changed: number;
	before: { participantUuid: string; displayName: string | null }[];
}

/**
 * 고른 행들의 표시 이름을 하나로 맞춘다.
 *
 * 이것이 사람을 합치는 방법이자 떼어내는 방법이다. 병합은 이름으로만
 * 판단하므로(presence.ts identityKey 참고), 이름을 같게 하면 합쳐지고
 * 다르게 하면 떨어진다. 규칙을 하나만 두기 위해 이렇게 했다.
 *
 * 이름→이름 별칭 테이블을 두지 않은 이유가 있다. 여러 사람이 서로
 * 이름을 바꾸면 별칭이 뒤엉킨다. 행을 직접 고치면 신원이 특정
 * participant_uuid 에 붙으므로 그런 일이 없다.
 *
 * participant_events 와 webhook_events 는 건드리지 않는다. Zoom 이
 * 실제로 보낸 것이 무엇인지는 그대로 남아야 한다. 되돌릴 수 있는 것도
 * 그 덕분이다.
 *
 * **행은 participant_uuid 로만 찾는다.** 하루치를 한 화면에서 고르므로 고른
 * 행들이 서로 다른 회의 세션에 있을 수 있다. `meetingUuid` 는 기록에 남길
 * 뿐이다 — participant_uuid 는 접속마다 새로 발급되어 세션을 넘어 겹치지 않는다.
 */
export async function renameParticipants(
	db: Db,
	input: {
		meetingUuid: string;
		participantUuids: string[];
		displayName: string;
		clientIp: string | null;
	},
): Promise<RenameResult> {
	if (input.participantUuids.length === 0) {
		return { changed: 0, before: [] };
	}

	return db.transaction(async (tx) => {
		const targets = await tx
			.select({
				participantUuid: participants.participantUuid,
				displayName: participants.displayName,
			})
			.from(participants)
			.where(inArray(participants.participantUuid, input.participantUuids));

		if (targets.length === 0) return { changed: 0, before: [] };

		await tx
			.update(participants)
			.set({ displayName: input.displayName, updatedAt: sql`now()` })
			.where(
				inArray(
					participants.participantUuid,
					targets.map((t) => t.participantUuid),
				),
			);

		await tx.insert(adminActions).values({
			action: "rename",
			meetingUuid: input.meetingUuid,
			detail: {
				targets: targets.map((t) => ({
					participantUuid: t.participantUuid,
					before: t.displayName,
				})),
				after: input.displayName,
			},
			clientIp: input.clientIp,
		});

		return { changed: targets.length, before: targets };
	});
}

/**
 * 바꾼 사람.
 *
 * 상태 메시지는 아무나 고칠 수 있게 열어 뒀다. 대신 누가 고쳤는지를 남기는
 * 것이 이 기록의 목적이다. 로그인이 없으므로 아는 것은 IP 뿐이고, 같은
 * 세션에서 그 IP 로 접속한 참가자가 **정확히 한 명일 때만** 이름을 붙인다.
 *
 * 같은 공유기를 여럿이 쓰면 특정할 수 없다. 그때는 이름 대신 후보 수를
 * 알린다 — 엉뚱한 사람을 지목하느니 모른다고 하는 쪽이다(`isYou` 와 같은 원칙).
 */
export interface AdminActor {
	ip: string | null;
	/** 기기가 하나로 좁혀질 때만 채운다. */
	name: string | null;
	/** 그 IP 로 접속한 적 있는 사람(이름) 수. */
	candidates: number;
	/**
	 * 그 IP 뒤의 **기기** 수. 사설 IP 로 센다.
	 *
	 * 이름보다 이쪽이 사람 수에 가깝다 — 한 사람이 이름을 바꾸면 candidates 는
	 * 늘지만 devices 는 그대로다. 0 이면 사설 IP 를 아직 모른다는 뜻이다.
	 */
	devices: number;
}

/** 고쳐진 대상. 이름은 participant_uuid 로 찾는다. */
export interface AdminActionTarget {
	participantUuid: string;
	before: string | null;
	displayName: string | null;
}

export interface AdminAction {
	id: string;
	createdAt: Date;
	action: string;
	meetingUuid: string | null;
	detail: unknown;
	clientIp: string | null;
	/** 누가 했는가. */
	actor: AdminActor;
	/** 누구를 고쳤는가. 별칭 작업처럼 대상이 없는 것은 빈 배열이다. */
	targets: AdminActionTarget[];
}

export async function listAdminActions(
	db: Db,
	limit: number,
): Promise<AdminAction[]> {
	const rows = await db
		.select({
			id: adminActions.id,
			createdAt: adminActions.createdAt,
			action: adminActions.action,
			meetingUuid: adminActions.meetingUuid,
			detail: adminActions.detail,
			clientIp: adminActions.clientIp,
		})
		.from(adminActions)
		.orderBy(desc(adminActions.createdAt))
		.limit(Math.min(Math.max(limit, 1), 200));

	const ips = [...new Set(rows.map((r) => r.clientIp).filter((ip): ip is string => !!ip))];
	const uuids = [
		...new Set(
			rows.flatMap((r) => {
				const detail = r.detail as { targets?: { participantUuid?: string }[] };
				return (detail?.targets ?? [])
					.map((t) => t.participantUuid)
					.filter((u): u is string => !!u);
			}),
		),
	];

	// IP → 그 뒤에 있던 사람들. 이름만이 아니라 **기기**(사설 IP)까지 센다.
	// 한 사람이 이름을 바꾸면 이름은 늘지만 기기는 하나다 — 그 경우를 가려낸다.
	const byIp = new Map<
		string,
		{ names: Set<string>; devices: Set<string>; unknownDevice: boolean; latest: { name: string; at: number } | null }
	>();
	if (ips.length > 0) {
		const found = await db
			.select({
				ip: participants.publicIp,
				privateIp: participants.privateIp,
				name: participants.displayName,
				at: participants.lastOccurredAt,
			})
			.from(participants)
			.where(inArray(participants.publicIp, ips));

		for (const row of found) {
			if (!row.ip || !row.name) continue;
			const entry = byIp.get(row.ip) ?? {
				names: new Set<string>(),
				devices: new Set<string>(),
				unknownDevice: false,
				latest: null,
			};
			entry.names.add(row.name);
			if (row.privateIp) entry.devices.add(row.privateIp);
			else entry.unknownDevice = true;

			const at = row.at?.getTime() ?? 0;
			if (!entry.latest || at > entry.latest.at) entry.latest = { name: row.name, at };

			byIp.set(row.ip, entry);
		}
	}

	// participant_uuid → 이름
	const byUuid = new Map<string, string>();
	if (uuids.length > 0) {
		const found = await db
			.select({ uuid: participants.participantUuid, name: participants.displayName })
			.from(participants)
			.where(inArray(participants.participantUuid, uuids));

		for (const row of found) {
			if (row.name) byUuid.set(row.uuid, row.name);
		}
	}

	return rows.map((row) => {
		const seen = row.clientIp ? byIp.get(row.clientIp) : undefined;
		const detail = row.detail as {
			targets?: { participantUuid?: string; before?: string | null }[];
		};

		// 이름이 하나면 그대로. 이름이 여럿이어도 기기가 하나면 같은 사람이
		// 이름을 바꾼 것이므로 가장 최근 이름으로 확정한다.
		// 사설 IP 를 모르는 사람이 섞여 있으면 확정하지 않는다.
		const names = seen ? [...seen.names] : [];
		const name =
			names.length === 1
				? (names[0] ?? null)
				: seen && !seen.unknownDevice && seen.devices.size === 1
					? (seen.latest?.name ?? null)
					: null;

		return {
			...row,
			actor: {
				ip: row.clientIp,
				name,
				candidates: names.length,
				devices: seen?.devices.size ?? 0,
			},
			targets: (detail?.targets ?? [])
				.filter((t): t is { participantUuid: string; before?: string | null } => !!t.participantUuid)
				.map((t) => ({
					participantUuid: t.participantUuid,
					before: t.before ?? null,
					displayName: byUuid.get(t.participantUuid) ?? null,
				})),
		};
	});
}

/**
 * 한 번의 rename 을 되돌린다. 되돌린 것도 기록에 남는다.
 */
export async function undoAction(
	db: Db,
	actionId: string,
	clientIp: string | null,
): Promise<{ ok: boolean; reason?: string; restored: number }> {
	return db.transaction(async (tx) => {
		const [action] = await tx
			.select()
			.from(adminActions)
			.where(eq(adminActions.id, actionId))
			.limit(1);

		if (!action) return { ok: false, reason: "없는 기록입니다", restored: 0 };
		if (action.action !== "rename" && action.action !== "status") {
			return { ok: false, reason: "되돌릴 수 없는 기록입니다", restored: 0 };
		}

		const detail = action.detail as {
			targets?: { participantUuid: string; before: string | null }[];
		};
		const targets = detail.targets ?? [];
		if (targets.length === 0 || !action.meetingUuid) {
			return { ok: false, reason: "되돌릴 내용이 없습니다", restored: 0 };
		}

		// 되돌릴 컬럼만 다르고 나머지는 같다. 행은 participant_uuid 로만 찾는다 —
		// 한 번의 이름 변경이 여러 세션의 행을 건드렸을 수 있다.
		for (const target of targets) {
			await tx
				.update(participants)
				.set(
					action.action === "status"
						? { statusMessage: target.before, updatedAt: sql`now()` }
						: { displayName: target.before, updatedAt: sql`now()` },
				)
				.where(eq(participants.participantUuid, target.participantUuid));
		}

		await tx.insert(adminActions).values({
			action: "undo",
			meetingUuid: action.meetingUuid,
			// 무엇을 되돌린 것인지 남긴다. 기록만 보고도 따라갈 수 있어야 한다
			detail: { undid: actionId, undidAction: action.action, restored: targets },
			clientIp,
		});

		return { ok: true, restored: targets.length };
	});
}

export interface NameAlias {
	alias: string;
	canonical: string;
	createdAt: Date;
}

/**
 * 같은 기기인데 이름이 다른 쌍. 별칭 후보다.
 *
 * `(공인, 사설)` 이 같으면 같은 기기다. 그 기기가 세션을 넘나들며 다른 이름을
 * 썼다면 대개 한 사람이 이름을 바꾼 것이다.
 *
 * **자동으로 합치지 않는다.** 사설 IP 는 시간이 지나면 다른 기기에 재배정될 수
 * 있어서, 몇 주치를 한 덩어리로 묶으면 남을 합칠 위험이 있다. 세션 안에서는
 * 자동으로 묶고(`unifyNamesByDevice`), 세션을 넘는 것은 여기서 **제안만** 한다.
 *
 * 이미 별칭으로 이어진 이름과 어드민이 손으로 고친 행은 뺀다.
 */
export interface AliasSuggestion {
	/** 어느 기기인가. 화면에 근거로 보여준다. */
	privateIp: string;
	/** 묶을 대표 이름. 가장 최근에 쓴 이름이다. */
	canonical: string;
	/** 대표로 묶을 나머지 이름들. 최근 순. */
	aliases: { name: string; lastSeenAt: Date }[];
}

/** 두 이름을 정렬해 한 쌍으로 만든다. 제안 방향이 뒤집혀도 같은 쌍이다. */
function pairKey(a: string, b: string): [string, string] {
	return a <= b ? [a, b] : [b, a];
}

/** "이 둘은 다른 사람이다" 를 남긴다. 다시 제안하지 않는다. */
export async function rejectAliasSuggestion(
	db: Db,
	input: { alias: string; canonical: string; clientIp: string | null },
): Promise<{ ok: boolean }> {
	const [nameA, nameB] = pairKey(input.alias.trim(), input.canonical.trim());
	if (!nameA || !nameB || nameA === nameB) {
		return { ok: false };
	}

	await db
		.insert(aliasRejections)
		.values({ nameA, nameB, clientIp: input.clientIp })
		.onConflictDoNothing();

	await db.insert(adminActions).values({
		action: "alias.reject",
		meetingUuid: null,
		detail: { alias: input.alias, canonical: input.canonical },
		clientIp: input.clientIp,
	});

	return { ok: true };
}

/** 물리친 제안을 전부 되살린다. 실수로 눌렀을 때의 탈출구다. */
export async function clearAliasRejections(
	db: Db,
	clientIp: string | null,
): Promise<{ restored: number }> {
	const removed = await db.delete(aliasRejections).returning({ nameA: aliasRejections.nameA });

	if (removed.length > 0) {
		await db.insert(adminActions).values({
			action: "alias.reject.clear",
			meetingUuid: null,
			detail: { restored: removed.length },
			clientIp,
		});
	}

	return { restored: removed.length };
}

export async function listAliasSuggestions(
	db: Db,
): Promise<AliasSuggestion[]> {
	const [rows, aliases, pinned, rejected] = await Promise.all([
		db
			.select({
				participantUuid: participants.participantUuid,
				publicIp: participants.publicIp,
				privateIp: participants.privateIp,
				displayName: participants.displayName,
				at: participants.lastOccurredAt,
			})
			.from(participants),
		loadAliasMap(db),
		findPinnedNames(db),
		db.select({ nameA: aliasRejections.nameA, nameB: aliasRejections.nameB }).from(aliasRejections),
	]);

	const isRejected = new Set(rejected.map((r) => `${r.nameA}\u0000${r.nameB}`));

	const byDevice = new Map<string, Map<string, Date>>();
	for (const row of rows) {
		if (!row.publicIp || !row.privateIp || !row.displayName) continue;
		if (pinned.has(row.participantUuid)) continue;

		const key = `${row.publicIp}|${row.privateIp}`;
		const names = byDevice.get(key) ?? new Map<string, Date>();
		const seen = names.get(row.displayName);
		if (!seen || row.at.getTime() > seen.getTime()) {
			names.set(row.displayName, row.at);
		}
		byDevice.set(key, names);
	}

	const suggestions: AliasSuggestion[] = [];
	for (const [key, names] of byDevice) {
		if (names.size < 2) continue;

		const ordered = [...names.entries()].sort(
			(a, b) => b[1].getTime() - a[1].getTime(),
		);
		const head = ordered[0];
		if (!head) continue;

		const canonical = head[0];
		// 이미 별칭으로 이어진 것은 제안할 필요가 없다.
		//
		// **양쪽을 다 풀어서 견준다.** 전에는 나머지 이름만 풀고 가장 최근 이름은
		// 날것으로 뒀다. 그래서 "이도경 → Chloe" 로 묶어 둔 사람이 마지막에
		// 이도경으로 들어오면, Chloe 를 풀어도 Chloe 라 이도경과 달라 보였고
		// 거꾸로 된 "Chloe → 이도경" 이 제안으로 떴다.
		const resolve = (name: string) => aliases.get(name) ?? name;
		const rest = ordered
			.slice(1)
			.filter(([name]) => resolve(name) !== resolve(canonical))
			// "다른 사람이다" 라고 물리친 쌍은 다시 묻지 않는다
			.filter(([name]) => {
				const [a, b] = pairKey(name, canonical);
				return !isRejected.has(`${a}\u0000${b}`);
			})
			.map(([name, at]) => ({ name, lastSeenAt: at }));

		if (rest.length === 0) continue;

		suggestions.push({
			privateIp: key.split("|")[1] ?? "",
			canonical,
			aliases: rest,
		});
	}

	return suggestions;
}

export async function listAliases(db: Db): Promise<NameAlias[]> {
	return db
		.select({
			alias: nameAliases.alias,
			canonical: nameAliases.canonical,
			createdAt: nameAliases.createdAt,
		})
		.from(nameAliases)
		.orderBy(nameAliases.canonical, nameAliases.alias);
}

/**
 * 별칭을 더한다. 같은 alias 가 이미 있으면 대표 이름만 바꾼다.
 *
 * 대표 이름 자신을 alias 로 넣는 것은 막는다. Chloe → Chloe 는
 * 아무 일도 하지 않고, 사슬(A→B, B→C)은 다루지 않는다.
 * 한 단계만 치환한다 — 그래야 결과를 예측할 수 있다.
 */
export async function putAlias(
	db: Db,
	input: { alias: string; canonical: string; clientIp: string | null },
): Promise<{ ok: boolean; reason?: string }> {
	const alias = input.alias.trim();
	const canonical = input.canonical.trim();

	if (!alias || !canonical) {
		return { ok: false, reason: "이름을 비울 수 없습니다" };
	}
	if (alias === canonical) {
		return { ok: false, reason: "같은 이름끼리는 이을 수 없습니다" };
	}

	// 사슬(A→B→C)은 만들지 않는다. 한 단계만 치환해야 결과를 예측할 수 있다.
	// 양쪽을 다 봐야 한다 — 새 대표가 이미 별칭이어도, 새 별칭이 이미
	// 다른 별칭의 대표여도 사슬이 된다.
	const existing = await loadAliasMap(db);

	const canonicalIsAlias = existing.get(canonical);
	if (canonicalIsAlias) {
		return {
			ok: false,
			reason: `${canonical} 은(는) 이미 ${canonicalIsAlias} 의 별칭입니다`,
		};
	}

	for (const [otherAlias, otherCanonical] of existing) {
		if (otherCanonical === alias && otherAlias !== alias) {
			return {
				ok: false,
				reason: `${alias} 은(는) 이미 ${otherAlias} 의 대표 이름입니다`,
			};
		}
	}

	await db.transaction(async (tx) => {
		await tx
			.insert(nameAliases)
			.values({ alias, canonical, clientIp: input.clientIp })
			.onConflictDoUpdate({
				target: nameAliases.alias,
				set: { canonical, clientIp: input.clientIp },
			});

		await tx.insert(adminActions).values({
			action: "alias.put",
			meetingUuid: null,
			detail: { alias, canonical, before: existing.get(alias) ?? null },
			clientIp: input.clientIp,
		});
	});

	return { ok: true };
}

export async function deleteAlias(
	db: Db,
	alias: string,
	clientIp: string | null,
): Promise<{ ok: boolean }> {
	await db.transaction(async (tx) => {
		const [removed] = await tx
			.delete(nameAliases)
			.where(eq(nameAliases.alias, alias))
			.returning({ alias: nameAliases.alias, canonical: nameAliases.canonical });

		if (removed) {
			await tx.insert(adminActions).values({
				action: "alias.delete",
				meetingUuid: null,
				detail: { alias: removed.alias, canonical: removed.canonical },
				clientIp,
			});
		}
	});

	return { ok: true };
}
