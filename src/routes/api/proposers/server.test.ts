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
	it('follows a full page, stops on a short page and groups rounds across UTC midnight', async () => {
		fetcher.mockResolvedValueOnce(page(fullPage)).mockResolvedValueOnce(
			page([
				{ round: 1003, timestamp: midnight },
				{ round: 1001, timestamp: midnight - 1 },
				{ round: 1002, timestamp: midnight }
			])
		);
		const body = await get(proposals + '&start=2026-12-01');
		expect(fetcher).toHaveBeenCalledTimes(2);
		const [first, second] = fetcher.mock.calls.map(([input]) => new URL(String(input)));
		expect(first.origin + first.pathname).toBe(
			'https://mainnet-idx.voi.nodely.dev/v2/block-headers'
		);
		expect(Object.fromEntries(first.searchParams)).toEqual({
			proposers: wallet,
			'after-time': '2026-12-01T00:00:00Z',
			limit: '1000'
		});
		expect(Object.fromEntries(second.searchParams)).toEqual({
			...Object.fromEntries(first.searchParams),
			next: token
		});
		expect(Object.keys(body)).toEqual(['2026-12-01', '2026-12-02']);
		expect(body['2026-12-01']).toEqual(Array.from({ length: 1001 }, (_, i) => i + 1));
		expect(body['2026-12-02']).toEqual([1002, 1003]);
		expect(Object.values(body).flat()).toHaveLength(1003);
	});

	it('defaults to 29 days before today in UTC and omits empty days', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2027-01-03T00:01:00Z'));
		fetcher.mockResolvedValue(page([]));
		expect(await get(proposals)).toEqual({});
		const url = new URL(String(fetcher.mock.calls[0][0]));
		expect(url.searchParams.get('after-time')).toBe('2026-12-05T00:00:00Z');
	});

	it('stops on a full page without a continuation token', async () => {
		fetcher.mockResolvedValue(Response.json({ blocks: fullPage }));
		expect(Object.values(await get(proposals)).flat()).toHaveLength(1000);
		expect(fetcher).toHaveBeenCalledOnce();
	});

	it('shares the deadline across pages and discards results on timeout', async () => {
		vi.useFakeTimers();
		fetcher
			.mockImplementationOnce(async () => {
				vi.advanceTimersByTime(UPSTREAM_TIMEOUT_MS - 1);
				return page(fullPage);
			})
			.mockImplementationOnce(async () => {
				vi.advanceTimersByTime(1);
				return page([]);
			});
		expect(await get(proposals, 502, 'no-store')).toEqual({
			error: 'Upstream indexer unavailable'
		});
		expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true);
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

	it.each([1000, 1])('returns a count only if page 20 is short (%i blocks)', async (size) => {
		fetcher.mockImplementation(async () =>
			page(fetcher.mock.calls.length === 20 ? fullPage.slice(0, size) : fullPage)
		);
		if (size === 1000) {
			expect(await get(proposals, 422, 'no-store')).toEqual({
				error: 'Too many blocks since start; choose a later start date'
			});
		} else {
			expect(Object.values(await get(proposals)).flat()).toHaveLength(19001);
		}
		expect(fetcher).toHaveBeenCalledTimes(20);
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
