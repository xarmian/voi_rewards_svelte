import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), equivalents: vi.fn() }));
vi.mock('$lib/mimir', () => ({ mimirClient: { from: mocks.from } }));
vi.mock('$lib/tokens/equivalents', () => ({ getTokenEquivalents: mocks.equivalents }));

import { GET } from './+server';

function query(data: unknown, error: unknown = null) {
	const result = Promise.resolve({ data, error });
	const builder = {
		select: () => builder,
		abortSignal: () => builder,
		eq: () => builder,
		ilike: () => builder,
		limit: () => builder,
		single: () => result,
		then: result.then.bind(result)
	};
	return builder;
}

const notFound = () => query(null, { code: 'PGRST116' });
const event = (search = '') =>
	({ url: new URL(`https://example.test/api/token-info${search}`) }) as never;

beforeEach(() => {
	vi.resetAllMocks();
	mocks.equivalents.mockResolvedValue({ ids: [], failed: false });
	mocks.from.mockImplementation(notFound);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('/api/token-info ids', () => {
	it.each(['abc', '-1', '1.5', '9007199254740992', ' 1', '1 '])(
		'rejects tokenId=%j without querying the database',
		async (value) => {
			const response = await GET(event(`?tokenId=${encodeURIComponent(value)}`));
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({
				error: 'tokenId must be a non-negative safe integer'
			});
			expect(mocks.from).not.toHaveBeenCalled();
		}
	);

	it('rejects an invalid tokenId even when a valid symbol is present', async () => {
		const response = await GET(event('?tokenId=abc&symbol=VOI'));
		expect(response.status).toBe(400);
		expect(mocks.from).not.toHaveBeenCalled();
	});

	it('keeps the required-parameter error when neither id nor symbol is usable', async () => {
		for (const search of ['', '?tokenId=', '?symbol=']) {
			const response = await GET(event(search));
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: 'tokenId or symbol is required' });
		}
		expect(mocks.from).not.toHaveBeenCalled();
	});

	it('still answers by symbol when tokenId is empty', async () => {
		const response = await GET(event('?tokenId=&symbol=VOI'));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ info: { tokenId: 0, symbol: 'VOI' } });
	});

	it('still answers for VOI by tokenId 0', async () => {
		const response = await GET(event('?tokenId=0'));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ info: { tokenId: 0, type: 'VOI' } });
		expect(response.headers.get('Cache-Control')).toBe(
			'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400'
		);
		expect(mocks.from).not.toHaveBeenCalled();
	});

	it('still answers for a valid token id', async () => {
		mocks.from.mockImplementationOnce(() =>
			query({
				contract_id: 123,
				symbol: 'TEST',
				decimals: 6,
				image_url: null,
				algo_asset_id: null
			})
		);
		mocks.equivalents.mockResolvedValue({ ids: [456], failed: false });
		const response = await GET(event('?tokenId=123'));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			info: { tokenId: 123, symbol: 'TEST', type: 'ARC200', equivalents: [456] }
		});
		expect(mocks.from).toHaveBeenCalledWith('arc200_contracts');
	});

	it('still answers by symbol', async () => {
		mocks.from.mockImplementationOnce(() =>
			query([{ contract_id: 123, symbol: 'TEST', decimals: 6, image_url: null }])
		);
		const response = await GET(event('?symbol=TEST'));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ info: { tokenId: 123, symbol: 'TEST' } });
	});

	it('keeps the upstream failure answer for a valid token id', async () => {
		mocks.from.mockImplementation(() => {
			throw new Error('boom');
		});
		const response = await GET(event('?tokenId=123'));
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: 'boom' });
	});
});
