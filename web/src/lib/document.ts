import { t, tn } from '$lib/i18n';
import type { App } from '$lib/state.svelte';
import { toasts } from '$lib/ui/toast/toasts.svelte';
import { embedCode } from '$lib/embed';
import { layout } from '$lib/layout.svelte';
import { linkWarning, shareUrl } from '$lib/share';
import { toSVG } from '$lib/schematic/svg';

/**
 * What can be done to the drawing as a whole — save it, open one, hand over
 * the steps that made it — written once, so the toolbar and the command
 * palette do the same thing and report it the same way.
 */

export function saveToFile(app: App): void {
	const blob = new Blob([app.toJSON()], { type: 'application/json' });
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	// `.repath`, so the file says what opens it; it is JSON inside, and a file
	// saved as `.repath.json` before this still opens.
	link.download = 'circuit.repath';
	link.click();
	// After the click has been dispatched, not during it. Revoking inside the
	// same turn is a race the common browsers happen to win and Safari does
	// not, and losing it means the Save button doing nothing at all.
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Save the drawing as an SVG file.
 *
 * A picture of the circuit that is also readable as text: an agent, a diff or a
 * person with an editor can all see what is drawn without pixels. The drawing is
 * taken from the document rather than from the editor's current level, so a file
 * saved inside a block is the whole circuit, as Save to file is.
 */
export function saveSvgToFile(app: App): void {
	// A board has no schematic drawing: its parts have no place on a sheet.
	if (app.breadboard !== null) {
		toasts.show(t('A breadboard has no schematic to export. Open it as a schematic first.'));
		return;
	}
	const drawing = app.toDocument().schematic;
	if (drawing.instances.length === 0 && drawing.wires.length === 0) {
		toasts.show(t('Nothing to export: the drawing is empty.'));
		return;
	}
	// On white paper: a schematic is read, and dark ink on nothing is invisible in
	// a light viewer or on a print-out.
	const blob = new Blob([toSVG(drawing, { background: '#ffffff', ink: '#111111' })], {
		type: 'image/svg+xml'
	});
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = 'circuit.svg';
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 0);
	toasts.show(t('Saved circuit.svg'));
}

/**
 * Ask for a saved circuit and open it.
 *
 * The file input is made on the spot rather than kept in the page, so
 * anything can offer Open without owning a hidden element for it.
 */
export function openFromFile(app: App): void {
	const input = document.createElement('input');
	input.type = 'file';
	input.accept = '.repath,.json,application/json';
	input.onchange = async () => {
		const file = input.files?.[0];
		if (!file) return;
		try {
			app.fromJSON(await file.text());
			app.run();
		} catch (cause) {
			app.notice = cause instanceof Error ? cause.message : String(cause);
		}
	};
	input.click();
}

/**
 * Hand over what has been done here, as text.
 *
 * A share link carries the circuit; this carries the *route* to it, which for
 * anything involving a drag is the part that is hard to describe and easy to
 * get wrong when it is described. Paste it into a bug report and the exact
 * sequence can be replayed rather than guessed at.
 *
 * Resolves to how many steps were copied, or null when there was nothing to
 * copy or the clipboard refused — in which case the notice says why, or
 * holds the text to be copied by hand.
 */
export async function copySteps(app: App): Promise<number | null> {
	const text = app.trace.toText();
	if (!text) {
		app.notice = t('No edit steps to copy.');
		return null;
	}
	try {
		await navigator.clipboard.writeText(text);
		return app.trace.steps.length;
	} catch {
		app.notice = text;
		return null;
	}
}

/**
 * Share, and say how it went.
 *
 * The share itself belongs to the page, which has to tell the autosaved
 * draft that it now continues the link; this is the part everyone who offers
 * Share has in common.
 */
export async function shareAndReport(app: App, share: () => Promise<string>): Promise<void> {
	let url: string;
	try {
		url = await share();
	} catch (cause) {
		app.notice = t('Could not make the link. {reason}', {
			reason: cause instanceof Error ? cause.message : String(cause)
		});
		return;
	}
	const warning = linkWarning(url);
	try {
		await navigator.clipboard.writeText(url);
		if (warning) app.notice = `${t('Link copied.')} ${warning}`;
		else toasts.show(t('Link copied'));
	} catch {
		// Clipboard access can be refused. The link goes where it can be copied
		// by hand, since it is no longer put in the address bar.
		app.notice = url;
	}
}

/**
 * Copy the HTML that puts this circuit in another page, live.
 *
 * With the scope if the scope is open here: what is copied looks like what is
 * on screen. Unlike Share it leaves the draft alone, since nobody comes back
 * to an embed to go on editing.
 */
export async function copyEmbedAndReport(app: App): Promise<void> {
	let code: string;
	try {
		code = embedCode(await shareUrl(app.toDocument(), new URL(location.href)), { scope: layout.scopeOpen });
	} catch (cause) {
		app.notice = t('Could not make the embed code. {reason}', {
			reason: cause instanceof Error ? cause.message : String(cause)
		});
		return;
	}
	try {
		await navigator.clipboard.writeText(code);
		toasts.show(t('Embed code copied'));
	} catch {
		app.notice = code;
	}
}

/** Empty the drawing, and say how to get it back. */
export function clearAndReport(app: App): void {
	app.clear();
	toasts.show(t('Circuit cleared. Ctrl+Z to undo.'));
}

/** Start again on an empty breadboard, as one step. */
export function newBreadboardAndReport(app: App): void {
	const refused = app.newBreadboard();
	toasts.show(refused ?? t('New breadboard. Ctrl+Z to undo.'));
}

/** Put the board's schematic in place of the board, as one step. */
export function openAsSchematicAndReport(app: App): void {
	const refused = app.openAsSchematic();
	toasts.show(refused ?? t('Opened as a schematic. Ctrl+Z to undo.'));
}

export async function copyStepsAndReport(app: App): Promise<void> {
	const count = await copySteps(app);
	if (count !== null) toasts.show(tn(count, 'Copied {count} step', 'Copied {count} steps'));
}
