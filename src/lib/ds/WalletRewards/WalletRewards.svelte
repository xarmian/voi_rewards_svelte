<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import Card from '../Card/Card.svelte';
	import Button from '../Button/Button.svelte';
	import DataTable from '../DataTable/DataTable.svelte';
	import ChartFrame from '../ChartFrame/ChartFrame.svelte';
	import BlockRewardStatusPill from '../BlockRewardStatusPill/BlockRewardStatusPill.svelte';
	import InlineAlert from '../InlineAlert/InlineAlert.svelte';
	import BarsVsExpected from '../charts/BarsVsExpected.svelte';
	import StatTile from '../StatTile/StatTile.svelte';
	import BlockRewardsPausedAlert from '../BlockRewardsPausedAlert/BlockRewardsPausedAlert.svelte';
	import { comma, compact, MISSING, shortAddr } from '../format';
	import { retryKeepingFocus } from '../retryFocus';
	import type { Column } from '../DataTable/types';
	import type { DataState } from '../types';
	import { createReadSource } from '$lib/wallet/read';
	import {
		loadPayouts,
		rewardWeeks,
		type Payouts,
		type RewardWeek
	} from '$lib/epochRewards/client';
	import { WalletEpochPayouts } from '$lib/epochRewards/components';
	import type { Source } from '$lib/wallet/read';
	import {
		BLOCK_REWARD_LAG_ALERT_ROUNDS,
		loadBlockRewardFunding,
		loadBlockRewards,
		loadBlockRewardsDaily,
		loadBlockRewardStatus,
		loadNetworkBlockRewardsDaily,
		mimirLagRounds,
		type BlockReward
	} from '$lib/wallet/blockRewards';
	import {
		blockRewardContract,
		blockRewardCount,
		blockRewardForecast,
		chanceText,
		createBlockRewardPager,
		currentStatus,
		createBlockRewardsState,
		emptyBlockRewardPages,
		historyTotals,
		lagMinutes,
		lastDays,
		mergeBlockRewards,
		morePagesAvailable,
		nextRewardStep,
		weekForecastText,
		BLOCK_REWARD_ROWS_SHOWN,
		BLOCK_REWARD_ROWS_STEP,
		type BlockRewardsState
	} from '$lib/wallet/blockRewardsCard';
	import { readLastRound, readOnlineStake } from '$lib/rewards/blockRewardChain';
	import {
		FORECAST_ASSUMPTIONS,
		FORECAST_PERIOD_SECONDS,
		networkPace
	} from '$lib/rewards/blockRewardForecast';
	import {
		BLOCK_REWARD_LOOKBACK_NOTE,
		BLOCK_REWARDS_UNKNOWN_TEXT
	} from '$lib/rewards/blockRewardStatus';
	import { REALTIME_BLOCK_REWARDS_TITLE } from '$lib/rewards/blockRewardLabels';
	import {
		BLOCK_REWARD_MAX_MICROVOI,
		BLOCK_REWARD_MIN_MICROVOI,
		FEE_SHARE_PERCENT
	} from '$lib/rewards/blockRewardConstants';
	let {
		pageAddress,
		isContract = false,
		contractId = null,
		ownerLookup = 'ok',
		onretrylookup,
		now
	}: {
		pageAddress: string;
		isContract?: boolean;
		/** The staking contract's application id, so its program can be checked; null when unknown. */
		contractId?: number | null;
		/** 'unavailable' when the page could not tell whether this address is a staking contract. */
		ownerLookup?: 'ok' | 'unavailable';
		onretrylookup?: () => void;
		now?: Date;
	} = $props();
	let clock = $state(new Date());
	let at = $derived(now ?? clock);
	let pastPayouts: { payouts: Source<Payouts> } = $state({ payouts: { state: 'loading' } });
	// Retries swap alerts for loading states or clear them; this stable region keeps focus in place.
	let blockRegion: HTMLDivElement | undefined = $state();
	const readers = {
		payouts: createReadSource(loadPayouts, (result) => (pastPayouts.payouts = result))
	};
	function retry(source: keyof typeof readers) {
		return readers[source]?.load(pageAddress, true);
	}
	$effect(() => {
		const address = pageAddress;
		untrack(() => {
			for (const reader of Object.values(readers)) void reader?.load(address);
		});
		return () => {
			for (const reader of Object.values(readers)) reader?.dispose();
		};
	});
	let blockSources = $state(createBlockRewardsState());
	let pages = $state(emptyBlockRewardPages());
	const pager = createBlockRewardPager((next) => (pages = next));
	const blockReaders = {
		status: createReadSource(
			(address, force) => loadBlockRewardStatus(address, { isContract, contractId, force }),
			(result) => (blockSources.status = result)
		),
		funding: createReadSource(
			() => loadBlockRewardFunding(),
			(result) => (blockSources.funding = result)
		),
		daily: createReadSource(
			// Ninety days for the table by week; the 30-day tile and chart keep their own window.
			(address, force) => loadBlockRewardsDaily(address, 90, force),
			(result) => (blockSources.daily = result)
		),
		network: createReadSource(
			(_, force) => loadNetworkBlockRewardsDaily(30, force),
			(result) => (blockSources.network = result)
		),
		onlineStake: createReadSource(
			() => readOnlineStake(),
			(result) => (blockSources.onlineStake = result)
		),
		lastRound: createReadSource(
			() => readLastRound(),
			(result) => (blockSources.lastRound = result)
		),
		recent: createReadSource(
			(address, force) => loadBlockRewards(address, Number.MAX_SAFE_INTEGER, force),
			(result) => (blockSources.recent = result)
		)
	};
	let visibleCount = $state(BLOCK_REWARD_ROWS_SHOWN);
	let pageResets = 0;
	function resetPages(address: string) {
		pageResets++;
		announce = false;
		pager.reset(address);
		visibleCount = BLOCK_REWARD_ROWS_SHOWN;
	}
	function retryBlock(source: keyof BlockRewardsState) {
		if (source === 'recent') resetPages(pageAddress);
		return blockReaders[source].load(pageAddress, true);
	}
	function refreshBlock(address = pageAddress) {
		resetPages(address);
		for (const reader of Object.values(blockReaders)) void reader.load(address, true);
	}
	$effect(() => {
		const address = pageAddress;
		void isContract;
		void contractId;
		untrack(() => {
			resetPages(address);
			for (const reader of Object.values(blockReaders)) void reader.load(address);
		});
		return () => {
			pager.dispose();
			for (const reader of Object.values(blockReaders)) reader.dispose();
		};
	});
	onMount(() => {
		const timer = setInterval(() => (clock = new Date()), 30000);
		return () => clearInterval(timer);
	});
	function amount(value: number | null) {
		return value === null
			? 'Unavailable'
			: value > 0 && value < 0.01
				? '<0.01 VOI'
				: `${compact(value, 2)} VOI`;
	}
	let statusSource = $derived(currentStatus(blockSources.status, isContract));
	let blockStatus = $derived(statusSource.value);
	let contract = $derived(blockRewardContract(isContract, ownerLookup));
	let contractUnknown = $derived(contract === 'unknown');
	let funding = $derived(blockSources.funding.value);
	let fundingPaused = $derived(funding?.funding === 'paused');
	let fundingUnknown = $derived(
		blockSources.funding.state === 'error' || funding?.funding === 'unknown'
	);
	// Pace is judged at the time the network rows were read, so the clock passing UTC
	// midnight does not leave the new day looking unindexed.
	let pace = $derived(
		blockSources.network.value
			? networkPace(blockSources.network.value, new Date(blockSources.network.asOf))
			: null
	);
	let lag = $derived(
		blockSources.network.value && blockSources.lastRound.value !== undefined
			? mimirLagRounds(blockSources.lastRound.value, blockSources.network.value)
			: null
	);
	let totals = $derived(historyTotals(blockSources.daily.value ?? [], at));
	let historyState: DataState = $derived(
		blockSources.daily.state === 'empty' ? 'ready' : blockSources.daily.state
	);
	let monthRows = $derived(lastDays(blockSources.daily.value ?? [], at, 30));
	let monthState: DataState = $derived(
		blockSources.daily.state === 'ready' && monthRows.length === 0
			? 'empty'
			: blockSources.daily.state
	);
	let rewardWeekRows = $derived(
		blockSources.daily.value
			? rewardWeeks(blockSources.daily.value, { now: new Date(blockSources.daily.asOf), days: 90 })
			: []
	);
	let weekState: DataState = $derived(
		blockSources.daily.state === 'loading' || blockSources.daily.state === 'error'
			? blockSources.daily.state
			: rewardWeekRows.length
				? blockSources.daily.state
				: 'empty'
	);
	const weekColumns: Column<RewardWeek>[] = [
		{ key: 'label', header: 'Week', priority: 1, cell: weekCell },
		{ key: 'amount', header: 'VOI rewarded', priority: 1, numeric: true, cell: weekAmountCell },
		{ key: 'count', header: 'Blocks rewarded', priority: 1, numeric: true, cell: weekCountCell }
	];
	let dayForecast = $derived(
		blockRewardForecast(blockSources, FORECAST_PERIOD_SECONDS.day, isContract)
	);
	let weekForecast = $derived(
		blockRewardForecast(blockSources, FORECAST_PERIOD_SECONDS.week, isContract)
	);
	const forecastSources = ['status', 'funding', 'network', 'onlineStake', 'lastRound'] as const;
	let notRegistered = $derived(!contractUnknown && blockStatus?.registered === false);
	// An unknown contract status leaves both forecasts unavailable until the lookup succeeds.
	let forecastState: DataState = $derived(
		contractUnknown
			? 'error'
			: notRegistered
				? 'ready'
				: forecastSources.some(
							(key) => (key === 'status' ? statusSource : blockSources[key]).state === 'loading'
					  )
					? 'loading'
					: dayForecast && weekForecast
						? 'ready'
						: 'error'
	);
	function retryForecast() {
		for (const key of forecastSources) void retryBlock(key);
	}
	let expectedShare = $derived(
		blockStatus?.registered === true &&
			contract === 'account' &&
			blockSources.onlineStake.value !== undefined &&
			blockStatus.balance >= BLOCK_REWARD_MIN_MICROVOI &&
			blockStatus.balance <= BLOCK_REWARD_MAX_MICROVOI
			? blockStatus.balance / blockSources.onlineStake.value
			: null
	);
	let networkBlocks = $derived(
		new Map((blockSources.network.value ?? []).map((row) => [row.day, row.blocks]))
	);
	let blockDays = $derived(
		[...monthRows]
			.sort((a, b) => a.day.localeCompare(b.day))
			.map((row) => {
				const blocks = networkBlocks.get(row.day);
				return {
					...row,
					expected: expectedShare === null || blocks === undefined ? null : expectedShare * blocks
				};
			})
	);
	let blockChartData = $derived({
		columns: ['UTC date', 'Real-time block rewards', 'Expected at current balance', 'VOI'],
		rows: blockDays.map((day) => [
			day.day,
			day.count,
			day.expected === null ? 'Unavailable' : comma(day.expected, 2),
			comma(day.amount / 1e6, 6)
		]),
		caption:
			"Mimir indexed blocks; expected = current balance / current online stake × that day's network blocks."
	});
	let blockMax = $derived(
		Math.max(1, ...blockDays.flatMap((day) => [day.count, day.expected ?? 0])) * 1.2
	);
	let recentRows = $derived(mergeBlockRewards(blockSources.recent.value ?? [], pages.extra));
	let nextStep = $derived(
		nextRewardStep(
			recentRows.length,
			visibleCount,
			blockSources.recent.value !== undefined &&
				morePagesAvailable(blockSources.recent.value, pages),
			blockSources.recent.state
		)
	);
	// Kept through a paging error, so focus stays on it and pressing it again retries.
	let showMore = $derived(nextStep !== null);
	let shownRecent = $derived(recentRows.slice(0, visibleCount));
	/** Set by a press of Show more, so the live count speaks only when asked. */
	let announce = $state(false);
	async function showMoreRewards() {
		if (pages.state === 'loading' || nextStep === null) return;
		const address = pageAddress;
		const resets = pageResets;
		const before = shownRecent.length;
		announce = true;
		if (nextStep === 'fetch') {
			await pager.more(recentRows);
			// A refresh or address change during the fetch already reset the rows shown.
			if (resets !== pageResets || address !== pageAddress || pages.state === 'error') return;
		}
		visibleCount = Math.min(before + BLOCK_REWARD_ROWS_STEP, recentRows.length);
		// The first new row, or the last row when an empty older page ended the history.
		const target = recentRows[before] ?? shownRecent.at(-1);
		await tick();
		if (showMore || !target || address !== pageAddress) return;
		document
			.querySelector<HTMLElement>(`[data-block-reward-tx="${CSS.escape(target.txid)}"]`)
			?.focus();
	}
	const fixableReasons = new Set(['suspended', 'not-opted-in', 'offline', 'keys-expired']);
	let canGoOnline = $derived(
		contract === 'account' &&
			!!blockStatus?.reasons.some((reason) => fixableReasons.has(reason.code))
	);
	const microVoi = (micro: number) => comma(micro / 1e6, 6);
	let blockColumns: Column<BlockReward>[] = $derived([
		{ key: 'time', header: 'UTC time', priority: 1, cell: timeCell },
		{ key: 'round', header: 'Round', priority: 2, numeric: true, cell: roundCell },
		{ key: 'amount', header: 'VOI', priority: 1, numeric: true, cell: amountCell },
		{ key: 'bonus', header: 'Bonus', priority: 3, numeric: true, cell: bonusCell },
		{ key: 'feeShare', header: 'Fee share', priority: 3, numeric: true, cell: feeShareCell },
		{ key: 'note', header: 'Note', priority: 2, cell: noteCell },
		{ key: 'txid', header: 'Transaction', priority: 1, cell: txCell }
	]);
</script>

{#snippet weekCell(row: RewardWeek)}{row.label}{row.inProgress ? ' (in progress)' : ''}{/snippet}
{#snippet weekAmountCell(row: RewardWeek)}{comma(row.amount / 1e6, 2)}{/snippet}
{#snippet weekCountCell(row: RewardWeek)}{comma(row.count)}{/snippet}
{#snippet timeCell(row: BlockReward)}{row.time.slice(0, 19).replace('T', ' ')}{/snippet}
{#snippet roundCell(row: BlockReward)}{comma(row.round)}{/snippet}
{#snippet amountCell(row: BlockReward)}{microVoi(row.amount)}{/snippet}
{#snippet bonusCell(row: BlockReward)}{microVoi(row.bonus)}{/snippet}
{#snippet feeShareCell(row: BlockReward)}{microVoi(
		Math.floor((row.feesCollected * FEE_SHARE_PERCENT) / 100)
	)}{/snippet}
{#snippet noteCell(row: BlockReward)}{#if row.partial}Partial (fee sink low){:else}<span
			class="text-ink-muted">—</span
		>{/if}{/snippet}
{#snippet txCell(row: BlockReward)}<a
		class="break-all text-accent underline"
		href={`https://block.voi.network/explorer/transaction/${encodeURIComponent(row.txid)}`}
		target="_blank"
		rel="noopener noreferrer"
		title={row.txid}
		data-block-reward-tx={row.txid}
		>{shortAddr(row.txid)}<span class="sr-only"> (opens in a new tab)</span></a
	>{/snippet}
<div class="min-w-0 space-y-5 [overflow-wrap:anywhere]">
	<WalletEpochPayouts epoch={pastPayouts} {at} {retry} />
	<Card title={REALTIME_BLOCK_REWARDS_TITLE}>
		{#snippet actions()}<div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
				<Button variant="soft" onclick={() => refreshBlock()}
					>Refresh real-time block rewards</Button
				>
			</div>{/snippet}
		<div bind:this={blockRegion} tabindex="-1" class="min-w-0 space-y-4 focus:outline-none">
			<div class="space-y-2">
				{#if contractUnknown}
					<InlineAlert
						message="Real-time block reward registration status unavailable"
						onretry={onretrylookup}
					/>
				{:else if blockStatus}
					<BlockRewardStatusPill status={blockStatus} />
					{#if canGoOnline}<a class="text-sm text-accent underline" href="#overview"
							>Go online with the 2 VOI incentive fee</a
						>{/if}
					<p class="text-label text-ink-muted">{BLOCK_REWARD_LOOKBACK_NOTE}</p>
				{:else if statusSource.state === 'error'}
					<InlineAlert
						message="Real-time block reward registration status unavailable"
						onretry={retryKeepingFocus(
							() => blockRegion,
							() => void retryBlock('status')
						)}
					/>
				{:else}
					<div aria-busy="true" class="h-7 w-56 max-w-full rounded-ds-xs bg-grid">
						<span class="sr-only">Loading real-time block reward registration status…</span>
					</div>
				{/if}
			</div>
			{#if fundingPaused}
				<BlockRewardsPausedAlert />
			{:else if fundingUnknown}
				<InlineAlert
					tone="warn"
					message={BLOCK_REWARDS_UNKNOWN_TEXT}
					onretry={retryKeepingFocus(
						() => blockRegion,
						() => void retryBlock('funding')
					)}
				/>
			{/if}
			{#if lag !== null && lag > BLOCK_REWARD_LAG_ALERT_ROUNDS}
				{@const minutes = lagMinutes(lag, pace)}
				<InlineAlert
					tone="warn"
					message={`Real-time block reward history is about ${minutes} minute${minutes === 1 ? '' : 's'} behind the chain.`}
				/>
			{/if}
			<div class="grid min-w-0 gap-3 sm:grid-cols-3">
				{#each [{ label: 'Today (UTC)', total: totals.today }, { label: 'Last 7 days', total: totals.week }, { label: 'Last 30 days', total: totals.month }] as item (item.label)}
					<StatTile
						label={item.label}
						value={amount(item.total.amount / 1e6)}
						detail={blockRewardCount(item.total.count)}
						state={historyState}
						asOf={blockSources.daily.asOf}
						onretry={() => void retryBlock('daily')}
					/>
				{/each}
			</div>
			<div class="space-y-2">
				<div class="grid min-w-0 gap-3 sm:grid-cols-2">
					<StatTile
						label="Chance of a real-time block reward · next 24 hours"
						value={notRegistered
							? 'Not registered'
							: dayForecast
								? chanceText(dayForecast.chance)
								: MISSING}
						state={forecastState}
						onretry={contractUnknown ? onretrylookup : retryForecast}
					/>
					<StatTile
						label="Next 7 days"
						value={notRegistered
							? 'Not registered'
							: weekForecast
								? weekForecastText(weekForecast)
								: MISSING}
						state={forecastState}
						onretry={contractUnknown ? onretrylookup : retryForecast}
					/>
				</div>
				<p class="text-label text-ink-muted">
					{FORECAST_ASSUMPTIONS}{fundingPaused ? ' Forecasts show rewards while funded.' : ''}
				</p>
			</div>
			{#if monthState === 'empty'}<p class="text-label text-ink-muted">
					No real-time block rewards returned in the last 30 days
				</p>{/if}
			<ChartFrame
				title="Daily real-time block rewards · last 30 days"
				headingLevel={3}
				summary="Daily real-time block rewards and expected real-time block rewards at the current balance for this address, UTC"
				data={blockChartData}
				state={monthState}
				onretry={() => void retryBlock('daily')}
				asOf={blockSources.daily.asOf}
				x={{ kind: 'band', values: blockDays.map((day) => day.day) }}
				y={{ domain: [0, blockMax] }}
				legend={blockDays.some((day) => day.expected !== null)
					? [
							{ label: 'Real-time block rewards', swatch: 'fill' },
							{ label: 'Expected at current balance', swatch: 'expected' },
							{ label: 'Above expected', swatch: 'hi' }
						]
					: [{ label: 'Real-time block rewards', swatch: 'fill' }]}
				describe={(index) => blockChartData.rows[index].join(' · ')}
				height={240}
			>
				{#snippet children(ctx)}<BarsVsExpected
						{ctx}
						bars={blockDays.map((day) => ({
							x: day.day,
							value: day.count,
							expected: day.expected ?? NaN
						}))}
					/>{/snippet}
			</ChartFrame>
			<div class="min-w-0 space-y-3">
				<h3 class="text-sm font-bold">Real-time block rewards by week · last 90 days</h3>
				{#if weekState === 'empty'}<p class="text-label text-ink-muted">
						No real-time block rewards returned in the last 90 days
					</p>{:else}<DataTable
						columns={weekColumns}
						rows={rewardWeekRows}
						rowKey={(row) => row.id}
						caption={`Real-time block rewards by week for ${pageAddress}; UTC weeks from Wednesday, newest first. The current week is in progress.`}
						captionHidden
						id="wallet-block-rewards-by-week"
						density="compact"
						state={weekState}
						asOf={blockSources.daily.asOf}
						onretry={() => void retryBlock('daily')}
					/>{/if}
			</div>
			<div class="min-w-0 space-y-3">
				<h3 class="text-sm font-bold">Recent real-time block rewards</h3>
				<DataTable
					columns={blockColumns}
					rows={shownRecent}
					rowKey={(row) => row.txid}
					rowName={(row) => `round ${row.round}`}
					caption={`Recent real-time block rewards for ${pageAddress}; amounts in VOI, newest first`}
					captionHidden
					id="wallet-block-rewards"
					density="compact"
					expandable
					state={blockSources.recent.state}
					asOf={blockSources.recent.asOf}
					onretry={() => void retryBlock('recent')}
					emptyText="No real-time block rewards returned for this address"
				/>
				{#if blockSources.recent.state === 'stale' && blockSources.recent.error}<InlineAlert
						tone="warn"
						message="Recent real-time block rewards did not refresh. Older real-time block rewards load after a successful refresh."
						onretry={retryKeepingFocus(
							() => blockRegion,
							() => void retryBlock('recent')
						)}
					/>{/if}
				{#if pages.state === 'error'}<InlineAlert
						tone="warn"
						message="Older real-time block rewards unavailable. Show more real-time block rewards tries again."
					/>{/if}
				<p class="sr-only" aria-live="polite">
					{#if announce && recentRows.length}Showing {shownRecent.length} of {recentRows.length} loaded
						real-time block rewards{#if !showMore && blockSources.recent.state === 'ready'}; no
							older real-time block rewards{/if}{/if}
				</p>
				{#if showMore}<Button
						variant="soft"
						aria-busy={pages.state === 'loading' || undefined}
						onclick={() => void showMoreRewards()}
						>{pages.state === 'loading'
							? 'Loading older real-time block rewards…'
							: 'Show more real-time block rewards'}</Button
					>{/if}
			</div>
		</div>
	</Card>
</div>
