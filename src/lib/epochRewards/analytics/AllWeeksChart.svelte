<script lang="ts">
	import ChartFrame from '$lib/ds/ChartFrame/ChartFrame.svelte';
	import LineChart from '$lib/ds/charts/LineChart.svelte';
	import { compact } from '$lib/ds/format';
	import type { Annotation } from '$lib/ds/charts/types';
	import type { DataState } from '$lib/ds/types';
	import { domain } from '$lib/network/view';
	import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
	import type { Source } from '$lib/wallet/read';
	import { FIRST_BLOCK_REWARD_EPOCH, GO_LIVE_EPOCH, LAST_WEEKLY_REWARD_EPOCH } from '../calendar';
	import {
		ALL_WEEKS_COLUMNS,
		allWeeksTable,
		paidPoints,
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

	const shown = $derived(rows ?? []);
	// The allocated label goes above its line and the block rewards label below its own, so the two
	// stay apart however close the amounts are.
	const latest = $derived(shown.at(-1));
	// Two lines, so paid does not join across the switch.
	const weeklyPaid = $derived(paidPoints(shown, 'weekly'));
	const blockPaid = $derived(paidPoints(shown, 'block'));
	const latestPaid = $derived(blockPaid.findLast((point) => Number.isFinite(point.y)));
	const chartState: DataState = $derived(
		source.state === 'loading' || source.state === 'error'
			? source.state
			: rows === null
				? 'loading'
				: source.state === 'stale'
					? 'stale'
					: 'ready'
	);
	const summary = `VOI allocated to each week and VOI paid. Through epoch ${LAST_WEEKLY_REWARD_EPOCH} the weekly distribution paid the whole allocation. Real-time block rewards went live in epoch ${GO_LIVE_EPOCH} (the week of December 9, 2026) and pay a set amount per block, so the comparison starts there. Block rewards in epochs ${FIRST_BLOCK_REWARD_EPOCH} to ${LAST_WEEKLY_REWARD_EPOCH} were a test and are not counted.`;
	const annotations: Annotation[] = [
		{
			id: 'go-live',
			at: GO_LIVE_EPOCH,
			label: 'Real-time rewards go live',
			detail: `Epoch ${GO_LIVE_EPOCH}, December 9, 2026: real-time block rewards replace the weekly distribution. The comparison starts here.`,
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
		{ label: 'Paid', swatch: 'hi' }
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
		domain: domain([
			...shown.map((row) => row.allocated),
			...weeklyPaid.map((point) => point.y),
			...blockPaid.map((point) => point.y)
		]),
		format: compact
	}}
	height={230}
>
	{#snippet children(ctx)}
		{@const switchX = ctx.x(GO_LIVE_EPOCH) + ctx.bandwidth / 2}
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
			labelLatest={false}
		/>
		{#if latest}<text
				x={ctx.x(latest.epoch) + ctx.bandwidth / 2 - 6}
				y={ctx.y(latest.allocated) - 22}
				text-anchor="end"
				paint-order="stroke"
				stroke-width="4"
				stroke-linejoin="round"
				class="num fill-ink stroke-surface text-label"
				font-weight="700">{compact(latest.allocated)} allocated</text
			>{/if}
		<LineChart {ctx} points={weeklyPaid} area={false} labelLatest={false} tone="hi" />
		<LineChart {ctx} points={blockPaid} area={false} labelLatest={false} tone="hi" />
		{#if latestPaid}
			{@const paidX = ctx.x(latestPaid.x) + ctx.bandwidth / 2}
			<circle cx={paidX} cy={ctx.y(latestPaid.y)} r="4" class="fill-hi" />
			<text
				x={paidX - 6}
				y={ctx.y(latestPaid.y) + 20}
				text-anchor="end"
				paint-order="stroke"
				stroke-width="4"
				stroke-linejoin="round"
				class="num fill-ink stroke-surface text-label"
				font-weight="700">{compact(latestPaid.y)} block rewards</text
			>
		{/if}
	{/snippet}
</ChartFrame>
