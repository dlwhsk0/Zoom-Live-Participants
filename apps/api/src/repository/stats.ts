import { sql } from "drizzle-orm";

import type { getDb } from "../db/client.ts";
import { DAY_MS, dayDate, dayStartOf } from "../domain/day.ts";
import type { Interval } from "../domain/presence.ts";
import { buildStats, type PersonIntervals, type Stats } from "../domain/stats.ts";
import { findSnapshots, type SnapshotRow } from "./snapshot.ts";
import { findPinnedNames, loadAliasMap } from "./query.ts";
import { closeOpen, findSessionEnds } from "./session-end.ts";

type Db = ReturnType<typeof getDb>;

/**
 * 기간 밖에서 시작한 구간을 얼마나 거슬러 찾을지.
 *
 * 밤을 넘겨 이어 있는 접속을 놓치지 않으려면 시작 이벤트를 기간보다 앞에서도
 * 봐야 한다. 하루면 충분하다 — 24시간 넘게 켜 둔 접속은 실제로 없었고,
 * 있더라도 그만큼만 덜 세어진다(없는 시간을 만들지는 않는다).
 */
const LOOKBEHIND_DAYS = 1;

/**
 * 기간 뒤로도 얼마나 더 볼지.
 *
 * 구간의 끝은 **다음 이벤트**(left)로 정해진다. 그 이벤트가 창 밖이면
 * lead() 가 null 을 주고 구간이 열린 것처럼 보인다 — 밤을 넘겨 끝난 접속이
 * 통째로 짧아진다.
 *
 * 하루치만 다시 셀 때 이게 드러났다. 같은 날을 14일 창에서 셀 때와 하루 창에서
 * 셀 때 20시간 넘게 달랐다. 세는 범위와 읽는 범위는 다르다.
 */
const LOOKAHEAD_DAYS = 1;

/**
 * 여러 회의 세션에 걸쳐 사람별 접속 구간을 모은다.
 *
 * 화면의 현재 접속자 조회(query.ts)는 한 세션만 본다. 통계는 날짜를 가로지르고
 * 세션도 여러 개라 따로 읽는다.
 *
 * **사람은 표시 이름으로 묶는다.** participant_uuid 는 접속마다 새로 발급되어
 * 같은 사람이 세션마다 다른 값을 갖는다. 별칭까지 적용한 이름이 세션을 넘어
 * 같은 사람을 가리키는 유일한 열쇠다.
 */
export async function findIntervalsInRange(
	db: Db,
	from: Date,
	to: Date,
): Promise<PersonIntervals[]> {
	// 원시 SQL 파라미터는 문자열로 넘긴다. 드라이버가 Date 객체를 그대로
	// 바인딩하지 못한다. ISO 문자열이면 Postgres 가 timestamptz 로 읽는다.
	const lookbehind = new Date(
		from.getTime() - LOOKBEHIND_DAYS * 24 * 60 * 60 * 1000,
	).toISOString();
	const until = new Date(
		to.getTime() + LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000,
	).toISOString();

	const rows = await db.execute<{
		display_name: string | null;
		meeting_uuid: string;
		public_ip: string | null;
		private_ip: string | null;
		participant_uuid: string;
		started_at: string | Date;
		ended_at: string | Date | null;
	}>(sql`
		select
			p.display_name,
			p.public_ip,
			p.private_ip,
			t.participant_uuid,
			t.meeting_uuid,
			t.started_at,
			t.ended_at
		from (
			select
				meeting_uuid,
				participant_uuid,
				occurred_at as started_at,
				event_type,
				lead(event_type) over w as next_type,
				case
					when lead(event_type) over w = 'left'
					then lead(occurred_at) over w
				end as ended_at
			from participant_events
			where occurred_at >= ${lookbehind}
				and occurred_at < ${until}
			window w as (
				partition by meeting_uuid, participant_uuid
				order by occurred_at, case when event_type = 'left' then 0 else 1 end
			)
		) t
		join participants p
			on p.meeting_uuid = t.meeting_uuid
			and p.participant_uuid = t.participant_uuid
		where t.event_type = 'joined'
			and (t.next_type is null or t.next_type = 'left')
	`);

	const [aliases, sessionEnds, pinned] = await Promise.all([
		loadAliasMap(db),
		findSessionEnds(db),
		findPinnedNames(db),
	]);

	// 같은 기기의 행은 이름이 달라도 한 사람이다. 스냅샷 조회와 같은 규칙을
	// 쓴다 — 목록에서 한 사람인데 통계에서만 둘로 갈리면 안 된다.
	// 상세는 domain/presence.ts 의 unifyNamesByDevice 주석.
	const deviceName = new Map<string, { name: string; at: number }>();
	for (const row of rows) {
		if (!row.display_name || !row.public_ip || !row.private_ip) continue;
		if (pinned.has(row.participant_uuid)) continue;

		const at = new Date(row.started_at).getTime();
		const key = deviceKey(at, row.public_ip, row.private_ip);
		const current = deviceName.get(key);
		if (!current || at > current.at) deviceName.set(key, { name: row.display_name, at });
	}

	const byName = new Map<string, Interval[]>();

	for (const row of rows) {
		const device =
			row.public_ip && row.private_ip && !pinned.has(row.participant_uuid)
				? deviceName.get(
						deviceKey(new Date(row.started_at).getTime(), row.public_ip, row.private_ip),
					)
				: undefined;
		const raw = device?.name ?? row.display_name;
		const name = raw ? (aliases.get(raw) ?? raw) : "이름 없음";
		const list = byName.get(name) ?? [];

		list.push({
			start: new Date(row.started_at),
			end:
				row.ended_at === null
					? closeOpen(new Date(row.started_at), sessionEnds.get(row.meeting_uuid))
					: new Date(row.ended_at),
		});
		byName.set(name, list);
	}

	return Array.from(byName.entries()).map(([displayName, intervals]) => ({
		displayName,
		intervals,
	}));
}

/**
 * 기기를 가리키는 열쇠. **하루 안에서만** 같은 기기로 본다.
 *
 * 홈 목록(query.ts)이 하루치 행을 기기로 묶으므로 여기도 하루로 맞춘다.
 * 날을 넘겨서까지 묶지 않는 것은 공유기가 사설 IP 를 다른 사람에게 다시
 * 내줄 수 있어서다.
 */
function deviceKey(startedAtMs: number, publicIp: string, privateIp: string): string {
	return `${dayDate(startedAtMs)}|${publicIp}|${privateIp}`;
}

/**
 * 최근 며칠의 통계.
 *
 * 오늘은 아직 끝나지 않았으므로 함께 넣는다 — "지금까지" 로 읽으면 된다.
 */
/**
 * 고른 기간의 통계.
 *
 * `fromDate`, `toDate` 는 YYYY-MM-DD 이고 **양끝을 포함한다** —
 * "9월 1일부터 9월 30일까지" 라고 말했으면 30일도 들어가야 한다.
 * 하루는 아침 6시에 시작하므로 9월 30일은 10월 1일 아침 6시에 끝난다.
 */
export async function getStats(
	db: Db,
	fromDate: string,
	toDate: string,
	now: Date = new Date(),
): Promise<Stats> {
	const from = new Date(dayStartOf(fromDate));
	// 끝나는 날의 다음 아침 6시까지가 그날을 포함하는 범위다
	const to = new Date(dayStartOf(toDate) + DAY_MS);

	// 직전 같은 길이의 기간까지 읽어야 견줄 수 있다.
	// 화면에 그리는 범위와 읽어오는 범위가 다르다.
	const span = to.getTime() - from.getTime();
	const loadFrom = new Date(from.getTime() - span);

	const people = await findIntervalsInRange(db, loadFrom, to);
	const stats = buildStats(people, from, to, now);

	return fillFromSnapshots(stats, await findSnapshots(db, stats.from));
}

export interface DayDetail {
	date: string;
	/** 그날 한 번이라도 들어온 사람 */
	people: { displayName: string; seconds: number }[];
	/** 그 순간 가장 많이 모였던 인원 */
	peak: number;
	totalSeconds: number;
	/** 그날의 첫 입장 / 마지막 퇴장. HH:MM */
	firstAt: string | null;
	lastAt: string | null;
	/** 그날의 시간대별 합계. 하루의 모양을 그리는 데 쓴다. */
	hours: { hour: number; seconds: number }[];
}

/**
 * 하루치 참가자 목록.
 *
 * 통계가 아니라 **그날의 화면**이다. 현재 접속자 목록과 같은 모양으로 그리려고
 * 사람과 시간만 준다.
 *
 * 앞뒤로 하루씩 넓게 세고 가운데 날만 꺼낸다. 하루 창으로 세면 경계를 넘긴
 * 구간이 아침 6시에서 잘린다 — snapshotDay 와 같은 이유다.
 */
export async function getDayDetail(db: Db, date: string): Promise<DayDetail> {
	const midnight = dayStartOf(date);
	const from = new Date(midnight - DAY_MS);
	const to = new Date(midnight + 2 * DAY_MS);

	const loaded = await findIntervalsInRange(db, from, to);

	// 사람별 시간은 그 하루만 세야 한다. 넓게 센 값을 쓰면 앞뒤 날이 섞인다.
	const day = new Date(midnight);
	const nextDay = new Date(midnight + DAY_MS);
	const stats = buildStats(loaded, day, nextDay, new Date());
	const bucket = buildStats(loaded, from, to, new Date()).days.find(
		(d) => d.date === date,
	);

	return {
		date,
		people: stats.people.map((p) => ({
			displayName: p.displayName,
			seconds: p.seconds,
		})),
		peak: bucket?.peak ?? 0,
		totalSeconds: stats.totalSeconds,
		firstAt: bucket?.firstAt ?? null,
		lastAt: bucket?.lastAt ?? null,
		// 그 하루만 센 쪽에서 꺼낸다. 넓게 센 쪽은 앞뒤 날의 시간이 섞여 있다.
		hours: stats.hours,
	};
}

/**
 * 원본 이벤트가 없는 날을 저장된 기록으로 채운다.
 *
 * 지금은 이벤트를 지우지 않으므로 채울 일이 거의 없다. 나중에 원본을
 * 정리하더라도 날짜별 막대는 계속 보이라고 두는 길이다.
 *
 * **채운 날은 날짜별 합계에만 들어간다.** 시간대·요일·사람은 구간을 다시
 * 쪼개야 나오는 값이라 스냅샷만으로는 만들 수 없다. 그래서 그 구역들은
 * 원본이 남아 있는 기간만 말한다 — 상세는 docs/stats.md.
 */
export function fillFromSnapshots(stats: Stats, snapshots: SnapshotRow[]): Stats {
	const byDate = new Map(snapshots.map((row) => [row.date, row]));
	let added = 0;

	const days = stats.days.map((day) => {
		// 원본에서 나온 값이 있으면 그쪽이 진실이다. 스냅샷은 그것을 굳힌 것뿐이다.
		if (day.seconds > 0) return day;

		const saved = byDate.get(day.date);
		if (!saved || saved.seconds === 0) return day;

		added += saved.seconds;

		return {
			date: day.date,
			people: saved.people,
			seconds: saved.seconds,
			peak: saved.peak,
			firstAt: saved.firstAt,
			lastAt: saved.lastAt,
		};
	});

	if (added === 0) return stats;

	return { ...stats, days, totalSeconds: stats.totalSeconds + added };
}

/** 테스트에서 부르는 이름. 이 판단만 따로 시험한다. */
export { closeOpen as closeOpenForTest };

/** 테스트에서 부르는 이름. 채우는 판단만 따로 시험한다. */
export { fillFromSnapshots as fillFromSnapshotsForTest };
