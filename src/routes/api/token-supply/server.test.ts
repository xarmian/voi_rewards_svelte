import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('$lib/mimir', () => ({ mimirClient: mocks }));

import { GET } from './+server';

const mockIn = vi.fn();

function mockResult(result: { data: unknown; error: { message: string } | null }) {
	const builder = {
		select: () => builder,
		abortSignal: () => builder,
		in: (...args: unknown[]) => {
			mockIn(...args);
			return builder;
		},
		then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
			Promise.resolve(result).then(resolve, reject)
	};
	mocks.from.mockReturnValue(builder);
}

function row(tokenId: number) {
	return {
		contract_id: tokenId,
		symbol: `T${tokenId}`,
		decimals: 6,
		total_supply: '1000000'
	};
}

const event = (query = '') =>
	({ url: new URL(`https://example.test/api/token-supply${query}`) }) as never;

beforeEach(() => {
	mocks.from.mockReset();
	mockIn.mockReset();
});

it.each([
	['', 'tokenIds parameter is required'],
	['?tokenIds=', 'tokenIds parameter is required'],
	['?tokenIds=abc', 'tokenIds must be a comma-separated list of non-negative safe integers'],
	['?tokenIds=1,abc', 'tokenIds must be a comma-separated list of non-negative safe integers'],
	['?tokenIds=12abc', 'tokenIds must be a comma-separated list of non-negative safe integers']
])('rejects %j without querying the database', async (query, error) => {
	const response = await GET(event(query));
	expect(response.status).toBe(400);
	expect(await response.json()).toEqual({ error });
	expect(mocks.from).not.toHaveBeenCalled();
});

it('queries unique contract ids in first-seen order', async () => {
	mockResult({ data: [row(1), row(2)], error: null });

	const response = await GET(event('?tokenIds=1, 2,1'));

	expect(response.status).toBe(200);
	expect(mockIn).toHaveBeenCalledWith('contract_id', [1, 2]);
});

it('returns supplies and total with the same cache headers and no debug logging', async () => {
	mockResult({ data: [row(1), row(2)], error: null });
	const log = vi.spyOn(console, 'log').mockImplementation(() => {});

	const response = await GET(event('?tokenIds=1,2'));

	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe(
		'public, max-age=0, s-maxage=300, stale-while-revalidate=3600'
	);
	expect(await response.json()).toEqual({
		supplies: [
			{ tokenId: 1, symbol: 'T1', totalSupply: 1, decimals: 6 },
			{ tokenId: 2, symbol: 'T2', totalSupply: 1, decimals: 6 }
		],
		total: 2
	});
	expect(log).not.toHaveBeenCalled();
	log.mockRestore();
});

it('returns 404 when no rows match', async () => {
	mockResult({ data: [], error: null });

	const response = await GET(event('?tokenIds=1'));

	expect(response.status).toBe(404);
	expect(await response.json()).toEqual({
		error: 'No token supply data found for the requested token IDs'
	});
});

it('returns 500 when the database query fails', async () => {
	mockResult({ data: null, error: { message: 'boom' } });

	const response = await GET(event('?tokenIds=1'));

	expect(response.status).toBe(500);
	expect(await response.json()).toEqual({ error: 'Failed to fetch token supply data: boom' });
});
