import { config } from '$lib/config';
import { createKeyedCache } from '$lib/utils/asyncCache';

const cache = createKeyedCache<string, number>({ ttlMs: 5 * 60_000 });

/**
 * The epoch blacklist balance in micro-VOI, from the proposals API. Only the epoch-rewards
 * path reads it, to take it out of the online stake. Rejects on any HTTP or value failure.
 */
export function getBlacklistBalance(): Promise<number> {
	return cache.get('blacklist', async () => {
		const response = await fetch(`${config.proposalApiBaseUrl}?action=blacklist-balance`);
		if (!response.ok) throw new Error(`Failed to fetch blacklist balance: HTTP ${response.status}`);
		const data = await response.json();
		const balance = Number(data?.blacklist_balance_total);
		if (!Number.isFinite(balance) || balance < 0) throw new Error('Invalid blacklist balance');
		return balance;
	});
}
