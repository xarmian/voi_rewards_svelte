import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPSTREAM_TIMEOUT_MS } from '$lib/server/fetchWithTimeout';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), abortSignal: vi.fn() }));
vi.mock('$lib/mimir', () => ({ mimirClient: { rpc: mocks.rpc } }));

const fetcher = vi.fn<typeof fetch>();
const wallet = 'A'.repeat(58);
const details = `action=walletDetails&wallet=${wallet}`;
const proposals = `action=proposals&wallet=${wallet}`;
const cache = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';
const summary = {
	total_blocks: 12,
	first_round: 31,
	last_round: 99,
	complete: true,
	stored_from: null
};
const unknownDetails = {
	total_blocks: null,
	first_block: null,
	last_block: null,
	last_vote_block: null,
	last_vote_timestamp: null,
	vote_count: null
};

beforeEach(() => {
	vi.resetAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal('fetch', fetcher);
	mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });
	mocks.abortSignal.mockResolvedValue({ data: [summary], error: null });
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

async function get(query: string, status = 200, policy = cache, signal?: AbortSignal) {
	const { GET } = await import('./+server');
	const url = new URL('https://example.test/api/proposers?' + query);
	const response = await GET({ url, request: new Request(url, { signal }) } as Parameters<
		typeof GET
	>[0]);
	expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
	expect(response.headers.get('Content-Type')).toContain('application/json');
	expect(response.status).toBe(status);
	expect(response.headers.get('Cache-Control')).toBe(policy);
	return response.json();
}

describe('walletDetails', () => {
	it('returns the six ordered fields with unknown vote data', async () => {
		const body = await get(details);
		expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_proposer_summary', {
			p_address: wallet
		});
		expect(Object.keys(body)).toEqual(Object.keys(unknownDetails));
		expect(body).toEqual({ ...unknownDetails, total_blocks: 12, first_block: 31, last_block: 99 });
	});

	it('converts string counts and rounds to numbers', async () => {
		mocks.abortSignal.mockResolvedValue({
			data: [{ ...summary, total_blocks: '12345', first_round: '1', last_round: '20000' }]
		});
		expect(await get(details)).toEqual({
			...unknownDetails,
			total_blocks: 12345,
			first_block: 1,
			last_block: 20000
		});
	});

	it('keeps zero blocks and null rounds for an empty history', async () => {
		mocks.abortSignal.mockResolvedValue({
			data: [{ ...summary, total_blocks: 0, first_round: null, last_round: null }]
		});
		expect(await get(details)).toEqual({ ...unknownDetails, total_blocks: 0 });
	});

	it('keeps only the last block for incomplete history', async () => {
		mocks.abortSignal.mockResolvedValue({ data: [{ ...summary, complete: false }] });
		expect(await get(details, 200, 'no-store')).toEqual({ ...unknownDetails, last_block: 99 });
	});

	it.each([
		['an error', { data: null, error: { message: 'unavailable' } }],
		['an empty result', { data: [] }],
		['a missing result', { data: null }],
		['a non-finite count', { data: [{ ...summary, total_blocks: 'Infinity' }] }],
		['an abort', new DOMException('Aborted', 'AbortError')]
	])('logs once and returns unknown details for %s', async (_, result) => {
		if (result instanceof Error) mocks.abortSignal.mockRejectedValue(result);
		else mocks.abortSignal.mockResolvedValue(result);
		expect(await get(details, 200, 'no-store')).toEqual(unknownDetails);
		expect(console.error).toHaveBeenCalledOnce();
	});

	it('combines caller cancellation with the upstream timeout', async () => {
		const controller = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout');
		await get(details, 200, cache, controller.signal);
		expect(timeout).toHaveBeenCalledWith(UPSTREAM_TIMEOUT_MS);
		const signal = mocks.abortSignal.mock.calls[0][0] as AbortSignal;
		expect(signal.aborted).toBe(false);
		controller.abort();
		expect(signal.aborted).toBe(true);
	});
});

const midnight = Date.parse('2026-12-02T00:00:00Z') / 1000;
const fullPage = Array.from({ length: 1000 }, (_, i) => ({
	round: i + 1,
	timestamp: midnight - 1
}));
const token = 'idyFAQAAAAA=';
function page(blocks: unknown[]) {
	return Response.json({ blocks, 'next-token': token });
}

describe('proposals', () => {
	it('follows short pages until an empty page and groups rounds across UTC midnight', async () => {
		fetcher
			.mockResolvedValueOnce(
				page([
					{ round: 5, timestamp: midnight },
					{ round: 1, timestamp: midnight - 1 },
					{ round: 4, timestamp: midnight }
				])
			)
			.mockResolvedValueOnce(Response.json({ blocks: fullPage.slice(1, 3), 'next-token': 'last' }))
			.mockResolvedValueOnce(page([]));
		const body = await get(proposals + '&start=2026-12-01');
		expect(fetcher).toHaveBeenCalledTimes(3);
		const [first, second, third] = fetcher.mock.calls.map(([input]) => new URL(String(input)));
		expect(first.origin + first.pathname).toBe(
			'https://mainnet-idx.voi.nodely.dev/v2/block-headers'
		);
		expect(Object.fromEntries(first.searchParams)).toEqual({
			proposers: wallet,
			'after-time': '2026-11-30T23:59:59Z',
			limit: '1000'
		});
		expect(Object.fromEntries(second.searchParams)).toEqual({
			...Object.fromEntries(first.searchParams),
			next: token
		});
		expect(third.searchParams.get('next')).toBe('last');
		expect(Object.keys(body)).toEqual(['2026-12-01', '2026-12-02']);
		expect(body['2026-12-01']).toEqual([1, 2, 3]);
		expect(body['2026-12-02']).toEqual([4, 5]);
	});

	it('defaults to 29 days before today in UTC and omits empty days', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2027-01-03T00:01:00Z'));
		fetcher.mockResolvedValue(page([]));
		expect(await get(proposals)).toEqual({});
		const url = new URL(String(fetcher.mock.calls[0][0]));
		expect(url.searchParams.get('after-time')).toBe('2026-12-04T23:59:59Z');
	});

	it('counts a block at the first second of start and none before it', async () => {
		fetcher.mockResolvedValueOnce(
			page([
				{ round: 7, timestamp: midnight - 1 },
				{ round: 8, timestamp: midnight }
			])
		);
		fetcher.mockResolvedValueOnce(page([]));
		expect(await get(proposals + '&start=2026-12-02')).toEqual({ '2026-12-02': [8] });
		const url = new URL(String(fetcher.mock.calls[0][0]));
		expect(url.searchParams.get('after-time')).toBe('2026-12-01T23:59:59Z');
	});

	it.each([
		{ size: 1000, next: undefined },
		{ size: 3, next: undefined },
		{ size: 3, next: null },
		{ size: 3, next: '' }
	])('stops after $size blocks with next-token $next', async ({ size, next }) => {
		fetcher.mockResolvedValue(
			Response.json({ blocks: fullPage.slice(0, size), 'next-token': next })
		);
		expect(Object.values(await get(proposals + '&start=2026-12-01')).flat()).toHaveLength(size);
		expect(fetcher).toHaveBeenCalledOnce();
	});

	it('bounds each page, body included, by the upstream timeout', async () => {
		const deadline = vi.spyOn(await import('$lib/server/fetchWithTimeout'), 'withDeadline');
		fetcher.mockResolvedValueOnce(page(fullPage)).mockResolvedValueOnce(page([]));
		await get(proposals);
		expect(deadline.mock.calls.map(([, ms]) => ms)).toEqual([
			15_000,
			UPSTREAM_TIMEOUT_MS,
			UPSTREAM_TIMEOUT_MS
		]);
	});

	it('cuts off a page whose body stalls after 5000 ms', async () => {
		vi.useFakeTimers();
		fetcher.mockResolvedValue(new Response(new ReadableStream({ start() {} })));
		const pending = get(proposals, 502, 'no-store');
		await vi.dynamicImportSettled();
		await vi.advanceTimersByTimeAsync(4999);
		const signal = fetcher.mock.calls[0][1]?.signal;
		expect(signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(signal?.aborted).toBe(true);
		expect(await pending).toEqual({ error: 'Upstream indexer unavailable' });
	});

	it('cuts off a stalled page fetch after 5000 ms', async () => {
		vi.useFakeTimers();
		fetcher.mockImplementation(() => new Promise(() => {}));
		const pending = get(proposals, 502, 'no-store');
		await vi.dynamicImportSettled();
		await vi.advanceTimersByTimeAsync(4999);
		const signal = fetcher.mock.calls[0][1]?.signal;
		expect(signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(signal?.aborted).toBe(true);
		expect(await pending).toEqual({ error: 'Upstream indexer unavailable' });
	});

	it('discards completed pages at the 15000 ms overall deadline', async () => {
		vi.useFakeTimers();
		fetcher.mockImplementation(
			() =>
				new Promise((resolve) => {
					setTimeout(() => resolve(page(fullPage)), 4000);
				})
		);
		const pending = get(proposals, 502, 'no-store');
		await vi.dynamicImportSettled();
		await vi.advanceTimersByTimeAsync(14_999);
		expect(fetcher).toHaveBeenCalledTimes(4);
		const signal = fetcher.mock.calls[3][1]?.signal;
		expect(signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(signal?.aborted).toBe(true);
		expect(await pending).toEqual({ error: 'Upstream indexer unavailable' });
	});

	it('cancels the indexer request when the caller aborts', async () => {
		const controller = new AbortController();
		fetcher.mockImplementation(async (_, init) => {
			controller.abort();
			init?.signal?.throwIfAborted();
			return page([]);
		});
		expect(await get(proposals, 502, 'no-store', controller.signal)).toEqual({
			error: 'Upstream indexer unavailable'
		});
	});

	it('rejects a continuation after 10 nonempty pages without returning partial results', async () => {
		fetcher.mockImplementation(async () => page(fullPage));
		expect(await get(proposals, 422, 'no-store')).toEqual({
			error: 'Too many blocks since start; choose a later start date'
		});
		expect(fetcher).toHaveBeenCalledTimes(10);
	});

	it.each([
		{ last: 'full without a token', response: Response.json({ blocks: fullPage }), count: 10000 },
		{ last: 'empty with a token', response: page([]), count: 9000 }
	])('returns all rounds when page 10 is $last', async ({ response, count }) => {
		for (let i = 0; i < 9; i++) fetcher.mockResolvedValueOnce(page(fullPage));
		fetcher.mockResolvedValueOnce(response);
		expect(Object.values(await get(proposals + '&start=2026-12-01')).flat()).toHaveLength(count);
		expect(fetcher).toHaveBeenCalledTimes(10);
	});

	it.each([
		['a server error', new Response(null, { status: 500 })],
		['invalid JSON', new Response('{')],
		['a malformed page', Response.json({ blocks: {} })],
		['a missing round', page([{ timestamp: midnight }])],
		['a fractional round', page([{ round: 1.5, timestamp: midnight }])],
		['a missing timestamp', page([{ round: 1 }])]
	])('discards earlier pages on %s', async (_, response) => {
		fetcher.mockResolvedValueOnce(page(fullPage)).mockResolvedValueOnce(response);
		expect(await get(proposals, 502, 'no-store')).toEqual({
			error: 'Upstream indexer unavailable'
		});
	});
});

describe('query validation', () => {
	const gone = 'This action is no longer available';
	const badWallet = 'wallet must be a 58-character Voi address';
	const badStart = 'start must be a date in YYYY-MM-DD form';
	it.each([
		['', 410, gone],
		['action=epoch-detail', 410, gone],
		['action=WALLETDETAILS', 410, gone],
		['action=proposals&start=bad', 400, badWallet],
		[`action=walletDetails&wallet=${wallet.toLowerCase()}`, 400, badWallet],
		[details.slice(0, -1), 400, badWallet],
		['action=a&action=b', 400, 'Duplicate parameter: action'],
		[details + '&wallet=B', 400, 'Duplicate parameter: wallet'],
		[details + '&start=a&start=b', 400, 'Duplicate parameter: start'],
		[proposals + '&start=2026-13-01', 400, badStart],
		[proposals + '&start=2026-02-30', 400, badStart],
		[proposals + '&start=20261201', 400, badStart],
		[proposals + '&start=', 400, badStart]
	])('rejects "%s" before any upstream request', async (query, status, error) => {
		expect(await get(query, status, 'no-store')).toEqual({ error });
		expect(mocks.rpc).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('ignores unrelated parameters even when repeated', async () => {
		expect(await get(details + '&foo=1&foo=2')).toHaveProperty('total_blocks', 12);
	});
});
