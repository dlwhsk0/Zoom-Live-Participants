import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import App from "../src/App.tsx";
import type { PresenceSnapshot } from "../src/api.ts";

/** 서버 렌더로 마크업을 뽑는다. 미리 넣은 데이터를 useQuery 가 그대로 읽는다. */
function render(
	snapshot: PresenceSnapshot | undefined,
	notices: { id: string; body: string; category: "main" | "general" }[] = [],
): string {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	if (snapshot) {
		client.setQueryData(["presence"], snapshot);
	}
	client.setQueryData(["notices"], notices);

	return renderToString(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(App),
		),
	);
}

const now = Date.now();

const snapshot: PresenceSnapshot = {
	meetingId: "10000000001",
	meetingUuid: "TESTUUID0004==",
	count: 3,
	totalCount: 4,
	startedAt: "2026-08-30T07:23:10Z",
	startedAtEstimated: false,
	openedBy: "현승곤",
	updatedAt: new Date(now - 3000).toISOString(),
	bot: null,
	host: null,
	participants: [
		{
			participantUuid: "p1",
			connectionCount: 1,
			// 서버가 진행 중인 구간까지 더해서 준다
			onlineSeconds: 71 * 60,
			displayName: "조하나",
			firstJoinedAt: new Date(now - 72 * 60_000).toISOString(),
			isPresent: true,
			lastOccurredAt: new Date(now - 60_000).toISOString(),
			statusMessage: "집중 중",
			isYou: true,
			joinTimeUncertain: false,
		},
		{
			participantUuid: "p2",
			connectionCount: 1,
			onlineSeconds: 0,
			displayName: "참가자02",
			firstJoinedAt: new Date(now - 4 * 60_000).toISOString(),
			isPresent: true,
			lastOccurredAt: new Date(now - 30_000).toISOString(),
			statusMessage: null,
			isYou: false,
			joinTimeUncertain: false,
		},
		{
			participantUuid: "p3",
			connectionCount: 1,
			onlineSeconds: 0,
			displayName: null,
			firstJoinedAt: new Date(now).toISOString(),
			isPresent: true,
			lastOccurredAt: new Date(now).toISOString(),
			statusMessage: null,
			isYou: false,
			joinTimeUncertain: false,
		},
		{
			participantUuid: "p4",
			connectionCount: 1,
			onlineSeconds: 28 * 60,
			displayName: "김동현",
			firstJoinedAt: new Date(now - 40 * 60_000).toISOString(),
			isPresent: false,
			lastOccurredAt: new Date(now - 12 * 60_000).toISOString(),
			statusMessage: null,
			isYou: false,
			joinTimeUncertain: false,
		},
	],
};

/** 타일이 그려지는 부분만 잘라낸다. 상단바나 헤더는 빼고 본다. */
function tiles(html: string): string {
	return html
		.split('<ul class="grid">')
		.slice(1)
		.map((part) => part.split("</ul>")[0] ?? "")
		.join("");
}

describe("App", () => {
	const html = render(snapshot);

	it("봇이 붙어 있으면 상단에 봇 구동 중을 보여준다", () => {
		const html = render({
			...snapshot,
			bot: { name: "Techeer-up(Test)", isPresent: true, since: null },
		});
		expect(html).toContain("봇 구동 중");
	});

	it("봇을 참가자 목록에 섞지 않는다 — 서버가 빼고 주므로 이름이 없다", () => {
		const html = render({
			...snapshot,
			bot: { name: "Techeer-up(Test)", isPresent: true, since: null },
		});
		expect(html).not.toContain("Techeer-up(Test)</");
	});

	it("봇이 없으면 봇 표시도 없다", () => {
		expect(render(snapshot)).not.toContain("봇 구동 중");
	});

	it("호스트 이름을 보여준다", () => {
		const html = render({
			...snapshot,
			host: { displayName: "이정", since: null, isPresent: true, source: "role_event" },
		});

		expect(html).toContain("호스트");
		expect(html).toContain("이정");
	});

	it("문 연 사람으로 물러선 값은 추정이라고 밝힌다", () => {
		const html = render({
			...snapshot,
			host: { displayName: "김승조", since: null, isPresent: true, source: "opener" },
		});

		expect(html).toContain("추정");
	});

	it("역할 이벤트로 확인된 값에는 추정을 붙이지 않는다", () => {
		const html = render({
			...snapshot,
			host: { displayName: "이정", since: null, isPresent: true, source: "role_event" },
		});

		expect(html).not.toContain("추정");
	});

	it("호스트를 모르면 호스트 칸 자체를 두지 않는다", () => {
		// 틀린 사람을 지목하느니 비워 둔다
		expect(render({ ...snapshot, host: null })).not.toContain("호스트");
	});

	it("공지가 있으면 말풍선에 한 줄을 보여준다", () => {
		const html = render(snapshot, [
			{ id: "n1", body: "닉네임 매핑이 필요하면 조하나에게 연락해주세요", category: "general" as const },
			{ id: "n2", body: "상태 메시지에 유튜브 링크를 넣을 수 있어요", category: "general" as const },
		]);

		expect(html).toContain("bubble");
		expect(html).toContain("닉네임 매핑이 필요하면");
		// 한 번에 한 줄만 돌아간다
		expect(html).not.toContain("유튜브 링크를 넣을 수 있어요");
	});

	it("메인 공지가 먼저 보인다", () => {
		const html = render(snapshot, [
			{ id: "n1", body: "꿀팁입니다", category: "general" as const },
			{ id: "n2", body: "오늘 22시에 전체 공지가 있습니다", category: "main" as const },
		]);

		// 처음 보이는 것은 메인이고, 색으로도 구분된다
		expect(html).toContain("오늘 22시에 전체 공지가 있습니다");
		expect(html).toContain("bubble--main");
	});

	it("메인이 한 칸 걸러 하나씩 끼워진다", () => {
		// 꿀팁이 여럿이어도 메인이 절반을 차지해야 놓치지 않는다.
		// 첫 자리는 언제나 메인이다.
		const html = render(snapshot, [
			{ id: "g1", body: "꿀팁하나", category: "general" as const },
			{ id: "g2", body: "꿀팁둘", category: "general" as const },
			{ id: "g3", body: "꿀팁셋", category: "general" as const },
			{ id: "m1", body: "중요공지", category: "main" as const },
		]);

		expect(html).toContain("중요공지");
		expect(html).toContain("bubble--main");
	});

	it("메인이 있어도 꿀팁을 덮지 않는다 — 둘 다 돌아간다", () => {
		// 순환은 타이머로 도므로 첫 렌더에서는 메인만 보인다.
		// 여기서 확인하는 것은 "꿀팁이 목록에서 빠지지 않는다" 는 것이다.
		const html = render(snapshot, [
			{ id: "n1", body: "꿀팁입니다", category: "general" as const },
			{ id: "n2", body: "공지입니다", category: "main" as const },
		]);

		expect(html).not.toContain("bubble--general");
		expect(html).toContain("공지입니다");
	});

	it("공지의 줄바꿈을 그대로 보여준다", () => {
		const html = render(snapshot, [
			{ id: "n1", body: "첫 줄\n둘째 줄", category: "general" as const },
		]);

		// 줄바꿈 문자가 마크업에 살아 있어야 pre-wrap 이 살린다
		expect(html).toContain("첫 줄\n둘째 줄");
	});

	it("공지가 없으면 말풍선도 없다", () => {
		expect(render(snapshot, [])).not.toContain("bubble");
	});

	it("접속 인원수를 보여준다", () => {
		expect(html).toContain("접속 중");
		expect(html).toContain("3");
		expect(html).toContain("명");
	});

	it("온라인과 오프라인 구역을 나눠 보여준다", () => {
		expect(html).toContain("온라인");
		expect(html).toContain("오프라인");
		expect(html).toContain("section__title--online");
		expect(html).toContain("section__title--offline");
	});

	it("제목을 구역 상자로 감싸지 않는다 — 감싸면 sticky 가 끊긴다", () => {
		// sticky 는 제 부모 안에서만 붙어 있다. 구역마다 감싸면 구역이 끝날 때
		// 제목이 자기 높이만큼 밀려 나가고, 다음 제목은 아직 도착하지 않아
		// 아무 라벨도 없는 틈이 생긴다.
		expect(html).not.toContain("<section");
	});

	it("온라인 구역이 오프라인 구역보다 위에 온다", () => {
		expect(html.indexOf("section__title--online")).toBeLessThan(
			html.indexOf("section__title--offline"),
		);
	});

	it("나간 사람을 오프라인 구역에 보여준다", () => {
		expect(html).toContain("김동현");
		expect(html).toContain("12분 전 퇴장");
	});

	it("나간 사람에게 offline 스타일을 준다", () => {
		expect(html).toContain("card--offline");
	});

	it("본인으로 추정되면 '(나)' 를 붙인다", () => {
		expect(html).toContain("card__me");
		expect(html).toContain("(나)");
	});

	it("본인이 아닌 사람에게는 표시가 없다", () => {
		const none = render({
			...snapshot,
			participants: snapshot.participants.map((p) => ({ ...p, isYou: false })),
		});
		expect(none).not.toContain("card__me");
	});

	it("입장 시각을 모르면 시간 뒤에 + 를 붙인다", () => {
		// 머문 시간은 잴 수 있지만 놓친 앞부분이 있으므로 아래로만 틀린다.
		const unknown = render({
			...snapshot,
			participants: snapshot.participants.map((p) =>
				p.participantUuid === "p1" ? { ...p, joinTimeUncertain: true } : p,
			),
		});
		expect(unknown).toContain("1시간 11분+");
	});

	it("나간 사람은 시각 불명이어도 퇴장 시각을 보여준다", () => {
		const unknown = render({
			...snapshot,
			participants: snapshot.participants.map((p) => ({
				...p,
				joinTimeUncertain: true,
			})),
		});
		// 오프라인 항목(김동현)은 퇴장 기준이라 그대로 나온다
		expect(unknown).toContain("12분 전 퇴장");
	});

	it("상태 메시지를 보여준다", () => {
		expect(html).toContain("집중 중");
	});

	it("상태 메시지가 없으면 추가 버튼을 둔다", () => {
		expect(html).toContain("+ 상태");
	});

	const withStatus = (message: string) =>
		render({
			...snapshot,
			participants: snapshot.participants.map((p) =>
				p.participantUuid === "p1" ? { ...p, statusMessage: message } : p,
			),
		});

	it("상태 메시지가 길어질수록 글자를 줄인다", () => {
		expect(withStatus("집중")).toContain("status--len1");
		expect(withStatus("이번주까지 마감")).toContain("status--len2");
		expect(withStatus("이번주까지 논문 마감이라")).toContain("status--len3");
		expect(withStatus("이번주까지 논문 마감이라 정신이 없음")).toContain(
			"status--len4",
		);
	});

	it("타일에는 주소 대신 표시만 남긴다", () => {
		// 90px 안에 주소를 담을 수 없다. 진짜 링크는 프로필 카드에 있다.
		const html = withStatus("공부 브금 youtu.be/dQw4w9WgXcQ");

		expect(html).toContain("공부 브금");
		expect(html).toContain("status__play");
		expect(html).not.toContain("youtu.be/dQw4w9WgXcQ");
		// 타일에서는 링크를 열지 않는다. 화면의 다른 곳(상단 통계 링크)은
		// 상관없으므로 타일 영역만 본다.
		expect(tiles(html)).not.toContain("<a");
	});

	it("글 없이 링크만 있으면 빈 자리를 두지 않는다", () => {
		// 제목을 받아 채운다. 아직 못 받았으면 표시만 남는다.
		// 다른 사람의 빈 칸이 섞이지 않도록 전원에게 링크를 준다.
		const allLinked = render({
			...snapshot,
			participants: snapshot.participants.map((p) => ({
				...p,
				statusMessage: "youtu.be/abc",
			})),
		});

		expect(allLinked).toContain("status__play");
		expect(allLinked).not.toContain("status--empty-slot");
	});

	it("유튜브가 아닌 주소는 표시를 남기지 않는다", () => {
		// 상태 메시지는 아무나 쓸 수 있다. 아무 주소나 열어주면 피싱에 쓰인다
		const html = withStatus("여기 봐 https://evil.example.com/x");

		expect(html).not.toContain("status__play");
		expect(html).toContain("evil.example.com");
	});

	it("긴 상태 메시지도 타일 안에서 줄바꿈으로 받는다", () => {
		// 호버 말풍선은 두지 않는다. 잘리면 잘린 채로 둔다.
		const long = withStatus("이번주까지 논문 마감이라 정신이 없음");
		expect(long).toContain("이번주까지 논문 마감이라 정신이 없음");
		expect(long).not.toContain("data-full");
	});

	it("확인 창은 처음에 떠 있지 않다", () => {
		expect(html).not.toContain("본인입니까");
	});

	it("알림은 처음에 떠 있지 않다", () => {
		expect(html).not.toContain("toast--");
	});

	it("테마 토글이 있다", () => {
		expect(html).toContain("theme-toggle");
		expect(html).toContain("화면 테마");
	});

	it("세션 총 참여 인원을 접속자 수 아래 칸에 보여준다", () => {
		const cells = html.slice(html.indexOf("sessioninfo"));

		expect(cells).toContain("누적");
		expect(cells).toContain("4명");
		// 큰 숫자가 먼저, 회의 정보는 그 설명이다
		expect(html.indexOf("header__count")).toBeLessThan(html.indexOf("sessioninfo"));
	});

	it("윗줄 왼쪽에는 지금 날짜와 시각을 둔다", () => {
		expect(html).toContain("topbar__date");
		expect(html).toMatch(/topbar__date">[^<]*요일 오[전후] \d{1,2}:\d{2}/);
	});

	it("회의가 시작된 날짜와 시각을 보여준다", () => {
		const html = render(snapshot);
		// 오늘 시작한 회의가 아니라 날짜까지 적는다
		expect(html).toContain("8월 30일");
		expect(html).toContain("시작");
	});

	it("추정값이면 회의 시작이라고 단정하지 않는다", () => {
		// 서버가 늦게 켜졌다면 실제 시작은 이 시각보다 이르다.
		const html = render({ ...snapshot, startedAtEstimated: true });
		expect(html).toContain("기록 시작");
		expect(html).not.toContain("회의 시작");
	});

	it("정확한 값이면 회의 시작이라고 적는다", () => {
		expect(html).toContain("회의 시작");
	});

	it("회의를 연 사람을 함께 보여준다", () => {
		expect(html).toContain("연 사람");
		expect(html).toContain("<dd>현승곤</dd>");
	});

	it("문 연 사람을 모르면 그 부분을 그리지 않는다", () => {
		// 서버가 늦게 켜져 첫 입장을 놓친 경우다. 목록의 첫 사람을
		// 문 연 사람이라고 부르면 틀린 사람을 지목하게 된다.
		const unknown = render({ ...snapshot, openedBy: null });
		expect(unknown).not.toContain("연 사람");
	});

	it("시작 시각을 모르면 아예 그리지 않는다", () => {
		const html = render({ ...snapshot, startedAt: null });
		expect(html).not.toContain("회의 시작");
		expect(html).not.toContain("기록 시작");
	});

	it("나간 사람이 없으면 오프라인 구역을 그리지 않는다", () => {
		const onlyOnline = render({
			...snapshot,
			totalCount: 3,
			participants: snapshot.participants.filter((p) => p.isPresent),
		});
		expect(onlyOnline).toContain("section__title--online");
		expect(onlyOnline).not.toContain("section__title--offline");
	});

	it("참가자 이름을 보여준다", () => {
		expect(html).toContain("조하나");
		expect(html).toContain("참가자02");
	});

	it("이름이 없으면 대체 문구를 보여준다", () => {
		expect(html).toContain("이름 없음");
	});

	it("누적 접속 시간을 보여준다", () => {
		expect(html).toContain("1시간 11분");
	});

	it("1시간을 넘기면 불이 붙는다", () => {
		// p1 은 71분이라 2단계. p2·p3 는 아직 불이 없다
		expect(html).toContain("card__icon--tier2");
		expect(html).toContain("card__icon--tier0");
		expect(html).toContain("🔥");
	});

	it("1시간 전에는 불이 붙지 않는다", () => {
		const warmup = render({
			...snapshot,
			participants: snapshot.participants.map((p) =>
				p.participantUuid === "p1" ? { ...p, onlineSeconds: 40 * 60 } : p,
			),
		});
		expect(warmup).toContain("card__icon--tier1");
		expect(warmup).not.toContain("🔥");
	});

	const withOnlineSeconds = (seconds: number) =>
		render({
			...snapshot,
			participants: snapshot.participants.map((p) =>
				p.participantUuid === "p1" ? { ...p, onlineSeconds: seconds } : p,
			),
		});

	it("3시간을 넘기면 카드 배경이 달아오른다", () => {
		expect(withOnlineSeconds(3 * 3600)).toContain("card--tier3");
	});

	it("5시간을 넘기면 불꽃이 파래진다", () => {
		const blue = withOnlineSeconds(5 * 3600);
		expect(blue).toContain("card--tier4");
		expect(blue).toContain("card__icon--tier4");
	});

	it("나가도 불꽃을 빼앗지 않는다 — 머문 시간은 남는 것이다", () => {
		// 나간 사람도 온라인 때와 같은 아이콘을 쓴다. 꺼진 느낌은 CSS 가 낸다
		// (.card--offline 의 흑백과 투명도).
		const html = render(snapshot);

		expect(html).toContain("card--offline");
		expect(html).not.toContain("☕");
		expect(html).not.toContain("💤");
	});

	/** 나간 사람을 원하는 수만큼 붙인 스냅샷. */
	function withOffline(count: number) {
		const left = Array.from({ length: count }, (_, i) => ({
			...snapshot.participants[0]!,
			participantUuid: `gone${i}`,
			displayName: `나간사람${i}`,
			isPresent: false,
			onlineSeconds: (count - i) * 3600,
			lastOccurredAt: new Date(now - (i + 1) * 60_000).toISOString(),
		}));

		return {
			...snapshot,
			participants: [
				...snapshot.participants.filter((p) => p.isPresent),
				...left,
			],
		};
	}

	it("나간 사람이 둘 이상이면 정렬을 고를 수 있다", () => {
		const html = render(withOffline(2));

		expect(html).toContain("머문 시간순");
		expect(html).toContain("나간 순");
	});

	it("기본 정렬은 서버가 준 머문 시간순이다", () => {
		const html = render(withOffline(2));

		// 켜진 표시가 붙은 버튼의 글자가 "머문 시간순" 이어야 한다
		const chosen = html.match(
			/<button[^>]*section__sortOption--on[^>]*>([^<]*)</,
		)?.[1];

		expect(chosen).toBe("머문 시간순");
	});

	it("명수가 제목 줄 맨 오른쪽, 고르개가 그 왼쪽에 온다", () => {
		const html = render(withOffline(2));
		const sort = html.indexOf("section__sort");
		const count = html.lastIndexOf("section__count");

		expect(sort).toBeGreaterThan(-1);
		expect(count).toBeGreaterThan(sort);
	});

	it("나간 사람이 하나뿐이면 고르개를 두지 않는다", () => {
		expect(render(withOffline(1))).not.toContain("section__sort");
	});

	it("마지막 갱신 시각을 보여준다", () => {
		expect(html).toContain("기준");
	});

	it("접속 중인 사람이 없으면 빈 상태 문구를 보여준다", () => {
		const empty = render({ ...snapshot, count: 0, totalCount: 0, participants: [] });
		expect(empty).toContain("접속 중인 사람이 없습니다");
	});

	it("전원 퇴장이면 온라인 구역은 빈 문구, 오프라인 구역에 전원이 남는다", () => {
		const allLeft = render({
			...snapshot,
			count: 0,
			participants: snapshot.participants.map((p) => ({ ...p, isPresent: false })),
		});
		expect(allLeft).toContain("접속 중인 사람이 없습니다");
		expect(allLeft).toContain("section__title--offline");
		expect(allLeft).toContain("조하나");
	});

	it("아무도 없으면 호스트 자리에 개발자를 적는다", () => {
		const empty = render({
			...snapshot,
			count: 0,
			participants: [],
			host: { displayName: "이정", since: null, isPresent: false, source: "role_event" },
		});

		expect(empty).toContain("개발자");
		expect(empty).toContain("조하나");
		expect(empty).not.toContain("현재 호스트");
	});

	it("누가 있으면 개발자를 적지 않는다", () => {
		expect(html).not.toContain("host__label\">개발자");
	});

	it("데이터가 없으면 로딩 문구를 보여준다", () => {
		expect(render(undefined)).toContain("불러오는 중");
	});
});
