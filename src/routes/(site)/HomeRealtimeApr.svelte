<script lang="ts">
	import StatTile from '$lib/ds/StatTile/StatTile.svelte';
	import InlineAlert from '$lib/ds/InlineAlert/InlineAlert.svelte';
	import { MISSING } from '$lib/ds/format';
	import { retryKeepingFocus } from '$lib/ds/retryFocus';
	import { createReadSource } from '$lib/wallet/read';
	import { loadBlockRewardFunding, loadNetworkBlockRewardsDaily } from '$lib/wallet/blockRewards';
	import { readOnlineStake, readLastRound } from '$lib/rewards/blockRewardChain';
	import { createCalculatorBlockRewardsState } from '$lib/component/calculatorBlockRewards';
	import { realtimeApr } from '$lib/home/blockRewards';
	import { BALANCE_RANGE } from '$lib/rewards/transition';
	let sources = $state(createCalculatorBlockRewardsState());
	let region: HTMLDivElement | undefined = $state();
	const readers = [
		createReadSource(
			() => loadBlockRewardFunding(),
			(result) => (sources.funding = result)
		),
		createReadSource(
			(_, force) => loadNetworkBlockRewardsDaily(30, force),
			(result) => (sources.network = result)
		),
		createReadSource(
			() => readOnlineStake(),
			(result) => (sources.onlineStake = result)
		),
		createReadSource(
			() => readLastRound(),
			(result) => (sources.lastRound = result)
		)
	];
	$effect(() => {
		for (const reader of readers) void reader.load('home');
		return () => {
			for (const reader of readers) reader.dispose();
		};
	});
	function retry() {
		for (const reader of readers) void reader.load('home', true);
	}
	const apr = $derived(realtimeApr(sources));
</script>

<div bind:this={region} tabindex="-1" class="grid min-w-0 md:col-span-1 lg:col-span-3">
	<StatTile
		label="Real-time APR"
		value={apr.kind === 'ready'
			? `${apr.apr.toFixed(2)}%`
			: apr.kind === 'paused'
				? 'Paused'
				: MISSING}
		detail={apr.kind === 'paused'
			? 'Until the fee sink is refilled'
			: `Estimated from the last 30 days, for eligible accounts, ${BALANCE_RANGE}`}
		href={apr.kind === 'error' ? undefined : '/calculator'}
		state={apr.kind === 'loading'
			? 'loading'
			: apr.kind === 'ready' && apr.stale
				? 'stale'
				: 'ready'}
		asOf={apr.kind === 'ready' && apr.stale ? apr.asOf : undefined}
	/>
	{#if apr.kind === 'error'}
		<InlineAlert
			message="Unable to load Real-time APR."
			onretry={retryKeepingFocus(() => region, retry)}
		/>
	{/if}
</div>
