/** When to do what can wait. */

/** Once, when an element comes within `margin` of the window. */
export function whenNear(element: Element, margin: string, then: () => void): void {
	new IntersectionObserver(
		([entry], observer) => {
			if (!entry.isIntersecting) return;
			observer.disconnect();
			then();
		},
		{ rootMargin: margin }
	).observe(element);
}

/** When the browser has nothing better to do. Safari has no way to ask, so there it is a moment later. */
export function idle(then: () => void): void {
	if ('requestIdleCallback' in window) requestIdleCallback(() => then(), { timeout: 2000 });
	else setTimeout(then, 300);
}
