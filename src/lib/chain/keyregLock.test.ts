import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropKeyregLock, loadKeyregLocks, lockKeyreg, resetKeyregLocks } from './keyregLock';

function stubStorage(values: Map<string, string>) {
	vi.stubGlobal('localStorage', {
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		removeItem: (key: string) => void values.delete(key)
	});
}
const txids = (account: string) => loadKeyregLocks(account).map((lock) => lock.txid);

describe('keyregLock', () => {
	const values = new Map<string, string>();
	beforeEach(() => {
		values.clear();
		stubStorage(values);
		resetKeyregLocks();
	});
	afterEach(() => vi.unstubAllGlobals());

	it('holds nothing for an account never locked', () => {
		expect(loadKeyregLocks('A')).toEqual([]);
	});

	it('locks each account separately', () => {
		lockKeyreg('A', 'TX1', 200, 'register');
		expect(txids('B')).toEqual([]);
		lockKeyreg('B', 'TX2', 300, 'register');
		expect(txids('A')).toEqual(['TX1']);
		expect(txids('B')).toEqual(['TX2']);
	});

	it('reset clears every lock', () => {
		lockKeyreg('A', 'TX1', 200, 'register');
		values.clear();
		resetKeyregLocks();
		expect(loadKeyregLocks('A')).toEqual([]);
	});

	it('keeps a registration and a going-offline lock of one account, and drops only the one named', () => {
		lockKeyreg('A', 'REGISTER', 200n, 'register');
		lockKeyreg('A', 'OFFLINE', 210n, 'offline');
		expect(loadKeyregLocks('A')).toEqual([
			{
				account: 'A',
				txid: 'REGISTER',
				lastValid: 200,
				action: 'register',
				createdAt: expect.any(Number)
			},
			{
				account: 'A',
				txid: 'OFFLINE',
				lastValid: 210,
				action: 'offline',
				createdAt: expect.any(Number)
			}
		]);
		dropKeyregLock('A', 'REGISTER');
		expect(txids('A')).toEqual(['OFFLINE']);
		expect([...values.keys()]).toEqual(['voirewards:pending-keyregs:A:OFFLINE']);
	});

	it('reads a lock back from storage after a module reload, and ignores malformed entries', async () => {
		lockKeyreg('A', 'TX1', 200, 'register');
		values.set('voirewards:pending-keyregs:A:BAD', '{"txid":"BAD"}');
		values.set('voirewards:pending-keyregs:A:WORSE', '{');
		vi.resetModules();
		const reloaded = await import('./keyregLock');
		expect(reloaded.loadKeyregLocks).not.toBe(loadKeyregLocks);
		expect(reloaded.loadKeyregLocks('A')).toMatchObject([
			{ account: 'A', txid: 'TX1', lastValid: 200, action: 'register' }
		]);
	});

	it('holds the lock in memory when storage throws', () => {
		const refuse = () => {
			throw new Error('storage refused');
		};
		vi.stubGlobal('localStorage', {
			get length() {
				return refuse();
			},
			key: refuse,
			getItem: refuse,
			setItem: refuse,
			removeItem: refuse
		});
		lockKeyreg('A', 'TX1', 200, 'register');
		expect(txids('A')).toEqual(['TX1']);
		dropKeyregLock('A', 'TX1');
		expect(txids('A')).toEqual([]);
	});
});
