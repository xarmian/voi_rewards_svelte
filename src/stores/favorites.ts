import { writable } from 'svelte/store';
import { browser } from '$app/environment';

const STORAGE_KEY = 'favoriteWallets';

function storage(): Storage | undefined {
	try {
		if (!browser && typeof localStorage === 'undefined') return undefined;
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
}

function read(): string[] {
	try {
		const saved = storage()?.getItem(STORAGE_KEY);
		if (!saved) return [];
		const parsed: unknown = JSON.parse(saved);
		return Array.isArray(parsed)
			? parsed.filter((value): value is string => typeof value === 'string')
			: [];
	} catch {
		return [];
	}
}

function write(favourites: string[]) {
	try {
		storage()?.setItem(STORAGE_KEY, JSON.stringify(favourites));
	} catch {
		// A blocked or full store still keeps the in-memory value.
	}
}

function clear() {
	try {
		storage()?.removeItem(STORAGE_KEY);
	} catch {
		// The in-memory reset has already happened.
	}
}

function createFavoritesStore() {
	const { subscribe, set, update } = writable<string[]>(read());

	return {
		subscribe,
		toggle: (walletId: string) =>
			update((favourites) => {
				const next = favourites.includes(walletId)
					? favourites.filter((id) => id !== walletId)
					: [...favourites, walletId];
				write(next);
				return next;
			}),
		reset: () => {
			set([]);
			clear();
		}
	};
}

export const favorites = createFavoritesStore();
