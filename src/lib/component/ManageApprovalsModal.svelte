<script lang="ts">
	import {
		pageAccountState,
		signerMatchesAccount,
		wrongSignerMessage
	} from '$lib/chain/signerGate';
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import type { FungibleTokenType, TokenApproval } from '$lib/types/assets';
	import { arc200Approve, arc200RevokeApproval, fetchOutgoingApprovals } from '$lib/utils/arc200';
	import { connectedWallets, signTransactions, capturePageSigner } from '$lib/chain/wallet.svelte';
	import { decimalToBaseUnits, exactBalance } from '$lib/chain/baseUnits';
	import { baseUnitsToDecimal, isDecimalAmount } from '$lib/chain/sendAmounts';
	import { trackPending } from '$lib/chain/sendAndConfirm';
	import { createTrackingDeps } from '$lib/chain/trackingDeps';
	import {
		addPendingApproval,
		hasPendingApproval,
		holdPendingApproval,
		isPendingApprovalKey,
		loadPendingApprovals,
		removePendingApproval,
		type PendingApproval
	} from '$lib/chain/pendingApprovals';
	import { algodClient, algodIndexer } from '$lib/utils/algod';
	import algosdk from 'algosdk';
	import WalletSearch from './WalletSearch.svelte';
	import ResolvedAddress from './ResolvedAddress.svelte';

	const dispatch = createEventDispatcher();
	$: accountState = pageAccountState(walletId, $connectedWallets);
	$: canSignTransactions = accountState.state === 'yours';

	export let open = false;
	export let token: FungibleTokenType;
	export let walletId: string | undefined;

	let isLoading = false;
	let isRevoking: string | null = null;
	let isApproving = false;
	let approvalError: string | null = null;
	let approvalSuccess = false;
	let successTxId: string | null = null;
	let isRefreshing = false;
	let loadFailed = false; // The last lookup failed, so the list is unknown rather than empty

	let spenderAddress = '';
	let spenderText = '';
	let approvalAmount = '';
	let outgoingApprovals: TokenApproval[] = [];
	let refreshTrigger = 0; // Used to trigger re-fetches
	let hasChanges = false; // Track if any changes were made

	// The account and token the shown error or success belongs to. A result can arrive after they
	// changed, and must not be shown for the new ones.
	let noticeWallet: string | undefined;
	let noticeTokenId: string | undefined;
	$: noticeIsCurrent = noticeWallet === walletId && noticeTokenId === token.id;

	const unconfirmedMessage =
		'This spender has a change listed under Unconfirmed changes. Wait until it is settled, then try again. Nothing was sent.';
	const revokeWarning =
		'The earlier approval may still land after the revocation, so check the list again once both are settled.';
	const trackingDeps = createTrackingDeps(algodClient, algodIndexer);
	const trackers = new Map<string, AbortController>();
	let pendingApprovals: PendingApproval[] = [];
	let expiredApprovals: PendingApproval[] = [];
	// Submitted by this dialog and still waiting for its answer, so not listed or tracked yet.
	let submittingTxId: string | null = null;
	let destroyed = false;

	$: pendingWallet = open && isArc200 ? walletId : undefined;
	$: syncPending(pendingWallet, token.id);
	$: pendingGrantSpenders = new Set(
		pendingApprovals.filter((record) => record.kind === 'grant').map((record) => record.spender)
	);
	$: shownExpired = expiredApprovals.filter(
		(record) => record.wallet === walletId && record.tokenId === token.id
	);

	onMount(() => {
		window.addEventListener('storage', handleStorage);
		return () => window.removeEventListener('storage', handleStorage);
	});

	onDestroy(() => {
		destroyed = true;
		for (const controller of trackers.values()) controller.abort();
		trackers.clear();
	});

	// Lists the saved changes of this wallet and token, and tracks exactly those.
	function syncPending(wallet: string | undefined, tokenId: string) {
		if (destroyed) return;
		pendingApprovals = wallet
			? loadPendingApprovals(wallet).filter(
					(record) => record.tokenId === tokenId && record.txId !== submittingTxId
				)
			: [];
		const listed = new Set(pendingApprovals.map((record) => record.txId));
		for (const [txId, controller] of trackers) {
			if (listed.has(txId)) continue;
			controller.abort();
			trackers.delete(txId);
		}
		for (const record of pendingApprovals) {
			if (!trackers.has(record.txId)) void trackRecord(record);
		}
	}

	async function trackRecord(record: PendingApproval) {
		const { txId, lastValid } = record;
		const controller = new AbortController();
		trackers.set(txId, controller);
		const outcome = await trackPending(
			{ status: 'pending', txIds: [txId], firstTxId: txId, lastValid },
			trackingDeps,
			{ signal: controller.signal }
		);
		if (controller.signal.aborted) return;
		if (outcome.status !== 'confirmed' && outcome.status !== 'expired') return;
		removePendingApproval(record.wallet, txId);
		if (outcome.status === 'expired') expiredApprovals = [...expiredApprovals, record];
		hasChanges = true;
		syncPending(pendingWallet, token.id);
		refreshTrigger++;
	}

	function handleStorage(event: StorageEvent) {
		// A null key means the whole storage was cleared.
		if (event.key !== null && !isPendingApprovalKey(event.key)) return;
		const before = pendingApprovals;
		syncPending(pendingWallet, token.id);
		// Another tab settled a change listed here.
		if (before.some((record) => !trackers.has(record.txId))) {
			hasChanges = true;
			refreshTrigger++;
		}
	}

	$: isArc200 = token.type === 'arc200';
	$: tokenName = token.name;
	$: tokenSymbol = token.symbol;
	$: tokenDecimals = token.decimals;

	// Format base units exactly, with thousands separators and at least two decimals where the
	// token has them.
	function formatTokenAmount(units: bigint, decimals: number): string {
		const [whole, fraction = ''] = baseUnitsToDecimal(units, decimals).split('.');
		const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
		const shown = fraction.padEnd(Math.min(2, decimals), '0');
		return shown ? `${grouped}.${shown}` : grouped;
	}

	// Convert the entered amount to base units, or null when it is not a positive amount the token
	// can hold exactly (never truncated).
	function parseTokenAmount(amount: string, decimals: number): bigint | null {
		const trimmed = amount.trim();
		// A comma is accepted only as a thousands separator in the whole part ('1,000.5'), never as a
		// decimal comma: '1,5' must not sign 15.
		if (trimmed.includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(trimmed)) return null;
		const cleanAmount = trimmed.replace(/,/g, '');
		if (!isDecimalAmount(cleanAmount)) return null;
		const fraction = cleanAmount.split('.')[1] ?? '';
		if (/[1-9]/.test(fraction.slice(decimals))) return null;
		const units = decimalToBaseUnits(cleanAmount, decimals);
		return units > 0n ? units : null;
	}

	// Format date for display
	function formatDate(timestamp: number): string {
		return new Date(timestamp * 1000).toLocaleDateString();
	}

	// Load approvals when modal opens
	$: if (open && walletId && isArc200) {
		loadApprovals();
	}

	// Also trigger refresh when refreshTrigger changes
	$: if (refreshTrigger > 0 && open && walletId && isArc200) {
		loadApprovals();
	}

	let latestLoad = 0;
	async function loadApprovals() {
		if (!walletId) return;

		// Only the newest lookup may fill the list: an older one can be for another account.
		const load = ++latestLoad;
		isLoading = true;
		loadFailed = false;

		try {
			// Fetch outgoing approvals for this token
			const allApprovals = await fetchOutgoingApprovals(walletId);
			if (load !== latestLoad) return;
			outgoingApprovals = allApprovals.filter(
				(approval) => approval.contractId.toString() === token.id
			);
		} catch (error) {
			if (load !== latestLoad) return;
			console.error('Error loading approvals:', error);
			outgoingApprovals = [];
			loadFailed = true;
		} finally {
			if (load === latestLoad) isLoading = false;
		}
	}

	async function handleCreateApproval() {
		if (isApproving || isRevoking !== null) return;
		noticeWallet = walletId;
		noticeTokenId = token.id;
		if (!canSignTransactions) {
			approvalError = wrongSignerMessage();
			return;
		}
		if (!walletId || !spenderAddress || !approvalAmount) {
			approvalError = 'Please fill in all fields';
			return;
		}

		try {
			// The account the user confirmed, taken before any await.
			const target = walletId;
			const tokenId = token.id;
			const signer = capturePageSigner(target);
			if (!signerMatchesAccount(signer, target)) {
				approvalError = wrongSignerMessage();
				return;
			}
			isApproving = true;
			approvalError = null;
			approvalSuccess = false;
			successTxId = null;
			expiredApprovals = [];

			// Validate spender address
			if (!algosdk.isValidAddress(spenderAddress)) {
				throw new Error('Invalid spender address');
			}

			// Parse amount
			const rawAmount = parseTokenAmount(approvalAmount, tokenDecimals);
			if (rawAmount === null) {
				throw new Error('Invalid amount');
			}

			const spender = spenderAddress;
			if (hasPendingApproval(target, tokenId, spender)) throw new Error(unconfirmedMessage);

			// Call API to create approval
			const result = await arc200Approve(
				Number(token.id),
				spenderAddress,
				rawAmount,
				walletId,
				async (txnsToSign: algosdk.Transaction[]) => {
					const signedTxns = await signTransactions([txnsToSign], signer);
					if (!signedTxns) {
						throw new Error('User rejected transaction signing');
					}
					return signedTxns;
				},
				{
					beforeSend({ txId, lastValid }) {
						// Another tab may have sent a change while the wallet was open.
						if (hasPendingApproval(target, tokenId, spender)) throw new Error(unconfirmedMessage);
						try {
							addPendingApproval({
								wallet: target,
								tokenId,
								spender,
								kind: 'grant',
								amount: rawAmount.toString(),
								txId,
								lastValid,
								createdAt: Date.now()
							});
						} catch {
							throw new Error("Couldn't save a record of this approval, so nothing was sent.");
						}
						submittingTxId = txId;
					}
				}
			);

			if (result.status === 'confirmed' || result.status === 'rejected') {
				removePendingApproval(target, result.txId);
			}
			if (result.status === 'not-sent' || result.status === 'rejected') {
				throw new Error(result.error || 'Failed to create approval');
			}

			if (result.status === 'confirmed') {
				approvalSuccess = true;
				successTxId = result.txId;
			}
			if (walletId === target && token.id === tokenId) {
				spenderAddress = '';
				spenderText = '';
				approvalAmount = '';
			}
			hasChanges = true;

			// Refresh the approvals list
			refreshTrigger++;
		} catch (error) {
			console.error('Error creating approval:', error);
			approvalError = error instanceof Error ? error.message : 'Failed to create approval';
		} finally {
			isApproving = false;
			submittingTxId = null;
			syncPending(pendingWallet, token.id);
		}
	}

	// Handle spender address selection from WalletSearch
	function handleSpenderSelected(address: string) {
		spenderAddress = address;
	}

	async function handleRevokeApproval(approval: Pick<TokenApproval, 'spender' | 'transactionId'>) {
		if (isApproving || isRevoking !== null) return;
		noticeWallet = walletId;
		noticeTokenId = token.id;
		if (!walletId || !canSignTransactions) {
			approvalError = wrongSignerMessage();
			return;
		}

		try {
			// The account the user confirmed, taken before any await.
			const target = walletId;
			const tokenId = token.id;
			const signer = capturePageSigner(target);
			if (!signerMatchesAccount(signer, target)) {
				approvalError = wrongSignerMessage();
				return;
			}
			isRevoking = approval.transactionId;
			approvalError = null;
			approvalSuccess = false;
			successTxId = null;
			expiredApprovals = [];

			// Call API to revoke approval
			const result = await arc200RevokeApproval(
				Number(token.id),
				approval.spender,
				walletId,
				async (txnsToSign: algosdk.Transaction[]) => {
					const signedTxns = await signTransactions([txnsToSign], signer);
					if (!signedTxns) {
						throw new Error('User rejected transaction signing');
					}
					return signedTxns;
				},
				{
					beforeSend({ txId, lastValid }) {
						const record: PendingApproval = {
							wallet: target,
							tokenId,
							spender: approval.spender,
							kind: 'revoke',
							amount: '0',
							txId,
							lastValid,
							createdAt: Date.now()
						};
						try {
							addPendingApproval(record);
						} catch {
							// Revoking must stay possible when storage is full or blocked.
							holdPendingApproval(record);
						}
						submittingTxId = txId;
					}
				}
			);

			if (result.status === 'confirmed' || result.status === 'rejected') {
				removePendingApproval(target, result.txId);
			}
			if (result.status === 'not-sent' || result.status === 'rejected') {
				throw new Error(result.error || 'Failed to revoke approval');
			}

			if (result.status === 'confirmed') {
				approvalSuccess = true;
				successTxId = result.txId;
			}
			hasChanges = true;

			// Refresh the approvals list
			refreshTrigger++;
		} catch (error) {
			console.error('Error revoking approval:', error);
			approvalError = error instanceof Error ? error.message : 'Failed to revoke approval';
		} finally {
			isRevoking = null;
			submittingTxId = null;
			syncPending(pendingWallet, token.id);
		}
	}

	async function refreshApprovals() {
		if (isRefreshing) return;

		isRefreshing = true;
		approvalError = null;
		try {
			await loadApprovals();
		} finally {
			isRefreshing = false;
		}
	}

	function closeModal() {
		if (hasChanges || submittingTxId !== null || pendingApprovals.length > 0) {
			// Only dispatch events if changes were made or may still take effect
			dispatch('approvalChanged');
		}
		expiredApprovals = [];
		open = false;
	}
</script>

{#if open}
	<div class="fixed inset-0 bg-black bg-opacity-50 z-40 flex items-center justify-center p-4">
		<div
			class="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto"
		>
			<div class="p-5">
				<div class="flex justify-between items-center mb-4">
					<h3 class="text-xl font-semibold text-gray-900 dark:text-white">
						Manage Approvals for {tokenName} ({tokenSymbol})
					</h3>
					<button
						on:click={closeModal}
						class="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
						title="Close"
						aria-label="Close"
					>
						<i class="fas fa-times"></i>
					</button>
				</div>

				<!-- Explanation about approvals -->
				<div class="bg-blue-50 dark:bg-blue-900/30 p-3 rounded-lg mb-4 text-sm">
					<p class="text-blue-800 dark:text-blue-300">
						<i class="fas fa-info-circle mr-2"></i>
						Approvals allow you to designate another account to spend or claim a set amount of your tokens.
						The tokens remain in your account until the approved spender claims them.
					</p>
				</div>

				{#if !isArc200}
					<div
						class="bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200 p-4 rounded-lg mb-4"
					>
						<p>Approvals are only available for ARC-200 tokens.</p>
					</div>
				{:else}
					{#if canSignTransactions}
						<!-- Create new approval section -->
						<div class="mb-6 border-b border-gray-200 dark:border-gray-700 pb-6">
							<h4 class="text-lg font-medium text-gray-900 dark:text-white mb-3">
								Create New Approval
							</h4>

							<div class="space-y-4">
								<div>
									<label
										for="spender"
										class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
									>
										Spender Address
									</label>
									<WalletSearch
										inputId="spender"
										onSubmit={handleSpenderSelected}
										onEdit={() => (spenderAddress = '')}
										loadPreviousValue={false}
										storeAddress={false}
										clearOnSubmit={false}
										hideSubmitButton={true}
										bind:searchText={spenderText}
									/>
									{#if algosdk.isValidAddress(spenderAddress) && spenderText !== spenderAddress}
										<ResolvedAddress address={spenderAddress} />
									{/if}
								</div>

								<div>
									<label
										for="amount"
										class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
									>
										Amount
									</label>
									<div class="flex items-center">
										<input
											type="text"
											id="amount"
											bind:value={approvalAmount}
											placeholder="Enter amount"
											class="min-w-0 flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-l-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
											disabled={isApproving}
										/>
										<span
											class="px-3 py-2 border border-l-0 border-gray-300 dark:border-gray-600 rounded-r-md bg-gray-100 dark:bg-gray-600 text-gray-700 dark:text-gray-300"
										>
											{tokenSymbol}
										</span>
									</div>
									<p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
										Your balance: {formatTokenAmount(exactBalance(token), tokenDecimals)}
										{tokenSymbol}
									</p>
								</div>

								{#if canSignTransactions}<button
										on:click={handleCreateApproval}
										class="w-full px-4 py-2 text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
										disabled={isApproving ||
											!algosdk.isValidAddress(spenderAddress) ||
											!approvalAmount}
									>
										{#if isApproving}
											<div
												class="w-4 h-4 border-t-2 border-r-2 border-white rounded-full animate-spin mr-2"
											></div>
											Creating Approval...
										{:else}
											Create Approval
										{/if}
									</button>{/if}
							</div>
						</div>
					{/if}
					{#if pendingApprovals.length > 0}
						<div class="mb-6 border-b border-gray-200 dark:border-gray-700 pb-6">
							<h4 class="text-lg font-medium text-gray-900 dark:text-white mb-3">
								Unconfirmed changes
							</h4>
							<div class="space-y-4">
								{#each pendingApprovals as record (record.txId)}
									<div class="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg text-sm space-y-2">
										<p class="font-medium text-gray-900 dark:text-white break-words">
											{#if record.kind === 'grant'}
												Approval of {formatTokenAmount(BigInt(record.amount), tokenDecimals)}
												{tokenSymbol}
											{:else}
												Revocation
											{/if}
										</p>
										<div>
											<span class="text-gray-500 dark:text-gray-400">Spender:</span>
											<a
												href={`https://voiager.xyz/account/${record.spender}`}
												target="_blank"
												rel="noopener noreferrer"
												class="text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300 font-mono text-xs break-all ml-1"
											>
												{record.spender}
											</a>
										</div>
										<p class="text-gray-700 dark:text-gray-200">
											This was sent but is not confirmed yet, and it may still take effect.
										</p>
										<div class="flex justify-between items-center">
											<a
												href={`https://voiager.xyz/transaction/${record.txId}`}
												target="_blank"
												rel="noopener noreferrer"
												class="text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300 text-xs"
											>
												<i class="fas fa-external-link-alt mr-1"></i>
												View Transaction
											</a>

											{#if canSignTransactions && record.kind === 'grant'}
												<button
													on:click={() =>
														handleRevokeApproval({
															spender: record.spender,
															transactionId: record.txId
														})}
													class="px-2 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
													disabled={isApproving || isRevoking !== null}
												>
													{#if isRevoking === record.txId}
														<div
															class="w-3 h-3 border-t-2 border-r-2 border-white rounded-full animate-spin mr-1"
														></div>
														Revoking...
													{:else}
														<i class="fas fa-times"></i>
														Revoke
													{/if}
												</button>
											{/if}
										</div>
										{#if canSignTransactions && record.kind === 'grant'}
											<p class="text-xs text-gray-700 dark:text-gray-200">
												{revokeWarning}
											</p>
										{/if}
									</div>
								{/each}
							</div>
						</div>
					{/if}
					<!-- Existing approvals section -->
					<div>
						<div class="flex justify-between items-center mb-3">
							<h4 class="text-lg font-medium text-gray-900 dark:text-white">Existing Approvals</h4>

							<button
								on:click={refreshApprovals}
								class="text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 flex items-center gap-1 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
								disabled={isLoading || isRefreshing}
								title="Refresh approvals"
							>
								{#if isRefreshing}
									<div
										class="w-3 h-3 border-t-2 border-r-2 border-blue-500 rounded-full animate-spin"
									></div>
								{:else}
									<i class="fas fa-sync-alt"></i>
								{/if}
								Refresh
							</button>
						</div>

						{#if isLoading}
							<div class="flex justify-center items-center py-8">
								<div
									class="w-6 h-6 border-t-2 border-r-2 border-blue-500 rounded-full animate-spin"
								></div>
							</div>
						{:else if loadFailed}
							<div
								class="p-3 bg-red-100 dark:bg-red-900 text-red-700 dark:text-red-300 rounded-lg text-center text-sm"
								role="alert"
							>
								<p>Approvals couldn't be loaded.</p>
								<button
									on:click={refreshApprovals}
									class="mt-2 font-medium underline hover:text-red-800 dark:hover:text-red-200 disabled:opacity-50 disabled:cursor-not-allowed"
									disabled={isLoading || isRefreshing}
								>
									Retry
								</button>
							</div>
						{:else if outgoingApprovals.length === 0}
							<p class="text-gray-500 dark:text-gray-400 text-center py-4">
								No approvals found for this token.
							</p>
						{:else}
							<div class="space-y-4 max-h-60 overflow-y-auto">
								{#each outgoingApprovals as approval}
									<div class="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
										<div class="grid grid-cols-2 gap-2 text-sm">
											<div class="col-span-2">
												<span class="text-gray-500 dark:text-gray-400">Spender:</span>
												<a
													href={`https://voiager.xyz/account/${approval.spender}`}
													target="_blank"
													rel="noopener noreferrer"
													class="text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300 font-mono text-xs break-all ml-1"
												>
													{approval.spender}
												</a>
											</div>
											<div>
												<span class="text-gray-500 dark:text-gray-400">Amount:</span>
												<span class="text-gray-700 dark:text-gray-200 ml-1">
													{formatTokenAmount(BigInt(approval.amount), tokenDecimals)}
													{tokenSymbol}
												</span>
											</div>
											<div>
												<span class="text-gray-500 dark:text-gray-400">Date:</span>
												<span class="text-gray-700 dark:text-gray-200 ml-1">
													{formatDate(approval.timestamp)}
												</span>
											</div>
											<div class="col-span-2 mt-2 flex justify-between items-center">
												<a
													href={`https://voiager.xyz/transaction/${approval.transactionId}`}
													target="_blank"
													rel="noopener noreferrer"
													class="text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300 text-xs"
												>
													<i class="fas fa-external-link-alt mr-1"></i>
													View Transaction
												</a>

												{#if canSignTransactions}
													<button
														on:click={() => handleRevokeApproval(approval)}
														class="px-2 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
														disabled={isApproving || isRevoking !== null}
													>
														{#if isRevoking === approval.transactionId}
															<div
																class="w-3 h-3 border-t-2 border-r-2 border-white rounded-full animate-spin mr-1"
															></div>
															Revoking...
														{:else}
															<i class="fas fa-times"></i>
															Revoke
														{/if}
													</button>
												{/if}
											</div>
											{#if canSignTransactions && pendingGrantSpenders.has(approval.spender)}
												<p class="col-span-2 text-xs text-gray-700 dark:text-gray-200">
													{revokeWarning}
												</p>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{/if}

				{#each shownExpired as record (record.txId)}
					<div
						class="mt-4 p-3 bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200 rounded-lg"
						role="status"
					>
						<p class="text-sm">
							{record.kind === 'grant' ? 'The approval for' : 'The revocation for'}
							<span class="font-mono text-xs break-all">{record.spender}</span>
							did not go through. You can make it again.
						</p>
					</div>
				{/each}

				{#if approvalError && noticeIsCurrent}
					<div
						class="mt-4 p-3 bg-red-100 dark:bg-red-900 text-red-700 dark:text-red-300 rounded-lg"
					>
						<p class="text-sm">{approvalError}</p>
					</div>
				{/if}

				{#if approvalSuccess && successTxId && noticeIsCurrent}
					<div
						class="mt-4 p-3 bg-green-100 dark:bg-green-900 text-green-700 dark:text-green-300 rounded-lg"
					>
						<p class="text-sm">
							Transaction successful!
							<a
								href={`https://voiager.xyz/transaction/${successTxId}`}
								target="_blank"
								rel="noopener noreferrer"
								class="underline hover:text-green-800 dark:hover:text-green-200"
							>
								View transaction
							</a>
						</p>
					</div>
				{/if}

				<div class="mt-6 flex justify-between">
					<p class="text-xs text-gray-500 dark:text-gray-400 self-center">
						{#if hasChanges}
							Approvals may take a few seconds to update. Use refresh button to check for changes.
						{/if}
					</p>
					<button
						on:click={closeModal}
						class="px-4 py-2 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 rounded-md"
					>
						Close
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}
