<script lang="ts">
	import Card from '$lib/ds/Card/Card.svelte';
	import DataTable from '$lib/ds/DataTable/DataTable.svelte';
	import { comma, MISSING } from '$lib/ds/format';
	import type { Column } from '$lib/ds/DataTable/types';
	import type { DataState } from '$lib/ds/types';
	import type { Source } from '$lib/wallet/read';
	import type { NetworkBlockRewardDay } from '$lib/wallet/blockRewards';
	import { allocatedVsPaid, weekText, type AllocatedVsPaidWeek } from '../calendar';

	let {
		source,
		days,
		onretry
	}: {
		/** The network's daily real-time block rewards. */
		source: Source<NetworkBlockRewardDay[]>;
		/** Days the source read covers: today plus the days before it. */
		days: number;
		onretry?: () => void;
	} = $props();

	let weeks = $state<AllocatedVsPaidWeek[] | null>(null);
	// Effects do not run on the server, so the server render stays the loading state.
	$effect(() => {
		const value = source.value;
		const asOf = source.asOf;
		let current = true;
		weeks = null;
		if (value && asOf !== undefined)
			void allocatedVsPaid(value, { now: new Date(asOf), days, weeks: 4 }).then((result) => {
				if (current) weeks = result;
			});
		return () => {
			current = false;
		};
	});
	const tableState: DataState = $derived(
		source.state === 'loading' || source.state === 'error'
			? source.state
			: weeks === null
				? 'loading'
				: weeks.length
					? source.state === 'stale'
						? 'stale'
						: 'ready'
					: 'empty'
	);
	const columns: Column<AllocatedVsPaidWeek>[] = [
		{ key: 'label', header: 'Week', priority: 1, cell: weekCell },
		{
			key: 'allocated',
			header: 'Allocated (VOI)',
			priority: 1,
			numeric: true,
			cell: allocatedCell
		},
		{ key: 'paid', header: 'Paid (VOI)', priority: 1, numeric: true, cell: paidCell },
		{ key: 'percent', header: 'Paid % of allocated', priority: 2, numeric: true, cell: percentCell }
	];
</script>

{#snippet weekCell(row: AllocatedVsPaidWeek)}{weekText(row)}{/snippet}
{#snippet allocatedCell(row: AllocatedVsPaidWeek)}{comma(row.allocated)}{/snippet}
{#snippet paidCell(row: AllocatedVsPaidWeek)}{comma(row.paid)}{/snippet}
{#snippet percentCell(row: AllocatedVsPaidWeek)}{row.paidInFull
		? 'Paid in full'
		: row.percent === null
			? MISSING
			: `${row.percent.toFixed(1)}%`}{/snippet}

<Card title="Allocated vs paid · last 4 weeks">
	<div class="min-w-0 space-y-3">
		<p class="text-sm text-ink-muted">
			Real-time block rewards went live in the week of December 9, 2026, and the comparison starts
			there. Earlier weeks were paid in full by the weekly distribution; block rewards in those
			weeks were a test and are not counted.
		</p>
		<DataTable
			{columns}
			rows={weeks ?? []}
			rowKey={(row) => row.id}
			caption="Allocated and paid VOI by UTC week from Wednesday, newest first. Weeks before December 9, 2026 were paid in full by the weekly distribution. The current week is in progress and has no paid share."
			captionHidden
			id="allocated-vs-paid"
			density="compact"
			state={tableState}
			asOf={source.asOf}
			{onretry}
			emptyText="No real-time block rewards returned"
		/>
	</div>
</Card>
