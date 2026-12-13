import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Stats as StatsData } from "../src/api.ts";
import { dayToday, fromDayStart } from "../src/format.ts";
import Stats, { dayLabel, hours, Ranking, Summary } from "../src/Stats.tsx";

function render(data?: StatsData): string {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	// 스냅샷은 최근 90일을 받아 어느 날에 기록이 있는지 본다. 그 키로 심는다.
	// 화면과 같은 "오늘" 이어야 한다 — 하루는 아침 6시에 시작한다.
	const to = dayToday();
	const from = new Date(Date.parse(`${to}T00:00:00Z`) - 89 * 24 * 60 * 60 * 1000)
		.toISOString()
		.slice(0, 10);
	if (data) client.setQueryData(["stats", from, to], data);

	return renderToString(
		createElement(QueryClientProvider, { client }, createElement(Stats)),
	);
}

const EMPTY: StatsData = {
	from: "2026-09-01",
	to: "2026-09-14",
	days: [{ date: "2026-09-01", people: 0, seconds: 0, peak: 0, firstAt: null, lastAt: null }],
	hours: Array.from({ length: 24 }, (_, hour) => ({ hour, seconds: 0 })),
	weekdays: Array.from({ length: 7 }, (_, weekday) => ({ weekday, seconds: 0, days: 2 })),
	people: [],
	weeks: [],
	months: [],
	comparison: { current: { seconds: 0, people: 0 }, previous: { seconds: 0, people: 0 } },
	typicalStart: null,
	typicalEnd: null,
	totalSeconds: 0,
	totalPeople: 0,
};

function person(over: Partial<StatsData["people"][number]> = {}) {
	return {
		displayName: "김하나",
		seconds: 7200,
		days: 1,
		streak: 1,
		streakAlive: true,
		bestStreak: 1,
		daily: [{ date: "2026-09-09", seconds: 7200 }],
		...over,
	};
}

describe("시간 표기", () => {
	it("시간 단위로 줄인다", () => {
		expect(hours(3 * 3600)).toBe("3.0시간");
		expect(hours(20 * 3600)).toBe("20시간");
	});

	it("한 시간 안쪽은 분으로", () => {
		expect(hours(25 * 60)).toBe("25분");
	});

	it("1분이 안 되면 0분이라고 하지 않는다 — 고장으로 읽힌다", () => {
		expect(hours(20)).toBe("1분 미만");
		expect(hours(0)).toBe("0");
	});
});

describe("날짜 표기", () => {
	it("요일이 날짜와 맞는다 — 한국 자정을 UTC 로 읽으면 하루 밀린다", () => {
		// 2026-09-17 은 목요일
		expect(dayLabel("2026-09-17")).toBe("09-17 (목)");
		expect(dayLabel("2026-09-13")).toBe("09-13 (일)");
	});
});

describe("하루의 경계", () => {
	const kst = (iso: string) => Date.parse(`${iso}+09:00`);

	it("새벽 5시 59분까지는 어제다", () => {
		expect(dayToday(kst("2026-12-15T05:59:00"))).toBe("2026-12-14");
		expect(dayToday(kst("2026-12-15T06:00:00"))).toBe("2026-12-15");
		expect(dayToday(kst("2026-12-15T23:59:00"))).toBe("2026-12-15");
	});

	it("시간대는 6시부터 놓는다 — 밤 모임이 그래프 양 끝으로 갈라지지 않는다", () => {
		const order = fromDayStart(EMPTY.hours).map((h) => h.hour);

		expect(order[0]).toBe(6);
		expect(order.at(-1)).toBe(5);
		expect(order.indexOf(23) + 1).toBe(order.indexOf(0));
	});
});

describe("통계 화면", () => {
	function renderRanking(people: StatsData["people"]): string {
		return renderToString(
			createElement(Ranking, { people, onOpen: () => {} }),
		);
	}

	function renderSummary(data: StatsData): string {
		return renderToString(createElement(Summary, { data }));
	}

	it("스냅샷과 통계를 최상위에서 가른다", () => {
		const html = render({
			...EMPTY,
			days: [{ date: "2026-09-09", people: 3, seconds: 7200, peak: 2, firstAt: "21:00", lastAt: "23:00" }],
			hours: EMPTY.hours.map((h) => (h.hour === 22 ? { ...h, seconds: 7200 } : h)),
			people: [person()],
			typicalStart: "21:00",
			typicalEnd: "23:00",
			totalSeconds: 7200,
			totalPeople: 3,
		});

		expect(html).toContain(">하루<");
		expect(html).toContain(">기간<");
		expect(html).toContain(">월<");
		// 통계 쪽 내용은 그 탭을 골라야 나온다
		expect(html).not.toContain("랭킹");
		// 기간 지름길도 기간 탭에서만 나온다
		expect(html).not.toContain("range__chip");
	});

	it("요약은 통계 쪽 값이다", () => {
		const html = renderSummary({
			...EMPTY,
			hours: EMPTY.hours.map((h) => (h.hour === 22 ? { ...h, seconds: 7200 } : h)),
			typicalStart: "21:00",
			typicalEnd: "23:00",
			totalSeconds: 7200,
			totalPeople: 3,
		});

		expect(html).toContain("<dt>붐비는 시간</dt><dd>22시</dd>");
		expect(html).toContain("21:00 ~ 23:00");
		// 큰 숫자는 한 번만 나온다. 전에는 카드에 같은 값을 또 적었다
		expect(html.split("2.0시간").length - 1).toBe(1);
	});

	it("처음에는 스냅샷을 보여준다 — 처음에 물어본 것이 그쪽이다", () => {
		const html = render({
			...EMPTY,
			days: [{ date: "2026-09-09", people: 3, seconds: 7200, peak: 2, firstAt: "21:00", lastAt: "23:00" }],
			people: [person()],
		});

		// 화살표로 앞뒤를 오가고, 달력으로 아무 날이나 짚는다
		expect(html).toContain('type="date"');
		expect(html).toContain("daynav__arrow");
		expect(html).toContain("2026-09-09");
		// 랭킹 탭을 고르기 전에는 사람 목록이 나오지 않는다
		expect(html).not.toContain("rank__row");
	});

	it("더 갈 곳이 없으면 화살표가 눌리지 않는다", () => {
		const html = render({
			...EMPTY,
			days: [
				{ date: "2026-09-08", people: 0, seconds: 0, peak: 0, firstAt: null, lastAt: null },
				{ date: "2026-09-09", people: 3, seconds: 7200, peak: 2, firstAt: "21:00", lastAt: "23:00" },
			],
		});

		// 기록이 있는 날이 하나뿐이라 양쪽 다 막힌다
		expect(html.split("disabled").length - 1).toBe(2);
	});

	it("설명 문장을 늘어놓지 않는다", () => {
		const html = render({ ...EMPTY, people: [person()] });

		expect(html).not.toContain("막대는");
		expect(html).not.toContain("하루 평균 낸");
		expect(html).not.toContain("한 번만 센다");
	});

	it("이어지는 중일 때만 연속을 자랑한다", () => {
		expect(renderRanking([person({ streak: 5, streakAlive: true })])).toContain(
			"5일 연속",
		);
		// 끊긴 기록을 "연속" 이라고 부르면 거짓말이 된다
		expect(
			renderRanking([person({ streak: 5, streakAlive: false })]),
		).not.toContain("5일 연속");
	});

	it("1~3위에 메달을 준다", () => {
		const html = renderRanking([
			person({ displayName: "일등", seconds: 300 }),
			person({ displayName: "이등", seconds: 200 }),
			person({ displayName: "삼등", seconds: 100 }),
			person({ displayName: "사등", seconds: 50 }),
		]);

		expect(html).toContain("🥇");
		expect(html).toContain("🥉");
		// 4위부터는 숫자
		expect(html).toContain(">4<");
	});

	it("직전 같은 기간과 견준다", () => {
		const html = renderSummary({
			...EMPTY,
			comparison: {
				current: { seconds: 11 * 3600, people: 3 },
				previous: { seconds: 10 * 3600, people: 3 },
			},
		});

		expect(html).toContain("statsum__diff--up");
		expect(html).toContain("10%");
		expect(html).toContain("10시간");
	});

	it("견줄 앞 기간이 없으면 그렇다고 말한다", () => {
		const html = renderSummary({
			...EMPTY,
			comparison: {
				current: { seconds: 3600, people: 1 },
				previous: { seconds: 0, people: 0 },
			},
		});

		expect(html).toContain("견줄 앞 기간 없음");
		expect(html).not.toContain("statsum__prev");
	});

	it("기록이 없어도 화면이 선다", () => {
		const html = render(EMPTY);

		expect(html).toContain(">하루<");
		expect(renderSummary(EMPTY)).not.toContain("붐비는 시간");
		expect(renderRanking([])).toContain("기록이 없습니다");
	});

	it("불러오는 동안 숫자를 만들어내지 않는다", () => {
		const html = render();

		expect(html).toContain("불러오는 중");
		expect(html).not.toContain("누적");
	});
});

describe("긴 목록", () => {
	function many(n: number) {
		return Array.from({ length: n }, (_, i) =>
			person({ displayName: `사람${i}`, seconds: (n - i) * 60 }),
		);
	}

	it("랭킹을 5명까지만 펼친다 — 다 그리면 아래 구역이 화면 밖으로 밀린다", () => {
		const html = renderToString(
			createElement(Ranking, { people: many(76), onOpen: () => {} }),
		);

		expect(html).toContain("사람0");
		expect(html).toContain("사람4");
		expect(html).not.toContain("사람5<");
		expect(html).toContain("76명 모두 보기");
	});

	it("내가 접힌 쪽에 있으면 내 줄만 따로 꺼내 보여준다", () => {
		const html = renderToString(
			createElement(Ranking, { people: many(76), onOpen: () => {}, me: "사람40" }),
		);

		expect(html).toContain("rank__row--me");
		expect(html).toContain("사람40");
		// 41등이다. 바로 위와의 차이를 적는다
		expect(html).toContain(">41<");
		expect(html).toContain("40등까지");
		// 그 사이 사람들은 여전히 접혀 있다
		expect(html).not.toContain("사람20");
	});

	it("누가 나인지 모르면 내 줄을 만들지 않는다", () => {
		const html = renderToString(
			createElement(Ranking, { people: many(8), onOpen: () => {} }),
		);

		expect(html).not.toContain("rank__row--me");
	});

	it("1등에 견준 막대를 깐다", () => {
		const html = renderToString(
			createElement(Ranking, { people: many(2), onOpen: () => {} }),
		);

		expect(html).toContain("width:100%");
		expect(html).toContain("width:50%");
	});

	it("다섯 명 이하면 모두 보기를 두지 않는다", () => {
		const html = renderToString(
			createElement(Ranking, { people: many(4), onOpen: () => {} }),
		);

		expect(html).not.toContain("모두 보기");
	});

	it("하루가 기간보다 먼저 온다 — 처음에 물어본 것이 그쪽이다", () => {
		const html = render({ ...EMPTY, people: many(3) });

		expect(html.indexOf(">하루<")).toBeLessThan(html.indexOf(">기간<"));
	});

	it("스냅샷에서는 통계 그림을 그리지 않는다 — 그날의 화면이다", () => {
		const html = render({
			...EMPTY,
			days: [{ date: "2026-09-09", people: 3, seconds: 7200, peak: 2, firstAt: "21:00", lastAt: "23:00" }],
			weeks: [{ key: "2026-09-07", seconds: 7200, people: 3, activeDays: 1 }],
		});

		expect(html).not.toContain("cols__bar");
		expect(html).not.toContain("facts__row");
	});
});
