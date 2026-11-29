<script lang="ts">
	import ChartFrame from '$lib/ds/ChartFrame/ChartFrame.svelte';
	import LineChart from '$lib/ds/charts/LineChart.svelte';
	import { domain, status } from '$lib/network/view';
	import { MISSING } from '$lib/ds/format';
	import type { EpochAnalytics } from './model';
	let { model }: { model: EpochAnalytics } = $props();
	const rows = $derived($model.epochs?.rows ?? []);
	const freshnessText = $derived.by(() => {
		const resource = $model.epochs;
		if (!resource) return undefined;
		const taken =
			resource.generatedAt == null
				? ''
				: `, snapshot taken ${new Date(resource.generatedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
		return `Fixed record${taken}${resource.coverage ? ` · ${resource.coverage}` : ''}`;
	});
	const summary = $derived(
		$model.epochs?.finalEpoch
			? `Weekly epoch rewards ended with epoch ${$model.epochs.finalEpoch} (December 2 to 8, 2026). These figures are a fixed record.`
			: 'Weekly epoch rewards ended. These figures are a fixed record.'
	);
</script>

<ChartFrame
	title="Past weekly rewards"
	{summary}
	state={status(
		$model.epochs,
		$model.busy,
		rows.map((row) => row.apr)
	)}
	onretry={() => void model.retry()}
	{freshnessText}
	data={{
		columns: ['Epoch', 'Start (UTC)', 'Total reward (VOI)', 'APR (%)', 'Accounts rewarded'],
		rows: rows.map((row) => [
			row.epoch,
			row.start ?? MISSING,
			row.reward ?? MISSING,
			row.apr ?? MISSING,
			row.accounts ?? MISSING
		]),
		caption: summary
	}}
	x={{ kind: 'band', values: rows.map((row) => row.epoch) }}
	y={{ domain: domain(rows.map((row) => row.apr)) }}
	height={230}
>
	{#snippet children(ctx)}
		<LineChart
			{ctx}
			points={rows.map((row) => ({ x: row.epoch, y: row.apr ?? NaN }))}
			area={false}
		/>
	{/snippet}
</ChartFrame>
