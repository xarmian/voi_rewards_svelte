<script lang="ts">
	import { decimalToBaseUnits } from '$lib/chain/baseUnits';
	import { baseUnitsToDecimal, roundDownIfCut } from '$lib/chain/sendAmounts';
	import { requireAccountInfo } from '$lib/stores/accounts';
	import {
		loadRecipientInfo,
		nextLookupId,
		tokenKey,
		type RecipientTokenKind
	} from '$lib/chain/recipientInfo';
	import { Input } from 'flowbite-svelte';
	import WalletSearch from './WalletSearch.svelte';
	import ResolvedAddress from './ResolvedAddress.svelte';
	import type { FungibleTokenType } from '$lib/types/assets';
	import { algodClient, algodIndexer } from '$lib/utils/algod';
	import { arc200 as Contract } from 'ulujs';
	import { fade } from 'svelte/transition';
	import { onDestroy, onMount } from 'svelte';
	import type { Recipient } from '$lib/types/recipients';

	export let recipient: Recipient;
	export let index: number;
	export let isLastRecipient: boolean;
	export let selectedToken:
		| FungibleTokenType
		| {
				type: 'native';
				symbol: 'VOI';
				decimals: number;
				balance: number;
				name: string;
				id?: undefined;
		  };
	export let maxAmount: string;
	export let decimals: number;
	export let onRemove: (index: number) => void;
	export let onAmountChange: (index: number, amount: string) => void;
	export let onNoteChange: (index: number, note: string) => void;
	export let onError: (message: string | null) => void = () => {};

	let recipientText = recipient.address || '';
	let selectedAddress = recipient.address;
	// An address set from outside this row replaces its text.
	$: if (recipient.address !== selectedAddress) {
		selectedAddress = recipient.address;
		recipientText = recipient.address || '';
	}

	// State for note field visibility
	let isNoteVisible = false;

	// Reference to the note popup element
	let notePopupRef: HTMLElement;
	// Reference to the note button element
	let noteButtonRef: HTMLElement;
	// Reference to the note input element
	let noteInputRef: HTMLInputElement;

	function isBelowMax(amount: string, max: string, decimals: number): boolean {
		try {
			return decimalToBaseUnits(amount, decimals) < decimalToBaseUnits(max, decimals);
		} catch {
			return true;
		}
	}

	// Helper functions
	function enforceDecimals(value: string | number, decimals: number): string {
		if (!value) return '';

		// Convert to string and remove any existing decimal places
		const strValue = value.toString();
		const [whole, fraction = ''] = strValue.split('.');

		// If no decimals, return the whole number
		if (decimals === 0) return whole;

		// Truncate fraction to max decimals
		const truncatedFraction = fraction.slice(0, decimals);

		// Return formatted number with correct decimals
		return truncatedFraction ? `${whole}.${truncatedFraction}` : whole;
	}

	// Helper function to determine if token is native VOI
	function isNativeToken(token: { type?: string }): boolean {
		return token.type === 'native';
	}

	// Helper function to determine if token is ARC-200
	function isARC200Token(token: { type?: string }): boolean {
		return token.type === 'arc200';
	}

	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});

	async function fetchRecipientInfo(address: string) {
		recipient.lookupId = nextLookupId();
		const ticket = recipient.lookupId;
		const checkedToken = selectedToken;
		const checkedTokenKey = tokenKey(checkedToken);
		recipient.isValid = false;
		recipient.info = null;
		recipient.lookupError = null;
		recipient.isLoading = true;
		const token: RecipientTokenKind = isNativeToken(checkedToken)
			? { kind: 'native' }
			: isARC200Token(checkedToken)
				? { kind: 'arc200' }
				: { kind: 'vsa', assetId: Number(checkedToken.id) };
		const result = await loadRecipientInfo(address, token, {
			fetchAccount: async (a) => requireAccountInfo(a, { force: true }),
			arc200BalanceOf: async (a) => {
				const contract = new Contract(Number(checkedToken.id), algodClient, algodIndexer);
				const balance = await contract.arc200_balanceOf(a);
				return {
					success: balance.success,
					returnValue: balance.success ? balance.returnValue : undefined
				};
			}
		});
		// The row can be removed while its lookup runs.
		if (destroyed) return;
		if (
			!(
				recipient.lookupId === ticket &&
				recipient.address === address &&
				tokenKey(selectedToken) === checkedTokenKey
			)
		)
			return;
		if (result.status === 'loaded') {
			recipient.info = result.info;
			recipient.isValid = true;
			recipient.lookupError = null;
			onError(null);
		} else {
			console.error('Error fetching recipient info:', result.error);
			recipient.info = null;
			recipient.isValid = false;
			recipient.lookupError = result.error;
			onError("Couldn't check this recipient. Sending is blocked until it can be checked.");
		}
		recipient.isLoading = false;
	}

	function handleRecipientEdit() {
		selectedAddress = null;
		recipient.address = null;
		recipient.info = null;
		recipient.isValid = false;
		recipient.lookupError = null;
		recipient.isLoading = false;
		recipient.lookupId = nextLookupId();
		onError(null);
	}

	async function handleRecipientSelected(address: string) {
		if (address === recipient.address) return;
		recipient.lookupError = null;
		if (address === '') {
			selectedAddress = null;
			recipient.address = null;
			recipient.info = null;
			recipient.isValid = false;
			recipient.isLoading = false;
			recipient.lookupError = null;
			return;
		}
		selectedAddress = address;
		recipient.address = address;
		onError(null);
		await fetchRecipientInfo(address);
	}

	function handleAmountChange(e: Event) {
		const input = e.target as HTMLInputElement;
		const newAmount = enforceDecimals(input.value, selectedToken.decimals);
		recipient.amount = newAmount;
		onAmountChange(index, newAmount);
	}

	$: roundedAmount = roundDownIfCut(recipient.amount, decimals);

	function useRoundedAmount() {
		if (roundedAmount === null) return;
		recipient.amount = roundedAmount;
		onAmountChange(index, roundedAmount);
	}

	function handleNoteChange(e: Event) {
		const input = e.target as HTMLInputElement;
		recipient.note = input.value;
		onNoteChange(index, input.value);
	}

	// Click outside handler
	function handleClickOutside(event: MouseEvent) {
		if (
			isNoteVisible &&
			notePopupRef &&
			noteButtonRef &&
			!notePopupRef.contains(event.target as Node) &&
			!noteButtonRef.contains(event.target as Node)
		) {
			isNoteVisible = false;
		}
	}

	// Mount the click outside event listener
	onMount(() => {
		document.addEventListener('click', handleClickOutside);

		return () => {
			document.removeEventListener('click', handleClickOutside);
		};
	});

	function handleNoteKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			isNoteVisible = false;
		}
	}

	// Calculate the best position for the popup
	function calculatePopupPosition() {
		if (!noteButtonRef) return { left: 0, top: 0 };

		const buttonRect = noteButtonRef.getBoundingClientRect();
		const windowWidth = window.innerWidth;
		const windowHeight = window.innerHeight;

		// Default position - centered below button
		let left = buttonRect.left - 230 + buttonRect.width / 2;
		let top = buttonRect.bottom + 5;

		// Make sure the popup doesn't go off screen to the left
		left = Math.max(20, left);

		// Make sure the popup doesn't go off screen to the right
		// 72 * 4 = 288px (width of popup)
		left = Math.min(left, windowWidth - 290);

		// If the popup would go off the bottom of the screen, show it above the button
		if (top + 200 > windowHeight) {
			top = buttonRect.top - 210; // 200px for popup height + 10px margin
		}

		return { left, top };
	}

	// Clear the note
	function clearNote() {
		recipient.note = '';
		onNoteChange(index, '');
	}

	// Toggle note visibility
	function toggleNoteVisibility() {
		isNoteVisible = !isNoteVisible;
		// Focus the input when opening
		if (isNoteVisible) {
			setTimeout(() => {
				if (noteInputRef) {
					noteInputRef.focus();
				}
			}, 50);
		}
	}
</script>

<div class="p-3 relative">
	{#if !isLastRecipient}
		<button
			class="absolute right-2 top-2 p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-full transition-colors duration-150"
			on:click={() => onRemove(index)}
			title="Remove recipient"
			aria-label="Remove recipient"
		>
			<i class="fas fa-times"></i>
		</button>
	{/if}
	<div class="flex-1 pr-8">
		<div
			class="grid grid-cols-[minmax(0,1fr),7rem] sm:grid-cols-[minmax(280px,420px),120px,auto] gap-2 sm:gap-4"
		>
			<!-- Recipient Column -->
			<div class="space-y-2 max-sm:[&_input]:min-w-0">
				<WalletSearch
					onEdit={handleRecipientEdit}
					onSubmit={(addr) => handleRecipientSelected(addr)}
					loadPreviousValue={false}
					storeAddress={false}
					clearOnSubmit={false}
					hideSubmitButton={true}
					bind:searchText={recipientText}
				/>
				<div class="relative">
					{#if recipient.address}
						{#if recipient.isLoading}
							<div class="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
								<svg
									class="animate-spin h-3 w-3"
									xmlns="http://www.w3.org/2000/svg"
									fill="none"
									viewBox="0 0 24 24"
								>
									<circle
										class="opacity-25"
										cx="12"
										cy="12"
										r="10"
										stroke="currentColor"
										stroke-width="4"
									></circle>
									<path
										class="opacity-75"
										fill="currentColor"
										d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
									></path>
								</svg>
								Loading account details...
							</div>
						{:else if !recipient.info && recipient.lookupError}
							<div class="flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
								<span>Couldn't check this recipient.</span>
								<button
									type="button"
									class="underline hover:no-underline"
									on:click={() => recipient.address && fetchRecipientInfo(recipient.address)}
								>
									Retry
								</button>
							</div>
						{:else if recipient.info}
							<div class="space-y-2">
								<!-- Address with copy and explorer links -->
								<div class="flex items-center gap-1.5">
									{#if recipientText !== recipient.address}
										<ResolvedAddress address={recipient.address} />
									{/if}
									<div class="flex items-center gap-1">
										<a
											href={`https://block.voi.network/explorer/account/${recipient.address}`}
											target="_blank"
											rel="noopener noreferrer"
											aria-label="View on explorer"
											class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
										>
											<i class="fas fa-external-link-alt text-xs"></i>
										</a>
									</div>
								</div>

								<!-- Balances and opt-in status -->
								<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
									<div class="flex items-center gap-2">
										<span class="text-xs text-gray-500 dark:text-gray-400">Balance:</span>
										<span class="text-sm text-gray-700 dark:text-gray-300">
											{(recipient.info.balance / 1e6).toLocaleString()} VOI
										</span>
									</div>

									{#if !isNativeToken(selectedToken)}
										<div class="flex items-center gap-2">
											<span class="text-xs text-gray-500 dark:text-gray-400"
												>{selectedToken.symbol}:</span
											>
											<span class="text-sm text-gray-700 dark:text-gray-300">
												{(
													(recipient.info.assetBalance ?? 0) / Math.pow(10, selectedToken.decimals)
												).toLocaleString()}
											</span>
										</div>
									{/if}

									{#if !isARC200Token(selectedToken) && !isNativeToken(selectedToken)}
										<div class="flex-shrink-0">
											{#if recipient.info.hasOptedIn}
												<span
													class="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
												>
													<i class="fas fa-check-circle mr-1"></i>
													Opted In
												</span>
											{:else}
												<span
													class="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400"
												>
													<i class="fas fa-exclamation-circle mr-1"></i>
													Not Opted In
												</span>
											{/if}
										</div>
									{/if}
								</div>
							</div>
						{/if}
					{/if}
				</div>
			</div>

			<!-- Amount Column with Note Icon -->
			<div>
				<div class="relative flex items-center gap-2">
					<div class="flex-grow relative">
						<Input
							type="number"
							value={recipient.amount}
							min="0"
							max={maxAmount}
							step={`${1 / Math.pow(10, selectedToken.decimals)}`}
							placeholder={`${selectedToken.symbol}`}
							on:input={handleAmountChange}
							aria-invalid={roundedAmount === null ? undefined : true}
							aria-describedby={roundedAmount === null ? undefined : `amount-decimals-${index}`}
						/>
						{#if isBelowMax(recipient.amount, maxAmount, decimals)}
							<button
								type="button"
								class="hidden sm:absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20 dark:hover:bg-blue-900/40 rounded"
								on:click={() => {
									recipient.amount = maxAmount;
									onAmountChange(index, maxAmount);
								}}
							>
								MAX
							</button>
						{/if}
					</div>

					<div class="relative flex-shrink-0">
						<button
							type="button"
							class="p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-150 {recipient.note
								? 'text-blue-500 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20'
								: 'text-gray-500 dark:text-gray-400'}"
							on:click={toggleNoteVisibility}
							title={recipient.note ? 'Edit note' : 'Add note'}
							aria-label={recipient.note ? 'Edit note' : 'Add note'}
							bind:this={noteButtonRef}
						>
							<i class="fas fa-comment-alt text-sm"></i>
							{#if recipient.note}
								<span
									class="absolute top-0 right-0 block w-2 h-2 bg-blue-500 dark:bg-blue-400 rounded-full"
								></span>
							{/if}
						</button>

						{#if isNoteVisible}
							<div
								class="fixed z-50 w-72 rounded-md shadow-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
								style="left: {calculatePopupPosition().left}px; top: {calculatePopupPosition()
									.top}px;"
								transition:fade={{ duration: 150 }}
								bind:this={notePopupRef}
							>
								<!-- Add a small arrow to point to the button -->
								<div
									class="absolute -top-2 right-6 w-4 h-4 bg-white dark:bg-gray-800 border-t border-l border-gray-200 dark:border-gray-700 transform rotate-45"
								></div>

								<div class="p-3 relative">
									<div class="flex justify-between items-center mb-2">
										<label
											for="note-{index}"
											class="block text-xs font-medium text-gray-700 dark:text-gray-300"
											>Add a note for this recipient</label
										>
										{#if recipient.note}
											<button
												type="button"
												class="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700"
												on:click={clearNote}
												title="Clear note"
												aria-label="Clear note"
											>
												<i class="fas fa-times text-xs"></i>
											</button>
										{/if}
									</div>
									<div class="relative">
										<input
											id="note-{index}"
											type="text"
											bind:value={recipient.note}
											bind:this={noteInputRef}
											placeholder="Note (optional)"
											class="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
											maxlength={1000}
											on:input={handleNoteChange}
											on:keydown={handleNoteKeydown}
										/>
									</div>
									<div class="flex justify-between items-center mt-2">
										<span class="text-xs text-gray-500 dark:text-gray-400">
											{recipient.note?.length || 0}/1000
										</span>
										<button
											type="button"
											class="text-xs px-2 py-1 rounded bg-blue-500 hover:bg-blue-600 text-white font-medium"
											on:click={() => (isNoteVisible = false)}
										>
											Done
										</button>
									</div>
								</div>
							</div>
						{/if}
					</div>
				</div>
				{#if roundedAmount !== null}
					<div
						id="amount-decimals-{index}"
						class="mt-1 text-xs text-amber-700 dark:text-amber-400 [overflow-wrap:anywhere]"
					>
						{#if decimals === 0}
							{selectedToken.symbol} only comes in whole amounts.
						{:else}
							{selectedToken.symbol} has {decimals} decimal {decimals === 1 ? 'place' : 'places'}.
						{/if}
						{#if roundedAmount === '0'}
							Enter at least {baseUnitsToDecimal(1n, decimals)}.
						{:else}
							<button
								type="button"
								class="block text-left font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 underline hover:no-underline"
								on:click={useRoundedAmount}
							>
								Use {roundedAmount}
							</button>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</div>
</div>
