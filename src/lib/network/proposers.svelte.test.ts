import { afterEach, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';
import { createProposerWeek, PROPOSER_LIMIT } from './proposers.svelte';

vi.mock('$lib/utils/algod', () => ({ algodClient: {} }));

const A = 'A'.repeat(58);
const B = 'B'.repeat(58);
const row = (proposer: string): ProposerBlockRewardWeek => ({
	proposer,
	blocks: 10,
	rewardedBlocks: 8,
	amount: 40_000_000,
	daysCounted: 7
});
type Rows = ProposerBlockRewardWeek[];
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (cause: Error) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}
let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	dispose = undefined;
	flushSync();
});
async function settle() {
	for (let i = 0; i < 12; i++) await Promise.resolve();
	flushSync();
}
function start(getEpoch: () => number, deps: Parameters<typeof createProposerWeek>[1]) {
	let week!: ReturnType<typeof createProposerWeek>;
	dispose = $effect.root(() => {
		week = createProposerWeek(getEpoch, deps);
	});
	flushSync();
	return week;
}
const noNames = async () => [];

it('never shows an earlier week’s rows under a later choice', async () => {
	let epoch = $state(111);
	const reads: Record<number, ReturnType<typeof deferred<Rows>>> = {
		109: deferred(),
		110: deferred(),
		111: deferred()
	};
	const load = vi.fn((epoch: number) => reads[epoch].promise);
	const week = start(() => epoch, { load, lookup: noNames });
	expect(week.source).toEqual({ state: 'loading' });
	reads[111].resolve([row(A)]);
	await settle();
	expect(week.source.value).toEqual([row(A)]);

	// The new choice hides the old rows at once, before any effect has run.
	epoch = 110;
	expect(week.source).toEqual({ state: 'loading' });
	flushSync();
	epoch = 109;
	flushSync();
	reads[109].resolve([row(B)]);
	await settle();
	expect(week.source.value).toEqual([row(B)]);
	reads[110].resolve([row(A)]);
	await settle();
	expect(week.source.value).toEqual([row(B)]);
	expect(load.mock.calls.map((call) => call.slice(0, 3))).toEqual([
		[111, PROPOSER_LIMIT, false],
		[110, PROPOSER_LIMIT, false],
		[109, PROPOSER_LIMIT, false]
	]);
	expect(PROPOSER_LIMIT).toBe(500);
});

it('reads again only when the epoch number changes', async () => {
	let chosen = $state.raw({ epoch: 111 });
	const load = vi.fn(async (epoch: number) => [row(epoch === 111 ? A : B)]);
	const week = start(() => chosen.epoch, { load, lookup: noNames });
	await settle();
	expect(load).toHaveBeenCalledOnce();

	chosen = { epoch: 111 };
	flushSync();
	await settle();
	expect(load).toHaveBeenCalledOnce();
	expect(week.source).toMatchObject({ state: 'ready', value: [row(A)] });

	chosen = { epoch: 110 };
	flushSync();
	await settle();
	expect(load).toHaveBeenCalledTimes(2);
	expect(load).toHaveBeenLastCalledWith(110, PROPOSER_LIMIT, false);
	expect(week.source).toMatchObject({ state: 'ready', value: [row(B)] });
});

it('drops a late failure of an earlier week', async () => {
	let epoch = $state(111);
	const first = deferred<Rows>();
	const week = start(() => epoch, {
		load: (epoch) => (epoch === 111 ? first.promise : Promise.resolve([row(B)])),
		lookup: noNames
	});
	epoch = 110;
	flushSync();
	await settle();
	first.reject(new Error('late'));
	await settle();
	expect(week.source).toMatchObject({ state: 'ready', value: [row(B)] });
});

it('reports an error, an empty week and a forced retry', async () => {
	const load = vi
		.fn<(epoch: number, limit: number, force?: boolean) => Promise<Rows>>()
		.mockRejectedValueOnce(new Error('down'))
		.mockResolvedValueOnce([]);
	const week = start(() => 111, { load, lookup: noNames });
	await settle();
	expect(week.source.state).toBe('error');
	week.retry();
	await settle();
	expect(load).toHaveBeenLastCalledWith(111, PROPOSER_LIMIT, true);
	expect(week.source.state).toBe('empty');
});

it('loads names after the rows and keeps only plain enVoi names', async () => {
	const names = deferred<{ address: string; name: string }[]>();
	const lookup = vi.fn(() => names.promise);
	const week = start(() => 111, { load: async () => [row(A), row(B)], lookup });
	await settle();
	expect(week.source.state).toBe('ready');
	expect(week.names).toEqual({});
	expect(lookup).toHaveBeenCalledWith([A, B]);
	names.resolve([
		{ address: A, name: 'alpha.voi' },
		{ address: B, name: '<b>beta</b>.voi' }
	]);
	await settle();
	expect(week.names).toEqual({ [A]: 'alpha.voi' });
});

it('keeps the rows when the name lookup fails', async () => {
	const week = start(() => 111, {
		load: async () => [row(A)],
		lookup: async () => {
			throw new Error('names down');
		}
	});
	await settle();
	expect(week.names).toEqual({});
	expect(week.source).toMatchObject({ state: 'ready', value: [row(A)] });
});
