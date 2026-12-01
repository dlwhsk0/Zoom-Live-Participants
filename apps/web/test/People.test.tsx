import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Identity } from "../src/api.ts";
import People from "../src/People.tsx";

function row(name: string, n: number, ip: string): Identity {
	return {
		participantUuid: `uuid-${name}-${n}`,
		displayName: name,
		publicIp: ip,
		isPresent: n === 0,
		firstJoinedAt: "2026-09-12T01:00:00Z",
		lastOccurredAt: "2026-09-12T03:30:00Z",
	};
}

function render(identities: Identity[]): string {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(["identities"], { meetingUuid: "u", identities });

	return renderToString(
		createElement(QueryClientProvider, { client }, createElement(People, { onToast: () => {} })),
	);
}

const MIXED = [
	row("김하늘", 0, "1.1.1.1"),
	row("김하늘", 1, "1.1.1.2"),
	row("최민준", 0, "2.2.2.2"),
	row("민준 (폰)", 0, "2.2.2.2"),
	row("박서연", 0, "3.3.3.3"),
];

describe("사람 › 이번 회의", () => {
	it("여러 행으로 나뉜 이름을 손볼 이름으로 올린다", () => {
		const html = render(MIXED);

		expect(html).toContain("손볼 이름");
		expect(html).toContain("2행으로 나뉨");
	});

	it("다른 이름과 IP 가 같으면 그 까닭을 밝힌다", () => {
		const html = render(MIXED);

		expect(html).toContain("민준 (폰) 와(과) 같은 IP");
		expect(html).toContain("최민준 와(과) 같은 IP");
	});

	it("문제 없는 이름은 접어 둔다", () => {
		const html = render(MIXED);
		const fold = html.indexOf("<details");

		expect(fold).toBeGreaterThan(-1);
		expect(html.indexOf("박서연")).toBeGreaterThan(fold);
		expect(html.indexOf("김하늘")).toBeLessThan(fold);
		// 손볼 것이 있을 때는 닫혀 있다
		expect(html).not.toMatch(/<details[^>]*open/);
	});

	it("손볼 이름이 없으면 전부 펼쳐 둔다", () => {
		const html = render([row("박서연", 0, "3.3.3.3"), row("오세훈", 0, "4.4.4.4")]);

		expect(html).not.toContain("손볼 이름");
		expect(html).toMatch(/<details[^>]*open/);
	});

	it("같은 날이면 날짜 없이 시각만, 그리고 머문 시간을 쓴다", () => {
		const html = render([row("박서연", 0, "3.3.3.3")]);
		const span = /admin__span">([^<]*)</.exec(html)?.[1] ?? "";

		expect(span).toMatch(/^\d{2}:\d{2}–\d{2}:\d{2}$/);
		expect(html).toContain("2시간 30분");
	});

	it("찾을 수 있다", () => {
		expect(render(MIXED)).toContain('type="search"');
	});
});
