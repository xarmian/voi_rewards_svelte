import { config } from '$lib/config';
import { createKeyedCache } from '$lib/utils/asyncCache';

const cache = createKeyedCache<string, number>({ ttlMs: 5 * 60_000 });

/**
 * The epoch blacklist balance in micro-VOI, from the proposals API. Only the epoch-rewards
 * path reads it, to take it out of the online stake. A read with no cached value rejects on
 * any HTTP or value failure; once a value is cached, a failed refresh serves that value.
 */
export function getBlacklistBalance(): Promise<number> {
	return cache.get('blacklist', async () => {
		const response = await fetch(`${config.proposalApiBaseUrl}?action=blacklist-balance`);
		if (!response.ok) throw new Error(`Failed to fetch blacklist balance: HTTP ${response.status}`);
		const data = await response.json();
		const raw: unknown = data?.blacklist_balance_total;
		// Only a number or a numeric string: Number() would read null, '' or false as 0.
		const balance =
			typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN;
		if (!Number.isFinite(balance) || balance < 0) throw new Error('Invalid blacklist balance');
		return balance;
	});
}
