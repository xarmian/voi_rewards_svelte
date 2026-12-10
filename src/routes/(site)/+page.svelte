<script lang="ts">
	import HomeBlockRewards from './HomeBlockRewards.svelte';
	import LatestBlocks from './LatestBlocks.svelte';
	import RunNodeCard from './RunNodeCard.svelte';
	import MarketsCard from './MarketsCard.svelte';
	import HomeTop from './HomeTop.svelte';
	import EligibilityChecker from './EligibilityChecker.svelte';
	import type { HomeData } from '$lib/server/home';
	let { data }: { data: HomeData } = $props();
</script>

<HomeTop {data} />
<div class="container-page mt-bento">
	<EligibilityChecker />
</div>
<div class="container-page grid gap-bento lg:grid-cols-12 md:grid-cols-2 mt-bento pb-8">
	<!-- The side cards take the full width in two columns. -->
	<div class="min-w-0 lg:col-span-12 md:col-span-2 grid md:grid-cols-2 gap-bento">
		<HomeBlockRewards />
		<LatestBlocks />
		<RunNodeCard />
		<MarketsCard markets={data.markets} />
	</div>
</div>
