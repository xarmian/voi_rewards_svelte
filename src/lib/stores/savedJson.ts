import { browser } from '$app/environment';

function storage(): Storage | undefined {
	if (!browser) return undefined;
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
}

/** JSON saved under `key`, with `parse` turning stored data into the value a store holds. */
export function savedJson<T>(key: string, parse: (value: unknown) => T) {
	return {
		read: (): T => {
			try {
				const saved = storage()?.getItem(key);
				return parse(saved ? JSON.parse(saved) : undefined);
			} catch {
				return parse(undefined);
			}
		},
		write: (value: T) => {
			try {
				storage()?.setItem(key, JSON.stringify(value));
			} catch {
				// A blocked or full store still keeps the in-memory value.
			}
		},
		clear: () => {
			try {
				storage()?.removeItem(key);
			} catch {
				// The in-memory reset has already happened.
			}
		}
	};
}
