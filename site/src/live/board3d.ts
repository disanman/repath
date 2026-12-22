/**
 * The breadboard in 3D, with a run on it.
 *
 * The scene, the camera and the light of the LED are the app's. This is the
 * host its component is in the editor, for a board that is worked and not
 * edited. The wheel is left to the page: a view that took it would trap the
 * reader half way down.
 */

import { Acquisition } from '$lib/acquire';
import { layTable } from '$lib/breadboard/table';
import { compileBreadboard } from '$lib/breadboard/lower';
import type { LiveBoard } from '$lib/breadboard/draw';
import { OrbitRig, mixPose, type Pose, type Preset } from '$lib/breadboard/three/camera';
import { liveLook } from '$lib/breadboard/three/live';
import { createLookTool } from '$lib/breadboard/three/look';
import { pickRay, reachAt } from '$lib/breadboard/three/pick';
import { boardScene } from '$lib/breadboard/three/scene';
import { Stage } from '$lib/breadboard/three/stage';
import { ensureEngine } from '$lib/engine';
import { exampleById } from '$lib/examples';
import { contactControlFrom, isActuatedAt, isClosedAt, keptOperations } from '$lib/schematic/contacts';
import { prepareFlow, rescale, sampleFlow, sampleIndexAt } from '$lib/schematic/flow';
import { SINGLE_CONTACTS } from '$lib/schematic/model';

const EXAMPLE = 'breadboard-uno-button';
/** Radians of orbit for a pixel of drag, as in the app. */
const ORBIT_RATE = 0.008;
const EASE_TIME = 400;
/** How far the scroll turns the board, in radians, and how much nearer it brings it. */
const LEAN = 0.62;
const CLOSER = 0.16;

export interface BoardView {
	press(): void;
	release(): void;
	look(preset: Preset): void;
	turn(by: number, tilt: number): void;
	nearer(factor: number): void;
	/** Where the page is scrolled to, 0 to 1 as the board goes by: the camera leans with it until a hand takes it. */
	pass(share: number): void;
	wake(on: boolean): void;
}

export async function openBoard(
	canvas: HTMLCanvasElement,
	background: string,
	onError: (message: string) => void
): Promise<BoardView> {
	await ensureEngine();
	const example = exampleById(EXAMPLE);
	const schematic = example.build();
	const breadboard = example.breadboard!(schematic);
	const board = compileBreadboard(schematic, breadboard);
	if (!board.compiled.netlist) throw new Error(board.compiled.errors.join(' '));
	const table = layTable(schematic, breadboard);
	const scene = boardScene({ schematic, breadboard, table });
	const button = schematic.instances.find((i) => i.kind === 'pushbutton')!;

	const stage = new Stage(canvas);
	stage.setBackground(background);
	stage.setScene(scene);
	const rig = new OrbitRig();
	if (scene.bounds) rig.bounds = scene.bounds;

	let flips: number[] = [];
	let last: number | null = null;
	let easing = 0;
	let awake = true;
	let shown = '';

	const acquisition = new Acquisition(board.compiled.netlist, 1e-3, {
		onChunk: () => sample(),
		onError,
		rate: () => 1
	});
	const { connectivity, names, portFlow } = board.compiled;
	const flow = prepareFlow(board.lowered.schematic, connectivity, names, acquisition.capture.run(), undefined, portFlow);

	function sample() {
		const run = acquisition.capture.run();
		const time = acquisition.capture.now;
		const index = sampleIndexAt(run.time, time);
		const since = last === null ? index : sampleIndexAt(run.time, last);
		rescale(flow, run, sampleIndexAt(run.time, time - example.stopTime), index);
		const sampled = sampleFlow(flow, run, index, since);
		const closed = new Set<string>();
		const pressed = new Set<string>();
		if (isActuatedAt(button, time, flips)) pressed.add(button.id);
		for (const part of schematic.instances) {
			if (SINGLE_CONTACTS.has(part.kind) && isClosedAt(part, time, part === button ? flips : [])) closed.add(part.id);
		}
		last = time;
		const live: LiveBoard = {
			netVoltage: sampled.netVoltage,
			voltageRange: flow.voltageRange,
			floating: new Set([...board.compiled.floatingAt(closed), ...sampled.netUndriven]),
			instanceCurrent: sampled.instanceCurrent,
			segmentCurrent: sampled.segmentCurrent,
			burnouts: new Map(),
			time,
			pressed,
			showVoltage: false,
			showLight: true
		};
		const look = liveLook({ schematic, breadboard, scene, holeNet: board.holeNet }, live);
		// A board that looks the same is not drawn again: it is still most of the time.
		const key = [...look.lit].join() + [...pressed].join();
		if (key === shown) return;
		shown = key;
		stage.setLive(look);
	}

	function flip(down: boolean) {
		if ((flips.length % 2 === 1) === down) return;
		flips = keptOperations(button, [...flips, acquisition.time], acquisition.capture.earliest);
		acquisition.setWaveform(`${button.name}__actuator`, {
			type: 'pwl',
			points: contactControlFrom(button, flips, acquisition.time)
		});
	}

	/** Nearer than a preset, and from the side: the button, the LED and the Uno, with the empty end out of sight. */
	const opening = (share = 0.5): Pose => {
		const whole = rig.presetPose('angle');
		const { x, y, w, h } = rig.bounds;
		const narrow = rig.size.width < rig.size.height * 1.2;
		return {
			target: { x: x + w * (narrow ? 0.44 : 0.4), y: y + h * 0.52 },
			turn: -0.42 + (share - 0.5) * LEAN,
			tilt: 0.86 + (0.5 - share) * 0.24,
			distance: whole.distance * (narrow ? 0.62 : 0.66) * (1 + (0.5 - share) * CLOSER)
		};
	};

	const show = () => stage.setCamera(rig.frame, rig.pose.distance);
	const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	function moveTo(pose: Pose) {
		cancelAnimationFrame(easing);
		const from = rig.pose;
		const began = performance.now();
		const time = reduced() ? 1 : EASE_TIME;
		const step = (now: number) => {
			const t = Math.min(Math.max((now - began) / time, 0), 1);
			rig.pose = mixPose(from, pose, 1 - (1 - t) ** 3);
			show();
			if (t < 1) easing = requestAnimationFrame(step);
		};
		easing = requestAnimationFrame(step);
	}

	const tool = createLookTool({
		pick: (screen) => pickRay(rig.ray(screen), { schematic, breadboard, table, scene }, reachAt(rig.size)),
		board: () => null,
		hover: () => {},
		select: () => {},
		operating: () => true,
		part: (id) => schematic.instances.find((i) => i.id === id),
		press: () => flip(true),
		release: () => flip(false),
		turn: () => null
	});

	let drag: { x: number; y: number; id: number } | null = null;
	const at = (event: PointerEvent) => {
		const box = canvas.getBoundingClientRect();
		return { x: event.clientX - box.left, y: event.clientY - box.top };
	};
	canvas.addEventListener('pointerdown', (event) => {
		if (event.button !== 0 || drag) return;
		held = true;
		cancelAnimationFrame(easing);
		canvas.setPointerCapture(event.pointerId);
		if (!tool.down(at(event))) drag = { x: event.clientX, y: event.clientY, id: event.pointerId };
	});
	canvas.addEventListener('pointermove', (event) => {
		if (!drag || event.pointerId !== drag.id) return;
		rig.orbit(-(event.clientX - drag.x) * ORBIT_RATE, -(event.clientY - drag.y) * ORBIT_RATE);
		drag = { ...drag, x: event.clientX, y: event.clientY };
		show();
	});
	const letGo = () => {
		drag = null;
		tool.up();
	};
	canvas.addEventListener('pointerup', letGo);
	canvas.addEventListener('pointercancel', letGo);

	let posed = false;
	let held = false;
	let passed = 0.5;
	const observer = new ResizeObserver(([entry]) => {
		const { width, height } = entry.contentRect;
		if (width <= 0 || height <= 0) return;
		rig.size = { width, height };
		stage.resize(width, height, Math.min(window.devicePixelRatio || 1, 2));
		if (!held) rig.pose = opening(passed);
		posed = true;
		show();
	});
	observer.observe(canvas);
	acquisition.start();

	return {
		press: () => flip(true),
		release: () => flip(false),
		look(preset) {
			held = true;
			moveTo(rig.presetPose(preset));
		},
		turn(by, tilt) {
			held = true;
			rig.orbit(by, tilt);
			show();
		},
		pass(share) {
			passed = share;
			if (held || !posed) return;
			rig.pose = opening(share);
			show();
		},
		nearer(factor) {
			held = true;
			const from = rig.pose;
			rig.dolly(factor);
			const to = rig.pose;
			rig.pose = from;
			moveTo(to);
		},
		wake(on) {
			if (on === awake) return;
			awake = on;
			if (on) acquisition.start();
			else acquisition.stop();
		}
	};
}
