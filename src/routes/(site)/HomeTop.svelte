<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { SearchBox } from '$lib/ds/SearchBox';
	import { StatTile } from '$lib/ds/StatTile';
	import { comma, MISSING } from '$lib/ds/format';
	import HomeRealtimeApr from './HomeRealtimeApr.svelte';
	import { EPOCH_REWARDS_ENABLED } from '$lib/epochRewards/config';
	import { epochHomeData } from '$lib/epochRewards';
	import { EpochAprLede, HomeEpochHeadline, HomeEpochTiles } from '$lib/epochRewards/components';
	import { onlineStakeTile, priceTile } from '$lib/home/headline';
	import type { DashboardData } from '$lib/server/home';
	let { data }: { data: DashboardData } = $props();
	const retry = () => {
		void invalidateAll();
	};
	let epoch = $derived(epochHomeData(data));
	const fourth = $derived(Boolean(epoch) || !EPOCH_REWARDS_ENABLED);
	// Without a fourth tile, the three remaining tiles share the row.
	const tileSpan = $derived(fourth ? 'lg:col-span-3' : 'lg:col-span-4');
	// In the two-column tablet grid, the last of three tiles takes the full row.
	const priceSpan = $derived(fourth ? 'md:col-span-1' : 'md:col-span-2');
</script>

<div
	class="on-hero bg-hero text-on-hero rounded-b-hero pt-[132px] pb-[70px] md:pb-[84px] lg:pt-[120px]"
>
	<div class="container-page text-center">
		<h1 class="mx-auto max-w-3xl text-display">Check your Voi node's rewards in seconds</h1>
		<p class="mx-auto mt-4 max-w-2xl text-lede text-on-hero-muted">
			Status, key expiry, blocks and estimated rewards for any account or staking contract.
			{#if epoch}<EpochAprLede {epoch} />{/if}
		</p>
		<div class="relative mx-auto mt-6 max-w-2xl text-start">
			<SearchBox
				variant="hero"
				tone="hero"
				onsubmit={(address) => {
					void goto('/wallet/' + address);
				}}
			/>
		</div>
	</div>
</div>

<div class="container-page relative -mt-[60px] grid gap-bento md:grid-cols-2 lg:grid-cols-12">
	{#if !EPOCH_REWARDS_ENABLED}<HomeRealtimeApr />{/if}
	{#if epoch}<HomeEpochHeadline {epoch} onretry={retry} />{/if}
	<div class="grid min-w-0 md:col-span-1 {tileSpan}">
		{#await data.onlineStake}
			<StatTile
				label="Online stake"
				icon="ϟ"
				{...onlineStakeTile(epoch?.currentStake)}
				onretry={retry}
			/>
		{:then stake}
			<StatTile
				label="Online stake"
				icon="ϟ"
				{...onlineStakeTile(epoch?.currentStake, stake)}
				onretry={retry}
			/>
		{/await}
	</div>
	{#if epoch}<HomeEpochTiles {epoch} onlineCount={data.onlineCount} onretry={retry} />{:else}
		<div class="grid min-w-0 md:col-span-1 {tileSpan}">
			{#await data.onlineCount}
				<StatTile label="Online accounts" icon="♙" value={MISSING} state="loading" />
			{:then count}
				<StatTile
					label="Online accounts"
					icon="♙"
					value={count.state === 'error' ? MISSING : comma(count.value)}
					detail="Accounts online now"
					href="/analytics"
					state={count.state}
					onretry={retry}
					asOf={count.state === 'stale' ? count.asOf : undefined}
				/>
			{/await}
		</div>
	{/if}
	<div class="grid min-w-0 {priceSpan} {tileSpan}">
		{#await data.price}
			<StatTile label="VOI price" icon="$" value={MISSING} state="loading" />
		{:then price}
			<StatTile label="VOI price" icon="$" {...priceTile(price)} onretry={retry} />
		{/await}
	</div>
</div>
