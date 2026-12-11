import { ALGOD_SERVER } from '$lib/utils/algodServer';

/** An account's VOI balance from algod REST; no algosdk, so the page stays small. */
export async function fetchBalance(addr: string, fetchFn: typeof fetch = fetch): Promise<number> {
	const response = await fetchFn(`${ALGOD_SERVER}/v2/accounts/${addr}?exclude=all`);
	if (!response.ok) throw new Error(`algod account HTTP ${response.status}`);
	const { amount } = (await response.json()) as { amount?: unknown };
	if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0)
		throw new Error('algod account: no amount');
	return amount / 1e6;
}
