<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { SearchBox } from '$lib/ds/SearchBox';
	import { StatTile } from '$lib/ds/StatTile';
	import { comma, MISSING } from '$lib/ds/format';
	import HomeRealtimeApr from './HomeRealtimeApr.svelte';
	import { eligibleCountDetail, onlineStakeTile, priceTile } from '$lib/home/headline';
	import { createEligibilitySource } from '$lib/network/eligibilitySource.svelte';
	import type { DashboardData } from '$lib/server/home';
	let { data }: { data: DashboardData } = $props();
	const eligibility = createEligibilitySource();
	const retry = () => {
		void invalidateAll();
	};
</script>

<div
	class="on-hero bg-hero text-on-hero rounded-b-hero pt-[132px] pb-[70px] md:pb-[84px] lg:pt-[120px]"
>
	<div class="container-page text-center">
		<h1 class="mx-auto max-w-3xl text-display">Check your Voi node's rewards in seconds</h1>
		<p class="mx-auto mt-4 max-w-2xl text-lede text-on-hero-muted">
			Status, key expiry, blocks and estimated rewards for any account or staking contract.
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
	<HomeRealtimeApr />
	<div class="grid min-w-0 md:col-span-1 lg:col-span-3">
		{#await data.onlineStake}
			<StatTile
				label="Online stake"
				icon="ϟ"
				{...onlineStakeTile(undefined, eligibility.source)}
				onretry={retry}
			/>
		{:then stake}
			<StatTile
				label="Online stake"
				icon="ϟ"
				{...onlineStakeTile(stake, eligibility.source)}
				onretry={retry}
			/>
		{/await}
	</div>
	<div class="grid min-w-0 md:col-span-1 lg:col-span-3">
		{#await data.onlineCount}
			<StatTile label="Online accounts" icon="♙" value={MISSING} state="loading" />
		{:then count}
			<StatTile
				label="Online accounts"
				icon="♙"
				value={count.state === 'error' ? MISSING : comma(count.value)}
				detail={eligibleCountDetail(eligibility.source)}
				href="/analytics/proposers"
				state={count.state}
				onretry={retry}
				asOf={count.state === 'stale' ? count.asOf : undefined}
			/>
		{/await}
	</div>
	<div class="grid min-w-0 md:col-span-1 lg:col-span-3">
		{#await data.price}
			<StatTile label="VOI price" icon="$" value={MISSING} state="loading" />
		{:then price}
			<StatTile label="VOI price" icon="$" {...priceTile(price)} onretry={retry} />
		{/await}
	</div>
</div>
