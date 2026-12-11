import { get as getValue, writable } from 'svelte/store';
import { browser } from '$app/environment';

const STORAGE_KEY = 'wallet_nicknames';

function storage(): Storage | undefined {
	try {
		if (!browser && typeof localStorage === 'undefined') return undefined;
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
}

function read(): Record<string, string> {
	try {
		const saved = storage()?.getItem(STORAGE_KEY);
		if (!saved) return {};
		const parsed: unknown = JSON.parse(saved);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		return Object.fromEntries(
			Object.entries(parsed).filter(
				(entry): entry is [string, string] => typeof entry[1] === 'string'
			)
		);
	} catch {
		return {};
	}
}

function write(nicknames: Record<string, string>) {
	try {
		storage()?.setItem(STORAGE_KEY, JSON.stringify(nicknames));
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

/** Only an own string property counts, so prototype names never become nicknames. */
export function nicknameOf(
	nicknames: Record<string, string> | null | undefined,
	address: string
): string | undefined {
	if (!nicknames || !Object.prototype.hasOwnProperty.call(nicknames, address)) return undefined;
	const value = nicknames[address];
	return typeof value === 'string' ? value : undefined;
}

export const nicknameFor = nicknameOf;
export const lookupNickname = nicknameOf;

function createNicknameStore() {
	const store = writable<Record<string, string>>(read());
	const { subscribe, set, update } = store;

	const remove = (address: string) =>
		update((nicknames) => {
			const next = { ...nicknames };
			delete next[address];
			write(next);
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
				write(next);
				return next;
			});
		},
		removeNickname: remove,
		getNickname: (address: string) => nicknameOf(getValue(store), address),
		lookup: (address: string) => nicknameOf(getValue(store), address),
		reset: () => {
			set({});
			clear();
		}
	};
}

export const nicknames = createNicknameStore();
