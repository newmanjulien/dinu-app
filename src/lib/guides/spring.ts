export interface SpringConfig {
	stiffness: number;
	damping: number;
	mass: number;
	precision?: number;
}

export interface SpringBox {
	top: number;
	height: number;
}

/**
 * Velocity-preserving damped spring animator for the TOC highlight pill.
 * Uses the exact spring tuning (stiffness: 800, damping: 80, mass: 2) so rapid
 * scrolling smoothly stretches and glides the pill across visible headings.
 */
export function createBoxSpring(config: SpringConfig, onUpdate: (box: SpringBox) => void) {
	const precision = config.precision ?? 0.25;
	let current: SpringBox | null = null;
	let target: SpringBox | null = null;
	let velocityTop = 0;
	let velocityHeight = 0;
	let rafId: number | null = null;
	let lastTime = 0;

	const stop = () => {
		if (rafId !== null) {
			cancelAnimationFrame(rafId);
			rafId = null;
		}
	};

	const prefersReducedMotion = () =>
		typeof window !== 'undefined' &&
		window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

	const tick = (now: number) => {
		if (!current || !target) {
			rafId = null;
			return;
		}
		// Clamp frame delta to avoid jumps after tab switches, then sub-step for stability.
		const totalDt = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000));
		lastTime = now;
		const maxStep = 1 / 240;
		const steps = Math.max(1, Math.ceil(totalDt / maxStep));
		const dt = totalDt / steps;

		for (let step = 0; step < steps; step++) {
			const forceTop =
				-config.stiffness * (current.top - target.top) - config.damping * velocityTop;
			const forceHeight =
				-config.stiffness * (current.height - target.height) - config.damping * velocityHeight;

			velocityTop += (forceTop / config.mass) * dt;
			velocityHeight += (forceHeight / config.mass) * dt;

			current = {
				top: current.top + velocityTop * dt,
				height: Math.max(0, current.height + velocityHeight * dt)
			};
		}

		const settled =
			Math.abs(current.top - target.top) < precision &&
			Math.abs(current.height - target.height) < precision &&
			Math.abs(velocityTop) < precision &&
			Math.abs(velocityHeight) < precision;

		if (settled) {
			current = { ...target };
			velocityTop = 0;
			velocityHeight = 0;
			onUpdate(current);
			rafId = null;
			return;
		}

		onUpdate(current);
		rafId = requestAnimationFrame(tick);
	};

	return {
		setTarget(next: SpringBox, { immediate = false } = {}) {
			target = { ...next };
			if (!current || immediate || prefersReducedMotion()) {
				stop();
				current = { ...next };
				velocityTop = 0;
				velocityHeight = 0;
				onUpdate(current);
				return;
			}
			if (rafId === null) {
				lastTime = performance.now();
				rafId = requestAnimationFrame(tick);
			}
		},
		destroy() {
			stop();
			current = null;
			target = null;
		}
	};
}
