import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import AdminActions from "./AdminActions.tsx";
import Aliases from "./Aliases.tsx";
import {
	fetchAliasSuggestions,
	fetchLogs,
	fetchMe,
	fetchWebhookLog,
	logout,
	type LogEntry,
	type WebhookLogEntry,
} from "./api.ts";
import LoginForm from "./LoginForm.tsx";
import Notices from "./Notices.tsx";
import People from "./People.tsx";
import ThemeToggle from "./ThemeToggle.tsx";
import Toast, { type ToastAction, type ToastState } from "./Toast.tsx";

/**
 * 화면 하나하나. 주소의 `?tab=` 값이기도 하다.
 *
 * 메뉴를 셋으로 줄이기 전의 값(people·aliases·notices·logs·webhook·history)을
 * 그대로 쓴다 — 저장해 둔 링크가 깨지지 않는다. `changes` 만 새로 생겼다.
 */
type Tab =
	| "people"
	| "aliases"
	| "changes"
	| "notices"
	| "logs"
	| "webhook"
	| "history";

type MenuId = "people" | "notices" | "logs";

/**
 * 메뉴는 셋이다 — 이름을 바로잡는 일, 공지를 올리는 일, 기록을 들여다보는 일.
 *
 * 전에는 탭 여섯 개가 한 줄에 같은 무게로 있었다. 그런데 로그·웹훅·기록은
 * 이름만으로 구분이 안 됐고, 고치는 화면과 보는 화면이 섞여 있었다. 같은 일
 * 안의 갈래는 화면 위쪽 작은 탭으로 내린다.
 *
 * "기록" 은 둘로 갈랐다. 상태 메시지는 누구나 고칠 수 있어 누가 고쳤는지를
 * 봐야 하는 로그이고, 이름·별칭은 관리자만 고치는 것이라 그 일을 하는
 * 사람 메뉴 옆에 둔다.
 */
const MENUS: { id: MenuId; label: string; tabs: { id: Tab; label: string }[] }[] = [
	{
		id: "people",
		label: "사람",
		tabs: [
			{ id: "people", label: "이번 회의" },
			{ id: "aliases", label: "별칭" },
			{ id: "changes", label: "변경 내역" },
		],
	},
	{ id: "notices", label: "공지", tabs: [{ id: "notices", label: "공지" }] },
	{
		id: "logs",
		label: "로그",
		tabs: [
			{ id: "logs", label: "입퇴장" },
			{ id: "webhook", label: "Zoom 원본" },
			{ id: "history", label: "상태 메시지" },
		],
	},
];

const ALL_TABS = MENUS.flatMap((menu) => menu.tabs.map((tab) => tab.id));

function menuOf(tab: Tab): (typeof MENUS)[number] {
	return MENUS.find((menu) => menu.tabs.some((t) => t.id === tab)) ?? MENUS[0]!;
}

/** 열린 탭을 주소에 남긴다. 새로고침해도 보던 탭이 유지되고 링크로 공유된다. */
function readTab(): Tab {
	if (typeof window === "undefined") return "people";

	const value = new URLSearchParams(window.location.search).get("tab");
	return ALL_TABS.includes(value as Tab) ? (value as Tab) : "people";
}

function writeTab(next: Tab): void {
	if (typeof window === "undefined") return;
	const url = new URL(window.location.href);
	url.searchParams.set("tab", next);
	window.history.replaceState(null, "", url);
}

/** 아래 메뉴의 그림. 글자만으로는 엄지로 누를 자리가 눈에 안 잡힌다. */
function MenuIcon({ id }: { id: MenuId }) {
	return (
		<svg className="adminnav__icon" viewBox="0 0 24 24" aria-hidden="true">
			{id === "people" && (
				<>
					<circle cx="12" cy="8" r="3.6" />
					<path d="M4.5 20c.8-4 3.7-6 7.5-6s6.7 2 7.5 6z" />
				</>
			)}
			{id === "notices" && (
				<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z" />
			)}
			{id === "logs" && (
				<>
					<rect x="4.5" y="3.5" width="15" height="17" rx="2.5" />
					<path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4" />
				</>
			)}
		</svg>
	);
}

function formatTime(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleString("ko-KR", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	});
}

/** leave_reason 은 "Reason :" 앞에 접두사가 붙어 온다. 뒤쪽만 보여준다. */
function shortReason(reason: string | null): string {
	if (!reason) return "";
	return reason.replace(/^.*Reason\s*:\s*/, "");
}

function Row({ entry, showRaw }: { entry: LogEntry; showRaw: boolean }) {
	const [open, setOpen] = useState(false);
	const joined = entry.eventType === "joined";
	const backfilled = entry.source === "report";

	return (
		<li className={backfilled ? "log log--backfill" : "log"}>
			<button
				type="button"
				className="log__head"
				onClick={() => showRaw && setOpen((v) => !v)}
				disabled={!showRaw}
			>
				<span className="log__time">{formatTime(entry.occurredAt)}</span>
				<span className={joined ? "log__type log__type--in" : "log__type"}>
					{joined ? "입장" : "퇴장"}
				</span>
				<span className="log__name">{entry.displayName ?? "이름 없음"}</span>
				<span className="log__tags">
					{backfilled && (
						<span
							className="log__tag log__tag--backfill"
							title="웹훅을 놓쳐서 회의가 끝난 뒤 Zoom 보고서로 채운 기록입니다"
						>
							보정
						</span>
					)}
					{entry.isRoomMove && <span className="log__tag">방 이동</span>}
					{entry.isConcurrent && (
						<span
							className="log__tag log__tag--concurrent"
							title="이 시각에 같은 사람의 다른 접속이 살아 있었습니다 (노트북 + 폰 등)"
						>
							{joined ? "동시 접속" : "다른 기기 접속 중"}
						</span>
					)}
				</span>
			</button>

			<div className="log__meta">
				{entry.leaveReason && (
					<span className="log__reason">{shortReason(entry.leaveReason)}</span>
				)}
				<span className="log__mono">uid={entry.userId ?? "-"}</span>
				{/* 보정값은 IP 를 모른다. "-" 로 두면 빠진 값처럼 보인다 */}
				<span className="log__mono">
					{entry.publicIp ?? (backfilled ? "보고서 · IP 없음" : "-")}
				</span>
			</div>

			{showRaw && open && (
				<pre className="log__raw">
					{JSON.stringify(entry.payload ?? {}, null, 2)}
				</pre>
			)}
		</li>
	);
}

function LogList() {
	const [showRaw, setShowRaw] = useState(false);

	const { data, isPending, isError, error, fetchNextPage, hasNextPage, isFetchingNextPage } =
		useInfiniteQuery({
			queryKey: ["logs", showRaw],
			initialPageParam: null as string | null,
			queryFn: ({ pageParam }) =>
				fetchLogs({ cursor: pageParam, raw: showRaw }),
			getNextPageParam: (last) => last.nextCursor,
			retry: false,
		});

	const entries = data?.pages.flatMap((p) => p.entries) ?? [];

	return (
		<>
			<div className="admin__toolbar">
				<span className="admin__hint">
					{isPending ? " " : `입퇴장 기록 ${entries.length}건`}
					{showRaw ? " · 항목을 누르면 원본이 펼쳐집니다" : ""}
				</span>
				<button
					type="button"
					className={showRaw ? "chip chip--on" : "chip"}
					onClick={() => setShowRaw((v) => !v)}
				>
					원본
				</button>
			</div>

			{isError ? (
				<p className="empty">
					{error instanceof Error ? error.message : "불러오지 못했습니다"}
				</p>
			) : isPending ? (
				<p className="empty">불러오는 중…</p>
			) : entries.length === 0 ? (
				<p className="empty">기록이 없습니다</p>
			) : (
				<>
					<ul className="list">
						{entries.map((e) => (
							<Row key={e.id} entry={e} showRaw={showRaw} />
						))}
					</ul>
					{hasNextPage && (
						<button
							type="button"
							className="more"
							onClick={() => fetchNextPage()}
							disabled={isFetchingNextPage}
						>
							{isFetchingNextPage ? "불러오는 중…" : "더 보기"}
						</button>
					)}
				</>
			)}
		</>
	);
}

/** `meeting.participant_joined` → `participant_joined`. 앞의 meeting. 은 늘 같다. */
function shortEvent(event: string | null): string {
	if (!event) return "(이름 없음)";
	return event.replace(/^meeting\./, "");
}

/**
 * 이벤트를 읽히는 말로.
 *
 * Zoom 의 이름은 길고 서로 닮았다(participant_joined_breakout_room …). 목록을
 * 훑을 때는 짧은 우리말이 낫고, 원래 이름은 펼치면 나온다. 모르는 이벤트는
 * 지어내지 않고 원래 이름을 그대로 쓴다.
 *
 * tone 은 눈에 띄어야 하는 정도다. 소회의실 이동은 수천 건이라 흐리게 두고,
 * 드물게 오는 역할 변경은 색을 준다.
 */
const EVENTS: Record<string, { label: string; tone: "in" | "out" | "quiet" | "mark" | "plain" }> = {
	participant_joined: { label: "입장", tone: "in" },
	participant_left: { label: "퇴장", tone: "out" },
	participant_joined_breakout_room: { label: "소회의실 입장", tone: "quiet" },
	participant_left_breakout_room: { label: "소회의실 퇴장", tone: "quiet" },
	participant_role_changed: { label: "역할 변경", tone: "mark" },
	started: { label: "회의 시작", tone: "plain" },
	ended: { label: "회의 종료", tone: "plain" },
	"backfill.participant_joined": { label: "보정 입장", tone: "plain" },
	"backfill.participant_left": { label: "보정 퇴장", tone: "plain" },
};

function describeEvent(event: string | null): { label: string; tone: string } {
	const short = shortEvent(event);
	return EVENTS[short] ?? { label: short, tone: "plain" };
}

const ROLES: Record<string, string> = {
	host: "호스트",
	cohost: "공동 호스트",
	"co-host": "공동 호스트",
	attendee: "참가자",
	panelist: "패널",
};

function role(value: unknown): string {
	return typeof value === "string" ? (ROLES[value] ?? value) : "?";
}

/** 4812 → 4.8천. 칩 한 줄에 여러 개가 들어가야 한다. */
function compact(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}천`;
	return `${(count / 10000).toFixed(1).replace(/\.0$/, "")}만`;
}

/**
 * 이벤트마다 payload 모양이 다르다. 사람이 한 줄로 알아볼 만한 것만 뽑는다.
 *
 * Zoom 이 보낸 그대로라 모양을 보장할 수 없다 — 없으면 조용히 비운다.
 */
function summarize(payload: unknown): string {
	const object = (payload as { payload?: { object?: Record<string, unknown> } })
		?.payload?.object;
	if (!object) return "";

	const participant = object.participant as Record<string, unknown> | undefined;
	if (!participant) {
		// 참가자가 없는 이벤트(meeting.started/ended)는 회의 제목이 그나마 낫다
		return typeof object.topic === "string" ? object.topic : "";
	}

	const name =
		typeof participant.user_name === "string" ? participant.user_name : "?";
	const from = participant.old_role;
	const to = participant.new_role;
	if (typeof to === "string") {
		// 역할 이벤트는 old → new 가 같아도 그 시점의 역할을 말해준다
		return from === to ? `${name} · ${role(to)}` : `${name} · ${role(from)} → ${role(to)}`;
	}

	const reason = participant.leave_reason;
	return typeof reason === "string" && reason
		? `${name} · ${shortReason(reason)}`
		: name;
}

function WebhookRow({ entry }: { entry: WebhookLogEntry }) {
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const summary = summarize(entry.payload);
	const backfilled = entry.event?.startsWith("backfill.") ?? false;
	const { label, tone } = describeEvent(entry.event);
	const raw = JSON.stringify(entry.payload, null, 2);

	return (
		<li className={backfilled ? "log log--backfill" : "log"}>
			<button
				type="button"
				className="log__head"
				onClick={() => setOpen((v) => !v)}
				aria-expanded={open}
			>
				<span className="log__time">{formatTime(entry.receivedAt)}</span>
				{/* 원래 이름은 올려 보면 나오고, 펼치면 그대로 적혀 있다 */}
				<span className={`log__kind log__kind--${tone}`} title={shortEvent(entry.event)}>
					{label}
				</span>
				<span className={tone === "quiet" ? "log__summary log__summary--quiet" : "log__summary"}>
					{summary}
				</span>
			</button>
			{open && (
				<div className="log__detail">
					<div className="log__detailHead">
						<code className="log__eventName">{entry.event ?? "(이름 없음)"}</code>
						<button
							type="button"
							className="admin__link"
							onClick={() => {
								// 막힌 환경에서는 조용히 넘어간다 — 아래 본문을 직접 고르면 된다
								void navigator.clipboard
									?.writeText(raw)
									.then(() => setCopied(true))
									.catch(() => {});
							}}
						>
							{copied ? "복사됨" : "복사"}
						</button>
					</div>
					<pre className="log__raw">{raw}</pre>
				</div>
			)}
		</li>
	);
}

/** 거르개도 주소에 남긴다. 새로고침하거나 링크로 넘겨도 같은 목록이 열린다. */
function readEvent(): string | null {
	if (typeof window === "undefined") return null;
	return new URLSearchParams(window.location.search).get("event") || null;
}

function writeEvent(event: string | null): void {
	if (typeof window === "undefined") return;
	const url = new URL(window.location.href);
	if (event) url.searchParams.set("event", event);
	else url.searchParams.delete("event");
	window.history.replaceState(null, "", url);
}

/**
 * 들어온 웹훅을 그대로 보여주는 탭.
 *
 * "입퇴장" 탭은 정규화된 입퇴장만 보여준다 — 역할 변경도 소회의실 이벤트도
 * 거기엔 없다. 이 탭은 webhook_events 원본을 그대로 읽는다.
 *
 * 종류로 거를 수 있게 둔 이유: 소회의실 이벤트가 수천 건이라 최신순으로만
 * 보면 드물게 오는 것(역할 변경 등)이 묻힌다. 같은 까닭으로 칩도 드문 것을
 * 앞에 둔다 — 많은 것은 거르지 않아도 어차피 보인다.
 */
function WebhookList() {
	const [event, setEventState] = useState<string | null>(readEvent);

	function setEvent(next: string | null) {
		setEventState(next);
		writeEvent(next);
	}

	const { data, isPending, isError, error, fetchNextPage, hasNextPage, isFetchingNextPage } =
		useInfiniteQuery({
			queryKey: ["webhook-log", event],
			initialPageParam: null as string | null,
			queryFn: ({ pageParam }) => fetchWebhookLog({ cursor: pageParam, event }),
			getNextPageParam: (last) => last.nextCursor,
			retry: false,
		});

	const entries = data?.pages.flatMap((p) => p.entries) ?? [];
	// 종류 목록은 첫 페이지에만 온다. 거르는 중에도 전체 목록을 유지한다.
	const counts = [...(data?.pages[0]?.counts ?? [])].sort((a, b) => a.count - b.count);

	return (
		<>
			{counts.length > 0 && (
				<div className="chips chips--scroll">
					<button
						type="button"
						className={event === null ? "chip chip--on" : "chip"}
						onClick={() => setEvent(null)}
					>
						전체
					</button>
					{counts.map((c) => (
						<button
							key={c.event}
							type="button"
							className={event === c.event ? "chip chip--on" : "chip"}
							title={`${shortEvent(c.event)} ${c.count}건`}
							onClick={() => setEvent(c.event)}
						>
							{`${describeEvent(c.event).label} ${compact(c.count)}`}
						</button>
					))}
				</div>
			)}

			<div className="admin__toolbar">
				<span className="admin__hint">
					{isPending ? " " : `원본 ${entries.length}건 · 항목을 누르면 펼쳐집니다`}
				</span>
			</div>

			{isError ? (
				<p className="empty">
					{error instanceof Error ? error.message : "불러오지 못했습니다"}
				</p>
			) : isPending ? (
				<p className="empty">불러오는 중…</p>
			) : entries.length === 0 ? (
				<p className="empty">기록이 없습니다</p>
			) : (
				<>
					<ul className="list">
						{entries.map((e) => (
							<WebhookRow key={e.id} entry={e} />
						))}
					</ul>
					{hasNextPage && (
						<button
							type="button"
							className="more"
							onClick={() => fetchNextPage()}
							disabled={isFetchingNextPage}
						>
							{isFetchingNextPage ? "불러오는 중…" : "더 보기"}
						</button>
					)}
				</>
			)}
		</>
	);
}

/**
 * 어드민 화면.
 *
 * 로그만 보던 페이지에 사람 합치기와 편집 기록을 더했다.
 * 참가자 이름과 IP 를 그대로 다루므로 로그인 없이는 아무것도 보이지 않는다.
 */
export default function Admin() {
	const queryClient = useQueryClient();
	const [tab, setTab] = useState<Tab>(readTab);
	// 메뉴마다 마지막으로 보던 탭. 메뉴를 오갈 때 보던 자리로 돌아온다.
	const [lastTab, setLastTab] = useState<Partial<Record<MenuId, Tab>>>({});
	const [toast, setToast] = useState<ToastState | null>(null);

	// 인라인 화살표로 넘기면 매 렌더 새 함수가 되어 Toast 의 자동 닫힘
	// 타이머가 계속 초기화된다. 고정해서 넘긴다.
	const dismissToast = useCallback(() => setToast(null), []);

	const onToast = useCallback((message: string, ok: boolean, action?: ToastAction) => {
		// key 를 매번 새로 줘야 같은 문구가 연달아 떠도 다시 보인다
		setToast({ key: Date.now(), message, tone: ok ? "success" : "error", action });
	}, []);

	// 로그인 여부만 묻는다. 실패는 "안 되어 있음" 이지 오류가 아니다.
	const me = useQuery({ queryKey: ["me"], queryFn: fetchMe, retry: false });

	// 별칭 제안은 운영자가 판단해야 하는 일이다. 탭을 열어 보지 않아도 있는지
	// 알 수 있게 메뉴에 건수를 붙인다. 별칭 화면과 같은 캐시를 쓴다.
	const suggestions = useQuery({
		queryKey: ["aliasSuggestions"],
		queryFn: fetchAliasSuggestions,
		retry: false,
		enabled: Boolean(me.data),
	});
	const pending = (suggestions.data ?? []).reduce(
		(sum, group) => sum + group.aliases.length,
		0,
	);

	const signOut = useMutation({
		mutationFn: logout,
		onSettled: () => {
			// 로그아웃 뒤에 남은 어드민 데이터를 화면에 두지 않는다
			queryClient.clear();
		},
	});

	// ⋯ 메뉴(윗줄, 공지 줄)는 <details> 다. 바깥을 누르거나 안의 항목을 고르면
	// 닫혀야 하는데 <details> 는 스스로 닫히지 않는다. 한 곳에서 맡는다.
	useEffect(() => {
		function close(event: MouseEvent) {
			const target = event.target as Element | null;
			const picked = target?.closest(".rowmenu__item, .adminmore__item");
			for (const menu of document.querySelectorAll<HTMLDetailsElement>(
				"details.rowmenu[open], details.adminmore[open]",
			)) {
				if (picked || !menu.contains(target)) menu.open = false;
			}
		}
		document.addEventListener("click", close);
		return () => document.removeEventListener("click", close);
	}, []);

	function open(next: Tab) {
		setTab(next);
		setLastTab((prev) => ({ ...prev, [menuOf(next).id]: next }));
		writeTab(next);
	}

	if (me.isPending) {
		return (
			<main className="screen screen--admin">
				<p className="empty">확인하는 중…</p>
			</main>
		);
	}

	if (!me.data) {
		return <LoginForm />;
	}

	const menu = menuOf(tab);

	return (
		<main className="screen screen--admin">
			<Toast toast={toast} onDismiss={dismissToast} />

			{/* 혼자 쓰는 화면이라 계정 줄을 따로 두지 않는다. 지금 어느 메뉴인지가
			    제목이고, 로그아웃은 ⋯ 안으로 물린다. */}
			<div className="adminbar">
				<h1 className="adminbar__title">{menu.label}</h1>
				<div className="topbar__actions">
					<ThemeToggle />
					<details className="adminmore">
						<summary className="theme-toggle" aria-label="더 보기" title="더 보기">
							<span aria-hidden="true">⋯</span>
						</summary>
						<div className="adminmore__panel">
							<span className="adminmore__who">{me.data.username}</span>
							<button
								type="button"
								className="adminmore__item"
								onClick={() => signOut.mutate()}
							>
								로그아웃
							</button>
						</div>
					</details>
				</div>
			</div>

			{menu.tabs.length > 1 && (
				<div className="subtabs" role="tablist" aria-label={menu.label}>
					{menu.tabs.map((t) => (
						<button
							key={t.id}
							type="button"
							role="tab"
							aria-selected={tab === t.id}
							className={tab === t.id ? "subtab subtab--on" : "subtab"}
							onClick={() => open(t.id)}
						>
							{t.label}
							{t.id === "aliases" && pending > 0 && (
								<span className="adminbadge">{pending}</span>
							)}
						</button>
					))}
				</div>
			)}

			{tab === "people" && <People onToast={onToast} />}
			{tab === "aliases" && <Aliases onToast={onToast} />}
			{tab === "changes" && <AdminActions onToast={onToast} kind="people" />}
			{tab === "notices" && <Notices onToast={onToast} />}
			{tab === "logs" && <LogList />}
			{tab === "webhook" && <WebhookList />}
			{tab === "history" && <AdminActions onToast={onToast} kind="status" />}

			{/* 메뉴는 아래에 둔다. 폰에서 엄지가 닿는 곳이다. */}
			<nav className="adminnav" aria-label="메뉴">
				<div className="adminnav__inner">
					{MENUS.map((m) => {
						const on = m.id === menu.id;
						return (
							<button
								key={m.id}
								type="button"
								aria-current={on ? "page" : undefined}
								className={on ? "adminnav__item adminnav__item--on" : "adminnav__item"}
								onClick={() => open(lastTab[m.id] ?? m.tabs[0]!.id)}
							>
								<span className="adminnav__mark">
									<MenuIcon id={m.id} />
									{m.id === "people" && pending > 0 && (
										<span className="adminbadge adminbadge--corner">{pending}</span>
									)}
								</span>
								{m.label}
							</button>
						);
					})}
				</div>
			</nav>
		</main>
	);
}
