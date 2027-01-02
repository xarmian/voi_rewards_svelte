import { untrack } from 'svelte';
import { createNameResolver } from '$lib/home/names';
import { getEnvoiNames } from '$lib/utils/envoi';
import {
	loadProposerBlockRewardsWeekly,
	type ProposerBlockRewardWeek
} from '$lib/wallet/blockRewards';
import { parseWalletIdentity } from '$lib/wallet/identity';
import { createReadSource, type Source } from '$lib/wallet/read';

/** The most rows one read can return; more than the number of accounts online. */
export const PROPOSER_LIMIT = 500;

const LOADING: Source<ProposerBlockRewardWeek[]> = { state: 'loading' };

/**
 * The chosen week's block proposers, and their enVoi names once found. The read is keyed by
 * epoch, so rows for an earlier choice are never returned under a later one.
 */
export function createProposerWeek(
	getEpoch: () => number,
	{
		load = loadProposerBlockRewardsWeekly,
		lookup = getEnvoiNames
	}: {
		load?: typeof loadProposerBlockRewardsWeekly;
		lookup?: (addresses: string[]) => Promise<unknown>;
	} = {}
) {
	// The caller may return the same number from a new object; only a new number reads again.
	const epoch = $derived(getEpoch());
	let source = $state.raw(LOADING);
	let readEpoch = $state.raw<number | null>(null);
	let names = $state.raw<Record<string, string>>({});

	// Names come from a third party: the same rule as the wallet page decides which are shown.
	const resolver = createNameResolver(async (addresses) => {
		const found = await lookup(addresses);
		return addresses.flatMap((address) => {
			const { name } = parseWalletIdentity(address, found);
			return name === null ? [] : [{ address, name }];
		});
	});
	const reader = createReadSource(
		(key, force) => load(Number(key), PROPOSER_LIMIT, force),
		(result) => {
			source = result;
			if (result.state !== 'ready') return;
			void resolver
				.resolve(result.value.map((row) => row.proposer))
				.then((found) => (names = { ...names, ...found }));
		}
	);

	// Effects do not run on the server, so the server render stays the loading state.
	$effect(() => {
		const current = epoch;
		untrack(() => {
			readEpoch = current;
			void reader.load(String(current));
		});
	});
	$effect(() => () => reader.dispose());

	return {
		get source() {
			return readEpoch === epoch ? source : LOADING;
		},
		get names() {
			return names;
		},
		retry() {
			void reader.load(String(epoch), true);
		}
	};
}
