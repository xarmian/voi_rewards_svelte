import { afterEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$app/environment', () => ({ browser: true }));

const KEY = 'wallet_nicknames';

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
	return import('./nicknames');
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

it('reads saved nicknames and drops entries that are not strings', async () => {
	const { storage } = memory({
		[KEY]: JSON.stringify({ A: 'alpha', B: 2, C: null, D: 'delta' })
	});
	const { nicknames } = await load(storage);
	expect(get(nicknames)).toEqual({ A: 'alpha', D: 'delta' });
});

it.each([
	['not JSON', 'oops'],
	['an array', '["A"]'],
	['null', 'null'],
	['a string', '"A"'],
	['a number', '1']
])('starts empty when saved data is %s', async (_, saved) => {
	const { storage } = memory({ [KEY]: saved });
	const { nicknames } = await load(storage);
	expect(get(nicknames)).toEqual({});
});

it('starts empty when reading storage throws', async () => {
	const { storage } = memory();
	vi.mocked(storage.getItem).mockImplementation(() => {
		throw new Error('blocked');
	});
	const { nicknames } = await load(storage);
	expect(get(nicknames)).toEqual({});
});

it('trims a nickname, and a blank one removes the entry', async () => {
	const { storage, data } = memory();
	const { nicknames } = await load(storage);
	nicknames.setNickname('A', '  Alpha node  ');
	expect(get(nicknames)).toEqual({ A: 'Alpha node' });
	expect(JSON.parse(data.get(KEY)!)).toEqual({ A: 'Alpha node' });
	nicknames.setNickname('A', '   ');
	expect(get(nicknames)).toEqual({});
	expect(JSON.parse(data.get(KEY)!)).toEqual({});
});

it('keeps the in-memory change when writing storage throws', async () => {
	const { storage } = memory();
	const { nicknames } = await load(storage);
	vi.mocked(storage.setItem).mockImplementation(() => {
		throw new Error('full');
	});
	expect(() => nicknames.setNickname('A', 'alpha')).not.toThrow();
	expect(get(nicknames)).toEqual({ A: 'alpha' });
	expect(() => nicknames.removeNickname('A')).not.toThrow();
	expect(get(nicknames)).toEqual({});
});

it('resets memory and storage even when removing throws', async () => {
	const { storage, data } = memory({ [KEY]: JSON.stringify({ A: 'alpha' }) });
	const { nicknames } = await load(storage);
	vi.mocked(storage.removeItem).mockImplementation(() => {
		throw new Error('blocked');
	});
	expect(() => nicknames.reset()).not.toThrow();
	expect(get(nicknames)).toEqual({});
	expect(data.has(KEY)).toBe(true);
});

it('does not look up an inherited object property', async () => {
	const { storage } = memory({ [KEY]: JSON.stringify({ A: 'alpha' }) });
	const { nicknames, nicknameOf } = await load(storage);
	expect(nicknames.getNickname('A')).toBe('alpha');
	expect(nicknames.getNickname('toString')).toBeUndefined();
	expect(nicknames.getNickname('constructor')).toBeUndefined();
	expect(nicknameOf(get(nicknames), 'toString')).toBeUndefined();
	expect(nicknameOf(get(nicknames), 'A')).toBe('alpha');
});
