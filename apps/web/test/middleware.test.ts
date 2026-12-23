import { describe, expect, it } from "vitest";

import { apiRewriteTarget, credentialsAccepted } from "../../../middleware.ts";

/** 브라우저가 보내는 것과 같은 모양으로 만든다. */
function basic(user: string, password: string): string {
	return `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
}

const PASSWORD = "techeer-test-pw";

describe("사이트 공용 비밀번호", () => {
	it("아이디를 비우고 비밀번호만 맞으면 통과한다", () => {
		expect(credentialsAccepted(basic("", PASSWORD), { password: PASSWORD })).toBe(true);
	});

	it("아이디에 아무 값이나 넣으면 막는다 — 규칙이 하나여야 공지도 한 줄이다", () => {
		expect(credentialsAccepted(basic("아무거나", PASSWORD), { password: PASSWORD })).toBe(false);
		expect(credentialsAccepted(basic("techeer", PASSWORD), { password: PASSWORD })).toBe(false);
		expect(credentialsAccepted(basic(" ", PASSWORD), { password: PASSWORD })).toBe(false);
	});

	it("비밀번호가 틀리면 아이디가 무엇이든 막는다", () => {
		expect(credentialsAccepted(basic("techeer", "틀린비번"), { password: PASSWORD })).toBe(false);
	});

	it("헤더가 없거나 형식이 다르면 막는다", () => {
		expect(credentialsAccepted(null, { password: PASSWORD })).toBe(false);
		expect(credentialsAccepted("Bearer abc", { password: PASSWORD })).toBe(false);
		expect(credentialsAccepted("Basic !!!not-base64!!!", { password: PASSWORD })).toBe(false);
		expect(credentialsAccepted("Basic " + Buffer.from("콜론없음").toString("base64"), { password: PASSWORD })).toBe(false);
	});

	it("비밀번호에 콜론이 있어도 다룬다", () => {
		const withColon = "a:b:c";
		expect(credentialsAccepted(basic("", withColon), { password: withColon })).toBe(true);
	});

	it("비밀번호가 틀리면 아이디를 비워도 막는다", () => {
		expect(credentialsAccepted(basic("", "틀린비번"), { password: PASSWORD })).toBe(false);
	});

	it("아이디를 지정하면 그때는 아이디도 본다", () => {
		const expected = { user: "techeer", password: PASSWORD };
		expect(credentialsAccepted(basic("techeer", PASSWORD), expected)).toBe(true);
		expect(credentialsAccepted(basic("남", PASSWORD), expected)).toBe(false);
	});
});

describe("/api 를 백엔드로 넘기기", () => {
	const API = "https://api.some-host.com";

	it("같은 도메인의 /api 요청을 백엔드 주소로 바꾼다 — 경로와 쿼리는 그대로", () => {
		expect(apiRewriteTarget("https://www.example.com/api/participants?meeting_id=1", API)).toBe(
			"https://api.some-host.com/api/participants?meeting_id=1",
		);
		expect(apiRewriteTarget("https://www.example.com/api", API)).toBe("https://api.some-host.com/api");
	});

	it("끝의 슬래시와 공백은 떼고 붙인다", () => {
		expect(apiRewriteTarget("https://www.example.com/api/logs", " https://api.some-host.com/ ")).toBe(
			"https://api.some-host.com/api/logs",
		);
	});

	it("화면 경로는 넘기지 않는다", () => {
		expect(apiRewriteTarget("https://www.example.com/", API)).toBeNull();
		expect(apiRewriteTarget("https://www.example.com/admin", API)).toBeNull();
		expect(apiRewriteTarget("https://www.example.com/apical", API)).toBeNull();
	});

	it("API_ORIGIN 이 없으면 아무것도 넘기지 않는다", () => {
		expect(apiRewriteTarget("https://www.example.com/api/participants", undefined)).toBeNull();
		expect(apiRewriteTarget("https://www.example.com/api/participants", "")).toBeNull();
	});
});
