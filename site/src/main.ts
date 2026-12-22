/**
 * The page is text first. The circuit, the engine and everything they need come
 * after it has been painted, and nothing that arrives moves what is there.
 */

const say = (message: string) => {
	const status = document.querySelector('#status')!;
	status.setAttribute('role', 'status');
	status.textContent = message;
};

const off = (message: string) => {
	document.body.classList.add('off');
	say(message);
};

const start = async () => {
	if (typeof WebAssembly === 'undefined') {
		off('This browser has no WebAssembly, so the circuit is off.');
		return;
	}
	try {
		const { runPage } = await import('./live/page');
		await runPage(say);
	} catch (cause) {
		off(`The circuit did not start. ${cause instanceof Error ? cause.message : String(cause)}`);
	}
};

requestAnimationFrame(() => setTimeout(start));
