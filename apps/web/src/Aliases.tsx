import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
	clearAliasRejections,
	deleteAlias,
	fetchAliasSuggestions,
	fetchAliases,
	putAlias,
	rejectAliasSuggestion,
} from "./api.ts";
import type { ToastAction } from "./Toast.tsx";

/** 그 이름으로 마지막에 들어온 때. 오래된 제안과 방금 것을 가려 준다. */
function seenAgo(iso: string): string {
	const at = Date.parse(iso);
	if (Number.isNaN(at)) return "";

	const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
	if (minutes < 60) return `${Math.max(minutes, 1)}분 전 접속`;
	if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}시간 전 접속`;
	return `${Math.floor(minutes / (60 * 24))}일 전 접속`;
}

/**
 * 표시 이름 별칭.
 *
 * 고정 닉네임을 쓰는 사람을 한 명으로 묶는다. 예: Chloe = 이도경.
 * 사람 탭의 행 수정과 역할이 다르다 — 저쪽은 그날의 특정 행만
 * 고치는 일회성 교정이고, 이쪽은 날을 가리지 않고 계속 적용된다.
 */
export default function Aliases({
	onToast,
}: {
	onToast: (message: string, ok: boolean, action?: ToastAction) => void;
}) {
	const queryClient = useQueryClient();
	const [alias, setAlias] = useState("");
	const [canonical, setCanonical] = useState("");
	const [search, setSearch] = useState("");

	const { data, isPending, isError, error } = useQuery({
		queryKey: ["aliases"],
		queryFn: fetchAliases,
		retry: false,
	});

	function refresh() {
		void queryClient.invalidateQueries({ queryKey: ["aliases"] });
		void queryClient.invalidateQueries({ queryKey: ["identities"] });
		void queryClient.invalidateQueries({ queryKey: ["adminActions"] });
		void queryClient.invalidateQueries({ queryKey: ["aliasSuggestions"] });
	}

	const add = useMutation({
		mutationFn: () =>
			putAlias({ alias: alias.trim(), canonical: canonical.trim() }),
		onSuccess: () => {
			onToast(`${alias.trim()} 을(를) ${canonical.trim()} 로 묶었습니다`, true);
			setAlias("");
			setCanonical("");
			refresh();
		},
		onError: (err: Error) => onToast(err.message, false),
	});

	// 같은 기기인데 이름이 다른 쌍. 합치는 것은 사람이 누른다.
	const suggestions = useQuery({
		queryKey: ["aliasSuggestions"],
		queryFn: fetchAliasSuggestions,
		retry: false,
	});

	const accept = useMutation({
		mutationFn: (input: { alias: string; canonical: string }) => putAlias(input),
		onSuccess: (_data, input) => {
			onToast(`${input.alias} 을(를) ${input.canonical} 로 묶었습니다`, true);
			refresh();
		},
		onError: (err: Error) => onToast(err.message, false),
	});

	// "다른 사람이다" 를 남긴다. 안 그러면 같은 제안이 영원히 뜬다.
	const reject = useMutation({
		mutationFn: (input: { alias: string; canonical: string }) =>
			rejectAliasSuggestion(input),
		onSuccess: (_data, input) => {
			onToast(`${input.alias} 과(와) ${input.canonical} 을(를) 따로 둡니다`, true);
			refresh();
		},
		onError: (err: Error) => onToast(err.message, false),
	});

	const restore = useMutation({
		mutationFn: clearAliasRejections,
		onSuccess: (result) => {
			onToast(`물리친 제안 ${result.restored}건을 되살렸습니다`, true);
			refresh();
		},
		onError: (err: Error) => onToast(err.message, false),
	});

	/**
	 * 지우기는 확인 창 없이 바로 실행된다. 대신 지운 직후에 되돌릴 길을 준다.
	 *
	 * 별칭은 모든 회의의 집계에 걸려 있어 잘못 지우면 한 사람이 둘로 갈린다.
	 * 그렇다고 매번 확인 창을 띄우면 정리할 때마다 걸린다 — 실수한 때만
	 * 누르면 되는 쪽이 낫다.
	 */
	const remove = useMutation({
		mutationFn: (target: { alias: string; canonical: string }) =>
			deleteAlias({ alias: target.alias }),
		onSuccess: (_data, target) => {
			onToast(`${target.alias} → ${target.canonical} 별칭을 지웠습니다`, true, {
				label: "되돌리기",
				onClick: () => accept.mutate(target),
			});
			refresh();
		},
		onError: (err: Error) => onToast(err.message, false),
	});

	const hint = (
		<p className="admin__hint">
			고정 닉네임을 쓰는 사람을 묶습니다. 모든 회의에 계속 적용됩니다. 사람
			탭의 이름 수정은 그날 기록에만 적용되는 일회성 교정입니다.
		</p>
	);

	// 대표 이름은 이미 쓰는 것 중에서 고르는 일이 많다. 다시 치다 한 글자
	// 틀리면 없던 사람이 하나 생긴다 — 목록으로 내준다.
	const canonicals = [...new Set((data ?? []).map((row) => row.canonical))].sort((a, b) =>
		a.localeCompare(b),
	);

	const form = (
		<div className="admin__aliasForm">
			<input
				className="admin__input"
				value={alias}
				placeholder="줌에 뜨는 이름"
				aria-label="줌에 뜨는 이름"
				autoComplete="off"
				onChange={(event) => setAlias(event.target.value)}
			/>
			<span className="admin__arrow">→</span>
			<input
				className="admin__input"
				value={canonical}
				placeholder="대표 이름"
				aria-label="대표 이름"
				autoComplete="off"
				list="alias-canonicals"
				onChange={(event) => setCanonical(event.target.value)}
			/>
			<datalist id="alias-canonicals">
				{canonicals.map((value) => (
					<option key={value} value={value} />
				))}
			</datalist>
			<button
				type="button"
				className="admin__apply"
				disabled={
					add.isPending || alias.trim().length === 0 || canonical.trim().length === 0
				}
				onClick={() => add.mutate()}
			>
				{add.isPending ? "…" : "추가"}
			</button>
		</div>
	);

	const suggested = suggestions.data ?? [];
	const pairs = suggested.flatMap((group) =>
		group.aliases.map((item) => ({ group, item })),
	);

	/**
	 * 제안은 이 화면에서 유일하게 운영자의 판단을 기다리는 것이다.
	 * 그래서 입력칸보다도 위에 둔다.
	 */
	const proposals = pairs.length > 0 && (
		<div className="suggest">
			<p className="suggest__title">
				확인할 제안 <span className="adminbadge">{pairs.length}</span>
			</p>
			<ul className="suggest__list">
				{pairs.map(({ group, item }) => (
					<li key={`${group.privateIp}|${item.name}`} className="suggest__row">
						<p className="suggest__ask">
							<b>{item.name}</b> 은(는) <b>{group.canonical}</b> 와(과) 같은
							사람인가요?
						</p>
						{/* 근거를 밝힌다. 왜 이 둘을 묶자는지 보이지 않으면 누를 수 없다 */}
						<p className="suggest__why">
							{`같은 기기 ${group.privateIp}`}
							{seenAgo(item.lastSeenAt) && ` · ${seenAgo(item.lastSeenAt)}`}
						</p>
						<div className="suggest__answers">
							<button
								type="button"
								className="admin__apply"
								disabled={accept.isPending}
								onClick={() =>
									accept.mutate({ alias: item.name, canonical: group.canonical })
								}
							>
								같은 사람
							</button>
							{/* 물리친 쌍은 기억한다. 없으면 같은 제안이 영원히 뜬다 */}
							<button
								type="button"
								className="admin__cancel"
								disabled={reject.isPending}
								onClick={() =>
									reject.mutate({ alias: item.name, canonical: group.canonical })
								}
							>
								다른 사람
							</button>
						</div>
					</li>
				))}
			</ul>
		</div>
	);

	// 전부 물리치면 제안 영역이 사라진다. 되살릴 길은 남겨 둔다.
	const restoreLine = (
		<p className="suggest__restore">
			<button
				type="button"
				className="admin__link"
				disabled={restore.isPending}
				onClick={() => restore.mutate()}
			>
				물리친 제안 되살리기
			</button>
		</p>
	);

	if (isError) {
		return (
			<>
				{hint}
				{form}
				<p className="empty">
					{error instanceof Error ? error.message : "불러오지 못했습니다"}
				</p>
			</>
		);
	}

	// 한 사람이 닉네임을 여럿 쓰기도 한다. 대표 이름 아래로 모아야 그 사람이
	// 무엇무엇으로 들어오는지가 한 줄에 보인다.
	const query = search.trim().toLowerCase();
	const byCanonical = new Map<string, string[]>();
	for (const row of data ?? []) {
		const hit =
			!query ||
			row.alias.toLowerCase().includes(query) ||
			row.canonical.toLowerCase().includes(query);
		if (!hit) continue;
		byCanonical.set(row.canonical, [...(byCanonical.get(row.canonical) ?? []), row.alias]);
	}
	const people = [...byCanonical.entries()].sort((a, b) => a[0].localeCompare(b[0]));

	return (
		<>
			{hint}
			{proposals}
			{form}

			{isPending ? (
				<p className="empty">불러오는 중…</p>
			) : data.length === 0 ? (
				<p className="empty">
					등록된 별칭이 없습니다. 닉네임으로 들어오는 사람이 있으면 위에서
					본명에 묶어 주세요.
				</p>
			) : (
				<>
					<input
						className="admin__search"
						type="search"
						value={search}
						placeholder="이름 검색…"
						aria-label="별칭 또는 대표 이름 검색"
						autoComplete="off"
						onChange={(event) => setSearch(event.target.value)}
					/>
					{people.length === 0 ? (
						<p className="empty">“{search.trim()}” 에 맞는 별칭이 없습니다</p>
					) : (
						<ul className="admin__rows">
							{people.map(([name, names]) => (
								<li key={name} className="aliasrow">
									<b className="aliasrow__name">{name}</b>
									<span className="aliasrow__names">
										{names.map((value) => (
											<span key={value} className="aliaschip">
												{value}
												<button
													type="button"
													className="aliaschip__remove"
													aria-label={`${value} 별칭 지우기`}
													title="지우기"
													disabled={remove.isPending}
													onClick={() => remove.mutate({ alias: value, canonical: name })}
												>
													✕
												</button>
											</span>
										))}
									</span>
								</li>
							))}
						</ul>
					)}
				</>
			)}

			{restoreLine}
		</>
	);
}
