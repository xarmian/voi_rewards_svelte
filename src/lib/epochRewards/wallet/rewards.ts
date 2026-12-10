import { finite } from '$lib/home/headline';
import { REWARDS_ADDRESSES } from '$lib/chain/rewardSenders';
import { json, record } from '$lib/wallet/rewards';

export type Payment = { txid: string; timestamp: string; amount: number };
export type Payouts = { payments: Payment[]; complete: boolean };
export function validatePayouts(records: unknown[], address?: string): Payouts {
	const payments = new Map<string, Payment>();
	let complete = true;
	for (const raw of records) {
		if (!record(raw)) {
			complete = false;
			continue;
		}
		const sender = raw.sender ?? raw.from_address;
		const receiver = raw.receiver ?? raw.to_address;
		if (
			(sender !== undefined && !(REWARDS_ADDRESSES as readonly unknown[]).includes(sender)) ||
			(address && receiver !== undefined && receiver !== address)
		)
			continue;
		const amount = finite(raw.amount);
		if (
			typeof raw.txid !== 'string' ||
			!raw.txid.trim() ||
			typeof raw.tx_timestamp !== 'string' ||
			!Number.isFinite(Date.parse(raw.tx_timestamp)) ||
			amount === null ||
			!Number.isSafeInteger(amount) ||
			amount < 0
		) {
			complete = false;
			continue;
		}
		const payment = {
			txid: raw.txid.trim(),
			timestamp: new Date(raw.tx_timestamp).toISOString(),
			amount: amount / 1e6
		};
		const old = payments.get(payment.txid);
		if (old && (old.amount !== payment.amount || old.timestamp !== payment.timestamp))
			complete = false;
		else payments.set(payment.txid, payment);
	}
	return {
		payments: [...payments.values()].sort(
			(a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.txid.localeCompare(b.txid)
		),
		complete
	};
}
export async function loadPayouts(address: string, force = false): Promise<Payouts> {
	const params = new URLSearchParams({
		action: 'get_account_transactions_multi',
		from_addresses: `{${REWARDS_ADDRESSES.join(',')}}`,
		to_address: address
	});
	const result = await json(`/api/mimir?${params}`, force);
	if (!record(result) || !Array.isArray(result.data))
		throw new Error('Recorded epoch rewards unavailable');
	return validatePayouts(result.data, address);
}
export function recordedPayouts(payouts: Payouts) {
	let running = 0;
	return payouts.payments.map((payment) => ({ ...payment, running: (running += payment.amount) }));
}
export function cumulativePayouts(payouts: Payouts) {
	return payouts.complete ? recordedPayouts(payouts) : [];
}
