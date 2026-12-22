/**
 * The run on a board at the playhead: what `LiveBoard` holds, read from the
 * app once a frame.
 *
 * Both views of the board show the same run, the flat one with `drawLive`
 * and the 3D one with its pieces. They take it from here, so the two cannot
 * come to differ in what is lit.
 */

import { untrack } from 'svelte';
import { isActuatedAt, isClosedAt } from '../schematic/contacts';
import { prepareFlow, rescale, sampleFlow, sampleIndexAt } from '../schematic/flow';
import { burnoutsById } from '../schematic/led';
import { logicFamily } from '../schematic/logic';
import { SINGLE_CONTACTS } from '../schematic/model';
import { app } from '../state.svelte';
import type { LiveBoard } from './draw';

export class BoardRun {
	/** Planned once per run, as on the schematic; the samples are read per frame. */
	private readonly context = $derived.by(() => {
		void app.acquiring;
		const board = app.compiledBreadboard;
		const family = logicFamily(app.logicFamily);
		// Not tracked: a run is read as it grows, and a plan is not made again for each sample.
		return untrack(() => {
			const run = app.result;
			if (!run || !board) return null;
			const { connectivity, names, portFlow } = board.compiled;
			return prepareFlow(board.lowered.schematic, connectivity, names, run, family, portFlow);
		});
	});
	private readonly burnouts = $derived(burnoutsById(app.burnouts));
	/** The floating nets for one set of closed contacts, kept until either changes. */
	private floating: { compiled: unknown; closed: string; nets: Set<number> } | null = null;
	private last: number | null = null;

	/** Forget where the playhead was: the next sample starts a run afresh. */
	reset(): void {
		this.last = null;
	}

	/** The run at the playhead, or null with none to show. */
	sample(): LiveBoard | null {
		const context = this.context;
		const run = app.result;
		const board = app.compiledBreadboard;
		if (!context || !run || !board || app.analysis !== 'transient') return null;
		const time = app.playbackTime;
		const index = sampleIndexAt(run.time, time);
		const since = this.last === null || this.last > time ? index : sampleIndexAt(run.time, this.last);
		rescale(context, run, sampleIndexAt(run.time, time - app.stopTime), index);
		const sampled = sampleFlow(context, run, index, since);
		const closed = new Set<string>();
		const pressed = new Set<string>();
		for (const instance of app.schematic.instances) {
			const flips = app.operationsOf(instance.id);
			if (SINGLE_CONTACTS.has(instance.kind) && isClosedAt(instance, time, flips)) closed.add(instance.id);
			if (instance.kind === 'pushbutton' && isActuatedAt(instance, time, flips)) pressed.add(instance.id);
		}
		const key = [...closed].sort().join(',');
		if (this.floating?.compiled !== board.compiled || this.floating.closed !== key) {
			this.floating = { compiled: board.compiled, closed: key, nets: board.compiled.floatingAt(closed) };
		}
		this.last = time;
		return {
			netVoltage: sampled.netVoltage,
			voltageRange: context.voltageRange,
			floating: new Set([...this.floating.nets, ...sampled.netUndriven]),
			instanceCurrent: sampled.instanceCurrent,
			segmentCurrent: sampled.segmentCurrent,
			burnouts: this.burnouts,
			time,
			displays: app.lcdHistory,
			matrices: app.matrixHistory,
			servos: app.servoHistory,
			pressed,
			showVoltage: app.showVoltage,
			showLight: app.showLight
		};
	}
}
