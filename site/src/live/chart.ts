/** The formula as a line, the engine as points on it, and the gap between them below, on its own scale. */

import { SPAN, type Comparison } from './check';

const TOP = 10;
/** The share of the height the two answers get; the rest is the gap. */
const SPLIT = 0.7;
/** Points shown of the engine's: all of them would be a line again. */
const DOTS = 150;

export function drawChart(canvas: HTMLCanvasElement, result: Comparison): void {
	const ctx = canvas.getContext('2d')!;
	const { width, height } = canvas.getBoundingClientRect();
	const ratio = Math.min(window.devicePixelRatio || 1, 2);
	canvas.width = Math.round(width * ratio);
	canvas.height = Math.round(height * ratio);
	ctx.scale(ratio, ratio);
	const upper = height * SPLIT;
	const x = (t: number) => (t / SPAN) * width;
	const y = (v: number) => upper - (v / TOP) * (upper - 8);
	const { time, engine, formula, worst } = result;

	ctx.font = '13px "Geist Mono Variable", ui-monospace, monospace';
	ctx.textAlign = 'right';
	const rule = (at: number, text: string) => {
		ctx.strokeStyle = '#2a3140';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(0, Math.round(at) + 0.5);
		ctx.lineTo(width, Math.round(at) + 0.5);
		ctx.stroke();
		ctx.fillStyle = '#8f99ad';
		ctx.fillText(text, width, at - 6);
	};
	rule(y(0), '0 V');
	rule(y(5), '5 V');

	const line = (value: (i: number) => number) => {
		ctx.beginPath();
		let last = -1;
		for (let i = 0; i < time.length; i++) {
			const at = x(time[i]);
			if (at - last < 0.5 && i < time.length - 1) continue;
			last = at;
			if (i === 0) ctx.moveTo(at, value(i));
			else ctx.lineTo(at, value(i));
		}
		ctx.stroke();
	};
	ctx.strokeStyle = '#4ea8ff';
	ctx.lineWidth = 2;
	line((i) => y(formula[i]));
	ctx.fillStyle = '#e6eaf1';
	let next = 0;
	for (let i = 0; i < time.length; i++) {
		if (time[i] < next) continue;
		next = time[i] + SPAN / DOTS;
		ctx.beginPath();
		ctx.arc(x(time[i]), y(engine[i]), 2.6, 0, Math.PI * 2);
		ctx.fill();
	}

	const middle = upper + (height - upper) * 0.6;
	const reach = (height - upper) * 0.32;
	rule(middle, '');
	ctx.fillText(`engine − formula, ${volts(worst)} at most`, width, middle - reach - 6);
	ctx.strokeStyle = '#7fe3a0';
	ctx.lineWidth = 1.5;
	line((i) => middle - ((engine[i] - formula[i]) / (worst || 1)) * reach);
}

/** A voltage in the unit it is easiest read in, to three figures. */
export function volts(value: number): string {
	const [scaled, unit] = value >= 1 ? [value, 'V'] : value >= 1e-4 ? [value * 1e3, 'mV'] : [value * 1e6, 'µV'];
	return `${scaled.toPrecision(3)}\u00a0${unit}`;
}
