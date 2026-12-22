/**
 * Opening a document: from what a file or a link holds to a circuit that can
 * be compiled, or the reason it cannot.
 *
 * With no editor in it, so whatever reads a circuit reads it by the same
 * rules: the app and the command line alike.
 */

import { breadboardRefusal, rekeyBreadboard } from './breadboard/stored';
import type { Breadboard } from './breadboard/lower';
import { DEFAULT_DC_START, DEFAULT_DC_STEP, DEFAULT_DC_STOP } from './dc-sweep';
import { isAnalysis, type Analysis, type CircuitSettings } from './format';
import { t } from './i18n';
import { interior, outgrownPins, registerBlocks, selfContained } from './schematic/blocks';
import { DEFAULT_FAMILY, isLogicFamily } from './schematic/logic';
import {
	GRID,
	definitionOf,
	migrateInstance,
	normaliseWire,
	registerSubcircuits,
	type BlockDef,
	type PartGroup,
	type Schematic,
	type Wire
} from './schematic/model';
import { remapProbes, tidiedWires } from './schematic/nets';
import { rerouteMoved, routeWire } from './schematic/route';
import { readSpectrum, type SpectrumSettings } from './spectrum';
import { readTrigger, type TriggerSettings } from './trigger';

/** Degrees Celsius: the temperature every datasheet quotes at. */
export const DEFAULT_TEMPERATURE = 27;
/** The frequency sweep a circuit gets until somebody chooses one: 1 Hz to 1 MHz. */
export const DEFAULT_AC_START = 1;
export const DEFAULT_AC_STOP = 1e6;
/** For a file that does not say how long to run. */
const FALLBACK_STOP_TIME = 1e-3;

/** A circuit as it was opened: every part known to the catalog, every id its own. */
export interface OpenedCircuit {
	schematic: Schematic;
	breadboard: Breadboard | null;
	stopTime: number;
	probes: string[];
}

/**
 * A document's circuit, ready to be compiled. Throws with the reason when it
 * does not hold together.
 *
 * Its blocks and imported parts are registered in the catalog on the way,
 * which is global: the last document opened is the one it knows.
 */
export function openCircuit(
	parsed: { schematic: Schematic; stopTime?: number; probes?: string[]; breadboard?: Breadboard },
	freshId: () => string
): OpenedCircuit {
	const { schematic } = parsed;
	// Asked of the board as the file has it, before anything is re-keyed.
	const refused = parsed.breadboard && breadboardRefusal(schematic, parsed.breadboard);
	if (refused) throw new Error(t('Cannot open the file: {reason}', { reason: refused }));
	// Definitions before instances, because the loop below asks the catalog what
	// every part is and an imported one would not be there yet.
	const subcircuits = schematic.subcircuits ?? [];
	registerSubcircuits({ instances: [], wires: [], subcircuits });
	// A block's insides keep their own ids: they name nothing outside the
	// definition, and the ports inside it refer to them.
	const blocks: BlockDef[] = (schematic.blocks ?? []).map((block) => ({
		id: String(block.id),
		name: String(block.name ?? ''),
		instances: (block.instances ?? []).map((i) => migrateInstance(i)),
		wires: (block.wires ?? [])
			.map((wire, index) => normaliseWire(wire, `w${index}`))
			.filter((wire): wire is Wire => wire !== null),
		groups: block.groups
	}));
	const looped = selfContained({ instances: [], wires: [], blocks });
	if (looped) throw new Error(t('Cannot open the file: {block} is placed inside itself.', { block: looped }));
	registerBlocks({ instances: [], wires: [], blocks });
	// The parts inside a block are asked of the catalog as well as the drawing's:
	// one it does not know would otherwise surface later, on every compile.
	for (const block of blocks) for (const inner of block.instances) definitionOf(inner.kind);
	// Re-key everything so a pasted circuit cannot collide with what is open.
	const remap = new Map<string, string>();
	const instances = schematic.instances.map((instance) => {
		const id = freshId();
		remap.set(instance.id, id);
		const migrated = migrateInstance({ ...instance, id });
		definitionOf(migrated.kind); // throws early on an unknown component
		return migrated;
	});
	// Files written before wires became polylines still load: the two-point
	// form is upgraded rather than rejected.
	const wires = (schematic.wires ?? [])
		.map((wire) => normaliseWire(wire, freshId()))
		.filter((wire): wire is Wire => wire !== null);

	// Groups follow their parts to the new ids; one whose parts are all gone
	// from the file is nothing and is not kept.
	const groups: PartGroup[] = (schematic.groups ?? [])
		.map((group) => ({
			id: freshId(),
			name: String(group.name ?? ''),
			members: (group.members ?? []).map((m) => remap.get(m)).filter((m) => m !== undefined)
		}))
		.filter((group) => group.members.length > 0);

	const opened: Schematic = { instances, wires, subcircuits, blocks, groups };
	const breadboard = parsed.breadboard ? rekeyBreadboard(parsed.breadboard, remap, freshId) : null;
	settleBlocks(opened);
	opened.wires = tidiedWires(opened, freshId);
	const { stopTime } = parsed;
	return {
		schematic: opened,
		breadboard,
		stopTime:
			typeof stopTime === 'number' && stopTime > 0 && Number.isFinite(stopTime) ? stopTime : FALLBACK_STOP_TIME,
		// Pointed at the ids this load minted, not the ones the file was written
		// with. The map was being built here and never used, so every probe on a
		// saved circuit resolved to nothing and vanished on opening it — the
		// signals somebody had chosen to watch were the one part of their work that
		// did not survive being saved.
		probes: remapProbes(parsed.probes ?? [], remap)
	};
}

/**
 * Bring the wires on a drawing's blocks to where the pins are now.
 *
 * The box of a block was sized for its port names alone until it learned
 * to fit its own name, and a drawing saved before that has its wires
 * ending at the narrower box's pins: inside the box, with the pin sitting
 * on the wire further out. Every whole drawing that arrives goes through
 * this, so it is drawn to the box it has; a drawing saved since has nothing
 * to move.
 */
export function settleBlocks(schematic: Schematic): void {
	// The inside of a block can hold a block too, wired to its pins.
	for (const drawing of [schematic, ...(schematic.blocks ?? []).map((b) => interior(b, schematic))]) {
		const moved = outgrownPins(drawing);
		if (moved.size === 0) continue;
		rerouteMoved(drawing, moved, (from, to, settling, prefer) =>
			routeWire(drawing, from, to, { grid: GRID, ignoreWires: settling, prefer })
		);
	}
}

/** How a circuit is run, with nothing left to a default. */
export interface RunSettings {
	temperature: number;
	logicFamily: string;
	sample: number;
	sweepCount: number;
	analysis: Analysis;
	acStart: number;
	acStop: number;
	dcSource: string;
	dcStart: number;
	dcStop: number;
	dcStep: number;
	dcCurrents: string[];
	trigger: TriggerSettings;
	spectrum: SpectrumSettings;
}

/** The settings a document arrived with, held to their limits, and the defaults for the rest. */
export function readSettings(settings: CircuitSettings = {}): RunSettings {
	const finite = (value: unknown, fallback: number) =>
		typeof value === 'number' && Number.isFinite(value) ? value : fallback;
	const positive = (value: unknown, fallback: number) =>
		finite(value, fallback) > 0 ? finite(value, fallback) : fallback;
	return {
		temperature: Math.min(Math.max(finite(settings.temperature, DEFAULT_TEMPERATURE), -273), 1000),
		logicFamily:
			typeof settings.logicFamily === 'string' && isLogicFamily(settings.logicFamily)
				? settings.logicFamily
				: DEFAULT_FAMILY,
		sample: Math.max(0, Math.round(finite(settings.sample, 0))),
		sweepCount: Math.min(Math.max(0, Math.round(finite(settings.sweepCount, 0))), 200),
		analysis: isAnalysis(settings.analysis) ? settings.analysis : 'transient',
		acStart: positive(settings.acStart, DEFAULT_AC_START),
		acStop: positive(settings.acStop, DEFAULT_AC_STOP),
		// Kept as they came, even a combination that cannot be swept: Run says
		// what is wrong with it, which is more use than quietly changing it.
		dcSource: typeof settings.dcSource === 'string' ? settings.dcSource : '',
		dcStart: finite(settings.dcStart, DEFAULT_DC_START),
		dcStop: finite(settings.dcStop, DEFAULT_DC_STOP),
		dcStep: finite(settings.dcStep, DEFAULT_DC_STEP),
		dcCurrents: Array.isArray(settings.dcCurrents)
			? settings.dcCurrents.filter((name): name is string => typeof name === 'string')
			: [],
		trigger: readTrigger(settings.trigger),
		spectrum: readSpectrum(settings.spectrum)
	};
}
