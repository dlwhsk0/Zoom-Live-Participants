import { describe, expect, it } from "vitest";

import { dayDate, dayStart, dayStartOf, dayWeekday } from "../src/domain/day.ts";
import {
	firstEntryOfDay,
	mergeReconnections,
	type ParticipantState,
	trimToDay,
	unifyNamesByDevice,
	unionSeconds,
} from "../src/domain/presence.ts";

/** 한국 시간으로 읽히는 시각을 만든다. */
function kst(iso: string): Date {
	return new Date(`${iso}+09:00`);
}

describe("하루의 경계 — 아침 6시", () => {
	it("새벽 5시 59분까지는 전날이다", () => {
		expect(dayDate(kst("2026-12-15T05:59:59").getTime())).toBe("2026-12-14");
		expect(dayDate(kst("2026-12-15T06:00:00").getTime())).toBe("2026-12-15");
		expect(dayDate(kst("2026-12-15T23:30:00").getTime())).toBe("2026-12-15");
		expect(dayDate(kst("2026-12-16T02:00:00").getTime())).toBe("2026-12-15");
	});

	it("하루의 시작은 그날 아침 6시다", () => {
		const six = kst("2026-12-15T06:00:00").getTime();

		expect(dayStart(kst("2026-12-15T06:00:00").getTime())).toBe(six);
		expect(dayStart(kst("2026-12-15T21:00:00").getTime())).toBe(six);
		expect(dayStart(kst("2026-12-16T05:59:00").getTime())).toBe(six);
		expect(dayStartOf("2026-12-15")).toBe(six);
	});

	it("요일도 6시에 넘어간다", () => {
		// 2026-12-15 는 화요일. 수요일 새벽 2시는 아직 화요일이다.
		expect(dayWeekday(kst("2026-12-16T02:00:00").getTime())).toBe(2);
		expect(dayWeekday(kst("2026-12-16T06:00:00").getTime())).toBe(3);
	});
});

const DAY = kst("2026-12-15T06:00:00");
const NOW = kst("2026-12-15T22:00:00");

function row(
	overrides: Partial<ParticipantState> & { uuid: string; session: string },
): ParticipantState {
	const { uuid, session, ...rest } = overrides;
	return {
		meetingId: "m1",
		meetingUuid: session,
		meetingStartedAt: null,
		participantUuid: uuid,
		displayName: "조하나",
		publicIp: "203.0.113.1",
		privateIp: null,
		statusMessage: null,
		statusUpdatedAt: null,
		joinTimeUncertain: false,
		intervals: [],
		isPresent: false,
		lastEventType: "left",
		firstJoinedAt: null,
		lastOccurredAt: DAY,
		...rest,
	};
}

/** 들어와서 나간 행. */
function stayed(uuid: string, session: string, from: string, to: string): ParticipantState {
	return row({
		uuid,
		session,
		firstJoinedAt: kst(from),
		lastOccurredAt: kst(to),
		intervals: [{ start: kst(from), end: kst(to) }],
	});
}

/** 들어와서 아직 있는 행. */
function staying(uuid: string, session: string, from: string): ParticipantState {
	return row({
		uuid,
		session,
		isPresent: true,
		lastEventType: "joined",
		firstJoinedAt: kst(from),
		lastOccurredAt: kst(from),
		intervals: [{ start: kst(from), end: null }],
	});
}

function seconds(states: ParticipantState[], now = NOW): number[] {
	return mergeReconnections(states).map((p) => unionSeconds(p.intervals, now));
}

describe("하루치로 다듬기", () => {
	it("회의가 다시 열려도 같은 사람은 한 줄로 이어진다", () => {
		// 오전 회의에서 2시간, 호스트가 회의를 다시 연 뒤 저녁에 1시간째
		const states = trimToDay(
			[
				stayed("A", "s1", "2026-12-15T09:00:00", "2026-12-15T11:00:00"),
				staying("B", "s2", "2026-12-15T21:00:00"),
			],
			{ dayStart: DAY, currentMeetingUuid: "s2" },
		);

		const people = mergeReconnections(states);

		expect(people).toHaveLength(1);
		expect(people[0]?.isPresent).toBe(true);
		expect(people[0]?.connectionCount).toBe(2);
		expect(unionSeconds(people[0]?.intervals ?? [], NOW)).toBe(3 * 3600);
	});

	it("앞 회의에만 왔던 사람도 목록에 남는다", () => {
		const states = trimToDay(
			[
				stayed("A", "s1", "2026-12-15T09:00:00", "2026-12-15T11:00:00"),
				({ ...staying("B", "s2", "2026-12-15T21:00:00"), displayName: "김하나" }),
			],
			{ dayStart: DAY, currentMeetingUuid: "s2" },
		);

		const people = mergeReconnections(states);

		expect(people.map((p) => p.displayName).sort()).toEqual(["김하나", "조하나"]);
		expect(people.find((p) => p.displayName === "조하나")?.isPresent).toBe(false);
	});

	it("어제 일만 있는 행은 뺀다", () => {
		const states = trimToDay(
			[stayed("A", "s0", "2026-12-14T21:00:00", "2026-12-15T02:00:00")],
			{ dayStart: DAY, currentMeetingUuid: "s1" },
		);

		expect(states).toHaveLength(0);
	});

	it("6시를 넘겨 접속 중인 사람은 6시부터 다시 센다", () => {
		const states = trimToDay([staying("A", "s1", "2026-12-15T03:00:00")], {
			dayStart: DAY,
			currentMeetingUuid: "s1",
		});

		expect(states).toHaveLength(1);
		expect(states[0]?.firstJoinedAt).toEqual(DAY);
		expect(states[0]?.joinTimeUncertain).toBe(false);
		// 03:00 부터가 아니라 06:00 부터 08:00 까지
		expect(seconds(states, kst("2026-12-15T08:00:00"))).toEqual([2 * 3600]);
	});

	it("6시를 넘겨 나간 사람은 6시 뒤의 시간만 남는다", () => {
		const states = trimToDay(
			[stayed("A", "s1", "2026-12-15T04:00:00", "2026-12-15T06:30:00")],
			{ dayStart: DAY, currentMeetingUuid: "s1" },
		);

		expect(seconds(states)).toEqual([30 * 60]);
	});

	it("옛 세션에 접속 중으로 남은 행은 나간 것으로 본다", () => {
		// 퇴장도 회의 종료도 못 받은 채 회의가 새로 열렸다
		const states = trimToDay([staying("A", "s1", "2026-12-15T09:00:00")], {
			dayStart: DAY,
			currentMeetingUuid: "s2",
			closeAt: new Map([["s1", kst("2026-12-15T10:00:00")]]),
		});

		expect(states[0]?.isPresent).toBe(false);
		expect(states[0]?.lastEventType).toBe("left");
		// 지금(22시)까지가 아니라 그 세션이 끝난 10시까지다
		expect(seconds(states)).toEqual([3600]);
	});

	it("세션이 끝난 시각을 모르면 그 행의 마지막 이벤트에서 끊는다", () => {
		const states = trimToDay([staying("A", "s1", "2026-12-15T09:00:00")], {
			dayStart: DAY,
			currentMeetingUuid: "s2",
		});

		// 없는 시간을 만들지 않는다
		expect(seconds(states)).toEqual([0]);
	});

	it("회의가 끝나 접속이 정리된 행도 열린 구간을 닫는다", () => {
		// meeting.ended 가 접속 여부는 내렸지만 퇴장 이벤트는 없다
		const ended: ParticipantState = {
			...staying("A", "s1", "2026-12-15T09:00:00"),
			isPresent: false,
			lastEventType: "left",
		};

		const states = trimToDay([ended], {
			dayStart: DAY,
			currentMeetingUuid: "s1",
			closeAt: new Map([["s1", kst("2026-12-15T12:00:00")]]),
		});

		expect(seconds(states)).toEqual([3 * 3600]);
	});

	it("다른 세션이어도 같은 기기면 이름을 맞춘다", () => {
		const device = { publicIp: "203.0.113.9", privateIp: "192.168.0.5" };
		const states = trimToDay(
			[
				({ ...stayed("A", "s1", "2026-12-15T09:00:00", "2026-12-15T10:00:00"), ...device, displayName: "이도경" }),
				({ ...stayed("B", "s2", "2026-12-15T20:00:00", "2026-12-15T21:00:00"), ...device, displayName: "Chloe" }),
			],
			{ dayStart: DAY, currentMeetingUuid: "s2" },
		);

		const people = mergeReconnections(unifyNamesByDevice(states));

		expect(people).toHaveLength(1);
		expect(people[0]?.displayName).toBe("Chloe");
	});
});

describe("오늘 처음 들어온 사람", () => {
	it("회의가 다시 열려도 그날 첫 입장을 가리킨다", () => {
		const people = mergeReconnections(
			trimToDay(
				[
					stayed("A", "s1", "2026-12-15T09:00:00", "2026-12-15T11:00:00"),
					({ ...staying("B", "s2", "2026-12-15T21:00:00"), displayName: "김하나" }),
				],
				{ dayStart: DAY, currentMeetingUuid: "s2" },
			),
		);

		expect(firstEntryOfDay(people, DAY, NOW)).toEqual({
			at: kst("2026-12-15T09:00:00"),
			displayName: "조하나",
		});
	});

	it("6시를 넘겨 이어 있던 사람은 오늘 들어온 것이 아니다", () => {
		const people = mergeReconnections(
			trimToDay(
				[
					staying("A", "s1", "2026-12-15T03:00:00"),
					({ ...staying("B", "s1", "2026-12-15T08:00:00"), displayName: "김하나" }),
				],
				{ dayStart: DAY, currentMeetingUuid: "s1" },
			),
		);

		expect(firstEntryOfDay(people, DAY, NOW)?.displayName).toBe("김하나");
	});

	it("이어 있던 사람뿐이면 모른다고 한다", () => {
		const people = mergeReconnections(
			trimToDay([staying("A", "s1", "2026-12-15T03:00:00")], {
				dayStart: DAY,
				currentMeetingUuid: "s1",
			}),
		);

		expect(firstEntryOfDay(people, DAY, NOW)).toBeNull();
	});
});
