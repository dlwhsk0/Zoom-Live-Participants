import { describe, expect, it } from "vitest";

import {
	DEFAULT_SKY_LEVEL,
	nextSkyLevel,
	nextTheme,
	SKY_LEVELS,
	seasonAt,
	THEME_LABEL,
} from "../src/theme.ts";

describe("하늘에서 내리는 양", () => {
	it("네 단계이고, 가장 적어도 그치지 않으며 가장 많은 것이 1 이다", () => {
		expect(SKY_LEVELS).toHaveLength(4);
		expect(SKY_LEVELS[0]).toBe(0.2);
		expect(SKY_LEVELS.at(-1)).toBe(1);
		expect([...SKY_LEVELS]).toEqual([...SKY_LEVELS].sort((a, b) => a - b));
	});

	it("누를 때마다 한 단계 많아지고, 끝에서는 가장 적은 데로 돌아간다", () => {
		expect(nextSkyLevel(DEFAULT_SKY_LEVEL)).toBe(3);
		expect(nextSkyLevel(3)).toBe(0);
		expect(nextSkyLevel(0)).toBe(1);
	});
});

describe("theme", () => {
	it("system → light → dark → system 순으로 돈다", () => {
		expect(nextTheme("system")).toBe("light");
		expect(nextTheme("light")).toBe("dark");
		expect(nextTheme("dark")).toBe("system");
	});

	it("세 번 돌면 제자리로 온다", () => {
		expect(nextTheme(nextTheme(nextTheme("system")))).toBe("system");
	});

	it("모든 테마에 이름이 있다", () => {
		for (const theme of ["system", "light", "dark"] as const) {
			expect(THEME_LABEL[theme]).toBeTruthy();
		}
	});
});

describe("기간제 테마", () => {
	it("12월은 크리스마스, 1월은 새해다", () => {
		expect(seasonAt(new Date("2026-12-15T03:00:00Z"))).toBe("christmas");
		expect(seasonAt(new Date("2027-01-15T03:00:00Z"))).toBe("newyear");
	});

	it("그 밖의 달에는 없다", () => {
		expect(seasonAt(new Date("2026-11-29T03:00:00Z"))).toBeNull();
		expect(seasonAt(new Date("2027-02-01T03:00:00Z"))).toBeNull();
	});

	it("설 연휴 사흘에도 새해 테마를 켠다", () => {
		// 2027년 설은 2월 6일이다
		expect(seasonAt(new Date("2027-02-05T03:00:00Z"))).toBe("newyear");
		expect(seasonAt(new Date("2027-02-06T03:00:00Z"))).toBe("newyear");
		expect(seasonAt(new Date("2027-02-07T03:00:00Z"))).toBe("newyear");
	});

	it("연휴 앞뒤로는 켜지 않는다", () => {
		expect(seasonAt(new Date("2027-02-04T03:00:00Z"))).toBeNull();
		expect(seasonAt(new Date("2027-02-08T03:00:00Z"))).toBeNull();
	});

	it("달은 한국 시각으로 넘어간다", () => {
		// 한국 12월 1일 00:30 — UTC 로는 아직 11월 30일이다
		expect(seasonAt(new Date("2026-11-30T15:30:00Z"))).toBe("christmas");
		// 한국 1월 1일 00:30
		expect(seasonAt(new Date("2026-12-31T15:30:00Z"))).toBe("newyear");
		// 한국 2월 1일 00:30
		expect(seasonAt(new Date("2027-01-31T15:30:00Z"))).toBeNull();
	});
});
