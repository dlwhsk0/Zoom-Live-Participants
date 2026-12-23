/**
 * 사이트 진입에 공용 비밀번호를 건다 (HTTP Basic 인증).
 *
 * 브라우저가 자기 로그인 창을 띄우고 기억한다. 가입도 세션도 화면도 없다.
 * 팀이 비밀번호 하나를 같이 쓴다.
 *
 * **환경변수가 없으면 아무 일도 하지 않는다.** 배포했다고 잠기지 않는다 —
 * BASIC_AUTH_PASSWORD 를 넣는 순간부터 켜진다.
 *
 * 팀이 공유하는 것은 비밀번호 하나다. 아이디는 비밀이 아니라서 따로
 * 요구해봐야 외울 것만 늘고 막아주는 것은 없다.
 *
 * 프로토콜이 아이디:비번 쌍을 요구해서 브라우저 창의 아이디 칸을 없앨 수는
 * 없다. 그래서 **비워야만 통과**시킨다. 아무 값이나 받아주면 "무엇을 넣어도
 * 되는지" 가 화면에 드러나지 않아, 사람마다 다르게 넣고 다르게 기억한다.
 * 규칙이 하나면 공지도 한 줄이다 — "아이디는 비우세요".
 *
 * BASIC_AUTH_USER 를 지정하면 그때는 그 값과 같아야 한다.
 *
 * 이건 바깥문이다. 어드민 화면은 안쪽에서 계정으로 다시 막는다.
 */
export const config = {
	// robots.txt 는 열어 둔다. 크롤러가 "들어오지 마라"를 읽기는 해야 한다.
	matcher: "/((?!robots.txt).*)",
	// edge 런타임은 Vercel 이 더 이상 권하지 않는다(빌드 경고).
	// 여기서 쓰는 것은 헤더 읽기와 atob 뿐이라 어느 쪽이든 똑같이 돈다.
	runtime: "nodejs",
};

const REALM = "techeer-up";

/** 앞글자부터 비교하다 멈추면 그 시간 차이로 값을 맞춰 나갈 수 있다. */
function constantTimeEquals(a: string, b: string): boolean {
	if (a.length !== b.length) return false;

	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}

	return diff === 0;
}

function unauthorized(): Response {
	return new Response("인증이 필요합니다.\n", {
		status: 401,
		headers: {
			"www-authenticate": `Basic realm="${REALM}", charset="UTF-8"`,
			"content-type": "text/plain; charset=utf-8",
			// 잠긴 응답이 캐시되면 비번을 넣어도 계속 잠겨 보인다
			"cache-control": "no-store",
		},
	});
}

/**
 * `Authorization: Basic ...` 을 검사한다.
 *
 * 미들웨어 본체에서 떼어 둔 것은 이 판단만 따로 시험할 수 있게 하기 위해서다.
 */
export function credentialsAccepted(
	header: string | null,
	expected: { user?: string; password: string },
): boolean {
	if (!header?.startsWith("Basic ")) return false;

	let decoded: string;
	try {
		decoded = atob(header.slice("Basic ".length).trim());
	} catch {
		return false;
	}

	// 비밀번호에 콜론이 들어갈 수 있다. 첫 콜론에서만 자른다.
	const separator = decoded.indexOf(":");
	if (separator === -1) return false;

	const okPassword = constantTimeEquals(
		decoded.slice(separator + 1),
		expected.password,
	);

	// 지정한 아이디가 없으면 빈 값이어야 한다. 아무 값이나 받지 않는다.
	const okUser = constantTimeEquals(
		decoded.slice(0, separator),
		expected.user ?? "",
	);

	// 둘 다 계산하고 나서 판단한다. 한쪽만 맞아도 시간이 달라지면 안 된다.
	return okUser && okPassword;
}

/**
 * `/api/...` 요청을 보낼 백엔드 주소를 만든다. 넘기지 않을 요청이면 null.
 *
 * 브라우저는 화면과 같은 도메인의 /api 만 부르고, 실제 백엔드 주소는
 * 네트워크 탭에 나오지 않는다. 주소를 vercel.json 이 아니라 환경변수
 * (API_ORIGIN) 에 두는 것도 그래서다 — 저장소에 적으면 거기서 보인다.
 *
 * API_ORIGIN 이 없으면 아무것도 넘기지 않는다. 예전처럼 VITE_API_BASE 로
 * 백엔드를 직접 부르는 배포는 그대로 돈다.
 */
export function apiRewriteTarget(requestUrl: string, apiOrigin: string | undefined): string | null {
	const origin = apiOrigin?.trim().replace(/\/+$/, "");
	if (!origin) return null;

	const url = new URL(requestUrl);
	if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) return null;

	return `${origin}${url.pathname}${url.search}`;
}

/**
 * Vercel 에 "이 주소로 대신 받아와라" 를 알린다.
 * @vercel/functions 의 rewrite() 가 하는 일이 이 헤더 하나다.
 */
function rewriteTo(destination: string): Response {
	return new Response(null, { headers: { "x-middleware-rewrite": destination } });
}

export default function middleware(request: Request): Response | undefined {
	const password = process.env.BASIC_AUTH_PASSWORD;

	// 비밀번호가 있으면 먼저 바깥문을 검사한다. /api 도 같은 문 뒤에 있다.
	if (password) {
		const accepted = credentialsAccepted(request.headers.get("authorization"), {
			user: process.env.BASIC_AUTH_USER,
			password,
		});
		if (!accepted) return unauthorized();
	}

	const target = apiRewriteTarget(request.url, process.env.API_ORIGIN);
	return target ? rewriteTo(target) : undefined;
}
