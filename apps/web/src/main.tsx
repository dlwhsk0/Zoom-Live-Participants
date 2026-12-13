import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App.tsx";
import Admin from "./Logs.tsx";
import NotFound from "./NotFound.tsx";
import SeasonSky from "./SeasonSky.tsx";
import Stats from "./Stats.tsx";
import { applySeason, applySkyLevel, applyTheme, readSkyLevel, readTheme, seasonAt } from "./theme.ts";
import "./styles.css";

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			// 폴링으로 갱신하므로 재시도를 짧게 가져간다
			retry: 1,
			refetchOnWindowFocus: true,
		},
	},
});

const container = document.getElementById("root");
if (!container) {
	throw new Error("#root not found");
}

/**
 * 어드민 화면의 주소.
 *
 * **레포가 공개라 여기에 진짜 주소를 적으면 그 순간 공개된다.** 그래서 값은
 * 환경변수로 받고 코드에는 기본값만 둔다. 감추고 싶으면 배포 환경변수에 넣는다.
 *
 * 그리고 주소를 감추는 것은 자물쇠가 아니다. 이 화면은 로그인으로 막혀 있고,
 * 주소는 그 위에 얹는 얇은 한 겹일 뿐이다.
 */
function adminPath(): string {
	const raw = import.meta.env.VITE_ADMIN_PATH?.trim() || "/admin";
	const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
	return withSlash.replace(/\/+$/, "") || "/admin";
}

// 테마는 첫 그림 전에 여기서 건다.
//
// 전에는 테마 버튼(ThemeToggle)이 뜨면서 저장된 값을 걸었다. 그래서 버튼이
// 없는 화면 — 로그인, 404 — 에서는 다크로 골라 둔 것이 적용되지 않았다.
applyTheme(readTheme());

// 화면이 넷뿐이라 라우터를 쓰지 않는다.
const path = window.location.pathname.replace(/\/+$/, "");
const screen =
	path === adminPath()
		? "admin"
		: path === ""
			? "participants"
			: path === "/stats"
				? "stats"
				: "notfound";

// 철 테마는 참가자가 보는 화면에만 건다. 어드민은 일하는 도구라 눈이 내리면
// 방해만 된다.
const season = screen === "participants" || screen === "stats" ? seasonAt(new Date()) : null;
applySeason(season);
if (season) applySkyLevel(readSkyLevel());

createRoot(container).render(
	<StrictMode>
		<QueryClientProvider client={queryClient}>
			<SeasonSky season={season} />
			{screen === "admin" && <Admin />}
			{screen === "participants" && <App />}
			{screen === "stats" && <Stats />}
			{screen === "notfound" && <NotFound />}
		</QueryClientProvider>
	</StrictMode>,
);
