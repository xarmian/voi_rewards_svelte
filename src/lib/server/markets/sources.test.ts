import { expect, it, vi } from 'vitest';
const { from, select } = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn() }));
vi.mock('$lib/server/supabase', () => ({ supabasePrivateClient: { from } }));
import { fetchCrossChainSnapshots } from './sources';

it('drops disabled price sources while retaining the network and MEXC filters', async () => {
	const snapshot = (id: number, enabled: boolean, network = 'Algorand') => ({
		trading_pair_id: id,
		price: 1.2e-7,
		timestamp: '2026-12-04T12:00:00Z',
		trading_pairs: {
			is_price_source: enabled,
			base_token: 'VOI',
			quote_token: 'USDC',
			exchange: { network, name: 'exchange', type: 'DEX' }
		}
	});
	const query = {
		select,
		abortSignal: () => query,
		order: () => query,
		limit: async () => ({
			data: [
				snapshot(4, false),
				snapshot(5, false),
				snapshot(22, false, 'Base'),
				snapshot(1, true),
				snapshot(2, true, 'Voi'),
				snapshot(99, true)
			],
			error: null
		})
	};
	select.mockReturnValue(query);
	from.mockReturnValue(query);
	const onFailure = vi.fn();
	expect(
		(await fetchCrossChainSnapshots([0], onFailure)).map((row) => row.trading_pair_id)
	).toEqual([99]);
	expect(select).toHaveBeenCalledWith(expect.stringContaining('is_price_source'));
	expect(onFailure).not.toHaveBeenCalled();
});
