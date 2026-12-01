import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AliasSuggestion, AuthUser } from "../src/api.ts";
import Admin from "../src/Logs.tsx";

/**
 * 로그인 상태를 캐시에 미리 넣어 렌더한다.
 *
 * undefined 를 넣으면 "아직 확인 중", null 이면 "로그인 안 됨",
 * 사용자 객체면 "로그인됨" 이다. 실제 요청은 나가지 않는다.
 */
function render(me?: AuthUser | null, suggestions?: AliasSuggestion[]): string {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	if (me !== undefined) client.setQueryData(["me"], me);
	if (suggestions) client.setQueryData(["aliasSuggestions"], suggestions);

	return renderToString(
		createElement(QueryClientProvider, { client }, createElement(Admin)),
	);
}

/** 주소에 탭을 달고 렌더한다. */
function renderAt(search: string, me: AuthUser): string {
	const original = globalThis.window;
	Object.defineProperty(globalThis, "window", {
		value: { location: { search } },
		configurable: true,
		writable: true,
	});
	try {
		return render(me);
	} finally {
		Object.defineProperty(globalThis, "window", {
			value: original,
			configurable: true,
			writable: true,
		});
	}
}

describe("어드민 — 로그인 전", () => {
	it("확인하는 동안 아무것도 흘리지 않는다", () => {
		const html = render();
		expect(html).toContain("확인하는 중");
		expect(html).not.toContain("log__head");
		// 탭 이름 자체가 참가자 데이터가 있다는 사실을 흘린다
		expect(html).not.toContain("tab--on");
	});

	it("로그인하지 않았으면 로그인 폼을 보여준다", () => {
		const html = render(null);
		expect(html).toContain("로그인");
		expect(html).toContain("아이디");
		expect(html).toContain("비밀번호");
	});

	it("로그인 폼에서도 목록이나 탭이 보이지 않는다", () => {
		const html = render(null);
		expect(html).not.toContain("log__head");
		expect(html).not.toContain("tab--on");
		expect(html).not.toContain("같은 사람의 행을 고르고");
	});

	it("주소의 ?key= 로는 더 이상 열리지 않는다", () => {
		const original = globalThis.window;
		Object.defineProperty(globalThis, "window", {
			value: { location: { search: "?key=testtoken" } },
			configurable: true,
			writable: true,
		});
		try {
			// 키가 있어도 로그인 상태가 아니면 폼이다
			expect(render(null)).not.toContain("tab--on");
		} finally {
			Object.defineProperty(globalThis, "window", {
				value: original,
				configurable: true,
				writable: true,
			});
		}
	});
});

describe("어드민 — 로그인 후", () => {
	const me: AuthUser = { username: "hana", role: "admin" };

	it("메뉴는 사람·공지·로그 셋이다", () => {
		const html = render(me);
		const nav = html.slice(html.indexOf("adminnav"));

		expect(nav).toContain("사람");
		expect(nav).toContain("공지");
		expect(nav).toContain("로그");
		expect(nav.match(/adminnav__item/g)?.length).toBe(4); // 셋 + 켜진 것의 --on
	});

	it("사람 메뉴 안에는 이번 회의·별칭·변경 내역이 있다", () => {
		const html = render(me);
		expect(html).toContain("이번 회의");
		expect(html).toContain("별칭");
		expect(html).toContain("변경 내역");
	});

	it("로그 메뉴 안에는 입퇴장·Zoom 원본·상태 메시지가 있다", () => {
		const html = renderAt("?tab=logs", me);
		expect(html).toContain("입퇴장");
		expect(html).toContain("Zoom 원본");
		expect(html).toContain("상태 메시지");
	});

	it("예전 주소의 탭 값이 그대로 열린다", () => {
		// 메뉴를 줄이기 전에 저장해 둔 링크가 깨지면 안 된다
		expect(renderAt("?tab=aliases", me)).toContain("고정 닉네임을 쓰는 사람을 묶습니다");
		expect(renderAt("?tab=webhook", me)).toContain("subtab--on");
		expect(renderAt("?tab=history", me)).toContain("상태 메시지");
	});

	it("공지는 갈래가 없어 위쪽 탭을 두지 않는다", () => {
		expect(renderAt("?tab=notices", me)).not.toContain("subtabs");
	});

	it("별칭 제안이 있으면 메뉴와 탭에 건수를 붙인다", () => {
		const html = render(me, [
			{
				privateIp: "192.168.0.14",
				canonical: "최민준",
				aliases: [
					{ name: "민준 (폰)", lastSeenAt: "2026-09-12T10:00:00Z" },
					{ name: "mj", lastSeenAt: "2026-09-12T09:00:00Z" },
				],
			},
		]);

		// 메뉴에 하나, 별칭 탭에 하나
		expect(html.match(/adminbadge/g)?.length).toBeGreaterThanOrEqual(2);
		expect(html).toMatch(/adminbadge[^>]*>2</);
	});

	it("제안이 없으면 배지도 없다", () => {
		expect(render(me, [])).not.toContain("adminbadge");
	});

	it("처음에는 사람 탭이 열린다", () => {
		// 어드민을 여는 이유는 대개 사람을 합치기 위해서다
		expect(render(me)).toContain("같은 사람의 행을 고르고");
	});

	it("누구로 들어와 있는지와 나가는 길을 보여준다", () => {
		const html = render(me);
		expect(html).toContain("hana");
		expect(html).toContain("로그아웃");
	});
});
