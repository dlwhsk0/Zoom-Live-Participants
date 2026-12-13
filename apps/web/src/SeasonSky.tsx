import { useEffect, useRef } from "react";

import { DEFAULT_SKY_LEVEL, SKY_LEVELS, type Season } from "./theme.ts";

interface Flake {
	x: number;
	y: number;
	/** 0(멀다) ~ 1(가깝다). 가까울수록 크고 빠르고 가장자리가 풀린다. */
	depth: number;
	r: number;
	vy: number;
	sway: number;
	phase: number;
	speed: number;
}

function makeFlakes(season: Season, width: number, height: number): Flake[] {
	const snow = season === "christmas";
	// 화면이 넓다고 눈이 성기게 보이면 안 된다. 넓이에 맞춰 늘리되 상한을 둔다.
	const area = (width * height) / (340 * 720);
	const count = Math.min(Math.round((snow ? 80 : 16) * area), snow ? 220 : 40);

	return Array.from({ length: count }, () => {
		const depth = Math.random() ** 1.6;
		return {
			x: Math.random() * width,
			y: Math.random() * height,
			depth,
			r: snow ? 0.9 + depth * 1.9 : 1.2 + depth * 1.6,
			vy: snow ? 12 + depth * 34 : 5 + depth * 9,
			sway: 6 + Math.random() * 14,
			phase: Math.random() * Math.PI * 2,
			speed: 0.4 + Math.random() * 0.9,
		};
	});
}

/**
 * 철 테마의 하늘 — 크리스마스에는 눈, 새해에는 금빛 반짝임.
 *
 * 전에는 점 무늬 배경을 통째로 아래로 흘렸다. 모든 눈이 같은 속도로 줄 맞춰
 * 떨어져서 벽지처럼 보였다. 여기서는 알갱이마다 크기·속도·흔들림이 다르고,
 * 가까운 것은 크고 흐릿하게, 먼 것은 작고 또렷하게 그린다.
 *
 * 화면 위에 덮지만 눌리지 않는다(pointer-events). "동작 줄이기" 를 켠
 * 사람에게는 멈춘 한 장면만 그린다. 탭이 가려지면 브라우저가
 * requestAnimationFrame 을 멈추므로 따로 끄지 않는다.
 */
export default function SeasonSky({ season }: { season: Season | null }) {
	const ref = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = ref.current;
		const ctx = canvas?.getContext("2d");
		if (!season || !canvas || !ctx) return;

		const snow = season === "christmas";
		const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		let width = 0;
		let height = 0;
		let flakes: Flake[] = [];
		let color = "#ffffff";
		let shade = "transparent";
		// 알갱이는 가장 많은 단계만큼 만들어 두고 앞에서부터 이만큼만 그린다.
		// 단계를 바꿀 때 새로 뿌리지 않으니 눈이 튀지 않는다.
		let visible = 0;

		function readLevel() {
			const level = Number(document.documentElement.getAttribute("data-sky"));
			const ratio = SKY_LEVELS[level] ?? SKY_LEVELS[DEFAULT_SKY_LEVEL];
			visible = Math.round(flakes.length * ratio);
		}

		function resize() {
			if (!canvas || !ctx) return;
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			width = window.innerWidth;
			height = window.innerHeight;
			canvas.width = width * dpr;
			canvas.height = height * dpr;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			flakes = makeFlakes(season as Season, width, height);
			readLevel();
		}

		// 색은 CSS 토큰에서 읽는다. 라이트/다크를 바꾸면 따라와야 한다.
		function readColors() {
			const style = getComputedStyle(document.documentElement);
			color = style.getPropertyValue("--flake").trim() || "#ffffff";
			shade = style.getPropertyValue("--snow-shade").trim() || "transparent";
		}

		function draw(t: number) {
			if (!ctx) return;
			ctx.clearRect(0, 0, width, height);

			for (const f of flakes.slice(0, visible)) {
				const x = f.x + Math.sin(t * f.speed + f.phase) * f.sway;

				if (snow) {
					const radius = f.r * (1.15 + f.depth * 0.7);
					const gradient = ctx.createRadialGradient(x, f.y, 0, x, f.y, radius);
					gradient.addColorStop(0, color);
					gradient.addColorStop(0.55 - f.depth * 0.25, color);
					gradient.addColorStop(1, "rgba(255,255,255,0)");
					ctx.globalAlpha = 0.95 - f.depth * 0.3;
					// 밝은 바탕에서는 눈 밑에 그늘이 살짝 깔려야 알갱이로 읽힌다
					ctx.shadowColor = shade;
					ctx.shadowBlur = 2 + f.depth * 3;
					ctx.shadowOffsetY = 0.6;
					ctx.fillStyle = gradient;
					ctx.beginPath();
					ctx.arc(x, f.y, radius, 0, Math.PI * 2);
					ctx.fill();
				} else {
					// 네 갈래 반짝임. 천천히 깜빡인다.
					const r = f.r * 1.8;
					ctx.globalAlpha = 0.25 + 0.6 * Math.abs(Math.sin(t * f.speed * 1.4 + f.phase));
					ctx.fillStyle = color;
					ctx.beginPath();
					ctx.moveTo(x, f.y - r);
					ctx.quadraticCurveTo(x, f.y, x + r, f.y);
					ctx.quadraticCurveTo(x, f.y, x, f.y + r);
					ctx.quadraticCurveTo(x, f.y, x - r, f.y);
					ctx.quadraticCurveTo(x, f.y, x, f.y - r);
					ctx.fill();
				}
			}

			ctx.globalAlpha = 1;
			ctx.shadowColor = "transparent";
			ctx.shadowBlur = 0;
			ctx.shadowOffsetY = 0;
		}

		let frame = 0;
		let last = 0;
		function tick(ms: number) {
			const t = ms / 1000;
			// 탭이 가려졌다 돌아오면 한 번에 멀리 뛰지 않게 막는다
			const dt = last ? Math.min(t - last, 0.05) : 0;
			last = t;

			for (const f of flakes) {
				f.y += f.vy * dt;
				if (f.y > height + 6) {
					f.y = -6;
					f.x = Math.random() * width;
				}
			}

			draw(t);
			frame = requestAnimationFrame(tick);
		}

		function refresh() {
			readColors();
			readLevel();
			if (still) draw(0);
		}

		resize();
		readColors();
		if (still) draw(0);
		else frame = requestAnimationFrame(tick);

		function onResize() {
			resize();
			if (still) draw(0);
		}
		window.addEventListener("resize", onResize);

		// 테마 버튼은 <html> 의 data-theme 을, 접속 인원을 누르면 data-sky 를
		// 바꾼다. 그때 눈 색과 양을 다시 읽는다.
		const observer = new MutationObserver(refresh);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "data-sky"],
		});
		const scheme = window.matchMedia("(prefers-color-scheme: dark)");
		scheme.addEventListener("change", refresh);

		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("resize", onResize);
			observer.disconnect();
			scheme.removeEventListener("change", refresh);
		};
	}, [season]);

	if (!season) return null;
	return <canvas ref={ref} className="sky" aria-hidden="true" />;
}
