/**
 * What a press does on the schematic drawn from a board, which is looked at
 * and never edited (stage 2 of the breadboard design).
 *
 * A press picks a part, so the inspector shows it, as on the board. During a
 * run it operates the part instead: a push button is held while pressed, a
 * pot is turned by a drag or the wheel. Hovering lights the net under the
 * pointer. Nothing here moves, wires, places or deletes anything: every change
 * is made on the board.
 *
 * The scene is built from the drawing (`buildSceneItems`), so what is under a
 * point is found as the schematic's own tools find it. Labels and ground
 * symbols are the drawing's, not the document's, and are never picked.
 */

import type { EditorPointer, EditorWheel, Tool, ToolContext } from '../canvas';
import { app } from '../state.svelte';
import { dragTo, rangeOf, wheelTo } from '../ui/knob/knob';
import { knobOf, pointKey, wireStart, type Instance } from '../schematic/model';
import { instancePins, type SchematicItem } from '../schematic/scene';
import type { BoardDrawing } from './schematic';

export interface DrawnSource {
	/** The drawing as it is shown, or null with none. */
	drawing(): BoardDrawing | null;
}

/** The document's part under a point, or null: never a label or ground symbol the drawing added. */
function partAt(point: { x: number; y: number }, ctx: ToolContext): Instance | null {
	for (const item of ctx.scene.pick(point, ctx.tolerance)) {
		const data = item.data as SchematicItem;
		if (data.type !== 'instance') continue;
		const part = app.schematic.instances.find((i) => i.id === data.instance.id);
		if (part) return part;
	}
	return null;
}

/** The net under a point, numbered as the board's: on a wire, or at the pin of a part nearest it. */
export function drawnNetAt(point: { x: number; y: number }, ctx: ToolContext, drawing: BoardDrawing): number | null {
	const netOfPoint = drawing.connectivity.netOfPoint;
	const item = ctx.scene.top(point, ctx.tolerance);
	if (!item) return null;
	const data = item.data as SchematicItem;
	if (data.type === 'wire') {
		const start = wireStart(data.wire);
		return netOfPoint.get(pointKey(start.x, start.y)) ?? null;
	}
	let nearest: { key: string; d: number } | null = null;
	for (const { at } of instancePins(data.instance)) {
		const d = Math.hypot(point.x - at.x, point.y - at.y);
		if (!nearest || d < nearest.d) nearest = { key: pointKey(at.x, at.y), d };
	}
	if (!nearest || nearest.d > ctx.tolerance * 2.5) return null;
	return netOfPoint.get(nearest.key) ?? null;
}

type Gesture =
	| { mode: 'idle' }
	| { mode: 'press' }
	| { mode: 'turn'; part: string; key: string; from: number; y: number; min: number; max: number; first: boolean };

/** The drawing's one tool: see the top of this file. */
export function createDrawnTool(source: DrawnSource): Tool {
	let gesture: Gesture = { mode: 'idle' };

	const hover = (point: { x: number; y: number }, ctx: ToolContext) => {
		const drawing = source.drawing();
		const net = drawing ? drawnNetAt(point, ctx, drawing) : null;
		if (net === app.hoverNet) return;
		app.hoverNet = net;
		ctx.invalidate('schematic');
	};

	const release = () => {
		if (gesture.mode === 'press') app.releaseButton();
		gesture = { mode: 'idle' };
	};

	return {
		name: 'drawn',
		cursor: 'default',

		pointerDown(pointer: EditorPointer, ctx: ToolContext) {
			if (!source.drawing()) return;
			const part = partAt(pointer.world, ctx);
			app.selection = part ? [part.id] : [];
			ctx.invalidate('schematic');
			if (!part || !app.locked) return;
			if (part.kind === 'pushbutton') {
				app.pressButton(part.id);
				gesture = { mode: 'press' };
				return;
			}
			const knob = knobOf(part);
			if (!knob) return;
			gesture = {
				mode: 'turn',
				part: part.id,
				key: knob.key,
				from: Number(part.params[knob.key]),
				y: pointer.screen.y,
				min: knob.min ?? 0,
				max: knob.max ?? 1,
				first: true
			};
		},

		pointerMove(pointer: EditorPointer, ctx: ToolContext) {
			hover(pointer.world, ctx);
			if (gesture.mode !== 'turn') return;
			const value = dragTo(gesture.from, pointer.screen.y - gesture.y, rangeOf(gesture.min, gesture.max), pointer.shift);
			const id = gesture.part;
			const now = app.schematic.instances.find((i) => i.id === id)?.params[gesture.key];
			// Only a change is a step: the first one is the one undo goes back to.
			if (now === value) return;
			if (app.turn(gesture.part, gesture.key, value, gesture.first) === null) gesture.first = false;
		},

		pointerUp() {
			release();
		},

		cancel() {
			release();
		},

		deactivate(ctx: ToolContext) {
			release();
			if (app.hoverNet !== null) {
				app.hoverNet = null;
				ctx.invalidate('schematic');
			}
		},

		pointerLeave(ctx: ToolContext) {
			if (app.hoverNet === null) return;
			app.hoverNet = null;
			ctx.invalidate('schematic');
		},

		keyDown(event: KeyboardEvent) {
			if (event.key !== 'Escape' || gesture.mode === 'idle') return false;
			release();
			return true;
		},

		wheel(wheel: EditorWheel, ctx: ToolContext) {
			// A pot under the pointer during a run turns, a notch a step.
			if (!app.locked || wheel.ctrl || gesture.mode !== 'idle') return false;
			const part = partAt(wheel.world, ctx);
			const knob = part && knobOf(part);
			if (!part || !knob) return false;
			const value = wheelTo(Number(part.params[knob.key]), wheel.deltaY, rangeOf(knob.min, knob.max), wheel.shift);
			app.turn(part.id, knob.key, value, true);
			return true;
		}
	};
}
