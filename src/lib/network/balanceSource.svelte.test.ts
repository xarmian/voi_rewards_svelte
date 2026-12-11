import { expect, it, vi } from 'vitest';
import { createBalanceSource } from './balanceSource.svelte';

const A = 'A'.repeat(58);
const B = 'B'.repeat(58);

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (cause: Error) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

async function settle() {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

it('reads only when details open and keeps a successful balance', async () => {
	const load = vi.fn(async () => 12.5);
	const balances = createBalanceSource(load);
	expect(balances.values).toEqual({});
	balances.open(A);
	expect(load).toHaveBeenCalledWith(A);
	expect(balances.values[A]).toBe('loading');
	await settle();
	expect(balances.values[A]).toBe(12.5);
	balances.open(A);
	expect(load).toHaveBeenCalledTimes(1);
});

it('retries an unavailable balance when the row opens again', async () => {
	const load = vi
		.fn<() => Promise<number>>()
		.mockRejectedValueOnce(new Error('down'))
		.mockResolvedValueOnce(8);
	const balances = createBalanceSource(load);
	balances.open(A);
	await settle();
	expect(balances.values[A]).toBe('error');
	balances.open(A);
	expect(load).toHaveBeenCalledTimes(2);
	await settle();
	expect(balances.values[A]).toBe(8);
});

it('keeps one address isolated from another', async () => {
	const load = vi.fn(async (address: string) => (address === A ? 1 : 2));
	const balances = createBalanceSource(load);
	balances.open(A);
	balances.open(B);
	await settle();
	expect(balances.values).toEqual({ [A]: 1, [B]: 2 });
});

it('ignores a late answer from an older read of the same row', async () => {
	const first = deferred<number>();
	const second = deferred<number>();
	const load = vi
		.fn<() => Promise<number>>()
		.mockReturnValueOnce(first.promise)
		.mockReturnValueOnce(second.promise);
	const balances = createBalanceSource(load);
	balances.open(A);
	balances.open(A);
	second.resolve(20);
	await settle();
	expect(balances.values[A]).toBe(20);
	first.resolve(10);
	await settle();
	expect(balances.values[A]).toBe(20);
});

it('ignores a late failure from an older read of the same row', async () => {
	const first = deferred<number>();
	const second = deferred<number>();
	const load = vi
		.fn<() => Promise<number>>()
		.mockReturnValueOnce(first.promise)
		.mockReturnValueOnce(second.promise);
	const balances = createBalanceSource(load);
	balances.open(A);
	balances.open(A);
	second.resolve(20);
	await settle();
	first.reject(new Error('late'));
	await settle();
	expect(balances.values[A]).toBe(20);
});
