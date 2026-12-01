export type Theme = "system" | "light" | "dark";

const STORAGE_KEY = "zlp-theme";

export function readTheme(): Theme {
	try {
		const saved = window.localStorage.getItem(STORAGE_KEY);
		if (saved === "light" || saved === "dark" || saved === "system") {
			return saved;
		}
	} catch {
		// 사생활 보호 모드 등에서 접근이 막힐 수 있다. 기본값으로 둔다.
	}
	return "system";
}

export function applyTheme(theme: Theme): void {
	const root = document.documentElement;

	if (theme === "system") {
		root.removeAttribute("data-theme");
	} else {
		root.setAttribute("data-theme", theme);
	}

	try {
		window.localStorage.setItem(STORAGE_KEY, theme);
	} catch {
		// 저장에 실패해도 현재 화면에는 적용된다
	}
}

/** system → light → dark → system 순으로 돈다. */
export function nextTheme(theme: Theme): Theme {
	if (theme === "system") return "light";
	if (theme === "light") return "dark";
	return "system";
}

export const THEME_LABEL: Record<Theme, string> = {
	system: "시스템",
	light: "라이트",
	dark: "다크",
};

/**
 * 기간제 테마.
 *
 * 라이트/다크와는 다른 축이다 — 밝기는 사용자가 고르고, 철은 달력이 고른다.
 * 그래서 `data-theme` 을 건드리지 않고 `data-season` 을 따로 단다. 색은 그 둘의
 * 조합으로 styles.css 가 정한다.
 */
export type Season = "christmas" | "newyear";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 설날(음력 1월 1일)의 양력 날짜.
 *
 * 음력은 계산식이 간단하지 않아 표로 둔다. 해마다 한 줄이면 되고, 표에 없는
 * 해에는 설 테마가 안 켜질 뿐이다 — 틀린 날에 켜지는 것보다 낫다.
 * 1월에 드는 해(2028)는 어차피 1월 테마에 들어간다.
 */
const SEOLLAL = ["2027-02-06", "2028-01-26", "2029-02-13", "2030-02-03"];

/** 설 연휴인가. 전날·당일·다음날 사흘이다. */
function isSeollal(kst: Date): boolean {
	const day = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
	return SEOLLAL.some((value) => Math.abs(day - Date.parse(value)) <= 24 * 60 * 60 * 1000);
}

/**
 * 그 시각의 철. 12월은 크리스마스, 1월과 설 연휴는 새해, 나머지는 없다.
 *
 * 날짜는 한국 시각으로 센다. 쓰는 사람이 전부 한국에 있고, 브라우저 시간대를
 * 따르면 12월 31일 밤에 사람마다 다른 화면을 본다.
 */
export function seasonAt(date: Date): Season | null {
	const kst = new Date(date.getTime() + KST_OFFSET_MS);
	const month = kst.getUTCMonth() + 1;
	if (month === 12) return "christmas";
	if (month === 1 || isSeollal(kst)) return "newyear";
	return null;
}

export function applySeason(season: Season | null): void {
	const root = document.documentElement;

	if (season) {
		root.setAttribute("data-season", season);
	} else {
		root.removeAttribute("data-season");
	}
}
