<script lang="ts">
	import ChartFrame from '$lib/ds/ChartFrame/ChartFrame.svelte';
	import LineChart from '$lib/ds/charts/LineChart.svelte';
	import { compact } from '$lib/ds/format';
	import type { Annotation } from '$lib/ds/charts/types';
	import type { DataState } from '$lib/ds/types';
	import { domain } from '$lib/network/view';
	import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
	import type { Source } from '$lib/wallet/read';
	import { FIRST_BLOCK_REWARD_EPOCH, LAST_WEEKLY_REWARD_EPOCH } from '../calendar';
	import {
		ALL_WEEKS_COLUMNS,
		allWeeksTable,
		blockRewardPoints,
		rowEpoch,
		type AllWeeksRow
	} from './allWeeks';

	let {
		source,
		rows,
		onretry
	}: {
		/** The network's real-time block rewards by week. */
		source: Source<NetworkBlockRewardWeek[]>;
		/** Null until the rows for a successful read are built. */
		rows: AllWeeksRow[] | null;
		onretry?: () => void;
	} = $props();

	const SWITCH_EPOCH = LAST_WEEKLY_REWARD_EPOCH + 1;
	const shown = $derived(rows ?? []);
	// The allocation only falls, so its label goes under the line, where it does not cross it.
	const latest = $derived(shown.at(-1));
	const paid = $derived(blockRewardPoints(shown));
	const chartState: DataState = $derived(
		source.state === 'loading' || source.state === 'error'
			? source.state
			: rows === null
				? 'loading'
				: source.state === 'stale'
					? 'stale'
					: 'ready'
	);
	const summary = `VOI allocated to each week and VOI paid as real-time block rewards. Through epoch ${LAST_WEEKLY_REWARD_EPOCH} the whole weekly allocation was split among accounts. From epoch ${SWITCH_EPOCH} only real-time block rewards pay, a set amount per block. Both paid in epochs ${FIRST_BLOCK_REWARD_EPOCH} to ${LAST_WEEKLY_REWARD_EPOCH}.`;
	const annotations: Annotation[] = [
		{
			id: 'block-rewards-only',
			at: SWITCH_EPOCH,
			label: 'Block rewards only',
			detail: `Epoch ${SWITCH_EPOCH}: weekly rewards have ended and only real-time block rewards pay.`,
			tone: 'neutral'
		}
	];
</script>

<ChartFrame
	title="Allocated vs paid · all weeks"
	{summary}
	state={chartState}
	{onretry}
	asOf={source.asOf}
	{annotations}
	legend={[
		{ label: 'Allocated', swatch: 'fill' },
		{ label: 'Block rewards paid', swatch: 'hi' }
	]}
	data={{
		columns: ALL_WEEKS_COLUMNS,
		rows: allWeeksTable(shown),
		fitColumns: true,
		caption: `${summary} The block rewards line leaves out the week in progress and any week with missing days.`
	}}
	markX={rowEpoch}
	x={{ kind: 'band', values: shown.map((row) => row.epoch) }}
	y={{
		domain: domain([...shown.map((row) => row.allocated), ...paid.map((point) => point.y)]),
		format: compact
	}}
	height={230}
>
	{#snippet children(ctx)}
		{@const switchX = ctx.x(SWITCH_EPOCH) + ctx.bandwidth / 2}
		{#if Number.isFinite(switchX)}<line
				data-switch-rule
				x1={switchX}
				x2={switchX}
				y1={ctx.margin.top}
				y2={ctx.height - ctx.margin.bottom}
				stroke-width="1"
				stroke-dasharray="4 3"
				class="stroke-ink"
			/>{/if}
		<LineChart
			{ctx}
			points={shown.map((row) => ({ x: row.epoch, y: row.allocated }))}
			area={false}
			labelLatest={false}
		/>
		{#if latest}<text
				x={ctx.x(latest.epoch) + ctx.bandwidth / 2 - 6}
				y={ctx.y(latest.allocated) + 18}
				text-anchor="end"
				paint-order="stroke"
				stroke-width="4"
				stroke-linejoin="round"
				class="num fill-ink stroke-surface text-label"
				font-weight="700">{compact(latest.allocated)} allocated</text
			>{/if}
		<LineChart
			{ctx}
			points={paid}
			area={false}
			tone="hi"
			format={(value) => `${compact(value)} block rewards`}
		/>
	{/snippet}
</ChartFrame>
