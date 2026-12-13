/** 접속 경과 시간을 사람이 읽는 형태로. */
export function formatElapsed(from: string | null, now: number): string {
	if (!from) return "";

	const started = Date.parse(from);
	if (Number.isNaN(started)) return "";

	const seconds = Math.max(0, Math.floor((now - started) / 1000));
	if (seconds < 60) return "방금";

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}분`;

	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return rest === 0 ? `${hours}시간` : `${hours}시간 ${rest}분`;
}

/** 마지막 갱신 시각을 "N초 전" 으로. */
export function formatAgo(at: number | null, now: number): string {
	if (at === null) return "—";

	const seconds = Math.max(0, Math.floor((now - at) / 1000));
	if (seconds < 5) return "방금 기준";
	if (seconds < 60) return `${seconds}초 전 기준`;

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}분 전 기준`;

	return `${Math.floor(minutes / 60)}시간 전 기준`;
}

/** 퇴장 시각을 "N분 전 퇴장" 으로. */
export function formatLeftAgo(at: string | null, now: number): string {
	if (!at) return "퇴장";

	const left = Date.parse(at);
	if (Number.isNaN(left)) return "퇴장";

	const seconds = Math.max(0, Math.floor((now - left) / 1000));
	if (seconds < 60) return "방금 퇴장";

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}분 전 퇴장`;

	const hours = Math.floor(minutes / 60);
	return `${hours}시간 전 퇴장`;
}

/**
 * 회의 시작 시각을 "8월 30일 (일) 오후 4:23" 으로.
 *
 * 보는 사람의 시간대로 표시한다. 서버는 UTC 로 내려준다.
 */
export function formatSessionStart(at: string | null): string {
	if (!at) return "";

	const started = new Date(at);
	if (Number.isNaN(started.getTime())) return "";

	return started.toLocaleString("ko-KR", {
		month: "long",
		day: "numeric",
		weekday: "short",
		hour: "numeric",
		minute: "2-digit",
	});
}

/** 통계는 시간 단위로 읽는다. 초까지 보여줄 이유가 없다. */
export function formatHours(seconds: number): string {
	if (seconds === 0) return "0";
	// 30초 남짓 있다 나간 사람이 "0분" 으로 뜨면 고장으로 읽힌다
	if (seconds < 60) return "1분 미만";
	if (seconds < 3600) return `${Math.round(seconds / 60)}분`;

	const h = seconds / 3600;
	return h >= 10 ? `${Math.round(h)}시간` : `${h.toFixed(1)}시간`;
}

/**
 * 하루의 경계. 아침 6시(한국 시간).
 *
 * 서버(apps/api/src/domain/day.ts)와 같은 값이어야 한다. 이 모임은 밤에 모여
 * 새벽에 흩어지므로 새벽 2시는 전날의 끝으로 센다.
 */
export const DAY_START_HOUR = 6;

/** 지금이 속한 하루의 날짜. YYYY-MM-DD. 새벽 5시 59분까지는 전날이다. */
export function dayToday(now: number = Date.now()): string {
	return new Date(now + (9 - DAY_START_HOUR) * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * 시간대 24칸을 하루가 시작하는 6시부터 놓는다.
 *
 * 0시부터 놓으면 밤 9시에 모여 새벽 2시에 흩어지는 한 번의 모임이 그래프
 * 양 끝으로 갈라진다.
 */
export function fromDayStart<T extends { hour: number }>(hours: readonly T[]): T[] {
	return [...hours].sort(
		(a, b) => ((a.hour - DAY_START_HOUR + 24) % 24) - ((b.hour - DAY_START_HOUR + 24) % 24),
	);
}

/**
 * 오늘 첫 입장 시각을 칸에 들어갈 만큼 짧게.
 *
 * 달력으로 오늘이면 "오후 4:23", 자정을 넘겨 보고 있으면 "8월 30일 오후 4:23".
 * 대부분은 오늘이라 날짜를 매번 적으면 정작 볼 시각이 묻힌다.
 */
export function formatSessionStartShort(at: string | null, now: number): string {
	if (!at) return "";

	const started = new Date(at);
	if (Number.isNaN(started.getTime())) return "";

	const time = started.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
	if (started.toDateString() === new Date(now).toDateString()) return time;

	const day = started.toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
	return `${day} ${time}`;
}

/**
 * 지금을 "12월 1일 화요일 오후 2:05" 로.
 *
 * 초는 적지 않는다. 화면 맨 위에서 1초마다 바뀌는 숫자는 눈을 끈다.
 */
export function formatToday(now: number): string {
	const date = new Date(now);
	const day = date.toLocaleDateString("ko-KR", {
		month: "long",
		day: "numeric",
		weekday: "long",
	});
	const time = date.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
	return `${day} ${time}`;
}

/**
 * 누적 시간을 "4시간 06분" / "23분" 으로.
 *
 * 1분이 안 되면 "0분" 대신 "방금 전". 방금 들어온 사람에게
 * 0 을 보여주면 기록이 안 잡힌 것처럼 읽힌다.
 */
export function formatDuration(seconds: number): string {
	const total = Math.max(0, Math.floor(seconds / 60));
	if (total === 0) return "방금 전";

	const hours = Math.floor(total / 60);
	const minutes = total % 60;

	if (hours === 0) return `${minutes}분`;
	if (minutes === 0) return `${hours}시간`;
	return `${hours}시간 ${minutes}분`;
}

/**
 * 접속 중인 사람의 불꽃 단계 (0~4).
 *
 *   0  ~30분     아무것도 없다
 *   1  30분~1시간 아이콘만 또렷해진다. 아직 불은 아니다
 *   2  1~3시간    불이 붙는다
 *   3  3~5시간    카드 배경까지 달아오른다
 *   4  5시간~     불꽃이 파래진다. 더 뜨거운 불이다
 *
 * 경계는 실제 세션의 분포를 보고 잡았다. 위로 갈수록 드물어야 목표가 된다.
 * 관측된 최고 기록이 4시간 17분이라 4단계는 아직 아무도 닿지 못했다.
 */
export function studyTier(seconds: number): 0 | 1 | 2 | 3 | 4 {
	if (seconds >= 5 * 3600) return 4;
	if (seconds >= 3 * 3600) return 3;
	if (seconds >= 3600) return 2;
	if (seconds >= 30 * 60) return 1;
	return 0;
}

/**
 * 나간 사람의 휴식 단계 (0~3).
 *
 *   0  ~1시간    커피. 잠깐 자리를 비운 것으로 본다
 *   1  1~3시간   졸기 시작
 *   2  3~5시간   자는 얼굴
 *   3  5시간~    zzz. 오늘은 안 돌아온다
 *
 * 접속 쪽 단계와 같은 경계(1·3·5시간)를 쓴다. 두 축이 같은 눈금이면
 * 화면을 볼 때 머릿속에서 한 번만 환산하면 된다.
 */
export function restTier(at: string | null, now: number): 0 | 1 | 2 | 3 {
	if (!at) return 3;

	const left = Date.parse(at);
	if (Number.isNaN(left)) return 3;

	const minutes = Math.max(0, (now - left) / 60000);
	if (minutes >= 300) return 3;
	if (minutes >= 180) return 2;
	if (minutes >= 60) return 1;
	return 0;
}
