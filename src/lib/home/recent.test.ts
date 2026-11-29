import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { createRecentBlocks, latest, type RecentState } from './recent';
import { config } from '$lib/config';

const INDEXER = 'https://mainnet-idx.voi.nodely.dev';

class Visibility extends EventTarget {
	visibilityState: DocumentVisibilityState = 'visible';
	change(state: DocumentVisibilityState) {
		this.visibilityState = state;
		this.dispatchEvent(new Event('visibilitychange'));
	}
}
const blocks = Array.from({ length: 10 }, (_, n) => ({
	proposer: `p${n}`,
	block: n,
	timestamp: new Date(n * 1000).toISOString()
}));
/** A valid 58-character proposer address for round `round`. */
const proposer = (round: number) => String.fromCharCode(65 + (round % 26)).repeat(58);
const roundOf = (url: string) => Number(url.match(/\/v2\/blocks\/(\d+)\?header-only=true$/)?.[1]);
const header = (round: number) =>
	Response.json({ round, proposer: proposer(round), timestamp: 1_700_000_000 + round });
/** An indexer whose health reports `tip`; `missing` rounds answer 404. */
function indexer(tip: number, missing: number[] = []) {
	return vi.fn<typeof globalThis.fetch>(async (input) => {
		const url = String(input);
		if (url === `${INDEXER}/health`) return Response.json({ round: tip });
		const round = roundOf(url);
		if (!round || missing.includes(round)) return new Response(null, { status: 404 });
		return header(round);
	});
}
const healthCalls = (fetch: ReturnType<typeof indexer>) =>
	fetch.mock.calls.filter(([url]) => String(url) === `${INDEXER}/health`).length;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
test('latest chooses the five newest without mutating the response', () => {
	assert.deepEqual(
		latest(blocks).map((b) => b.block),
		[9, 8, 7, 6, 5]
	);
	assert.equal(blocks[0].block, 0);
});
test('polls indexer health then five header-only rounds', async () => {
	const fetch = indexer(100);
	const store = createRecentBlocks({ fetch, document: new Visibility(), now: () => 42 });
	let state!: RecentState;
	const unsubscribe = store.subscribe((value) => {
		state = value;
	});
	await vi.advanceTimersByTimeAsync(0);
	const urls = fetch.mock.calls.map(([url]) => String(url));
	assert.deepEqual(urls, [
		`${INDEXER}/health`,
		...[100, 99, 98, 97, 96].map((round) => `${INDEXER}/v2/blocks/${round}?header-only=true`)
	]);
	assert.equal(
		urls.some((url) => url.startsWith(config.proposalApiBaseUrl)),
		false
	);
	const signals = fetch.mock.calls.map(([, init]) => init?.signal);
	assert.ok(signals[0] instanceof AbortSignal);
	assert.ok(signals.every((signal) => signal === signals[0]));
	assert.deepEqual(state, {
		blocks: [100, 99, 98, 97, 96].map((round) => ({
			block: round,
			proposer: proposer(round),
			timestamp: new Date((1_700_000_000 + round) * 1000).toISOString()
		})),
		error: false,
		lastSuccess: 42
	});
	unsubscribe();
});
test('a 404 round is skipped; all failing keeps the last success', async () => {
	const fetch = indexer(100, [100]);
	const store = createRecentBlocks({ fetch, document: new Visibility(), now: Date.now });
	let state!: RecentState;
	const unsubscribe = store.subscribe((value) => {
		state = value;
	});
	await vi.advanceTimersByTimeAsync(0);
	assert.deepEqual(
		state.blocks?.map((block) => block.block),
		[99, 98, 97, 96]
	);
	assert.equal(state.error, false);
	const success = state;
	fetch.mockImplementation(async (input) =>
		String(input).endsWith('/health')
			? Response.json({ round: 200 })
			: new Response(null, { status: 404 })
	);
	await vi.advanceTimersByTimeAsync(30000);
	assert.equal(healthCalls(fetch), 2);
	assert.equal(state.error, true);
	assert.deepEqual(state.blocks, success.blocks);
	assert.equal(state.lastSuccess, success.lastSuccess);
	unsubscribe();
});
test('a header without a valid proposer address or timestamp is dropped', async () => {
	const fetch = indexer(100);
	fetch.mockImplementation(async (input) => {
		const url = String(input);
		if (url.endsWith('/health')) return Response.json({ round: 100 });
		const round = roundOf(url);
		if (round === 99) return Response.json({ round, proposer: 'short', timestamp: 1 });
		if (round === 98) return Response.json({ round, timestamp: 1 });
		if (round === 97) return Response.json({ round, proposer: proposer(round) });
		return header(round);
	});
	const store = createRecentBlocks({ fetch, document: new Visibility(), now: Date.now });
	let state!: RecentState;
	const unsubscribe = store.subscribe((value) => {
		state = value;
	});
	await vi.advanceTimersByTimeAsync(0);
	assert.deepEqual(
		state.blocks?.map((block) => block.block),
		[100, 96]
	);
	unsubscribe();
});
test('subscribe polls once; the next timer starts only after settlement; hide and unsubscribe stop polls', async () => {
	const document = new Visibility();
	let resolve!: (r: Response) => void;
	const fetch = indexer(100);
	fetch.mockImplementation(async (input) => {
		const url = String(input);
		if (!url.endsWith('/health')) return header(roundOf(url));
		return new Promise((r) => {
			resolve = r;
		});
	});
	const store = createRecentBlocks({ fetch, document, now: Date.now });
	let state: RecentState | undefined;
	const unsubscribe = store.subscribe((value) => {
		state = value;
	});
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(healthCalls(fetch), 1);
	await vi.advanceTimersByTimeAsync(90000);
	assert.equal(healthCalls(fetch), 1);
	resolve(Response.json({ round: 100 }));
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(state?.blocks?.length, 5);
	await vi.advanceTimersByTimeAsync(29999);
	assert.equal(healthCalls(fetch), 1);
	document.change('hidden');
	await vi.advanceTimersByTimeAsync(60000);
	assert.equal(healthCalls(fetch), 1);
	document.change('visible');
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(healthCalls(fetch), 2);
	unsubscribe();
	resolve(Response.json({ round: 100 }));
	await vi.advanceTimersByTimeAsync(90000);
	document.change('hidden');
	document.change('visible');
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(healthCalls(fetch), 2);
});
test('hidden subscription waits for visibility and a failure keeps the last success', async () => {
	const document = new Visibility();
	document.change('hidden');
	const fetch = indexer(100);
	const store = createRecentBlocks({ fetch, document, now: Date.now });
	let state!: RecentState;
	const unsubscribe = store.subscribe((value) => {
		state = value;
	});
	await vi.advanceTimersByTimeAsync(60000);
	assert.equal(fetch.mock.calls.length, 0);
	document.change('visible');
	await vi.advanceTimersByTimeAsync(0);
	const success = state;
	assert.equal(success.blocks?.length, 5);
	fetch.mockRejectedValue(new Error('offline'));
	await vi.advanceTimersByTimeAsync(30000);
	assert.equal(state.error, true);
	assert.deepEqual(state.blocks, success.blocks);
	assert.equal(state.lastSuccess, success.lastSuccess);
	unsubscribe();
});
