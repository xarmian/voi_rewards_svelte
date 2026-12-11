import { writable } from 'svelte/store';
import { savedJson } from '$lib/stores/savedJson';

const STORAGE_KEY = 'favoriteWallets';

const saved = savedJson(STORAGE_KEY, (value): string[] =>
	Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
);

function createFavoritesStore() {
	const { subscribe, set, update } = writable<string[]>(saved.read());

	return {
		subscribe,
		toggle: (walletId: string) =>
			update((favourites) => {
				const next = favourites.includes(walletId)
					? favourites.filter((id) => id !== walletId)
					: [...favourites, walletId];
				saved.write(next);
				return next;
			}),
		reset: () => {
			set([]);
			saved.clear();
		}
	};
}

export const favorites = createFavoritesStore();
