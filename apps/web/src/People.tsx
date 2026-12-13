import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import {
	fetchIdentities,
	renameIdentities,
	type Identity,
} from "./api.ts";
import { formatDuration } from "./format.ts";

function clock(d: Date): string {
	return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function day(d: Date): string {
	return d.toLocaleDateString("ko-KR", { month: "2-digit", day: "2-digit" });
}

/**
 * 머문 구간을 "09:42–14:29" 로.
 *
 * 하루치 행은 거의 전부 같은 날이다. 날짜를 줄마다 두 번씩 쓰면 정작
 * 봐야 할 시각이 묻힌다 — 날이 넘어갈 때만 날짜를 붙인다.
 */
function formatSpan(row: Identity): string {
	const last = new Date(row.lastOccurredAt);
	if (Number.isNaN(last.getTime())) return "—";

	const first = row.firstJoinedAt ? new Date(row.firstJoinedAt) : null;
	if (!first || Number.isNaN(first.getTime())) return `~ ${clock(last)}`;

	const sameDay = first.toDateString() === last.toDateString();
	return sameDay
		? `${clock(first)}–${clock(last)}`
		: `${day(first)} ${clock(first)} – ${day(last)} ${clock(last)}`;
}

/** 머문 시간. 구간만 봐서는 두 행 중 어느 쪽이 본체인지 가늠이 안 된다. */
function formatStay(row: Identity): string {
	if (!row.firstJoinedAt) return "";

	const seconds = (Date.parse(row.lastOccurredAt) - Date.parse(row.firstJoinedAt)) / 1000;
	return Number.isFinite(seconds) && seconds >= 60 ? formatDuration(seconds) : "";
}

interface Group {
	name: string;
	rows: Identity[];
	/** 손봐야 할 까닭. 없으면 문제 없는 이름이다. */
	reasons: string[];
}

/**
 * 합치기 전의 원본 행을 이름별로 묶고, 손볼 이름을 가려낸다.
 *
 * 화면(/)의 목록은 이미 합쳐진 결과라 어느 행이 문제인지 알 수 없다.
 * 여기서는 손대지 않은 행을 그대로 보여준다.
 *
 * 손볼 이름은 두 가지다.
 *
 *   - 한 이름이 여러 행으로 나뉘었다 — 같은 사람이 다시 들어와 쪼개졌거나,
 *     동명이인이 한 이름 아래 모였다.
 *   - 다른 이름과 IP 가 같다 — 한 사람이 이름을 바꿔 들어왔을 수 있다.
 *
 * 둘 다 단정이 아니라 단서다. 같은 공유기를 쓰는 다른 사람일 수도 있어서,
 * 판단은 사람이 한다.
 */
function buildGroups(identities: Identity[]): Group[] {
	const byName = new Map<string, Identity[]>();
	const namesByIp = new Map<string, Set<string>>();

	for (const identity of identities) {
		const name = identity.displayName ?? "(이름 없음)";
		byName.set(name, [...(byName.get(name) ?? []), identity]);

		if (identity.publicIp) {
			const names = namesByIp.get(identity.publicIp) ?? new Set<string>();
			names.add(name);
			namesByIp.set(identity.publicIp, names);
		}
	}

	const groups = [...byName.entries()].map(([name, rows]) => {
		const reasons: string[] = [];
		if (rows.length > 1) reasons.push(`${rows.length}행으로 나뉨`);

		const sharing = new Set<string>();
		for (const row of rows) {
			for (const other of namesByIp.get(row.publicIp ?? "") ?? []) {
				if (other !== name) sharing.add(other);
			}
		}
		if (sharing.size > 0) {
			const [first, ...rest] = [...sharing];
			reasons.push(
				rest.length > 0
					? `${first} 외 ${rest.length}명과 같은 IP`
					: `${first} 와(과) 같은 IP`,
			);
		}

		return { name, rows, reasons };
	});

	// 행이 여럿인 이름을 위로. 같은 사람인지 확인할 일이 가장 많다.
	return groups.sort((a, b) => {
		if (a.rows.length !== b.rows.length) return b.rows.length - a.rows.length;
		return a.name.localeCompare(b.name);
	});
}

function matches(group: Group, query: string): boolean {
	if (!query) return true;
	if (group.name.toLowerCase().includes(query)) return true;
	return group.rows.some((row) => (row.publicIp ?? "").includes(query));
}

export default function People({
	onToast,
}: {
	onToast: (message: string, ok: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const [name, setName] = useState("");
	const [search, setSearch] = useState("");

	const { data, isPending, isError, error } = useQuery({
		queryKey: ["identities"],
		queryFn: fetchIdentities,
		retry: false,
	});

	const groups = useMemo(
		() => buildGroups(data?.identities ?? []),
		[data?.identities],
	);

	const rename = useMutation({
		mutationFn: (displayName: string) =>
			renameIdentities({
				meetingUuid: data?.meetingUuid ?? "",
				participantUuids: [...picked],
				displayName,
			}),
		onSuccess: (result) => {
			onToast(`${result.changed}개 행의 이름을 바꿨습니다`, true);
			setPicked(new Set());
			setName("");
			void queryClient.invalidateQueries({ queryKey: ["identities"] });
			void queryClient.invalidateQueries({ queryKey: ["adminActions"] });
		},
		onError: (err: Error) => onToast(err.message, false),
	});

	function toggle(uuid: string, suggested: string | null) {
		setPicked((prev) => {
			const next = new Set(prev);
			if (next.has(uuid)) next.delete(uuid);
			else next.add(uuid);
			return next;
		});
		// 처음 고른 행의 이름을 기본값으로 채워 준다
		if (picked.size === 0 && suggested) setName(suggested);
	}

	// 안내는 목록보다 먼저 나온다. 무엇을 하는 화면인지부터 알아야 한다.
	const hint = (
		<p className="admin__hint">
			오늘(아침 6시부터) 들어온 기록입니다. 같은 사람의 행을 고르고 이름을
			하나로 맞추면 합쳐집니다. 잘못 합쳐진
			사람은 한쪽에 다른 이름을 주면 떨어집니다. 원본 로그는 바뀌지 않습니다.
		</p>
	);

	if (isError) {
		return (
			<>
				{hint}
				<p className="empty">
					{error instanceof Error ? error.message : "불러오지 못했습니다"}
				</p>
			</>
		);
	}
	if (isPending) {
		return (
			<>
				{hint}
				<p className="empty">불러오는 중…</p>
			</>
		);
	}
	if (groups.length === 0) {
		return (
			<>
				{hint}
				<p className="empty">참가자가 없습니다</p>
			</>
		);
	}

	const query = search.trim().toLowerCase();
	const shown = groups.filter((group) => matches(group, query));
	const flagged = shown.filter((group) => group.reasons.length > 0);
	const fine = shown.filter((group) => group.reasons.length === 0);

	function renderGroup(group: Group) {
		return (
			<section key={group.name} className="admin__group">
				<h3 className="admin__groupName">
					<span className="admin__groupLabel">{group.name}</span>
					{group.reasons.map((reason) => (
						<span key={reason} className="admin__reason">
							{reason}
						</span>
					))}
				</h3>

				<ul className="admin__rows">
					{group.rows.map((row) => (
						<li key={row.participantUuid} className="admin__row">
							<label className="admin__pick">
								<input
									type="checkbox"
									checked={picked.has(row.participantUuid)}
									onChange={() => toggle(row.participantUuid, row.displayName)}
								/>
								<span className={row.isPresent ? "admin__dot admin__dot--on" : "admin__dot"} />
								<span className="admin__span">{formatSpan(row)}</span>
								<span className="admin__stay">{formatStay(row)}</span>
							</label>
							{/* 행 식별자는 평소엔 볼 일이 없다. 필요하면 올려 보면 나온다 */}
							<span className="admin__mono" title={`행 ${row.participantUuid}`}>
								{row.publicIp ?? "-"}
							</span>
						</li>
					))}
				</ul>
			</section>
		);
	}

	return (
		<>
			{hint}

			<input
				className="admin__search"
				type="search"
				value={search}
				placeholder="이름 또는 IP 검색…"
				aria-label="이름 또는 IP 검색"
				autoComplete="off"
				onChange={(event) => setSearch(event.target.value)}
			/>

			{shown.length === 0 && (
				<p className="empty">“{search.trim()}” 에 맞는 이름이 없습니다</p>
			)}

			{flagged.length > 0 && (
				<>
					<h2 className="admin__section">
						손볼 이름 <span className="adminbadge">{flagged.length}</span>
					</h2>
					{flagged.map(renderGroup)}
				</>
			)}

			{/* 대부분은 한 행짜리 멀쩡한 이름이다. 손볼 것과 같은 크기로 펼쳐
			    두면 찾아야 할 것이 묻힌다. 손볼 것이 없거나 찾는 중이면 연다. */}
			{fine.length > 0 && (
				<details
					className="admin__fold"
					open={flagged.length === 0 || query.length > 0 ? true : undefined}
				>
					<summary className="admin__section admin__section--fold">
						문제 없는 이름 <span className="admin__count">{fine.length}</span>
					</summary>
					{fine.map(renderGroup)}
				</details>
			)}

			{picked.size > 0 && (
				<div className="admin__bar">
					{/* 누르기 전에 무슨 일이 일어날지 보여준다 */}
					<span className="admin__picked">{picked.size}행 →</span>
					<input
						className="admin__input"
						value={name}
						placeholder="맞출 이름"
						aria-label="맞출 이름"
						autoComplete="off"
						onChange={(event) => setName(event.target.value)}
					/>
					<button
						type="button"
						className="admin__apply"
						disabled={rename.isPending || name.trim().length === 0}
						onClick={() => rename.mutate(name.trim())}
					>
						{rename.isPending ? "적용 중…" : "합치기"}
					</button>
					<button
						type="button"
						className="admin__cancel"
						onClick={() => {
							setPicked(new Set());
							setName("");
						}}
					>
						취소
					</button>
				</div>
			)}
		</>
	);
}
