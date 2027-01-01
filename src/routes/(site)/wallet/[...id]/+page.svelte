<script lang="ts">
	import { Web3Wallet, type ConnectedAccount } from 'avm-wallet-svelte';
	import { connectedWallets } from '$lib/chain/wallet.svelte';
	import { get } from 'svelte/store';
	import { pinnedFlows } from '$lib/chain/flowAccount';
	import { pickNavigation } from '$lib/utils/walletSelection';
	import { pageAccountState } from '$lib/chain/signerGate';
	import { algodClient, algodIndexer } from '$lib/utils/algod';
	import { PUBLIC_WALLETCONNECT_PROJECT_ID as wcProjectId } from '$env/static/public';
	import { goto, invalidate } from '$app/navigation';
	import { browser } from '$app/environment';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { Button } from '$lib/ds/Button';
	import { Card } from '$lib/ds/Card';
	import { CopyButton } from '$lib/ds/CopyButton';
	import { InlineAlert } from '$lib/ds/InlineAlert';
	import { WalletSearchPage } from '$lib/ds/WalletSearchPage';
	import { WalletRewards } from '$lib/ds/WalletRewards';
	import { StatusPill } from '$lib/ds/StatusPill';
	import { Tabs, createHashTabs } from '$lib/ds/Tabs';
	import { WalletOverview } from '$lib/ds/WalletOverview';
	import { WalletContractsPanel } from '$lib/ds/WalletContractsPanel';
	import { WalletAvatar } from '$lib/ds/WalletAvatar';
	import { shortAddr, comma } from '$lib/ds/format';
	import { ineligibleNodeAccounts, reasonsText, warningText } from '$lib/rewards/transition';
	import { canFixByRegistering } from '$lib/rewards/blockRewardStatus';
	import { WALLET_TABS } from '$lib/ds/Tabs/hash';
	import { retryKeepingFocus } from '$lib/ds/retryFocus';
	import { glyphs, toneClasses, type DataState } from '$lib/ds/types';
	import { createWalletRouteSync } from '$lib/wallet/routeSync.svelte';
	import { createWalletIdentity } from '$lib/wallet/identity.svelte';
	import { summarizeWallet } from '$lib/wallet/summary';
	import { loadWallet, type LegacyAccount, type WalletSnapshot } from '$lib/wallet/load';
	import { loadContracts, type ContractsSnapshot } from '$lib/wallet/contracts';
	import NodeComponent from '$lib/component/NodeComponent.svelte';
	import CalculatorComponent from '$lib/component/CalculatorComponent.svelte';
	import PortfolioComponent from '$lib/component/PortfolioComponent.svelte';
	import { buildStakingContractMap } from '$lib/wallet/stakingContracts';
	import TransactionExportPanel from '$lib/component/TransactionExportPanel.svelte';

	let {
		data
	}: {
		data: {
			walletId: string | null;
			parentWalletId: string | null;
			contractId?: number | null;
			ownerLookup?: 'ok' | 'unavailable';
			hash?: string;
		};
	} = $props();
	const walletId = $derived(data.walletId ?? '');
	const identity = createWalletIdentity(() => walletId);
	const parentWalletId = $derived(data.parentWalletId);
	const ownerLookup = $derived(data.ownerLookup ?? 'ok');
	let panel: HTMLDivElement | undefined = $state();
	const tabs = createHashTabs({ ids: WALLET_TABS, panel: () => panel, reveal: revealConsensus });
	const sections = WALLET_TABS.map((id) => ({
		id,
		label: id[0].toUpperCase() + id.slice(1),
		href: `#${id}`
	}));
	let snapshot = $state<WalletSnapshot | null>(null);
	let childAccounts = $state<LegacyAccount[]>([]);
	let loadState = $state<DataState>('loading');
	let refreshFailed = $state(false);
	let now = $state(Date.now());
	const consensusHashes = ['#consensus', '#go-online'];
	let consensus: HTMLDetailsElement | undefined = $state();
	let goOnline = $state(false);
	let showNode = $state(untrack(() => consensusHashes.includes(tabs.hash.toLowerCase())));
	let nodeAddress = untrack(() => walletId);
	let autoOpened = false;
	$effect(() => {
		if (nodeAddress !== walletId) {
			nodeAddress = walletId;
			autoOpened = false;
			showNode = false;
		}
		if (!autoOpened && canFixByRegistering(viewOwner?.health?.eligibility?.status)) {
			autoOpened = true;
			showNode = true;
		}
	});
	$effect(() => {
		void tabs.revision;
		if (consensusHashes.includes(tabs.hash.toLowerCase())) showNode = true;
	});
	function revealConsensus(hash: string) {
		const target = hash.toLowerCase();
		if (!consensus || !consensusHashes.includes(target)) return false;
		consensus.scrollIntoView({
			block: 'start',
			behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
		});
		// The registration dialog returns focus here when it closes.
		consensus.focus({ preventScroll: true });
		if (target === '#go-online' && yours) goOnline = true;
		return true;
	}
	// The router still holds #consensus after the URL is normalized to #overview, so it ignores a
	// second click on this link. goto always navigates, and keeps Back and Forward in step.
	function openNodeHealth(event: MouseEvent) {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		void goto('#consensus', { noScroll: true, keepFocus: true });
	}
	let sequence = 0;
	let loadedAddress = $state('');
	let loadedOwner = $state('');
	const snapshotMatches = $derived(
		loadedAddress === walletId && loadedOwner === (parentWalletId || walletId)
	);
	const knownContractSet = $derived(
		ownerLookup === 'ok' && snapshotMatches
			? (snapshot?.contractSet ?? 'unavailable')
			: 'unavailable'
	);
	let contractsSnapshot = $state.raw<ContractsSnapshot | null>(null);
	let contractsLoadState = $state<DataState>('loading');
	let contractsRefreshFailed = $state(false);
	let contractsLoadedAddress = $state('');
	let contractsLoadedOwner = $state('');
	let contractsSequence = 0;
	let portfolio: PortfolioComponent | undefined = $state();
	const contractsMatch = $derived(
		contractsLoadedAddress === walletId && contractsLoadedOwner === (parentWalletId || walletId)
	);
	const viewContracts = $derived(
		snapshotMatches
			? (snapshot?.contracts.filter(
					(contract) => !parentWalletId || contract.address === walletId
				) ?? [])
			: []
	);
	let exportAddress = $state('');
	const exportOpen = $derived(exportAddress === walletId && !!walletId);
	const exportSuggestions = $derived.by(() => {
		if (parentWalletId) return [{ address: parentWalletId, label: 'Owner address' }];
		if (ownerLookup !== 'ok') return [];
		const contracts = [
			...viewContracts,
			...(contractsMatch ? (contractsSnapshot?.contracts ?? []) : [])
		];
		return [
			...new Map(
				contracts.map((contract) => [
					contract.address,
					{
						address: contract.address,
						label: `Contract ${contract.contractId}`
					}
				])
			).values()
		];
	});
	const exportStakingContracts = $derived(
		[
			...buildStakingContractMap([
				...viewContracts,
				...(contractsMatch ? (contractsSnapshot?.contracts ?? []) : [])
			])
		].map(([address, contractId]) => ({ address, contractId }))
	);
	const stakingContractsAvailable = $derived(
		ownerLookup === 'ok' &&
			(knownContractSet === 'ready' ||
				(contractsMatch && contractsSnapshot?.contractSet === 'ready'))
	);
	const exportSuggestionsAvailable = $derived(
		ownerLookup === 'ok' &&
			(!!parentWalletId ||
				knownContractSet === 'ready' ||
				(contractsMatch && contractsSnapshot?.contractSet === 'ready'))
	);
	$effect(() => {
		void walletId;
		exportAddress = '';
	});
	function closeExport() {
		exportAddress = '';
		document.getElementById('voi-activity-export-entry')?.focus();
	}
	const viewOwner = $derived(
		parentWalletId || !snapshotMatches || ownerLookup !== 'ok' ? null : (snapshot?.owner ?? null)
	);
	const viewAccount = $derived(viewOwner ?? viewContracts[0] ?? null);
	const transitionWarning = $derived(ineligibleNodeAccounts(viewOwner, viewContracts)[0]);
	const dataState = $derived(
		loadState === 'ready' && snapshot && now - Date.parse(snapshot.asOf) > 300000
			? 'stale'
			: loadState
	);
	const summary = $derived(
		summarizeWallet({
			owner: viewOwner,
			contracts: viewContracts,
			contractSet: knownContractSet,
			ownerLookup,
			state: dataState,
			now,
			tokens: snapshot?.tokens,
			price: snapshot?.price
		})
	);
	const accountState = $derived(pageAccountState(walletId, $connectedWallets));
	const yours = $derived(accountState.state === 'yours');
	const ownerState = $derived(pageAccountState(parentWalletId, $connectedWallets));
	const avatar = $derived.by(() => {
		const hash = Array.from(walletId).reduce(
			(value, char) => (value * 31 + char.charCodeAt(0)) >>> 0,
			0
		);
		return `linear-gradient(135deg, hsl(${20 + (hash % 311)} 75% 72%), hsl(${20 + ((hash + 90) % 311)} 75% 58%))`;
	});

	function searchWallet(address: string) {
		void goto(`/wallet/${address}`, { invalidateAll: true });
	}
	// Only a user pick navigates. Restore and store notifications never call this handler (TASK-132).
	function handleAccountPicked(pick: ConnectedAccount) {
		const target = pickNavigation({
			pick,
			routeAddress: walletId,
			pinned: get(pinnedFlows) > 0
		});
		if (target) goto(target, { invalidateAll: true });
	}

	const updateAccountInfo = async (address: string, force = false) => {
		if (!browser || !walletId) return;
		const requestedAddress = walletId;
		const request = ++sequence;
		if (loadedAddress !== requestedAddress || loadedOwner !== address) {
			snapshot = null;
			childAccounts = [];
		}
		loadState = 'loading';
		refreshFailed = false;
		try {
			const result = await loadWallet(address, requestedAddress, force);
			if (
				request !== sequence ||
				walletId !== requestedAddress ||
				(parentWalletId || walletId) !== address
			)
				return;
			snapshot = result;
			childAccounts = result.children;
			loadedAddress = requestedAddress;
			loadedOwner = address;
			loadState = 'ready';
			now = Date.now();
		} catch (error) {
			if (
				request !== sequence ||
				walletId !== requestedAddress ||
				(parentWalletId || walletId) !== address
			)
				return;
			console.error('Error updating account info:', error);
			loadState = snapshot ? 'stale' : 'error';
			refreshFailed = snapshot !== null;
		}
	};
	async function updateContracts(force = false) {
		if (!browser || !walletId) return;
		const requestedAddress = walletId;
		const requestedOwner = parentWalletId || walletId;
		const request = ++contractsSequence;
		if (contractsLoadedAddress !== requestedAddress || contractsLoadedOwner !== requestedOwner) {
			contractsSnapshot = null;
		}
		contractsLoadState = 'loading';
		contractsRefreshFailed = false;
		try {
			const result = await loadContracts(requestedOwner, requestedAddress, force);
			if (
				request !== contractsSequence ||
				walletId !== requestedAddress ||
				(parentWalletId || walletId) !== requestedOwner
			)
				return;
			contractsLoadedAddress = requestedAddress;
			contractsLoadedOwner = requestedOwner;
			// A failed list remains unknown even when old rows are retained for display.
			if (result.contractSet === 'unavailable') {
				contractsSnapshot = contractsSnapshot
					? { ...contractsSnapshot, contractSet: 'unavailable' }
					: result;
				contractsRefreshFailed = true;
				contractsLoadState = contractsSnapshot.contracts.length > 0 ? 'stale' : 'error';
				return;
			}
			contractsSnapshot = result;
			contractsLoadedAddress = requestedAddress;
			contractsLoadedOwner = requestedOwner;
			contractsLoadState = 'ready';
		} catch (error) {
			if (
				request !== contractsSequence ||
				walletId !== requestedAddress ||
				(parentWalletId || walletId) !== requestedOwner
			)
				return;
			contractsLoadedAddress = requestedAddress;
			contractsLoadedOwner = requestedOwner;
			console.error('Error updating contracts:', error);
			// Retained rows stay visible, but a failed refresh leaves their source unknown: no actions.
			if (contractsSnapshot)
				contractsSnapshot = { ...contractsSnapshot, contractSet: 'unavailable' };
			contractsLoadState = contractsSnapshot ? 'stale' : 'error';
			contractsRefreshFailed = contractsSnapshot !== null;
		}
	}
	$effect(() => {
		void walletId;
		void parentWalletId;
		if (tabs.current === 'contracts')
			untrack(() => {
				void updateContracts();
			});
	});
	createWalletRouteSync(
		() => walletId,
		() => parentWalletId,
		updateAccountInfo
	);
	onMount(() => {
		const timer = setInterval(() => {
			now = Date.now();
		}, 30000);
		return () => clearInterval(timer);
	});
	onDestroy(() => {
		sequence++;
		contractsSequence++;
	});
	function refresh() {
		if (!browser || !walletId) return;
		if (ownerLookup === 'unavailable') return invalidate('wallet:id');
		// Overview data is reloaded too, so a completed withdrawal is not shown stale there.
		if (tabs.current === 'contracts')
			return Promise.all([
				updateContracts(true),
				updateAccountInfo(parentWalletId || walletId, true)
			]).then(() => undefined);
		if (tabs.current === 'holdings')
			return Promise.all([
				portfolio?.refresh(),
				updateAccountInfo(parentWalletId || walletId, true)
			]).then(() => undefined);
		return updateAccountInfo(parentWalletId || walletId, true);
	}
</script>

<svelte:head
	><title>{walletId ? `${shortAddr(walletId)} · Wallet` : 'Wallet'} · Voi Rewards</title
	></svelte:head
>

<div class="min-w-0">
	<div
		class={walletId
			? 'on-hero rounded-b-hero bg-hero pb-[70px] pt-8 text-on-hero md:pb-[84px]'
			: 'on-hero bg-hero pt-6 text-on-hero'}
	>
		<div class="container-page min-w-0 space-y-5">
			<div class="flex min-w-0 flex-wrap items-start justify-between gap-5">
				{#if walletId}<div class="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-4">
						<WalletAvatar gradient={avatar} src={identity.avatar} />
						<div class="min-w-0 flex-1 basis-40">
							<h1 class="break-words text-title">
								{walletId ? (identity.name ?? shortAddr(walletId)) : 'Check a wallet'}
							</h1>
							{#if walletId}<div
									class="mt-2 flex min-w-0 items-center gap-2 text-label text-on-hero-muted"
								>
									<span class="min-w-0 break-all">{walletId}</span><CopyButton
										onHero
										text={walletId}
										what="wallet address"
									/>
								</div>{/if}
						</div>
					</div>{/if}
				<div class="wallet-picker relative ml-auto max-w-full">
					<Web3Wallet
						accountMode="navigation"
						currentAccount={accountState.state === 'yours' ? accountState.signingEntry : null}
						enabledWallets={['walletconnect', 'kibisis', 'lute', 'biatec', 'voiwallet']}
						{algodClient}
						indexerClient={algodIndexer}
						wcConfig={{
							projectId: wcProjectId,
							name: 'Voi Rewards Auditor',
							description: 'Voi Rewards Auditor',
							url: 'https://voirewards.com',
							icons: ['https://voirewards.com/android-chrome-192x192.png']
						}}
						class="bg-surface-2 text-ink"
						allowWatchAccounts={true}
						showSignInStatus={false}
						displayMode="dropdown"
						onAccountPicked={handleAccountPicked}
					>
						{#snippet trigger({ toggle })}
							<button
								type="button"
								onclick={toggle}
								class="rounded-ds-sm bg-surface-2 px-4 py-2 text-ink"
								aria-label={$connectedWallets.length ? 'Your accounts' : 'Connect wallet'}
							>
								{$connectedWallets.length
									? accountState.state === 'yours'
										? (accountState.signingEntry.name ?? shortAddr(walletId))
										: 'Your accounts'
									: 'Connect wallet'}
							</button>
						{/snippet}
					</Web3Wallet>
				</div>
			</div>
			{#if walletId}
				<div class="flex flex-wrap gap-2">
					<StatusPill
						onHero
						tone={viewAccount?.isParticipating ? 'ok' : viewAccount ? 'neutral' : 'info'}
						label={viewAccount
							? `${parentWalletId ? 'Contract' : 'Owner'} · ${viewAccount.isParticipating ? 'online' : 'offline'}`
							: 'Loading account status'}
					/>
					{#if snapshot}<StatusPill
							onHero
							tone="info"
							label={snapshot.contractSet === 'unavailable'
								? 'Lock contracts unavailable'
								: `${viewContracts.length} lock ${viewContracts.length === 1 ? 'contract' : 'contracts'}`}
						/>{/if}
					<StatusPill
						onHero
						tone={yours ? 'ok' : 'neutral'}
						label={yours
							? 'Your account'
							: accountState.state === 'watch-only'
								? 'Watch only'
								: 'Read-only'}
					/>
				</div>
				{#if !yours}
					<p class="text-label text-on-hero-muted">
						{accountState.state === 'watch-only'
							? 'Read-only. This account is connected for watching only.'
							: $connectedWallets.length
								? "Read-only. This isn't one of your connected accounts."
								: 'Read-only. Connect a wallet to act on your own accounts.'}
					</p>
				{/if}
				{#if parentWalletId}
					{#if ownerState.state === 'yours'}
						<p class="text-label text-on-hero-muted">
							This contract belongs to your account <a
								class="underline"
								href={`/wallet/${parentWalletId}`}
								>{ownerState.signingEntry.name ?? shortAddr(parentWalletId)}</a
							>. Manage it from your account page.
						</p>
					{:else}<a
							class="inline-block text-label text-on-hero-muted underline"
							href={`/wallet/${parentWalletId}`}
							>View owner {shortAddr(parentWalletId)} and all contracts →</a
						>{/if}
				{/if}
			{/if}
			{#if walletId}<Tabs
					variant="nav"
					items={sections}
					current={tabs.current}
					label="Wallet sections"
				/>{/if}
		</div>
	</div>
	{#if !walletId}<WalletSearchPage onsubmit={searchWallet} />{/if}
	<div
		hidden={!walletId}
		bind:this={panel}
		tabindex="-1"
		role="region"
		class="container-page relative -mt-[60px] min-w-0 pb-8"
		aria-label="Wallet section"
	>
		{#if walletId}{#key walletId}
				{#if loadState !== 'loading' && transitionWarning}
					<!-- InlineAlert's look, with the link inside the box: below it, the link sat on the hero's edge. -->
					<div
						role="status"
						class="mb-4 flex flex-wrap items-center gap-2 rounded-ds-sm p-3 text-sm {toneClasses.warn}"
					>
						<span aria-hidden="true">{glyphs.warn.pill}</span><span
							>{`${warningText(viewOwner === null ? 'This staking contract' : transitionWarning === viewOwner ? 'This account' : 'A staking contract on this account')} ${reasonsText(transitionWarning.health!.eligibility!.status)}`}</span
						>
						<a
							class="font-bold underline"
							href={transitionWarning === viewOwner ? '#consensus' : '#contracts'}
							onclick={transitionWarning === viewOwner ? openNodeHealth : undefined}
							>{transitionWarning === viewOwner ? 'See node health' : 'See contracts'}</a
						>
					</div>
				{/if}
				{#if tabs.current === 'overview'}
					<WalletOverview
						{summary}
						contracts={viewContracts}
						pageAddress={walletId}
						isContract={!!parentWalletId}
						contractId={data.contractId ?? null}
						{accountState}
						asOf={snapshot?.asOf}
						{now}
						onrefresh={refresh}
					/>
					<details
						bind:this={consensus}
						bind:open={showNode}
						tabindex="-1"
						class="mt-bento scroll-mt-6 rounded-card border border-line bg-surface p-card"
					>
						<summary class="cursor-pointer font-bold text-accent">Consensus details</summary>
						{#if showNode}<div class="legacy-panel mt-4">
								<NodeComponent
									{walletId}
									bind:goOnline
									parentWalletId={parentWalletId ?? null}
									contractId={childAccounts.find((account) => account.address === walletId)
										?.contractId ?? null}
								/>
							</div>{/if}
					</details>
				{:else if tabs.current === 'holdings'}
					<div class="min-w-0">
						<PortfolioComponent
							bind:this={portfolio}
							walletAddress={walletId}
							parentWalletAddress={parentWalletId ?? null}
							holdingsSplit={snapshot
								? {
										pageAddress: loadedAddress,
										owner: viewOwner,
										contracts: viewContracts,
										contractSet: knownContractSet,
										ownerAddress: loadedOwner,
										ownerLookup
									}
								: undefined}
							onaccountchange={() => void updateAccountInfo(parentWalletId || walletId, true)}
						/>
					</div>
				{:else if tabs.current === 'rewards'}
					<WalletRewards
						pageAddress={walletId}
						isContract={!!parentWalletId}
						contractId={data.contractId ?? null}
						{ownerLookup}
						onretrylookup={refresh}
					/>
				{:else if tabs.current === 'contracts'}
					<WalletContractsPanel
						contracts={contractsMatch ? (contractsSnapshot?.contracts ?? []) : []}
						pageAddress={walletId}
						{accountState}
						state={contractsMatch ? contractsLoadState : 'loading'}
						contractSet={ownerLookup === 'ok' ? contractsSnapshot?.contractSet : 'unavailable'}
						asOf={contractsSnapshot?.asOf}
						{now}
						onrefresh={refresh}
					/>
					{#if contractsRefreshFailed && contractsLoadState === 'stale'}<div class="mt-3">
							<InlineAlert
								tone="warn"
								message="Refresh failed; showing the last loaded contracts."
								onretry={retryKeepingFocus(() => panel, refresh)}
							/>
						</div>{/if}
				{:else if tabs.current === 'calculator'}
					<Card title="Calculator"><CalculatorComponent walletAddress={walletId} /></Card>
				{/if}
				<div
					class="mt-5 flex flex-wrap items-center justify-between gap-3 text-label text-ink-muted"
				>
					<p>
						{#if snapshot}Block {comma(snapshot.owner.round)} · data as of
							<time datetime={snapshot.asOf}>{new Date(snapshot.asOf).toUTCString()}</time
							>{:else}Wallet data loads in your browser.{/if}
					</p>
					<div class="flex flex-wrap gap-2">
						<Button
							id="voi-activity-export-entry"
							variant="soft"
							size="sm"
							aria-expanded={exportOpen}
							aria-controls="voi-activity-export"
							onclick={() => {
								if (exportOpen) closeExport();
								else exportAddress = walletId;
							}}>Export wallet activity</Button
						>
						<Button
							variant="soft"
							size="sm"
							onclick={refresh}
							disabled={tabs.current === 'contracts'
								? contractsLoadState === 'loading'
								: loadState === 'loading'}>Refresh wallet data</Button
						>
					</div>
				</div>
				{#if exportOpen}
					<TransactionExportPanel
						pageAddress={walletId}
						suggestions={exportSuggestions}
						suggestionsAvailable={exportSuggestionsAvailable}
						stakingContracts={exportStakingContracts}
						{stakingContractsAvailable}
						onclose={closeExport}
					/>
				{/if}
				{#if dataState === 'stale'}<div class="mt-3">
						<InlineAlert
							tone="warn"
							message={refreshFailed
								? 'Refresh failed; showing the last loaded wallet data.'
								: 'Wallet data is more than five minutes old.'}
							onretry={retryKeepingFocus(() => panel, refresh)}
						/>
					</div>{/if}
			{/key}{/if}
	</div>
</div>

<style>
	.wallet-picker :global(.avm-wallet__dropdown) {
		left: auto;
		right: 0;
		min-width: 0;
		width: min(360px, calc(100vw - 32px));
		max-width: calc(100vw - 32px);
	}
	/* Legacy panels retain their own layouts until W3/W4; contain their wide content locally. */
	.legacy-panel {
		min-width: 0;
		max-width: 100%;
		overflow-x: auto;
	}
</style>
