/** The page at work: the drawing in its places, the hand on it, and what the text says of it. */

import type { SharedCircuit } from '$lib/format';
import { shareUrl } from '$lib/share';
import type { BoardView } from './board3d';
import { compare, checkCircuit, type Comparison } from './check';
import { drawChart, volts } from './chart';
import { COMPACT, drawPage, EXITS, R1 } from './circuit';
import { readLayout } from './layout';
import { PageRun } from './run';
import { Sheet } from './sheet';
import { FOOT, TOP, Trace } from './trace';
import edgesHex from '../firmware/counts-every-edge.hex?raw';
import edgesSketch from '../firmware/counts-every-edge.ino?raw';
import quietHex from '../firmware/waits-for-quiet.hex?raw';
import quietSketch from '../firmware/waits-for-quiet.ino?raw';

/** How long the page waits between the presses it makes itself, and how many it makes. */
const DEMO_EVERY = 6500;
const DEMO_PRESSES = 8;
/**
 * The windows the links open with. The app's longest step is a 200th of its
 * window, so a window is also a promise about accuracy: 3 µs for the check.
 */
const PAGE_WINDOW = 2e-3;
const CHECK_WINDOW = 0.6e-3;

const PRESETS = {
	edges: { sketch: edgesSketch, hex: edgesHex },
	quiet: { sketch: quietSketch, hex: quietHex }
} as const;

const $ = <T extends Element = HTMLElement>(query: string) => document.querySelector<T>(query)!;
const all = <T extends Element = HTMLElement>(query: string) => [...document.querySelectorAll<T>(query)];
const quietly = window.matchMedia('(prefers-reduced-motion: reduce)');
const wide = window.matchMedia('(min-width: 800px)');

const ohmsAt = (place: number) => Number((R1.least * (R1.most / R1.least) ** (place / 100)).toPrecision(2));
const placeOf = (ohms: number) => Math.round((100 * Math.log(ohms / R1.least)) / Math.log(R1.most / R1.least));

/** Kept: making one takes longer than all else the text does in a frame. */
const figures = new Intl.NumberFormat('en');

/** Starting is a second's work on a slow phone: a tap or a scroll gets in between its steps. */
const breathe = () => new Promise((resolve) => setTimeout(resolve));

export async function runPage(say: (message: string) => void): Promise<void> {
	let ohms: number = R1.start;
	let program: { sketch: string; hex: string } = PRESETS.edges;
	const sheetElement = $('#sheet');
	const traceElement = $<HTMLCanvasElement>('#trace');

	let layout = readLayout(sheetElement);
	const draw = () => drawPage(layout.place, ohms, program.hex, program.sketch);
	const run = new PageRun(draw(), () => (quietly.matches ? 8 : 1));
	const sheet = new Sheet($('#drawing'), run);
	const trace = new Trace(traceElement, run);
	sheet.moving = !quietly.matches;

	// Layout ---------------------------------------------------------------

	const look = () => {
		const { top } = sheetElement.getBoundingClientRect();
		sheet.look(-top, window.innerHeight - top);
	};
	const layOut = () => {
		layout = readLayout(sheetElement);
		run.redraw(draw());
		arrange();
	};
	const arrange = () => {
		sheet.layOut(layout.scale, layout.size, window.innerHeight);
		if (wide.matches) {
			// The trace leaves the drawing where the wire does: its 0 V is the wire at rest.
			const { scale, size, place } = layout;
			const x = (place.at.ring.x + EXITS.ring.x) * scale;
			const wire = (place.at.ring.y + EXITS.ring.y) * scale;
			const above = sheetElement.getBoundingClientRect().top;
			const clear = Math.max($('.hero h1').getBoundingClientRect().bottom, $('.hero .lead').getBoundingClientRect().bottom);
			const room = Math.max(wire - (clear - above) - 12, 160);
			const height = (room * (TOP - FOOT)) / TOP;
			traceElement.style.cssText = `left:${x}px;top:${wire - room}px;width:${size.width - x}px;height:${height}px`;
		} else {
			traceElement.style.cssText = '';
		}
		trace.resize();
		look();
	};
	await breathe();
	// The run was made with this layout, so only the drawing has to be put in its place.
	arrange();
	await breathe();
	window.addEventListener('scroll', look, { passive: true });
	new ResizeObserver(() => {
		const box = sheetElement.getBoundingClientRect();
		if (box.width !== layout.size.width || box.height !== layout.size.height) layOut();
	}).observe(sheetElement);

	// What the text says ---------------------------------------------------

	let stale = true;
	let compared = 0;
	const texts = new Map<Element, string>();
	const put = (element: Element, text: string) => {
		if (texts.get(element) === text) return;
		texts.set(element, text);
		element.textContent = text;
	};
	const last = $('[data-say="last"]');
	const pressed = $('[data-say="pressed"]');
	const counted = $('[data-say="counted"]');
	const serial = $('#serial');
	const total = $('#solved-total');
	const tell = () => {
		if (run.error) say(`The circuit stopped. ${run.error}`);
		put(pressed, String(run.presses.length));
		put(counted, String(run.counted));
		const settled = run.presses.length > 0 && run.sinceLast > 0;
		if (settled) {
			put(last, String(run.sinceLast));
			last.classList.toggle('wrong', run.sinceLast > 1);
		}
		const lines = run.serial.trimEnd().split(/\s+/).filter(Boolean);
		put(serial, run.fault ?? lines.slice(-12).join(' '));
		put(total, figures.format(run.steps + compared));
	};
	run.onChange = () => {
		if (stale) return;
		stale = true;
		requestAnimationFrame(show);
	};
	const show = () => {
		stale = false;
		sheet.frame();
		trace.draw();
		tell();
	};

	// The hand on it -------------------------------------------------------

	let touched = false;
	const holds = (element: HTMLElement, down: () => void, up: () => void) => {
		let held = false;
		const press = () => {
			touched = true;
			held = true;
			down();
		};
		const release = () => {
			if (held) up();
			held = false;
		};
		element.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) return;
			element.setPointerCapture(event.pointerId);
			press();
		});
		element.addEventListener('pointerup', release);
		element.addEventListener('pointercancel', release);
		element.addEventListener('keydown', (event) => {
			if (event.key !== ' ' && event.key !== 'Enter') return;
			event.preventDefault();
			if (!event.repeat) press();
		});
		element.addEventListener('keyup', release);
		element.addEventListener('blur', release);
		element.addEventListener('contextmenu', (event) => event.preventDefault());
		// A click with no pointer behind it: a screen reader, or a voice.
		element.addEventListener('click', (event) => {
			if (event.detail !== 0 || held) return;
			press();
			setTimeout(release, 50);
		});
	};
	holds($('#press'), () => run.press(), () => run.release());
	holds($('#s1'), () => run.press(), () => run.release());

	const slider = $<HTMLInputElement>('#turn');
	const reading = $('#ohms');
	const read = () => {
		const text = `${ohms}\u00a0Ω`;
		put(reading, text);
		slider.setAttribute('aria-valuetext', `${ohms} ohms`);
	};
	slider.value = String(placeOf(ohms));
	read();
	slider.addEventListener('input', () => {
		touched = true;
		ohms = ohmsAt(Number(slider.value));
		read();
		run.turn(ohms);
		sheet.repaint();
		check.want();
		linked();
	});

	// The sketch -----------------------------------------------------------

	const editor = $<HTMLTextAreaElement>('#sketch');
	const compiler = $('#compiler');
	const compile = $<HTMLButtonElement>('#compile');
	const tabs = all<HTMLButtonElement>('[data-sketch]');
	const load = (next: { sketch: string; hex: string }) => {
		program = next;
		run.replace(draw());
		layOut();
		linked();
	};
	const mark = () => {
		for (const tab of tabs) {
			tab.setAttribute('aria-pressed', String(PRESETS[tab.dataset.sketch as keyof typeof PRESETS].sketch === editor.value));
		}
	};
	editor.value = program.sketch;
	editor.addEventListener('input', mark);
	/** Press S1 for the reader once the new program has started: the difference is the point. */
	const tryIt = () => {
		touched = true;
		setTimeout(() => {
			run.press();
			run.release();
		}, 700);
	};
	for (const tab of tabs) {
		tab.addEventListener('click', () => {
			const preset = PRESETS[tab.dataset.sketch as keyof typeof PRESETS];
			editor.value = preset.sketch;
			mark();
			load(preset);
			tryIt();
		});
	}
	compile.addEventListener('click', async () => {
		const { sketch } = { sketch: editor.value };
		compile.disabled = true;
		compiler.classList.remove('bad');
		compiler.textContent = 'Starting the compiler.';
		try {
			const { compileSketch } = await import('$lib/arduino/compile');
			const began = performance.now();
			const { hex } = await compileSketch(sketch, (stage) => {
				compiler.textContent = stage === 'download' ? 'Downloading the compiler, about 14 MB.' : 'Compiling.';
			});
			load({ sketch, hex });
			compiler.textContent = `Compiled in this tab in ${((performance.now() - began) / 1000).toFixed(1)} s. It is running.`;
			tryIt();
		} catch (cause) {
			compiler.classList.add('bad');
			compiler.textContent = cause instanceof Error ? cause.message : String(cause);
		} finally {
			compile.disabled = false;
		}
	});

	// The check ------------------------------------------------------------

	const chart = $<HTMLCanvasElement>('#chart');
	const check = (() => {
		let maxStep = 0.3e-6;
		let shown: Comparison | null = null;
		let near = false;
		let owed = true;
		let busy = false;
		const work = async () => {
			if (!near || !owed || busy) return;
			busy = true;
			owed = false;
			try {
				shown = await compare(ohms, maxStep);
				compared += shown.steps;
				drawChart(chart, shown);
				put($('#gap'), volts(shown.worst));
				put($('#peak'), volts(shown.peak.formula));
				put($('#solved'), `This device solved ${figures.format(shown.steps)} points in ${Math.max(shown.ms, 1).toFixed(0)} ms.`);
				tell();
			} finally {
				busy = false;
			}
			if (owed) requestAnimationFrame(work);
		};
		const want = () => {
			owed = true;
			requestAnimationFrame(work);
		};
		for (const button of all<HTMLButtonElement>('[data-step]')) {
			button.addEventListener('click', () => {
				maxStep = Number(button.dataset.step);
				for (const other of all('[data-step]')) other.setAttribute('aria-pressed', String(other === button));
				want();
			});
		}
		new IntersectionObserver(
			([entry]) => {
				near = entry.isIntersecting;
				void work();
			},
			{ rootMargin: '300px' }
		).observe(chart);
		new ResizeObserver(() => shown && drawChart(chart, shown)).observe(chart);
		return { want };
	})();

	// The board in 3D ------------------------------------------------------

	const stage = $('#stage');
	const loader = $<HTMLButtonElement>('#load-board');
	let board: BoardView | null = null;
	let boardSeen = true;
	const boardAwake = () => board?.wake(boardSeen && !document.hidden);
	loader.addEventListener('click', async () => {
		const canvas = $<HTMLCanvasElement>('#board');
		loader.disabled = true;
		loader.textContent = 'Loading.';
		canvas.hidden = false;
		try {
			const { openBoard } = await import('./board3d');
			const fail = (message: string) => {
				$('#poster').hidden = false;
				loader.textContent = message;
			};
			board = await openBoard(canvas, getComputedStyle(stage).backgroundColor, fail);
			$('#poster').hidden = true;
			$('#camera').hidden = false;
			$('#board-press').focus({ preventScroll: true });
			boardAwake();
		} catch {
			canvas.hidden = true;
			loader.textContent = 'This browser has no WebGL for the 3D view.';
		}
	});
	holds($('#board-press'), () => board?.press(), () => board?.release());
	const camera: Record<string, () => void> = {
		left: () => board?.turn(-0.35, 0),
		right: () => board?.turn(0.35, 0),
		in: () => board?.nearer(0.75),
		out: () => board?.nearer(1 / 0.75),
		top: () => board?.look('top'),
		angle: () => board?.look('angle')
	};
	for (const button of all('[data-camera]')) button.addEventListener('click', camera[button.dataset.camera!]);
	new IntersectionObserver(([entry]) => {
		boardSeen = entry.isIntersecting;
		boardAwake();
	}).observe(stage);

	// The links ------------------------------------------------------------

	/** The app, which is at the root of whatever serves this page. */
	const app = new URL('/', location.href);
	const circuits: Record<string, () => Promise<SharedCircuit>> = {
		page: async () => ({
			schematic: drawPage(COMPACT, ohms, program.hex, program.sketch),
			stopTime: PAGE_WINDOW
		}),
		check: async () => ({ schematic: checkCircuit(ohms), stopTime: CHECK_WINDOW }),
		board: async () => {
			const { exampleById } = await import('$lib/examples');
			const example = exampleById('breadboard-uno-button');
			const schematic = example.build();
			return { schematic, stopTime: example.stopTime, breadboard: example.breadboard!(schematic) };
		}
	};
	let pageLink = '';
	let linking = 0;
	/** The addresses follow R1 and the sketch, so what opens is what is on the page. */
	const linked = () => {
		clearTimeout(linking);
		linking = window.setTimeout(async () => {
			pageLink = await shareUrl(await circuits.page(), app);
			for (const a of all<HTMLAnchorElement>('[data-open="page"]')) a.href = pageLink;
			put($('#address'), pageLink);
			put($('#link-size'), ` of ${figures.format(pageLink.length)} characters`);
			const checkLink = await shareUrl(await circuits.check(), app);
			for (const a of all<HTMLAnchorElement>('[data-open="check"]')) a.href = checkLink;
		}, 200);
	};
	linked();
	new IntersectionObserver(
		async ([entry], observer) => {
			if (!entry.isIntersecting) return;
			observer.disconnect();
			const link = await shareUrl(await circuits.board(), app);
			for (const a of all<HTMLAnchorElement>('[data-open="board"]')) a.href = link;
		},
		{ rootMargin: '600px' }
	).observe(stage);
	const copy = $('#copy');
	copy.addEventListener('click', async () => {
		try {
			await navigator.clipboard.writeText(pageLink);
			copy.textContent = 'Copied';
		} catch {
			copy.textContent = 'The browser refused';
		}
		setTimeout(() => (copy.textContent = 'Copy the link'), 1600);
	});

	// Running --------------------------------------------------------------

	void document.fonts.load('12px "Geist Mono Variable"').then(() => {
		sheet.repaint();
		trace.resize();
	});
	await breathe();
	await run.start();
	await breathe();
	stale = false;
	run.onChange();
	$('#bench').hidden = false;
	const engine = performance.getEntriesByType('resource').find((e) => e.name.includes('.wasm')) as
		| PerformanceResourceTiming
		| undefined;
	if (engine?.encodedBodySize && engine.encodedBodySize < engine.decodedBodySize) {
		put($('#engine-size'), `${Math.round(engine.encodedBodySize / 1000)} kB`);
	}

	document.addEventListener('visibilitychange', () => {
		run.wake(!document.hidden);
		boardAwake();
	});

	// The page presses S1 itself until somebody else does.
	let heroSeen = true;
	new IntersectionObserver(([entry]) => (heroSeen = entry.isIntersecting)).observe($('.hero'));
	const demo = () => {
		run.press();
		run.release();
	};
	setTimeout(() => !touched && demo(), quietly.matches ? 0 : 900);
	if (quietly.matches) return;
	let made = 1;
	const timer = setInterval(() => {
		if (touched || made >= DEMO_PRESSES) clearInterval(timer);
		else if (heroSeen && !document.hidden) {
			made++;
			demo();
		}
	}, DEMO_EVERY);
}
