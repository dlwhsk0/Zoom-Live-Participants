/**
 * 하루의 경계. 아침 6시(한국 시간).
 *
 * 이 모임은 밤에 모여 새벽에 흩어진다. 자정으로 하루를 자르면 한 번의 모임이
 * 이틀로 쪼개진다. 회의 세션으로 자르면 호스트가 회의를 다시 열 때마다 기록이
 * 0 으로 돌아간다 — 실제로 하루에 몇 번씩 그랬다.
 *
 * 그래서 **아침 6시부터 다음 날 아침 6시까지**를 하루로 센다. 새벽 2시는
 * 전날의 끝이다. 홈 목록, 통계, 스냅샷, 어드민이 전부 이 경계를 쓴다 —
 * 한 곳이라도 다르면 "오늘 몇 시간" 이 화면마다 달라진다.
 *
 * 시각(몇 시에 많은가)은 그대로 시계를 따른다. 옮기는 것은 날짜뿐이다.
 *
 * 한국은 서머타임이 없어 +9 로 고정해도 안전하다.
 */
export const DAY_START_HOUR = 6;

export const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * HOUR_MS;

/** 이만큼 밀면 "하루의 시작" 이 UTC 자정에 놓인다. */
const SHIFT_MS = KST_OFFSET_MS - DAY_START_HOUR * HOUR_MS;

/** 그 시각이 속한 하루가 시작된 순간(아침 6시)의 UTC 밀리초. */
export function dayStart(ms: number): number {
	const shifted = ms + SHIFT_MS;
	return shifted - (shifted % DAY_MS) - SHIFT_MS;
}

/** 그 시각이 속한 하루의 날짜. YYYY-MM-DD. 새벽 5시 59분까지는 전날이다. */
export function dayDate(ms: number): string {
	return new Date(ms + SHIFT_MS).toISOString().slice(0, 10);
}

/** 그 시각이 속한 하루의 요일. 0=일 … 6=토 */
export function dayWeekday(ms: number): number {
	return new Date(ms + SHIFT_MS).getUTCDay();
}

/** 그 날짜의 하루가 시작되는 순간(아침 6시)의 UTC 밀리초. */
export function dayStartOf(date: string): number {
	return Date.parse(`${date}T00:00:00Z`) - SHIFT_MS;
}
