import { expect, it, vi } from 'vitest';
import { load } from './+page';

it('loads VOI/USD history for VOI but skips it for another token with empty markets', async () => {
	const points = [{ time: '2026-01-01', value: 0.001 }];
	const fetcher = vi.fn(async (path: string) => {
		if (path.startsWith('/api/price-history')) return Response.json(points);
		if (path.startsWith('/api/markets')) return Response.json({ marketData: [] });
		return Response.json({});
	});
	const loadToken = (id: number) =>
		load({
			fetch: fetcher,
			url: new URL(`https://example.test/markets?token=${id}`)
		} as never);

	const token = await loadToken(12345);
	expect(fetcher).not.toHaveBeenCalledWith(expect.stringContaining('/api/price-history'));
	expect(token).toMatchObject({ priceHistory: [] });

	const voi = await loadToken(0);
	expect(fetcher).toHaveBeenCalledWith('/api/price-history?period=24h');
	expect(voi).toMatchObject({ priceHistory: points });
});

it('the markets load gives an empty price history when /api/price-history answers 500', async () => {
	const fetcher = vi.fn(async (path: string) => {
		if (path.startsWith('/api/price-history'))
			return new Response(JSON.stringify({ error: 'x' }), { status: 500 });
		if (path.startsWith('/api/markets'))
			return Response.json({ marketData: [{ trading_pair_id: 1 }] });
		return Response.json({});
	});
	const data = await load({
		fetch: fetcher,
		url: new URL('https://example.test/markets')
	} as never);
	expect(data).toMatchObject({ priceHistory: [], marketData: [{ trading_pair_id: 1 }] });
});
