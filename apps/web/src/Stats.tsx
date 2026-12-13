import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
	fetchPresence,
	fetchStats,
	type PersonStat,
	type Stats as StatsData,
} from "./api.ts";
import { dayToday, formatHours, fromDayStart, studyTier } from "./format.ts";
import Columns from "./Columns.tsx";
import DayView from "./DayView.tsx";
import PersonDialog from "./PersonDialog.tsx";
import StudyIcon from "./StudyIcon.tsx";
import ThemeToggle from "./ThemeToggle.tsx";

/**
 * 최상위 셋. 무엇을 고르느냐가 다르다.
 *
 *   하루   날짜 하나       그날의 참가자 목록
 *   기간   시작일~종료일   그 기간의 통계
 *   월     달 하나         그 달의 통계
 *
 * 기간은 날짜 두 개로 고른다. 보고 싶은 기간은 사람마다 달라서 고정 보기만
 * 두면 늘 어긋난다. 7일·14일·30일 칩은 그 날짜 칸을 채워 주는 지름길일 뿐
 * 이고, 채운 뒤에 날짜를 고쳐도 된다.
 */
type Mode = "day" | "range" | "month";

const MODES: { id: Mode; label: string }[] = [
	{ id: "day", label: "하루" },
	{ id: "range", label: "기간" },
	{ id: "month", label: "월" },
];

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
const MEDAL = ["🥇", "🥈", "🥉"];

const DAY_MS = 24 * 60 * 60 * 1000;

/** 기간 지름길. 오늘을 포함해 며칠인가. */
const PRESETS = [7, 14, 30];

/** 오늘. 하루는 아침 6시에 시작하므로 새벽에는 아직 어제다. */
function today(): string {
	return dayToday();
}

function shiftDays(date: string, days: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
		.toISOString()
		.slice(0, 10);
}

/** 그 달의 첫날과 마지막날. */
function monthRange(month: string): { from: string; to: string } {
	const [year, mm] = month.split("-").map(Number);
	const last = new Date(Date.UTC(year ?? 2026, mm ?? 1, 0)).getUTCDate();

	return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** 통계는 시간 단위로 읽는다. 구현은 format.ts — 하루 보기도 같이 쓴다. */
export const hours = formatHours;

/** 09-08 (월) */
export function dayLabel(date: string): string {
	const d = new Date(`${date}T00:00:00Z`);
	return `${date.slice(5)} (${WEEKDAY[d.getUTCDay()] ?? ""})`;
}

/** 12월 1일 화요일 */
function longDay(date: string): string {
	const d = new Date(`${date}T00:00:00Z`);
	return `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${WEEKDAY[d.getUTCDay()] ?? ""}요일`;
}

/**
 * 칸 이름.
 *
 *   2026-09  →  9월
 *   2026-09-07  →  09-07   (주로 묶였으면 그 주의 시작일)
 */
function periodLabel(key: string): string {
	return key.length === 7 ? `${Number(key.slice(5))}월` : key.slice(5);
}

/**
 * 직전 같은 길이의 기간과 견준 것. 늘었으면 위, 줄었으면 아래.
 *
 * 큰 숫자 옆에 붙는다. 전에는 같은 숫자를 카드에 한 번 더 적고 거기에
 * 달았는데, 숫자가 둘이면 서로 다른 값인 줄 안다.
 */
function Delta({ week, days }: { week: StatsData["comparison"] | undefined; days: number }) {
	// 웹은 즉시 배포되고 API 는 수동이다. 그 사이에 옛 응답이 올 수 있으므로
	// 없는 필드를 읽고 화면 전체가 죽는 일은 없어야 한다.
	if (!week) return null;

	const { current: recent, previous } = week;
	if (recent.seconds === 0 && previous.seconds === 0) return null;

	const diff = previous.seconds > 0
		? Math.round(((recent.seconds - previous.seconds) / previous.seconds) * 100)
		: null;

	const up = diff !== null && diff > 0;
	const flat = diff === 0;

	return (
		<>
			<span
				className={
					diff === null || flat
						? "statsum__diff"
						: up
							? "statsum__diff statsum__diff--up"
							: "statsum__diff statsum__diff--down"
				}
			>
				{diff === null
					? "견줄 앞 기간 없음"
					: flat
						? "직전과 같음"
						: `${up ? "▲" : "▼"} ${Math.abs(diff)}%`}
			</span>
			{previous.seconds > 0 && (
				<span className="statsum__prev">{`직전 ${days}일 ${hours(previous.seconds)}`}</span>
			)}
		</>
	);
}

/**
 * 처음에 보여줄 인원.
 *
 * 랭킹이 요약 바로 아래로 올라왔다. 여기서 길게 펼치면 그 아래 그래프들이
 * 다시 화면 밖으로 밀린다 — 위쪽 다섯과 내 줄이면 첫 화면으로 충분하다.
 */
const RANK_PREVIEW = 5;

export function Ranking({
	people,
	onOpen,
	me,
}: {
	people: PersonStat[];
	onOpen: (person: PersonStat) => void;
	/** 보는 사람의 이름. 접속 현황이 접속 IP 로 짐작한 것이라 없을 수 있다. */
	me?: string | null;
}) {
	const [expanded, setExpanded] = useState(false);

	if (people.length === 0) return <p className="empty">기록이 없습니다</p>;

	const top = people[0]?.seconds ?? 0;
	const myIndex = me ? people.findIndex((p) => p.displayName === me) : -1;

	const shownCount = expanded ? people.length : Math.min(RANK_PREVIEW, people.length);
	const rows = people.slice(0, shownCount).map((person, index) => ({ person, index }));
	// 내가 접힌 쪽에 있으면 내 줄만 따로 꺼내 붙인다. 몇 등인지 보려고
	// 전부 펼쳐서 찾게 하지 않는다.
	const mine = people[myIndex];
	if (mine && myIndex >= shownCount) rows.push({ person: mine, index: myIndex });

	return (
		<>
			<ol className="rank">
				{rows.map(({ person, index }) => {
					const average = person.days > 0 ? person.seconds / person.days : 0;
					const tier = studyTier(average);
					const isMe = index === myIndex;
					const above = people[index - 1];

					return (
						<li key={person.displayName}>
							<button
								type="button"
								className={isMe ? "rank__row rank__row--me" : "rank__row"}
								onClick={() => onOpen(person)}
							>
								<span className="rank__place">{MEDAL[index] ?? index + 1}</span>
								<StudyIcon
									tier={tier}
									face="🧑‍💻"
									label={`하루 평균 ${hours(average)}`}
									small
								/>
								<span className="rank__body">
									<span className="rank__name">
										{person.displayName}
										{isMe && <span className="rank__me">(나)</span>}
									</span>
									<span className="rank__meta">
										{`${person.days}일 · 하루 ${hours(average)}`}
										{person.streakAlive === true && person.streak >= 2 && (
											<span className="rank__streak">
												{`🔥 ${person.streak}일 연속`}
											</span>
										)}
										{/* 바로 위와의 차이. 내 줄에만 적는다 — 전부에 적으면 숫자투성이가 된다 */}
										{isMe && above && above.seconds > person.seconds && (
											<span className="rank__gap">
												{`${index}등까지 ${hours(above.seconds - person.seconds)}`}
											</span>
										)}
									</span>
									{/* 1등에 견준 길이. 숫자를 읽지 않아도 누가 얼마나 앞서는지 보인다 */}
									<span className="rank__meter" aria-hidden="true">
										<span
											className="rank__meterFill"
											style={{ width: `${top > 0 ? Math.max((person.seconds / top) * 100, 2) : 0}%` }}
										/>
									</span>
								</span>
								<span className="rank__total">{hours(person.seconds)}</span>
							</button>
						</li>
					);
				})}
			</ol>
			{!expanded && people.length > RANK_PREVIEW && (
				<button
					type="button"
					className="rank__more"
					onClick={() => setExpanded(true)}
				>
					{`${people.length}명 모두 보기`}
				</button>
			)}
		</>
	);
}

/**
 * 날짜 고르기.
 *
 * 화살표로 앞뒤 날을 오가고, 달력으로 아무 날이나 바로 짚는다.
 *
 * 화살표는 **기록이 있는 날로** 건너뛴다. 하루씩 옮기면 빈 날에서 멈춰
 * 몇 번을 더 눌러야 하는지 알 수 없다. 더 갈 곳이 없으면 눌리지 않는다.
 */
function DayPicker({
	days,
	value,
	onChange,
}: {
	days: StatsData["days"];
	value: string;
	onChange: (date: string) => void;
}) {
	const withRecords = days.filter((d) => d.seconds > 0).map((d) => d.date);
	const index = withRecords.indexOf(value);

	// 목록에 없는 날(달력으로 직접 짚은 빈 날)이면 앞뒤로 가장 가까운 날을 찾는다
	const prev =
		index > 0
			? withRecords[index - 1]
			: [...withRecords].reverse().find((d) => d < value);
	const next =
		index >= 0
			? withRecords[index + 1]
			: withRecords.find((d) => d > value);

	return (
		<div className="daynav">
			<button
				type="button"
				className="daynav__arrow"
				onClick={() => prev && onChange(prev)}
				disabled={!prev}
				aria-label="이전 날"
			>
				←
			</button>

			{/* 읽히는 날짜를 보여주고, 그 위에 투명한 달력 입력을 겹친다.
			    "12/01/2026" 같은 브라우저 표기는 요일이 없고 나라마다 순서가 다르다. */}
			<label className="daynav__center">
				<span className="daynav__text">{value ? longDay(value) : "날짜 고르기"}</span>
				<input
					type="date"
					className="daynav__field"
					value={value}
					min={withRecords[0]}
					max={withRecords[withRecords.length - 1]}
					onChange={(event) => onChange(event.target.value)}
					// 데스크톱에서는 눌러도 달력이 안 열리고 글자 칸만 잡힌다
					onClick={(event) => {
						try {
							event.currentTarget.showPicker?.();
						} catch {
							// 지원하지 않거나 막힌 환경이면 브라우저 기본 동작에 맡긴다
						}
					}}
					aria-label="날짜"
				/>
			</label>

			<button
				type="button"
				className="daynav__arrow"
				onClick={() => next && onChange(next)}
				disabled={!next}
				aria-label="다음 날"
			>
				→
			</button>
		</div>
	);
}

function Periods({ buckets }: { buckets: StatsData["weeks"] }) {
	if (!buckets.some((b) => b.seconds > 0)) return <p className="empty">기록이 없습니다</p>;

	// 값을 표로 한 번 더 적지 않는다. 막대를 누르면 그 칸의 값이 아래에 뜬다.
	return (
		<Columns
			items={buckets.map((b) => ({
				key: b.key,
				label: periodLabel(b.key),
				value: b.seconds,
				note: b.seconds > 0 ? `${b.people}명` : undefined,
			}))}
			format={hours}
			labelEvery={buckets.length > 8 ? 2 : 1}
			peakLabel="가장 많았던"
		/>
	);
}

export function Summary({ data }: { data: StatsData }) {
	const busiest = [...data.hours].sort((a, b) => b.seconds - a.seconds)[0];
	const dayCount = Math.max(data.days.length, 1);
	const activeDays = data.days.filter((d) => d.seconds > 0).length;

	return (
		<header className="statsum">
			<p className="statsum__label">{`${dayCount}일 동안 함께 공부한 시간`}</p>
			<p className="statsum__main">
				<span className="statsum__value">{hours(data.totalSeconds)}</span>
				<Delta week={data.comparison} days={dayCount} />
			</p>

			{/* 딸린 값은 접속 현황과 같은 작은 칸으로. 모르는 것은 칸째로 뺀다 */}
			<dl className="sessioninfo">
				<div className="sessioninfo__cell">
					<dt>참여</dt>
					<dd>{`${data.totalPeople}명`}</dd>
				</div>
				{activeDays > 0 && (
					<div className="sessioninfo__cell">
						<dt>하루 평균</dt>
						<dd>{hours(data.totalSeconds / activeDays)}</dd>
					</div>
				)}
				{busiest && busiest.seconds > 0 && (
					<div className="sessioninfo__cell">
						<dt>붐비는 시간</dt>
						<dd>{`${busiest.hour}시`}</dd>
					</div>
				)}
				{data.typicalStart && data.typicalEnd && (
					<div className="sessioninfo__cell">
						<dt>보통</dt>
						<dd>
							{`${data.typicalStart} ~ ${
								// 끝이 시작보다 이르면 자정을 넘긴 것이다
								data.typicalEnd < data.typicalStart ? "다음날 " : ""
							}${data.typicalEnd}`}
						</dd>
					</div>
				)}
			</dl>
		</header>
	);
}

function Body({
	data,
	onOpen,
	me,
}: {
	data: StatsData;
	onOpen: (person: PersonStat) => void;
	me: string | null;
}) {
	// 기간이 길면 날짜 하나하나가 너무 잘다. 칸 수가 감당할 만한 단위를 고른다.
	const span = data.days.length;
	const buckets =
		span <= 45 ? data.days.map((d) => ({ key: d.date, seconds: d.seconds, people: d.people, activeDays: d.seconds > 0 ? 1 : 0 })) : span <= 200 ? data.weeks : data.months;

	// 요일은 그 요일이 몇 번 있었는지가 다르다. 합계로 견주면 기간에 두 번 든
	// 요일이 유리해진다. 하루 평균으로 고쳐 놓고 본다.
	const weekdayAvg = data.weekdays.map((w) => ({
		...w,
		average: w.days > 0 ? w.seconds / w.days : 0,
	}));

	return (
		<>
			{/* 랭킹이 먼저다. 통계를 여는 사람이 가장 먼저 찾는 것이 자기 자리다 */}
			<h3 className="stats__title">
				랭킹<span className="stats__hint">누르면 날짜별 기록</span>
			</h3>
			<Ranking people={data.people} onOpen={onOpen} me={me} />

			<h3 className="stats__title stats__title--gap">
				{span <= 45 ? "날짜별" : span <= 200 ? "주별" : "월별"}
				<span className="stats__hint">막대를 누르면 그 칸의 값</span>
			</h3>
			<Periods buckets={buckets} />

			{/* 하루의 모양. 24칸이라 라벨은 세 시간마다. 하루가 시작하는 6시부터 놓는다 */}
			<h3 className="stats__title stats__title--gap">
				시간대<span className="stats__hint">하루 중 언제 모이나</span>
			</h3>
			<Columns
				items={fromDayStart(data.hours).map((h) => ({
					key: String(h.hour),
					label: `${h.hour}`,
					value: h.seconds,
				}))}
				format={hours}
				labelEvery={3}
				peakLabel="가장 붐비는 시간"
			/>

			<h3 className="stats__title stats__title--gap">
				요일<span className="stats__hint">하루 평균</span>
			</h3>
			<Columns
				items={weekdayAvg.map((w) => ({
					key: String(w.weekday),
					label: WEEKDAY[w.weekday] ?? "",
					value: w.average,
				}))}
				format={hours}
				peakLabel="가장 많이 모이는 요일"
			/>
		</>
	);
}

function DaySection({
	days,
	date,
	onChange,
}: {
	days: StatsData["days"];
	date: string;
	onChange: (date: string) => void;
}) {
	const latest = days.filter((d) => d.seconds > 0).at(-1)?.date;
	const shown = date || latest || today();

	return (
		<>
			<DayPicker days={days} value={shown} onChange={onChange} />
			<DayView date={shown} />
		</>
	);
}

export default function Stats() {
	const [mode, setMode] = useState<Mode>("day");
	// 비워 두고 데이터가 오면 기록이 있는 가장 최근 날을 연다. 오늘 아직
	// 아무도 안 왔으면 어제를 보여주는 편이 빈 화면보다 낫다.
	const [date, setDate] = useState("");
	// 기본은 오늘까지 한 주. -6 이면 오늘을 포함해 7일이다.
	const [from, setFrom] = useState(() => shiftDays(today(), -6));
	const [to, setTo] = useState(today);
	const [month, setMonth] = useState(() => today().slice(0, 7));
	const [selected, setSelected] = useState<PersonStat | null>(null);

	// 스냅샷은 날짜를 고르는 화면이라 어느 날에 기록이 있는지 알아야 한다.
	// 그래서 통계와 다른 범위를 받는다.
	const asked =
		mode === "day"
			? { from: shiftDays(today(), -89), to: today() }
			: mode === "month"
				? monthRange(month)
				: { from, to };

	// 누가 나인지는 접속 현황이 안다(접속 IP 로 짐작한다). 같은 캐시를 쓴다.
	// 회의에 들어와 있을 때만 알 수 있고, 못 받아도 랭킹은 그대로 선다.
	const presence = useQuery({
		queryKey: ["presence"],
		queryFn: fetchPresence,
		staleTime: 60 * 1000,
		retry: false,
	});
	const me = presence.data?.participants.find((p) => p.isYou)?.displayName ?? null;

	const { data, isPending, isError, error } = useQuery({
		queryKey: ["stats", asked.from, asked.to],
		queryFn: () => fetchStats(asked.from, asked.to),
		// 시작일이 종료일보다 늦으면 물어볼 것이 없다
		enabled: asked.from <= asked.to,
	});

	return (
		<main className="screen">
			<div className="statsbar">
				<a className="statsbar__back" href="/" aria-label="접속 현황으로">
					<span aria-hidden="true">‹</span>
				</a>
				<h1 className="statsbar__title">통계</h1>
				<div className="topbar__actions">
					<ThemeToggle />
				</div>
			</div>

			<div className="subtabs" role="tablist" aria-label="보기">
				{MODES.map((m) => (
					<button
						key={m.id}
						type="button"
						role="tab"
						aria-selected={mode === m.id}
						className={mode === m.id ? "subtab subtab--on" : "subtab"}
						onClick={() => setMode(m.id)}
					>
						{m.label}
					</button>
				))}
			</div>

			{mode === "range" && (
				<div className="pick">
					<input
						type="date"
						className="pick__field"
						value={from}
						max={to}
						onChange={(event) => setFrom(event.target.value)}
						aria-label="시작일"
					/>
					<span className="pick__tilde">~</span>
					<input
						type="date"
						className="pick__field"
						value={to}
						min={from}
						max={today()}
						onChange={(event) => setTo(event.target.value)}
						aria-label="종료일"
					/>
					<div className="pick__presets">
						{PRESETS.map((days) => {
							const start = shiftDays(today(), -(days - 1));
							const on = from === start && to === today();
							return (
								<button
									key={days}
									type="button"
									className={on ? "range__chip range__chip--on" : "range__chip"}
									aria-pressed={on}
									onClick={() => {
										setFrom(start);
										setTo(today());
									}}
								>
									{`${days}일`}
								</button>
							);
						})}
					</div>
				</div>
			)}

			{mode === "month" && (
				<div className="pick">
					<input
						type="month"
						className="pick__field"
						value={month}
						max={today().slice(0, 7)}
						onChange={(event) => setMonth(event.target.value)}
						aria-label="월"
					/>
				</div>
			)}

			{isPending && <p className="empty">불러오는 중…</p>}
			{isError && (
				<p className="empty">
					{error instanceof Error ? error.message : "불러오지 못했습니다"}
				</p>
			)}

			{data && mode === "day" && (
				<DaySection days={data.days} date={date} onChange={setDate} />
			)}

			{data && mode !== "day" && (
				<>
					<Summary data={data} />
					<Body data={data} onOpen={setSelected} me={me} />
				</>
			)}

			{selected && (
				<PersonDialog person={selected} onClose={() => setSelected(null)} />
			)}
		</main>
	);
}
