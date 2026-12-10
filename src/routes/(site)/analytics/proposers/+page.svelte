<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Card from '$lib/ds/Card/Card.svelte';
	import DataTable from '$lib/ds/DataTable/DataTable.svelte';
	import type { Column } from '$lib/ds/DataTable/types';
	import { comma, shortAddr } from '$lib/ds/format';
	import { blockRewardWeeks, chosenWeek } from '$lib/epochRewards/client';
	import { createProposerWeek, PROPOSER_LIMIT } from '$lib/network/proposers.svelte';
	import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';

	type Row = ProposerBlockRewardWeek & { rank: number };

	let now = $state.raw(new Date());
	// A page left open follows the change of week.
	$effect(() => {
		const timer = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(timer);
	});
	const weeks = $derived(blockRewardWeeks(now));
	const week = $derived(chosenWeek(weeks, page.url.searchParams.get('epoch')));
	const proposers = createProposerWeek(() => week.epoch);
	const source = $derived(proposers.source);
	const rows: Row[] = $derived(
		(source.value ?? []).map((row, index) => ({ ...row, rank: index + 1 }))
	);
	const daysMissing = $derived(!week.inProgress && rows.some((row) => row.daysCounted < 7));

	const nameOf = (row: Row) => proposers.names[row.proposer] ?? shortAddr(row.proposer);
	function choose(epoch: string) {
		const url = new URL(page.url);
		url.searchParams.set('epoch', epoch);
		void goto(url, { keepFocus: true, noScroll: true });
	}

	const columns: Column<Row>[] = [
		{ key: 'rank', header: 'Rank', priority: 1, numeric: true, align: 'start', width: '3.5rem' },
		{ key: 'proposer', header: 'Proposer', priority: 1, cell: proposerCell },
		{ key: 'blocks', header: 'Blocks proposed', priority: 2, numeric: true, cell: blocksCell },
		{
			key: 'rewardedBlocks',
			header: 'Blocks rewarded',
			priority: 2,
			numeric: true,
			cell: rewardedCell
		},
		{ key: 'amount', header: 'VOI earned', priority: 1, numeric: true, cell: amountCell }
	];
</script>

<svelte:head
	><title>Top block proposers | voirewards</title><meta
		name="description"
		content="The accounts that earned the most VOI in real-time block rewards on Voi, by week."
	/></svelte:head
>

{#snippet proposerCell(row: Row)}<a
		href="/wallet/{row.proposer}"
		title={row.proposer}
		class="break-all text-accent">{nameOf(row)}</a
	>{/snippet}
{#snippet blocksCell(row: Row)}{comma(row.blocks)}{/snippet}
{#snippet rewardedCell(row: Row)}{comma(row.rewardedBlocks)}{/snippet}
{#snippet amountCell(row: Row)}{comma(row.amount / 1e6, 2)}{/snippet}

<div class="container-page space-y-6 py-8">
	<div>
		<a href="/analytics" class="inline-flex min-h-11 items-center text-sm text-accent underline"
			>← Back to Network</a
		>
		<h1 class="text-title text-ink">Top block proposers</h1>
		<p class="mt-2 text-sm text-ink-muted">
			The accounts that earned the most VOI in real-time block rewards in a week, up to {PROPOSER_LIMIT}.
			Weeks run from Wednesday to Tuesday, UTC.
		</p>
	</div>

	<Card>
		<div class="min-w-0 space-y-4">
			<div>
				<label for="proposer-week" class="mb-2 block text-label">Week</label>
				<select
					id="proposer-week"
					class="min-h-11 w-full min-w-0 rounded-ds-sm border border-edge bg-surface px-3 py-2 text-body text-ink sm:w-auto"
					value={String(week.epoch)}
					onchange={(event) => choose(event.currentTarget.value)}
				>
					{#each weeks as option (option.epoch)}
						<option value={String(option.epoch)}
							>{option.label}{option.inProgress ? ' (in progress)' : ''}</option
						>
					{/each}
				</select>
			</div>
			<p class="text-sm text-ink-muted">
				Epoch {week.epoch}, {week.label} (UTC).
				{#if week.inProgress}This week is still in progress.{/if}
				{#if daysMissing}Data for some days of this week is missing.{/if}
				{#if week.weeklyRewards}Weekly rewards were also paid for this week and are not included.{/if}
			</p>
			<DataTable
				{columns}
				{rows}
				rowKey={(row) => row.proposer}
				rowName={nameOf}
				caption="Top block proposers, {week.label}"
				captionHidden
				id="top-block-proposers"
				expandable
				state={source.state}
				asOf={source.asOf}
				onretry={proposers.retry}
				emptyText="No block rewards recorded for this week"
			/>
		</div>
	</Card>
</div>
