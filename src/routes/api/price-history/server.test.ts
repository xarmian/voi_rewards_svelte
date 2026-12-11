import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/supabase', () => ({
	supabasePrivateClient: {
		rpc: (...args: unknown[]) => ({ abortSignal: () => rpc(...args) })
	}
}));

import { GET } from './+server';

const call = (query = '') =>
	GET({ url: new URL(`https://example.com/api/price-history${query}`) } as never);

describe('/api/price-history', () => {
	beforeEach(() => rpc.mockReset());

	it('drops buckets with no volume-weighted price (snapshots with null volume only)', async () => {
		rpc.mockResolvedValue({
			data: [
				{ bucket_time: '100', value: 0.002 },
				{ bucket_time: '200', value: null },
				{ bucket_time: '300', value: 0.003 }
			],
			error: null
		});
		const response = await call('?period=24h&trading_pair_id=22');
		expect(rpc).toHaveBeenCalledWith('get_price_history', {
			p_period: '24h',
			p_trading_pair_id: '22'
		});
		expect(await response.json()).toEqual([
			{ time: '100', value: 0.002 },
			{ time: '300', value: 0.003 }
		]);
	});

	it('keeps every bucket that has a value', async () => {
		rpc.mockResolvedValue({ data: [{ bucket_time: '100', value: 0.002 }], error: null });
		expect(await (await call()).json()).toEqual([{ time: '100', value: 0.002 }]);
	});

	it.each(['abc', '', '-1', '1.5', '2147483648', '9007199254740992', ' 1', '1 '])(
		'rejects trading_pair_id=%j without calling the database',
		async (value) => {
			const response = await call(`?trading_pair_id=${encodeURIComponent(value)}`);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({
				error: 'trading_pair_id must be an integer between 0 and 2147483647'
			});
			expect(rpc).not.toHaveBeenCalled();
		}
	);

	it('passes absent and literal null trading_pair_id as the default history', async () => {
		rpc.mockResolvedValue({ data: [], error: null });
		await call('?period=7d');
		await call('?period=7d&trading_pair_id=null');
		expect(rpc).toHaveBeenNthCalledWith(1, 'get_price_history', {
			p_period: '7d',
			p_trading_pair_id: null
		});
		expect(rpc).toHaveBeenNthCalledWith(2, 'get_price_history', {
			p_period: '7d',
			p_trading_pair_id: null
		});
	});

	it('passes a validated id in its normalized integer text', async () => {
		rpc.mockResolvedValue({ data: [], error: null });
		await call('?trading_pair_id=00022');
		expect(rpc).toHaveBeenCalledWith('get_price_history', {
			p_period: '24h',
			p_trading_pair_id: '22'
		});
	});

	it('keeps the upstream failure answer for a valid id', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
		const response = await call('?trading_pair_id=22');
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: 'Failed to fetch price history' });
		expect(response.headers.has('cache-control')).toBe(false);
	});
});
