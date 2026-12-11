import { fetchBalance } from './accountBalance';

export type BalanceState = number | 'loading' | 'error';

/**
 * Balances for the rows whose details have been opened. Opening a row again while its balance is
 * loading starts a new read, and only the latest read for an address is kept.
 */
export function createBalanceSource(load = fetchBalance) {
	let values = $state.raw<Record<string, BalanceState>>({});
	const requests: Record<string, number> = {};

	function read(address: string) {
		const request = (requests[address] ?? 0) + 1;
		requests[address] = request;
		values = { ...values, [address]: 'loading' };
		void load(address).then(
			(balance) => {
				if (requests[address] === request) values = { ...values, [address]: balance };
			},
			() => {
				if (requests[address] === request) values = { ...values, [address]: 'error' };
			}
		);
	}

	return {
		get values() {
			return values;
		},
		/** Only a row opening asks for its balance; a successful figure is kept. */
		open(address: string) {
			const state = values[address];
			if (state === undefined || state === 'error' || state === 'loading') read(address);
		}
	};
}
