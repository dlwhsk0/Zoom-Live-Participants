import { useState } from "react";

/**
 * 세로 막대.
 *
 * 시간이 흐르는 값은 가로로 눕히면 추세가 안 보인다. 왼쪽에서 오른쪽으로
 * 시간이 가고 높이가 양이면, 하루의 모양이나 주의 흐름이 한눈에 읽힌다.
 *
 * 이름이 길고 순위가 중요한 것(랭킹)은 여전히 가로 목록이 맞다.
 *
 * 막대를 누르면 그 칸의 값이 아래 한 줄에 뜬다. 처음에는 가장 높은 칸이
 * 골라져 있다. 전에는 같은 값을 그래프 밑에 표로 한 번 더 적었다.
 */
export default function Columns({
	items,
	format,
	labelEvery = 1,
	peakLabel,
}: {
	items: { key: string; label: string; value: number; note?: string }[];
	/** 값을 사람이 읽는 말로. */
	format: (value: number) => string;
	/** 라벨을 몇 칸마다 적을지. 24칸이면 다 적을 수 없다. */
	labelEvery?: number;
	/** 봉우리를 뭐라고 부를지. 예: "가장 붐비는 시간" */
	peakLabel?: string;
}) {
	const [picked, setPicked] = useState<string | null>(null);

	const max = Math.max(...items.map((i) => i.value), 1);
	const peak = items.find((i) => i.value === max && i.value > 0);
	// 고른 칸이 목록에서 사라졌으면(기간을 바꿨으면) 봉우리로 돌아간다
	const chosen = items.find((i) => i.key === picked) ?? peak;
	const chosenIndex = chosen ? items.indexOf(chosen) : -1;

	return (
		<>
			<div className="cols">
				{items.map((item, index) => {
					const on = item.key === chosen?.key;

					return (
						<button
							type="button"
							className="cols__item"
							key={item.key}
							aria-pressed={on}
							aria-label={`${item.label} ${format(item.value)}`}
							onClick={() => setPicked(item.key)}
						>
							<span
								className={on ? "cols__bar cols__bar--peak" : "cols__bar"}
								style={{
									height: `${Math.max((item.value / max) * 100, item.value > 0 ? 2 : 0)}%`,
								}}
							/>
							<span className={on ? "cols__label cols__label--on" : "cols__label"}>
								{/* 고른 칸은 늘 이름을 적는다. 그 바로 옆 칸의 이름은 지운다 —
								    칸이 좁아 둘이 붙으면 "15 16" 처럼 한 덩어리로 읽힌다. */}
								{on || (index % labelEvery === 0 && Math.abs(index - chosenIndex) !== 1)
									? item.label
									: ""}
							</span>
						</button>
					);
				})}
			</div>

			{/* 값은 그림 아래 한 줄로. 막대 위에 얹으면 끝 칸에서 잘린다 */}
			{chosen && (peakLabel || picked) && (
				<p className="cols__peak" aria-live="polite">
					{[
						chosen.key === peak?.key && peakLabel ? `${peakLabel} ` : "",
						`${chosen.label} · ${format(chosen.value)}`,
						chosen.note ? ` · ${chosen.note}` : "",
					].join("")}
				</p>
			)}
		</>
	);
}
