import { useQuery } from "@tanstack/react-query";

import { fetchDay } from "./api.ts";
import { formatDuration, formatHours as statHours, fromDayStart, studyTier } from "./format.ts";
import StudyIcon from "./StudyIcon.tsx";

/**
 * 하루치 참가자 목록.
 *
 * 통계가 아니라 **그날의 화면**이다. 접속 현황과 같은 타일로 그린다 —
 * "9월 6일에 누가 있었나" 를 보는 눈이 지금 화면을 보는 눈과 같아야 한다.
 */
export default function DayView({ date }: { date: string }) {
	const { data, isPending, isError, error } = useQuery({
		queryKey: ["day", date],
		queryFn: () => fetchDay(date),
	});

	if (isPending) return <p className="empty">불러오는 중…</p>;

	if (isError) {
		return (
			<p className="empty">
				{error instanceof Error ? error.message : "불러오지 못했습니다"}
			</p>
		);
	}

	if (data.people.length === 0) {
		return <p className="empty">그날은 아무도 없었습니다</p>;
	}

	// 하루가 시작하는 6시부터 놓는다
	const hourly = fromDayStart(data.hours ?? []);
	const peakHour = [...hourly].sort((x, y) => y.seconds - x.seconds)[0];

	return (
		<>
			{/* 기간 화면과 같은 틀이다 — 큰 숫자 하나, 딸린 값은 칸으로 */}
			<header className="statsum">
				<p className="statsum__label">이날 함께 공부한 시간</p>
				<p className="statsum__main">
					<span className="statsum__value">{statHours(data.totalSeconds)}</span>
				</p>
				<dl className="sessioninfo">
					<div className="sessioninfo__cell">
						<dt>참여</dt>
						<dd>{`${data.people.length}명`}</dd>
					</div>
					<div className="sessioninfo__cell">
						<dt>동시 최대</dt>
						<dd>{`${data.peak}명`}</dd>
					</div>
					{data.firstAt && (
						<div className="sessioninfo__cell">
							<dt>첫 입장</dt>
							<dd>{data.firstAt}</dd>
						</div>
					)}
					{data.lastAt && (
						<div className="sessioninfo__cell">
							<dt>마지막 퇴장</dt>
							<dd>{data.lastAt}</dd>
						</div>
					)}
				</dl>
			</header>

			{/* 그날의 모양. 옛 서버는 시간대를 주지 않는다 — 없으면 그리지 않는다 */}
			{peakHour && peakHour.seconds > 0 && (
				<div className="cols cols--mini" role="img" aria-label={`가장 붐빈 시간 ${peakHour.hour}시`}>
					{hourly.map((h) => (
						<div className="cols__item" key={h.hour}>
							<span
								className={h.hour === peakHour.hour ? "cols__bar cols__bar--peak" : "cols__bar"}
								style={{ height: `${Math.max((h.seconds / peakHour.seconds) * 100, h.seconds > 0 ? 3 : 0)}%` }}
							/>
							<span className="cols__label">{h.hour % 6 === 0 ? h.hour : ""}</span>
						</div>
					))}
				</div>
			)}

			<h3 className="stats__title stats__title--gap">
				이날 온 사람<span className="stats__hint">오래 있은 순</span>
			</h3>

			<ul className="grid">
				{data.people.map((person) => {
					const tier = studyTier(person.seconds);

					return (
						<li key={person.displayName}>
							{/* 접속 현황의 타일과 같은 구조다. 누를 것은 없다 */}
							<div className="card card--static">
								<StudyIcon
									tier={tier}
									face="🧑‍💻"
									label={`${formatDuration(person.seconds)} 공부`}
								/>
								<span className="card__name">{person.displayName}</span>
								<span className="card__time">
									{formatDuration(person.seconds)}
								</span>
							</div>
						</li>
					);
				})}
			</ul>
		</>
	);
}
