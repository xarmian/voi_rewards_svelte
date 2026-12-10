<script lang="ts">
	import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
	import type { Source } from '$lib/wallet/read';
	import { allWeeks, type AllWeeksRow } from './allWeeks';
	import AllWeeksChart from './AllWeeksChart.svelte';
	import type { EpochAnalytics } from './model';

	let {
		source,
		pastEpochs,
		onretry
	}: {
		/** The network's real-time block rewards by week. */
		source: Source<NetworkBlockRewardWeek[]>;
		/** The page's recorded weekly rewards; the chart still shows without them. */
		pastEpochs: EpochAnalytics;
		onretry?: () => void;
	} = $props();

	let rows = $state.raw<AllWeeksRow[] | null>(null);
	const snapshot = $derived($pastEpochs.epochs);
	// Effects do not run on the server, so the server render stays the loading state.
	$effect(() => {
		const { value, asOf } = source;
		let current = true;
		if (value && asOf !== undefined)
			void allWeeks(value, snapshot, new Date(asOf)).then((result) => {
				if (current) rows = result;
			});
		return () => {
			current = false;
		};
	});
</script>

<AllWeeksChart {source} {rows} {onretry} />
