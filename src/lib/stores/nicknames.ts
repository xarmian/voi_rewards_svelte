import { writable } from 'svelte/store';
import { savedJson } from './savedJson';

const STORAGE_KEY = 'wallet_nicknames';

const saved = savedJson(STORAGE_KEY, (value): Record<string, string> => {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
	);
});

/** Only an own string property counts, so prototype names never become nicknames. */
export function nicknameOf(nicknames: Record<string, string>, address: string): string | undefined {
	if (!Object.prototype.hasOwnProperty.call(nicknames, address)) return undefined;
	const value = nicknames[address];
	return typeof value === 'string' ? value : undefined;
}

function createNicknameStore() {
	const store = writable<Record<string, string>>(saved.read());
	const { subscribe, set, update } = store;

	const remove = (address: string) =>
		update((nicknames) => {
			const next = { ...nicknames };
			delete next[address];
			saved.write(next);
			return next;
		});

	return {
		subscribe,
		setNickname: (address: string, nickname: string) => {
			const trimmed = nickname.trim();
			if (!trimmed) {
				remove(address);
				return;
			}
			update((nicknames) => {
				const next = { ...nicknames, [address]: trimmed };
				saved.write(next);
				return next;
			});
		},
		removeNickname: remove,
		reset: () => {
			set({});
			saved.clear();
		}
	};
}

export const nicknames = createNicknameStore();
