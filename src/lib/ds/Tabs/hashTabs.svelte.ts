import { onMount, tick } from 'svelte';
import { afterNavigate } from '$app/navigation';
import { browser } from '$app/environment';
import { LEGACY_HASHES, resolveHash } from './hash';
export type HashTabsOptions = {
	ids: readonly string[];
	fallback?: string;
	legacy?: Readonly<Record<string, string>>;
	/** The caller gives this container tabindex="-1" so user hash changes can focus it. */
	panel?: () => HTMLElement | undefined;
	/** Return true when the requested hash takes care of focus inside the panel. */
	reveal?: (hash: string) => boolean;
};
export function createHashTabs({
	ids,
	fallback = 'overview',
	legacy = LEGACY_HASHES,
	panel,
	reveal
}: HashTabsOptions) {
	let current = $state(fallback);
	let hash = $state('');
	let revision = $state(0);
	let resync = () => {};
	if (browser) afterNavigate(() => resync());
	onMount(() => {
		let alive = true;
		async function sync(user: boolean) {
			const version = ++revision;
			hash = window.location.hash;
			const requestedHash = hash;
			const result = resolveHash(hash, ids, fallback, legacy);
			current = result.id;
			// Keep the requested hash in the URL until the panel is ready. A newer sync
			// can then take over without losing the request during normalization.
			if (reveal) {
				await tick();
				if (!alive || version !== revision) return;
			}
			if (result.replace) {
				// Read Kit state only in the browser.
				const [{ replaceState }, { page }] = await Promise.all([
					import('$app/navigation'),
					import('$app/state')
				]);
				// Kit 2.70 sets `started` after hydration and enter callbacks, not at onMount.
				await new Promise<void>((resolve) => setTimeout(resolve));
				if (!alive || version !== revision || window.location.hash !== requestedHash) return;
				replaceState(result.replace, page.state);
			}
			if (reveal?.(requestedHash)) return;
			if (user) {
				await tick();
				// Focus for keyboard and screen-reader users, but never scroll the page to the panel.
				if (alive && version === revision) panel?.()?.focus({ preventScroll: true });
			}
		}
		const onHashChange = () => {
			void sync(true);
		};
		resync = () => {
			void sync(false);
		};
		window.addEventListener('hashchange', onHashChange);
		void sync(false);
		return () => {
			alive = false;
			resync = () => {};
			window.removeEventListener('hashchange', onHashChange);
		};
	});
	return {
		// A fresh navigation can request the same legacy hash after URL normalization.
		get revision() {
			return revision;
		},
		get hash() {
			return hash;
		},
		get current() {
			return current;
		}
	};
}
