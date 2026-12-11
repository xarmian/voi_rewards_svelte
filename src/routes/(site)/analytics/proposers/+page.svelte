<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Card from '$lib/ds/Card/Card.svelte';
	import Chip from '$lib/ds/Chip/Chip.svelte';
	import DataTable from '$lib/ds/DataTable/DataTable.svelte';
	import type { Column, SortState } from '$lib/ds/DataTable/types';
	import Button from '$lib/ds/Button/Button.svelte';
	import InlineAlert from '$lib/ds/InlineAlert/InlineAlert.svelte';
	import StatusPill from '$lib/ds/StatusPill/StatusPill.svelte';
	import Tabs from '$lib/ds/Tabs/Tabs.svelte';
	import { comma, MISSING, shortAddr } from '$lib/ds/format';
	import { retryKeepingFocus } from '$lib/ds/retryFocus';
	import { blockRewardWeeks, chosenWeek } from '$lib/epochRewards/client';
	import { nicknameOf, nicknames } from '$lib/stores/nicknames';
	import { createBalanceSource } from '$lib/network/balanceSource.svelte';
	import { createEligibilitySource } from '$lib/network/eligibilitySource.svelte';
	import NicknameDialog from '$lib/network/NicknameDialog.svelte';
	import ProposerDetails from '$lib/network/ProposerDetails.svelte';
	import { createProposerWeek, PROPOSER_LIMIT } from '$lib/network/proposers.svelte';
	import {
		blockShare,
		chosenFilter,
		chosenPage,
		filterProposers,
		pageOf,
		pageText,
		proposersCSV,
		proposersCSVFilename,
		proposerSortValue,
		proposerTotals,
		proposersUrl,
		rankProposers,
		sortProposers,
		tableState,
		totalsLabel,
		type ListedProposer as Row,
		type ProposerFilter
	} from '$lib/network/proposerView';
	import { favorites } from '../../../../stores/favorites';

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
	const ranked = $derived(rankProposers(source.value ?? []));
	const rows = $derived(
		ranked.map(
			(row): Row => ({
				...row,
				name: proposers.names[row.proposer],
				nickname: nicknameOf($nicknames, row.proposer)
			})
		)
	);
	const daysMissing = $derived(!week.inProgress && rows.some((row) => row.daysCounted < 7));

	let query = $state('');
	let favouritesOnly = $state(false);
	let sort = $state<SortState | undefined>(undefined);
	let editing = $state<string | null>(null);
	const balances = createBalanceSource();

	const nameOf = (row: Row) => row.name ?? shortAddr(row.proposer);
	function go(change: Parameters<typeof proposersUrl>[1]) {
		void goto(proposersUrl(page.url, change), { keepFocus: true, noScroll: true });
	}

	const eligibility = createEligibilitySource();
	const eligible = $derived(eligibility.source.value?.eligibleAddresses);
	const show = $derived(chosenFilter(page.url.searchParams.get('show')));
	const listState = $derived(tableState(show, source.state, eligibility.source.state));
	const filtered = $derived(
		listState === 'ready' || listState === 'stale'
			? filterProposers(rows, {
					filter: show,
					eligible,
					favouritesOnly,
					favourites: $favorites,
					query
				})
			: []
	);
	const sorted = $derived(sortProposers(filtered, sort));
	const current = $derived(pageOf(sorted, chosenPage(page.url.searchParams.get('page'))));
	const settled = $derived(listState === 'ready' || listState === 'stale');
	const canDownload = $derived(settled && filtered.length > 0);
	const totals = $derived.by(() => {
		const sums = proposerTotals(sorted);
		return sums
			? {
					label: totalsLabel(sums.accounts),
					values: {
						blocks: comma(sums.blocks),
						rewardedBlocks: comma(sums.rewardedBlocks),
						amount: comma(sums.amount / 1e6, 2)
					}
				}
			: undefined;
	});
	const caption = $derived(
		`Top block proposers, ${show === 'all' ? '' : show === 'eligible' ? 'eligible now, ' : 'not eligible now, '}${week.label}`
	);
	const emptyText = $derived(
		rows.length === 0
			? 'No block rewards recorded for this week'
			: query.trim() || favouritesOnly
				? 'No proposers match this filter'
				: show === 'eligible'
					? 'No proposer in this week is eligible now'
					: 'Every proposer in this week is eligible now'
	);
	let filterRegion: HTMLDivElement | undefined = $state();

	// Search, favourites and sort are page state: any change starts the list again without a
	// history entry. Names are not one of them, so a late lookup leaves the page alone.
	let applied: { query: string; favouritesOnly: boolean; sort: SortState | undefined } | undefined;
	$effect(() => {
		const next = { query, favouritesOnly, sort };
		if (
			applied &&
			next.query === applied.query &&
			next.favouritesOnly === applied.favouritesOnly &&
			next.sort === applied.sort
		)
			return;
		const first = applied === undefined;
		applied = next;
		if (first) return;
		if (chosenPage(page.url.searchParams.get('page')) !== 1)
			void goto(proposersUrl(page.url, { page: 1 }), {
				replaceState: true,
				keepFocus: true,
				noScroll: true
			});
	});
	$effect(() => {
		if ($favorites.length === 0 && favouritesOnly) favouritesOnly = false;
	});

	function retry() {
		if (source.state === 'error') proposers.retry();
		if (show !== 'all' && eligibility.source.state === 'error') eligibility.retry();
	}

	// A row can leave the filtered list with the control that was used, and keyboard focus with it.
	async function keepFocus() {
		await tick();
		if (document.activeElement === document.body) filterRegion?.focus({ preventScroll: true });
	}

	function toggleFavourite(row: Row) {
		favorites.toggle(row.proposer);
		void keepFocus();
	}

	function nicknameClosed() {
		editing = null;
		void keepFocus();
	}

	function ondetails(row: Row, open: boolean) {
		if (open) balances.open(row.proposer);
	}

	function download() {
		if (!canDownload) return;
		const url = URL.createObjectURL(
			new Blob([proposersCSV(sorted)], { type: 'text/csv;charset=utf-8;' })
		);
		const link = document.createElement('a');
		link.href = url;
		link.download = proposersCSVFilename(week.epoch);
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 0);
	}

	// Most accounts that are not eligible earned nothing, so their blocks matter more on a phone.
	const columns: Column<Row>[] = $derived([
		{
			key: 'rank',
			header: 'Rank',
			priority: 1,
			numeric: true,
			align: 'start',
			width: '3.5rem',
			sortable: true,
			sortValue: proposerSortValue.rank
		},
		{
			key: 'proposer',
			header: 'Proposer',
			priority: 1,
			cell: proposerCell,
			sortable: true,
			sortValue: proposerSortValue.proposer
		},
		{
			key: 'blocks',
			header: 'Blocks proposed',
			priority: show === 'ineligible' ? 1 : 2,
			numeric: true,
			cell: blocksCell,
			sortable: true,
			sortValue: proposerSortValue.blocks
		},
		{
			key: 'rewardedBlocks',
			header: 'Blocks rewarded',
			priority: 2,
			numeric: true,
			cell: rewardedCell,
			sortable: true,
			sortValue: proposerSortValue.rewardedBlocks
		},
		{
			key: 'amount',
			header: 'VOI earned',
			priority: show === 'ineligible' ? 2 : 1,
			numeric: true,
			cell: amountCell,
			sortable: true,
			sortValue: proposerSortValue.amount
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
		class="{row.name ? 'break-all' : 'whitespace-nowrap'} text-accent">{nameOf(row)}</a
	>{#if row.nickname}<span class="block break-all"><Chip label={row.nickname} /></span
		>{/if}{/snippet}
{#snippet blocksCell(row: Row)}{comma(row.blocks)}{/snippet}
{#snippet rewardedCell(row: Row)}{comma(row.rewardedBlocks)}{/snippet}
{#snippet amountCell(row: Row)}{comma(row.amount / 1e6, 2)}{/snippet}
{#snippet eligibleCell(row: Row)}{#if !eligible}<span aria-hidden="true">{MISSING}</span><span
			class="sr-only">unknown</span
		>{:else if eligible.has(row.proposer)}<StatusPill
			tone="ok"
			label="Eligible"
		/>{:else}<StatusPill tone="neutral" label="Not eligible" />{/if}{/snippet}
{#snippet detail(row: Row)}
	{@const share = rows.length === PROPOSER_LIMIT ? undefined : blockShare(row.blocks, ranked)}
	<ProposerDetails
		{row}
		balance={balances.values[row.proposer]}
		{share}
		onnickname={(picked) => (editing = picked.proposer)}
	/>
{/snippet}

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
			<div>
				<label for="proposer-search" class="mb-2 block text-label"
					>Filter by address, enVoi name or nickname</label
				>
				<input
					id="proposer-search"
					type="search"
					bind:value={query}
					class="min-h-11 w-full min-w-0 rounded-ds-sm border border-edge bg-surface px-3 py-2 text-body text-ink"
				/>
			</div>
			<div bind:this={filterRegion} tabindex="-1" class="space-y-2 focus:outline-none">
				<div class="flex flex-wrap items-center gap-2">
					<Tabs
						variant="segmented"
						label="Reward eligibility"
						options={filters}
						value={show}
						onchange={(value) => {
							if (value !== show) go({ show: value });
						}}
					/>
					{#if $favorites.length}
						<Button
							variant={favouritesOnly ? 'primary' : 'soft'}
							size="sm"
							aria-pressed={favouritesOnly}
							onclick={() => (favouritesOnly = !favouritesOnly)}>Favourites only</Button
						>
					{/if}
					<Button variant="soft" size="sm" onclick={download} disabled={!canDownload}
						>Download CSV</Button
					>
				</div>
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
				bind:sort
				favourite={{
					pressed: (row) => $favorites.includes(row.proposer),
					ontoggle: toggleFavourite
				}}
				{detail}
				{ondetails}
				{totals}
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

<NicknameDialog address={editing} onclose={nicknameClosed} />
