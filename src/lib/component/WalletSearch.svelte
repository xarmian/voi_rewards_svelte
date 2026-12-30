<script context="module" lang="ts">
	let nextId = 0;
</script>

<script lang="ts">
	import { searchEnvoi, type EnvoiSearchResult, getEnvoiNames } from '$lib/utils/envoi';
	import { toast } from '@zerodevx/svelte-toast';
	import { onMount, onDestroy } from 'svelte';
	import { SearchOutline } from 'flowbite-svelte-icons';
	import { debounce } from 'lodash-es';
	import algosdk from 'algosdk';
	import { connectedWallets } from '$lib/chain/wallet.svelte';
	import NameAvatar from './NameAvatar.svelte';

	export let searchText = '';
	// Called for every edit of the text, whoever filled the field: the wallet it stood for is gone.
	export let onEdit: (() => void) | undefined = undefined;
	// The last text this component handled. A different searchText was set from outside.
	let knownText = searchText;
	// Where the text came from: typed by the person, a wallet they chose, or set from outside.
	let textSource: 'typed' | 'chosen' | 'outside' = 'outside';
	// Set only when the text came from picking a name, so the avatar sits with the name in the input.
	let pickedResult: { name: string; avatar: string | null } | null = null;
	// Shown only while the input still holds that name, so a change made outside this component
	// (a reset after submit, an import overwriting the text) cannot leave a stale avatar behind.
	$: pickedShown = pickedResult && searchText === pickedResult.name ? pickedResult : null;
	let addressList: EnvoiSearchResult[] = [];
	// The text the suggestions were asked for.
	let listText = '';
	let searchState: 'idle' | 'waiting' | 'empty' = 'idle';
	// Moves on whenever an answer still on its way must no longer be used.
	let lookupId = 0;
	let selectedAddressIndex = -1;
	let windowDefined = false;
	let componentElement: HTMLDivElement;
	let dropdownList: HTMLUListElement;
	let isInputFocused = false;
	export let onSubmit: (address: string, index?: number) => void;
	export let loadPreviousValue: boolean = true;
	export let storeAddress: boolean = true;
	export let clearOnSubmit: boolean = true;
	export let hideSubmitButton: boolean = false;
	export let label = 'Wallet address or enVoi name';
	export let inputId: string | undefined = undefined;
	let uid: number | undefined;
	$: if (searchText !== knownText) handleOutsideChange();
	$: statusText =
		searchState === 'waiting'
			? 'Searching…'
			: searchState === 'empty'
				? searchText.length === 58
					? "That isn't a valid address. Check it for a typo."
					: 'No wallet found. Check the name or paste a full address.'
				: '';
	$: listboxId = uid === undefined ? undefined : `wallet-search-${uid}`;

	onMount(() => {
		uid = ++nextId;
		windowDefined = typeof window !== 'undefined';
		if (windowDefined) {
			document.addEventListener('click', handleClickOutside);

			// Read searchText from local storage
			if (loadPreviousValue && searchText == '') {
				const storedSearchText = localStorage.getItem('searchText');
				if (storedSearchText) {
					searchText = storedSearchText;
				}
			}
		}
	});

	onDestroy(() => {
		closeSuggestions();
		if (windowDefined) {
			document.removeEventListener('click', handleClickOutside);
		}
	});

	const debouncedSearch = debounce(async (query: string, id: number) => {
		const results = await searchEnvoi(query);
		if (!isCurrent(id, query)) return;
		addressList = results;
		listText = query;
		searchState = results.length > 0 ? 'idle' : 'empty';
	}, 300);

	function isCurrent(id: number, text: string) {
		return id === lookupId && text === searchText;
	}

	function setText(text: string, source: typeof textSource) {
		searchText = text;
		knownText = text;
		textSource = source;
	}

	// Close the suggestions and drop any answer that is still on its way.
	function closeSuggestions() {
		lookupId++;
		debouncedSearch.cancel();
		addressList = [];
		selectedAddressIndex = -1;
		searchState = 'idle';
	}

	function startSearch() {
		closeSuggestions();
		searchState = 'waiting';
		debouncedSearch(searchText, lookupId);
	}

	function handleOutsideChange() {
		setText(searchText, 'outside');
		pickedResult = null;
		closeSuggestions();
	}

	// Every edit ends the last choice at once, before anything new is looked up.
	function handleInput(value: string) {
		// An address is often pasted with a space or a line break around it.
		const text = algosdk.isValidAddress(value.trim()) ? value.trim() : value;
		if (text === searchText) return;
		setText(text, 'typed');
		pickedResult = null;
		closeSuggestions();
		onEdit?.();

		if (text.length === 0) {
			onSubmit('');
			if (isInputFocused) populateConnectedWallets();
		} else if (algosdk.isValidAddress(text)) {
			choose();
		} else {
			startSearch();
		}
	}

	// Take a suggestion, or the address in the field when there is none.
	function choose(result?: EnvoiSearchResult, index = -1) {
		const address = result?.address ?? searchText;
		if (storeAddress) {
			localStorage.setItem('searchText', address);
		}
		if (result) {
			pickedResult = { name: result.name, avatar: result.metadata?.avatar || null };
		}
		closeSuggestions();
		setText(result?.name ?? searchText, 'chosen');
		onSubmit(address, index);
		if (clearOnSubmit) {
			setText('', 'outside');
		}
	}

	// Enter falls back to the first suggestion; the button asks for a choice instead.
	function handleSubmit(takeFirst = false) {
		// A wallet already chosen stays as it is, and a waiting search has nothing to take yet.
		if (textSource === 'chosen' || searchState === 'waiting') return;

		const suggestions = listText === searchText ? addressList : [];
		const index = selectedAddressIndex >= 0 ? selectedAddressIndex : takeFirst ? 0 : -1;
		if (suggestions[index]) {
			choose(suggestions[index], index);
		} else if (algosdk.isValidAddress(searchText)) {
			choose();
		} else if (searchText.length === 0) {
			toast.push('Enter a wallet address or enVoi name');
		} else if (searchState === 'empty') {
			toast.push(searchText.length === 58 ? 'Invalid address' : 'No wallet found');
		} else {
			toast.push('Please select an address');
		}
	}

	function handleClickOutside(event: MouseEvent) {
		if (!componentElement.contains(event.target as Node | null)) {
			closeSuggestions();
		}
	}

	// A click only brings suggestions back for text that doesn't stand for a wallet yet.
	function handleInputClick() {
		isInputFocused = true;
		if (addressList.length > 0 || searchState !== 'idle') return;
		if (searchText.length === 0) {
			populateConnectedWallets();
		} else if (textSource !== 'chosen' && !algosdk.isValidAddress(searchText)) {
			startSearch();
		}
	}

	function populateConnectedWallets() {
		closeSuggestions();
		if ($connectedWallets.length === 0) return;
		const id = lookupId;
		// Create a set of unique addresses from connected wallets
		const wallets = [...new Set($connectedWallets.map((wallet) => wallet.address))];

		// Initialize addressList with truncated addresses as fallback names
		listText = searchText;
		addressList = wallets
			.map((address) => ({
				address,
				name:
					$connectedWallets.find((w) => w.address === address)?.name ||
					address.slice(0, 8) + '...' + address.slice(-8),
				metadata: {},
				cached: true
			}))
			.sort((a, b) => a.name.localeCompare(b.name));

		// Fetch and populate Envoi names and avatars
		getEnvoiNames(wallets).then((names) => {
			if (!isCurrent(id, '')) return;
			addressList = addressList.map((item) => {
				const envoiData = names.find((name) => name.address === item.address);
				if (envoiData) {
					return {
						...item,
						name: envoiData.name,
						metadata: envoiData.metadata
					};
				}
				return item;
			});
		});
	}

	function handleKeydown(event: KeyboardEvent) {
		// Only prevent default for navigation keys
		if (['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) {
			event.preventDefault();
		}

		if (
			event.key === 'ArrowDown' &&
			addressList.length === 0 &&
			searchText.length === 0 &&
			$connectedWallets.length > 0
		) {
			populateConnectedWallets();
			selectedAddressIndex = 0;
			return;
		}

		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			if (addressList.length > 0) {
				if (selectedAddressIndex === -1) {
					selectedAddressIndex = event.key === 'ArrowUp' ? addressList.length - 1 : 0;
				} else {
					selectedAddressIndex =
						event.key === 'ArrowUp'
							? (selectedAddressIndex - 1 + addressList.length) % addressList.length
							: (selectedAddressIndex + 1) % addressList.length;
				}
			}
		} else if (event.key === 'Enter') {
			handleSubmit(true);
		} else if (event.key === 'Escape') {
			closeSuggestions();
			event.stopPropagation();
		}
	}

	function init(el: HTMLElement) {
		el.focus();
	}

	// The page around the field can move while the panel is open: an edit removes the details of
	// the wallet below it, and a centered dialog then shrinks. So the panel follows the field.
	function placeBelowField(panel: HTMLElement) {
		let frame = 0;
		const place = () => {
			const { bottom, left, width } = componentElement.getBoundingClientRect();
			panel.style.top = `${bottom + 8}px`;
			panel.style.left = `${left}px`;
			// A narrow field still gets a panel wide enough to tell similar names apart.
			const room = document.documentElement.clientWidth - left - 16;
			panel.style.width = `${Math.max(width, Math.min(320, room))}px`;
			frame = requestAnimationFrame(place);
		};
		place();
		return { destroy: () => cancelAnimationFrame(frame) };
	}

	function clearSearchText() {
		setText('', 'outside');
		pickedResult = null;
		closeSuggestions();
		localStorage.removeItem('searchText');
		onEdit?.();
		onSubmit('');
	}

	$: if (selectedAddressIndex >= 0 && dropdownList) {
		const selectedItem = dropdownList.children[selectedAddressIndex] as HTMLElement;
		if (selectedItem) {
			selectedItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
		}
	}
</script>

<div class="relative" bind:this={componentElement}>
	<div class="dark:bg-gray-800 bg-white flex items-center rounded-lg relative">
		{#if pickedShown}
			<span class="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center pl-2">
				<NameAvatar name={pickedShown.name} avatar={pickedShown.avatar} />
			</span>
		{/if}
		<input
			style:padding-left={pickedShown ? '2.5rem' : undefined}
			id={inputId}
			aria-label={inputId ? undefined : label}
			type="text"
			use:init
			bind:value={() => searchText, handleInput}
			on:keydown={handleKeydown}
			on:click={handleInputClick}
			on:blur={() => {
				isInputFocused = false;
			}}
			class="dark:bg-gray-700 bg-gray-100 flex-grow p-2 pr-8 text-black dark:text-white {hideSubmitButton
				? 'rounded-lg'
				: 'rounded-l-lg'}"
			placeholder="Search by enVoi name or address"
			autocomplete="off"
			role="combobox"
			aria-expanded={addressList.length > 0}
			aria-controls={listboxId}
			aria-activedescendant={listboxId &&
			selectedAddressIndex >= 0 &&
			selectedAddressIndex < addressList.length
				? `${listboxId}-opt-${selectedAddressIndex}`
				: undefined}
		/>
		{#if searchText}
			<button
				type="button"
				class="absolute inset-y-0 {hideSubmitButton
					? 'right-2'
					: 'right-16'} pr-0 flex items-center cursor-pointer"
				on:click={clearSearchText}
				aria-label="Clear search"
			>
				<svg
					class="h-5 w-5 text-gray-500 dark:text-gray-400"
					xmlns="http://www.w3.org/2000/svg"
					fill="none"
					viewBox="0 0 24 24"
					stroke="currentColor"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M6 18L18 6M6 6l12 12"
					/>
				</svg>
			</button>
		{/if}
		{#if !hideSubmitButton}
			<button
				type="button"
				aria-label="Search wallet"
				on:click={() => handleSubmit()}
				class="wallet-submit bg-[#6F2AE2] border border-bg-[#6F2AE2] text-white p-2 rounded-r-lg"
			>
				<!-- Font Awesome's later .sr-only beats sm:not-sr-only (TASK-39), so the name comes from aria-label -->
				<SearchOutline class="block sm:hidden" />
				<span class="hidden sm:block">Search wallet</span>
			</button>
		{/if}
	</div>

	<p class="sr-only" role="status">{statusText}</p>

	{#if addressList.length > 0 || statusText}
		<div class="fixed z-50" use:placeBelowField>
			<div
				class="bg-white dark:bg-gray-800 rounded-lg shadow-lg max-h-64 border border-gray-200 dark:border-gray-700 w-full"
			>
				{#if statusText}
					<p class="p-3 text-sm text-gray-700 dark:text-gray-300" aria-hidden="true">
						{statusText}
					</p>
				{/if}
				{#if addressList.length > 0}<ul
						id={listboxId}
						role="listbox"
						class="overflow-y-auto max-h-64 w-full"
						bind:this={dropdownList}
					>
						{#each addressList as result, index}
							<li role="presentation">
								<button
									id={listboxId ? `${listboxId}-opt-${index}` : undefined}
									tabindex="-1"
									class="p-2 border border-solid text-left w-full hover:bg-gray-200 dark:hover:bg-gray-700 hover:border-gray-300 dark:border-gray-600 dark:bg-gray-800 dark:text-white {index ===
									selectedAddressIndex
										? 'bg-purple-100 dark:bg-purple-900 ring-2 ring-[#6F2AE2] ring-opacity-50'
										: ''}"
									on:click={() => choose(result, index)}
									on:mouseenter={() => (selectedAddressIndex = index)}
									role="option"
									aria-selected={index === selectedAddressIndex}
								>
									<div class="flex items-center gap-3">
										{#if result.metadata?.avatar}
											<img
												src={result.metadata.avatar}
												alt={`${result.name} avatar`}
												class="w-8 h-8 rounded-full object-cover object-center flex-shrink-0"
											/>
										{:else}
											<div
												class="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-600 flex items-center justify-center"
											>
												<span
													class="text-gray-600 dark:text-gray-300 text-sm w-8 h-8 flex items-center justify-center"
												>
													{result.name.charAt(0).toUpperCase()}
												</span>
											</div>
										{/if}
										<div class="flex flex-col min-w-0">
											<span class="text-lg font-medium truncate">{result.name}</span>
											<span class="text-sm text-gray-500 dark:text-gray-400 font-mono truncate"
												>{result.address}</span
											>
										</div>
									</div>
								</button>
							</li>
						{/each}
					</ul>{/if}
			</div>
		</div>
	{/if}
</div>

<style lang="postcss">
	ul {
		@apply bg-white;
		scrollbar-width: thin;
		scrollbar-color: theme('colors.gray.400') theme('colors.gray.200');
	}

	:global(.dark) ul {
		@apply bg-gray-800;
	}

	ul::-webkit-scrollbar {
		width: 8px;
	}

	ul::-webkit-scrollbar-track {
		@apply bg-gray-200 rounded-r-lg;
	}

	:global(.dark) ul::-webkit-scrollbar-track {
		@apply bg-gray-700;
	}

	ul::-webkit-scrollbar-thumb {
		@apply bg-gray-400 rounded-full;
	}

	:global(.dark) ul::-webkit-scrollbar-thumb {
		@apply bg-gray-500;
	}

	li {
		@apply border-b border-gray-200;
	}

	:global(.dark) li {
		@apply border-gray-700;
	}

	li:last-child {
		@apply border-b-0;
	}

	/* The purple Submit sets its own white text; this rule beat text-white on light (VIS-01, TASK-23). */
	button:not(.wallet-submit) {
		@apply text-gray-900;
	}

	:global(.dark) button {
		@apply text-white;
	}
</style>
