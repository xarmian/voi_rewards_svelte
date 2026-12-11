<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Card from '$lib/ds/Card/Card.svelte';
	import DataTable from '$lib/ds/DataTable/DataTable.svelte';
	import type { Column } from '$lib/ds/DataTable/types';
	import Button from '$lib/ds/Button/Button.svelte';
	import InlineAlert from '$lib/ds/InlineAlert/InlineAlert.svelte';
	import StatusPill from '$lib/ds/StatusPill/StatusPill.svelte';
	import Tabs from '$lib/ds/Tabs/Tabs.svelte';
	import { comma, MISSING, shortAddr } from '$lib/ds/format';
	import { retryKeepingFocus } from '$lib/ds/retryFocus';
	import { blockRewardWeeks, chosenWeek } from '$lib/epochRewards/client';
	import { createEligibilitySource } from '$lib/network/eligibilitySource.svelte';
	import { createProposerWeek, PROPOSER_LIMIT } from '$lib/network/proposers.svelte';
	import {
		chosenFilter,
		chosenPage,
		filterProposers,
		pageOf,
		pageText,
		proposersUrl,
		rankProposers,
		tableState,
		type ProposerFilter,
		type RankedProposer as Row
	} from '$lib/network/proposerView';

	const filters: { value: ProposerFilter; label: string }[] = [
		{ value: 'all', label: 'All' },
		{ value: 'eligible', label: 'Eligible' },
		{ value: 'ineligible', label: 'Not eligible' }
	];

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
	const rows = $derived(rankProposers(source.value ?? []));
	const daysMissing = $derived(!week.inProgress && rows.some((row) => row.daysCounted < 7));

	const nameOf = (row: Row) => proposers.names[row.proposer] ?? shortAddr(row.proposer);
	function go(change: Parameters<typeof proposersUrl>[1]) {
		void goto(proposersUrl(page.url, change), { keepFocus: true, noScroll: true });
	}

	const eligibility = createEligibilitySource();
	const eligible = $derived(eligibility.source.value?.eligibleAddresses);
	const show = $derived(chosenFilter(page.url.searchParams.get('show')));
	const listState = $derived(tableState(show, source.state, eligibility.source.state));
	const current = $derived(
		pageOf(
			listState === 'ready' || listState === 'stale'
				? filterProposers(rows, {
						filter: show,
						eligible,
						favouritesOnly: false,
						favourites: [],
						query: ''
					})
				: [],
			chosenPage(page.url.searchParams.get('page'))
		)
	);
	const caption = $derived(
		`Top block proposers, ${show === 'all' ? '' : show === 'eligible' ? 'eligible now, ' : 'not eligible now, '}${week.label}`
	);
	const emptyText = $derived(
		show === 'all' || rows.length === 0
			? 'No block rewards recorded for this week'
			: show === 'eligible'
				? 'No proposer in this week is eligible now'
				: 'Every proposer in this week is eligible now'
	);
	let filterRegion: HTMLDivElement | undefined = $state();

	function retry() {
		if (source.state === 'error') proposers.retry();
		if (show !== 'all' && eligibility.source.state === 'error') eligibility.retry();
	}

	// Most accounts that are not eligible earned nothing, so their blocks matter more on a phone.
	const columns: Column<Row>[] = $derived([
		{ key: 'rank', header: 'Rank', priority: 1, numeric: true, align: 'start', width: '3.5rem' },
		{ key: 'proposer', header: 'Proposer', priority: 1, cell: proposerCell },
		{
			key: 'blocks',
			header: 'Blocks proposed',
			priority: show === 'ineligible' ? 1 : 2,
			numeric: true,
			cell: blocksCell
		},
		{
			key: 'rewardedBlocks',
			header: 'Blocks rewarded',
			priority: 2,
			numeric: true,
			cell: rewardedCell
		},
		{
			key: 'amount',
			header: 'VOI earned',
			priority: show === 'ineligible' ? 2 : 1,
			numeric: true,
			cell: amountCell
		},
		{ key: 'eligible', header: 'Eligible now', priority: 2, cell: eligibleCell }
	]);
</script>

<svelte:head
	><title>Top block proposers | voirewards</title><meta
		name="description"
		content="Every account that proposed a block on Voi, by week, ordered by VOI earned in real-time block rewards."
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
{#snippet eligibleCell(row: Row)}{#if !eligible}<span aria-hidden="true">{MISSING}</span><span
			class="sr-only">unknown</span
		>{:else if eligible.has(row.proposer)}<StatusPill
			tone="ok"
			label="Eligible"
		/>{:else}<StatusPill tone="neutral" label="Not eligible" />{/if}{/snippet}

<!-- A button at its end stays focusable: disabling it would drop keyboard focus. -->
{#snippet pageButton(label: string, target: number)}
	{@const atEnd = target < 1 || target > current.pages}
	<Button
		variant="soft"
		size="sm"
		aria-disabled={atEnd || undefined}
		class={atEnd ? 'cursor-not-allowed opacity-50' : ''}
		onclick={() => {
			if (!atEnd) go({ page: target });
		}}>{label}</Button
	>
{/snippet}

<div class="container-page space-y-6 py-8">
	<div>
		<a href="/analytics" class="inline-flex min-h-11 items-center text-sm text-accent underline"
			>← Back to Network</a
		>
		<h1 class="text-title text-ink">Top block proposers</h1>
		<p class="mt-2 text-sm text-ink-muted">
			Every account that proposed a block in the week, ordered by VOI earned. Weeks run from
			Wednesday to Tuesday, UTC.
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
					onchange={(event) => go({ epoch: event.currentTarget.value })}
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
			<div bind:this={filterRegion} tabindex="-1" class="space-y-2 focus:outline-none">
				<Tabs
					variant="segmented"
					label="Reward eligibility"
					options={filters}
					value={show}
					onchange={(value) => {
						if (value !== show) go({ show: value });
					}}
				/>
				<p class="text-sm text-ink-muted">
					Eligible means the account can earn block rewards now, whichever week is shown.
				</p>
				{#if show === 'all' && eligibility.source.state === 'error'}
					<InlineAlert
						message="Unable to check which accounts are eligible now."
						onretry={retryKeepingFocus(() => filterRegion, eligibility.retry)}
					/>
				{/if}
			</div>
			<DataTable
				{columns}
				rows={current.rows}
				rowKey={(row) => row.proposer}
				rowName={nameOf}
				{caption}
				captionHidden
				id="top-block-proposers"
				expandable
				state={listState}
				asOf={source.asOf}
				onretry={retry}
				{emptyText}
			/>
			<div class="flex flex-wrap items-center justify-between gap-3">
				<p aria-live="polite" class="text-sm text-ink-muted">{pageText(current)}</p>
				{#if current.pages > 1}
					<nav aria-label="Proposer pages" class="flex flex-wrap items-center gap-3">
						{@render pageButton('Previous', current.page - 1)}
						<span class="text-sm text-ink-muted">Page {current.page} of {current.pages}</span>
						{@render pageButton('Next', current.page + 1)}
					</nav>
				{/if}
			</div>
			{#if rows.length === PROPOSER_LIMIT}
				<p class="text-sm text-ink-muted">
					This list is limited to the top {PROPOSER_LIMIT} proposers.
				</p>
			{/if}
		</div>
	</Card>
</div>
