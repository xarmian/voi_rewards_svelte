import { afterEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$app/environment', () => ({ browser: true }));

const KEY = 'favoriteWallets';

function memory(initial: Record<string, string> = {}) {
	const data = new Map(Object.entries(initial));
	const storage = {
		getItem: vi.fn((key: string) => data.get(key) ?? null),
		setItem: vi.fn((key: string, value: string) => {
			data.set(key, value);
		}),
		removeItem: vi.fn((key: string) => {
			data.delete(key);
		}),
		clear: vi.fn(() => data.clear()),
		key: vi.fn((index: number) => [...data.keys()][index] ?? null),
		get length() {
			return data.size;
		}
	};
	return { storage: storage as unknown as Storage, data };
}

async function load(storage: Storage) {
	vi.resetModules();
	vi.stubGlobal('localStorage', storage);
	return import('./favorites');
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

it('reads saved favourites and drops entries that are not strings', async () => {
	const { storage } = memory({ [KEY]: JSON.stringify(['A', 2, null, 'B', {}]) });
	const { favorites } = await load(storage);
	expect(get(favorites)).toEqual(['A', 'B']);
});

it.each([
	['not JSON', 'oops'],
	['not an array', '{"A":true}'],
	['null', 'null']
])('starts empty when saved data is %s', async (_, saved) => {
	const { storage } = memory({ [KEY]: saved });
	const { favorites } = await load(storage);
	expect(get(favorites)).toEqual([]);
});

it('starts empty when reading storage throws', async () => {
	const { storage } = memory();
	vi.mocked(storage.getItem).mockImplementation(() => {
		throw new Error('blocked');
	});
	const { favorites } = await load(storage);
	expect(get(favorites)).toEqual([]);
});

it('toggles in the store and in storage', async () => {
	const { storage, data } = memory({ [KEY]: JSON.stringify(['A']) });
	const { favorites } = await load(storage);
	favorites.toggle('A');
	favorites.toggle('B');
	expect(get(favorites)).toEqual(['B']);
	expect(JSON.parse(data.get(KEY)!)).toEqual(['B']);
});

it('keeps the in-memory change when writing storage throws', async () => {
	const { storage } = memory();
	const { favorites } = await load(storage);
	vi.mocked(storage.setItem).mockImplementation(() => {
		throw new Error('full');
	});
	favorites.toggle('A');
	expect(get(favorites)).toEqual(['A']);
});

it('resets memory and storage even when removing throws', async () => {
	const { storage, data } = memory({ [KEY]: JSON.stringify(['A']) });
	const { favorites } = await load(storage);
	vi.mocked(storage.removeItem).mockImplementation(() => {
		throw new Error('blocked');
	});
	expect(() => favorites.reset()).not.toThrow();
	expect(get(favorites)).toEqual([]);
	expect(data.has(KEY)).toBe(true);
});
