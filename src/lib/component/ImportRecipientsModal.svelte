<script lang="ts">
	import {
		baseUnitsToDecimal,
		fractionDigits,
		isDecimalAmount,
		multiplyDecimal
	} from '$lib/chain/sendAmounts';
	import { decimalToBaseUnits } from '$lib/chain/baseUnits';
	import { Modal, Button, Select, Input, Label } from 'flowbite-svelte';
	import type { Recipient } from '$lib/types/recipients';
	import {
		buildHolderRecipients,
		countValidHolders,
		filterHolders
	} from '$lib/utils/arc200Holders';
	import type { HolderBalance } from '$lib/utils/arc200Holders';
	import {
		amountOf,
		columnLabels,
		fetchNameAddresses,
		guessColumns,
		mayBeCut,
		isRecipientCell,
		namesInColumn,
		payeesOf,
		readRecipientData,
		voiName,
		type NameLookup
	} from '$lib/utils/recipientImport';

	export let open = false;
	/** Decimals of the token that is sent. */
	export let decimals: number;
	export let onClose = () => {};
	export let onConfirm: (recipients: Recipient[]) => void = () => {};

	const zeroAddress = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';

	let error: string | null = null;
	let parsedData: string[][] = [];
	let columnTitles: string[] = [];
	let mayHideRows = false;
	let cutRows = false;
	let nameLookup: NameLookup = { rows: [], column: 0, addresses: new Map(), pending: false };
	// Goes up with every file read, so a slow one can't replace a newer source.
	let latestRead = 0;
	let addressColumnIndex = 0;
	let amountColumnIndex = -1;
	let noteColumnIndex = -1;
	let selectedRows = new Set<number>();
	let allRowsSelected = false;
	let isDragging = false;
	let importStep: 'initial' | 'nft-collection' | 'arc200-token' | 'preview' = 'initial';
	let showPasteArea = false;
	let pasteText = '';
	let collectionId = '';
	let tempCollectionId = '';
	let amountType: 'none' | 'per-holder' | 'per-nft' | 'total-pool' = 'none';
	let amountValue = '';
	let roundNumber = '';
	let tempRoundNumber = '';
	let collectionName = '';
	let collectionImageUrl = '';
	let isLoadingCollectionInfo = false;
	let totalTokens = 0;
	let uniqueOwners = 0;
	let currentRound = 0;
	let isCollectionValid = false;
	let collectionError: string | null = null;
	let collectionTokens: { id: string; round: string; tokens: NFTToken[] } | null = null;
	let latestCollectionLookup = 0;

	// ARC200 token import variables
	let arc200TokenId = '';
	let tempArc200TokenId = '';
	let isLoadingArc200TokenInfo = false;
	let arc200TokenName = '';
	let arc200TokenSymbol = '';
	let arc200TokenDecimals = 0;
	let arc200TokenImageUrl = '';
	let arc200TokenHolders = 0;
	let arc200QualifiedHolders = 0;
	let isArc200TokenValid = false;
	let arc200TokenError: string | null = null;
	let arc200DistributionType: 'equal' | 'proportional' | 'per-holder' = 'equal';
	let arc200MinimumBalance = '';

	// Track qualified holders when minimum balance changes
	let arc200TokenData: { id: string; balances: HolderBalance[] } | null = null;
	let latestArc200Lookup = 0;

	function calculateQualifiedHolders() {
		if (!arc200TokenData || !arc200TokenData.balances) {
			arc200QualifiedHolders = 0;
			return;
		}

		const minimumBalance = arc200MinimumBalance ? parseFloat(arc200MinimumBalance) : 0;

		if (minimumBalance <= 0) {
			// If no minimum balance, qualified holders equals total holders (excluding zero address and creator)
			arc200QualifiedHolders = arc200TokenHolders;
			return;
		}

		try {
			// Count holders with balance above minimum
			const qualified = filterHolders(
				arc200TokenData.balances,
				arc200TokenData.id,
				minimumBalance
			).length;

			arc200QualifiedHolders = qualified;
		} catch (err) {
			console.error('Error calculating qualified holders:', err);
			arc200QualifiedHolders = 0;
		}
	}

	// Update qualified holders when minimum balance changes
	$: if (arc200TokenData && arc200MinimumBalance !== undefined) {
		calculateQualifiedHolders();
	}

	interface Arc200Balance extends HolderBalance {
		name?: string;
		symbol?: string;
		imageUrl?: string;
	}

	interface NFTToken {
		contractId: number;
		tokenId: string;
		owner: string;
		isBurned: boolean;
		metadataURI: string | null;
		metadata: string;
		approved: string;
		'mint-round': number;
	}

	// Holders can only be imported for what the fields say now, also before a field is left.
	$: arc200Ready =
		isArc200TokenValid &&
		arc200TokenData !== null &&
		arc200TokenData.id === tempArc200TokenId.trim();
	$: collectionReady =
		isCollectionValid &&
		collectionTokens !== null &&
		collectionTokens.id === collectionIdOf(tempCollectionId) &&
		collectionTokens.round === tempRoundNumber;

	// One column can't serve two purposes; the address column wins.
	$: if (amountColumnIndex === addressColumnIndex) amountColumnIndex = -1;
	$: if (noteColumnIndex === addressColumnIndex) noteColumnIndex = -1;

	$: lookUpNames(parsedData, addressColumnIndex);
	// Who each row pays. The counts, the preview and the import all read this list.
	$: payees = payeesOf(parsedData, addressColumnIndex, nameLookup);
	$: validRowsCount = payees.filter((payee) => payee !== null).length;
	$: validSelectedRowsCount = [...selectedRows].filter((i) => payees[i]).length;

	function handleDragOver(event: DragEvent) {
		event.preventDefault();
		isDragging = true;
	}

	function handleDragLeave() {
		isDragging = false;
	}

	async function handleDrop(event: DragEvent) {
		event.preventDefault();
		isDragging = false;

		const file = event.dataTransfer?.files[0];
		if (!file) return;
		await importFile(file);
	}

	async function handleFileInput(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		await importFile(file);
	}

	// Excel import is disabled (TASK-45, SEC-09); drag-and-drop ignores the input's accept list.
	async function importFile(file: File) {
		const read = ++latestRead;
		if (/\.(xlsx|xls)$/i.test(file.name)) {
			error = 'Excel files are not supported. Save the sheet as CSV and import that instead.';
			return;
		}
		try {
			const content = await file.text();
			if (read !== latestRead) return;
			showSource(content);
		} catch {
			if (read === latestRead) error = 'Failed to read file. Please try again.';
		}
	}

	async function handlePasteFromClipboard() {
		const read = ++latestRead;
		try {
			const clipboardText = await navigator.clipboard.readText();
			if (read !== latestRead) return;
			if (!clipboardText) {
				showPasteArea = true;
				return;
			}

			// Without a single recipient, show the paste area instead
			if (!readRecipientData(clipboardText).rows.some((cells) => cells.some(isRecipientCell))) {
				showPasteArea = true;
				error = 'No valid addresses found in clipboard. Please paste your data manually.';
				return;
			}
			showSource(clipboardText);
		} catch {
			if (read !== latestRead) return;
			showPasteArea = true;
			error = 'Failed to read clipboard. Please paste your data manually.';
		}
	}

	// A paste into a box with text only adds to it: the person may want to add more.
	function handlePasteContent(event: ClipboardEvent) {
		const text = event.clipboardData?.getData('text');
		if (!text?.trim() || pasteText.trim()) return;
		event.preventDefault();
		showSource(text);
	}

	function showSource(content: string) {
		clearSource();
		const table = readRecipientData(content);
		const columns = guessColumns(table);
		parsedData = table.rows;
		columnTitles = columnLabels(table);
		mayHideRows = table.mayHideRows ?? false;
		cutRows = mayBeCut(table);
		addressColumnIndex = columns.address;
		amountColumnIndex = columns.amount;
		noteColumnIndex = columns.note;
		importStep = 'preview';
		showPasteArea = false;
		error = null;
	}

	/** Forget the imported rows, and with them any file read or name lookup still on its way. */
	function clearSource() {
		latestRead++;
		pasteText = '';
		parsedData = [];
		columnTitles = [];
		nameLookup = { rows: [], column: 0, addresses: new Map(), pending: false };
		selectedRows = new Set();
		allRowsSelected = false;
	}

	function toggleAllRows() {
		const newValue = !allRowsSelected;
		allRowsSelected = newValue;
		selectedRows = new Set(newValue ? parsedData.map((_, i) => i) : []);
	}

	function toggleRow(index: number) {
		const newSelectedRows = new Set(selectedRows);
		if (newSelectedRows.has(index)) {
			newSelectedRows.delete(index);
		} else {
			newSelectedRows.add(index);
		}
		selectedRows = newSelectedRows;
		allRowsSelected = selectedRows.size === parsedData.length;
	}

	// Each lookup belongs to one set of rows and one column. A newer one replaces it, and then its
	// answer is dropped.
	async function lookUpNames(rows: string[][], column: number) {
		const names = namesInColumn(rows, column);
		const lookup: NameLookup = { rows, column, addresses: new Map(), pending: names.length > 0 };
		nameLookup = lookup;
		if (names.length === 0) return;

		let addresses = lookup.addresses;
		try {
			addresses = await fetchNameAddresses(names);
		} catch (err) {
			console.error('Failed to resolve .voi names:', err);
		}
		if (nameLookup !== lookup) return;
		nameLookup = { ...lookup, addresses, pending: false };
	}

	function handleConfirm(importAll = false) {
		// A name without an answer yet would be left out without a word.
		if (nameLookup.pending) return;

		const rowsToProcess = importAll
			? parsedData.map((_, i) => i)
			: [...selectedRows].sort((a, b) => a - b);

		if (rowsToProcess.length === 0) {
			error = 'Please select at least one row to import';
			return;
		}

		const recipients: Recipient[] = [];
		for (const i of rowsToProcess) {
			const address = payees[i];
			if (!address) continue;
			recipients.push({
				address,
				amount: amountColumnIndex >= 0 ? amountOf(parsedData[i][amountColumnIndex]) : '',
				note: noteColumnIndex >= 0 ? (parsedData[i][noteColumnIndex] ?? '') : '',
				info: null,
				isLoading: false,
				isValid: true
			});
		}

		if (recipients.length === 0) {
			error = 'No valid recipients found';
			return;
		}

		onConfirm(recipients);
		handleClose();
	}

	function handleClose() {
		error = null;
		clearSource();
		resetCollection();
		resetArc200Token();
		importStep = 'initial';
		onClose();
	}

	function resetCollection() {
		latestCollectionLookup++;
		isLoadingCollectionInfo = false;
		collectionId = tempCollectionId = '';
		roundNumber = tempRoundNumber = '';
		clearCollectionInfo();
	}

	function clearCollectionInfo() {
		collectionTokens = null;
		collectionName = '';
		collectionImageUrl = '';
		totalTokens = 0;
		uniqueOwners = 0;
		currentRound = 0;
		isCollectionValid = false;
		collectionError = null;
	}

	/** The collection a field means: a plain ID, or the one in an NFT Navigator link. */
	function collectionIdOf(text: string): string {
		return text.match(/nftnavigator\.xyz\/collection\/(\d+)/)?.[1] ?? text.trim();
	}

	/**
	 * Every token of a collection, or an error: part of the list would leave holders out and pay the
	 * others too much. Null once `isCurrent` says that a newer lookup has started.
	 */
	async function fetchCollectionTokens(id: string, round: string, isCurrent: () => boolean) {
		const tokens = new Map<string, NFTToken>();
		let nextToken: string | null = null;
		let pageCount = 0;

		for (;;) {
			const url = new URL('https://voi-mainnet-mimirapi.nftnavigator.xyz/nft-indexer/v1/tokens');
			url.searchParams.set('contractId', id);
			url.searchParams.set('limit', '1000');
			if (round) {
				url.searchParams.set('round', round);
			}
			if (nextToken) {
				url.searchParams.set('next-token', nextToken);
			}

			const response = await fetch(url.toString());
			if (!response.ok) {
				throw new Error('Failed to fetch collection info');
			}
			const data = await response.json();
			if (!isCurrent()) return null;
			if (!Array.isArray(data.tokens)) {
				throw new Error('Invalid response from API');
			}

			data.tokens.forEach((token: NFTToken) => tokens.set(String(token.tokenId), token));
			nextToken = data['next-token'] ?? null;
			pageCount++;

			if (!nextToken || data.tokens.length === 0) {
				if (tokens.size !== data['total-count']) {
					throw new Error('The list of holders is incomplete. Please try again.');
				}
				return { tokens: [...tokens.values()], currentRound: data['current-round'] || 0 };
			}
			if (pageCount >= 100) {
				throw new Error('This collection has too many tokens to import');
			}
		}
	}

	function readMetadata(metadata: unknown): { name?: unknown; image?: unknown } | null {
		if (typeof metadata !== 'string') return metadata as { name?: unknown; image?: unknown } | null;
		try {
			return JSON.parse(metadata);
		} catch {
			return null;
		}
	}

	async function fetchCollectionInfo(id: string, round: string) {
		const lookup = ++latestCollectionLookup;
		isLoadingCollectionInfo = true;
		clearCollectionInfo();

		try {
			const isCurrent = () => lookup === latestCollectionLookup;
			const latest = await fetchCollectionTokens(id, '', isCurrent);
			if (!latest) return;
			currentRound = latest.currentRound;

			let tokens = latest.tokens;
			if (round) {
				// For a round that is still to come the API gives today's owners, and it leaves out
				// tokens without a known mint round. Neither shows in its answer for that round.
				if (!(Number(round) <= currentRound)) {
					throw new Error('This round has not been reached yet');
				}
				if (tokens.some((token) => token['mint-round'] == null)) {
					throw new Error('Past holders of this collection are not fully known');
				}
				const past = await fetchCollectionTokens(id, round, isCurrent);
				if (!past) return;
				tokens = past.tokens;
			}
			if (tokens.length === 0) {
				throw new Error('No tokens found for this collection');
			}

			// Name and picture come from the first token. Without them the holders are still right.
			const metadata = readMetadata(tokens[0].metadata);
			if (typeof metadata?.name === 'string') {
				// Extract base name by removing number/index
				collectionName = metadata.name.replace(/[#\d]+$/, '').trim();
			}
			if (typeof metadata?.image === 'string') {
				// Handle IPFS URLs
				collectionImageUrl = metadata.image.replace('ipfs://', 'https://ipfs.io/ipfs/');
			}

			// Calculate collection stats
			const validTokens = tokens.filter(
				(token: NFTToken) => !token.isBurned && token.owner !== zeroAddress
			);
			totalTokens = validTokens.length;

			// Count unique owners
			const owners = new Set(validTokens.map((token: NFTToken) => token.owner));
			uniqueOwners = owners.size;

			// Mark collection as valid if it has tokens and owners
			isCollectionValid = totalTokens > 0 && uniqueOwners > 0;
			collectionTokens = { id, round, tokens };
		} catch (err) {
			if (lookup !== latestCollectionLookup) return;
			console.error('Failed to fetch collection info:', err);
			collectionError = err instanceof Error ? err.message : 'Failed to fetch collection info';
			isCollectionValid = false;
		} finally {
			if (lookup === latestCollectionLookup) isLoadingCollectionInfo = false;
		}
	}

	// Remove the reactive statement for collectionId
	function handleCollectionIdChange(event: Event) {
		const input = event.target as HTMLInputElement;
		const newId = input.value;
		tempCollectionId = newId;
	}

	function handleCollectionIdBlur() {
		if (tempCollectionId !== collectionId) {
			collectionId = tempCollectionId;
			lookUpCollection();
		}
	}

	function handleRoundNumberChange(event: Event) {
		const input = event.target as HTMLInputElement;
		tempRoundNumber = input.value.trim();
	}

	function handleRoundNumberBlur() {
		if (tempRoundNumber !== roundNumber) {
			roundNumber = tempRoundNumber;
			lookUpCollection();
		}
	}

	function lookUpCollection() {
		const id = collectionIdOf(collectionId);
		const validRound = roundNumber === '' || /^[1-9]\d*$/.test(roundNumber);
		if (/^\d{6,}$/.test(id) && validRound) {
			fetchCollectionInfo(id, roundNumber);
			return;
		}
		latestCollectionLookup++;
		isLoadingCollectionInfo = false;
		clearCollectionInfo();
		if (!validRound) collectionError = 'Please enter a valid round number';
		else if (id) collectionError = 'Invalid collection ID format';
	}

	// ARC200 Token Holder functions
	function handleArc200TokenIdChange(event: Event) {
		const input = event.target as HTMLInputElement;
		const newId = input.value;
		tempArc200TokenId = newId;
	}

	function handleArc200TokenIdBlur() {
		if (tempArc200TokenId !== arc200TokenId) {
			arc200TokenId = tempArc200TokenId;
			const id = arc200TokenId.trim();

			if (/^[1-9]\d*$/.test(id)) {
				fetchArc200TokenInfo(id);
			} else {
				clearArc200TokenInfo();
				if (id) arc200TokenError = 'Invalid token ID format';
			}
		}
	}

	/** Forget the holders that were found, and drop the answer of a lookup still on its way. */
	function clearArc200TokenInfo() {
		latestArc200Lookup++;
		isLoadingArc200TokenInfo = false;
		arc200TokenName = '';
		arc200TokenSymbol = '';
		arc200TokenDecimals = 0;
		arc200TokenImageUrl = '';
		arc200TokenHolders = 0;
		arc200QualifiedHolders = 0;
		isArc200TokenValid = false;
		arc200TokenError = null;
		arc200TokenData = null;
	}

	function resetArc200Token() {
		clearArc200TokenInfo();
		arc200TokenId = tempArc200TokenId = '';
		arc200MinimumBalance = '';
	}

	/**
	 * The holders of a token, each once: a holder listed twice would be paid twice, and part of the
	 * list would pay the wrong shares. Pages are cut by position, so a balance that changes between
	 * two reads can repeat one holder and hide another. The count then differs from the total, and
	 * the list is read again. One holder leaving while another joins does not show in the count.
	 * Null once `isCurrent` says that a newer lookup has started.
	 */
	async function fetchArc200Balances(id: string, isCurrent: () => boolean) {
		for (let attempt = 0; attempt < 3; attempt++) {
			const balances = new Map<string, Arc200Balance>();
			const totals = new Set<unknown>();
			let nextToken: string | null = null;
			let pageCount = 0;

			do {
				const url = new URL('https://voi-mainnet-mimirapi.nftnavigator.xyz/arc200/balances');
				url.searchParams.set('contractId', id);
				url.searchParams.set('limit', '1000');
				if (nextToken) {
					url.searchParams.set('next-token', nextToken);
				}

				const response = await fetch(url.toString());
				if (!response.ok) {
					throw new Error('Failed to fetch token info');
				}
				const data = await response.json();
				if (!isCurrent()) return null;
				if (!Array.isArray(data.balances)) {
					throw new Error('Invalid response from API');
				}

				data.balances.forEach((row: Arc200Balance) => balances.set(row.accountId, row));
				totals.add(data['total-count']);
				nextToken = data['next-token'] ?? null;
				pageCount++;

				if (nextToken && pageCount >= 100) {
					throw new Error('This token has too many holders to import');
				}
			} while (nextToken);

			if (totals.size === 1 && totals.has(balances.size)) return [...balances.values()];
		}
		throw new Error(
			'The list of holders keeps changing. Please cancel and start the import again.'
		);
	}

	async function fetchArc200TokenInfo(id: string) {
		clearArc200TokenInfo();
		const lookup = latestArc200Lookup;
		isLoadingArc200TokenInfo = true;

		try {
			const allBalances = await fetchArc200Balances(id, () => lookup === latestArc200Lookup);
			if (!allBalances) return;

			if (allBalances.length === 0) {
				throw new Error('No token holders found');
			}

			// Store the raw token data for later filtering
			arc200TokenData = { id, balances: allBalances };

			// Get token info from the first balance
			const firstBalance = allBalances[0];
			arc200TokenName = firstBalance.name || '';
			arc200TokenSymbol = firstBalance.symbol || '';
			arc200TokenDecimals = firstBalance.decimals || 0;
			arc200TokenImageUrl = firstBalance.imageUrl || '';

			// Count valid holders (excluding zero address and creator)
			arc200TokenHolders = countValidHolders(allBalances, id);

			// Initially, qualified holders equals total holders
			arc200QualifiedHolders = arc200TokenHolders;

			// Mark token as valid if it has holders
			isArc200TokenValid = arc200TokenHolders > 0;

			// Calculate qualified holders based on current minimum balance
			calculateQualifiedHolders();
		} catch (err) {
			if (lookup !== latestArc200Lookup) return;
			console.error('Failed to fetch token info:', err);
			arc200TokenError = err instanceof Error ? err.message : 'Failed to fetch token info';
			isArc200TokenValid = false;
			arc200TokenData = null;
		} finally {
			if (lookup === latestArc200Lookup) isLoadingArc200TokenInfo = false;
		}
	}

	function handleArc200TokenImport() {
		if (!tempArc200TokenId.trim()) {
			error = 'Please enter a token ID';
			return;
		}

		if (!arc200Ready || !arc200TokenData) {
			error = 'Invalid token ID or no holders found';
			return;
		}

		if (arc200DistributionType === 'per-holder' && !isDecimalAmount(amountValue)) {
			error = 'Please enter a valid amount';
			return;
		}

		if (arc200DistributionType === 'proportional' && !isDecimalAmount(amountValue)) {
			error = 'Please enter a valid total amount for the pool';
			return;
		}

		// Parse minimum balance if specified
		const minimumBalance = arc200MinimumBalance ? parseFloat(arc200MinimumBalance) : 0;
		if (arc200MinimumBalance && (isNaN(minimumBalance) || minimumBalance < 0)) {
			error = 'Please enter a valid minimum balance';
			return;
		}

		error = null;

		try {
			// Leaves out the zero address, the contract, negative balances and those below the minimum
			const validHolders = filterHolders(
				arc200TokenData.balances,
				arc200TokenData.id,
				minimumBalance
			);
			if (validHolders.length === 0) {
				throw new Error('No valid holders found for this token');
			}

			onConfirm(buildHolderRecipients(validHolders, arc200DistributionType, amountValue, decimals));
			handleClose();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to import token holders';
		}
	}

	function handleNFTCollectionImport() {
		if (!tempCollectionId.trim()) {
			error = 'Please enter a collection ID';
			return;
		}

		if (!collectionReady || !collectionTokens) {
			error = 'Invalid collection ID or no holders found';
			return;
		}

		if (amountType !== 'none' && !isDecimalAmount(amountValue)) {
			error = 'Please enter a valid amount';
			return;
		}

		if (roundNumber && (isNaN(Number(roundNumber)) || Number(roundNumber) <= 0)) {
			error = 'Please enter a valid round number';
			return;
		}

		error = null;

		try {
			// Create a map to count NFTs per holder
			const holdersMap = new Map<string, number>();
			collectionTokens.tokens.forEach((token) => {
				if (!token.isBurned && token.owner && token.owner !== zeroAddress) {
					holdersMap.set(token.owner, (holdersMap.get(token.owner) || 0) + 1);
				}
			});

			// Calculate total NFTs for total-pool distribution if needed
			let totalNFTCount = 0;
			let poolUnits = 0n;

			if (amountType === 'total-pool') {
				// Count total NFTs (excluding burned and zero address)
				totalNFTCount = Array.from(holdersMap.values()).reduce((sum, count) => sum + count, 0);
				poolUnits = decimalToBaseUnits(amountValue, decimals);
			}

			// Create recipients array directly instead of using parsedData
			const recipients: Recipient[] = [];

			Array.from(holdersMap.entries()).forEach(([address, count]) => {
				let amount = '';

				if (amountType !== 'none') {
					if (amountType === 'per-holder') {
						amount = String(amountValue);
					} else if (amountType === 'per-nft') {
						amount = multiplyDecimal(amountValue, count, fractionDigits(amountValue)) ?? '';
					} else if (amountType === 'total-pool') {
						// Round once per holder: a share rounded per NFT loses more with few decimals.
						amount = baseUnitsToDecimal(
							(poolUnits * BigInt(count)) / BigInt(totalNFTCount),
							decimals
						);
					}
				}

				// Add empty note field for consistency
				recipients.push({
					address,
					amount,
					note: '',
					info: null,
					isLoading: false,
					isValid: true
				});
			});

			if (recipients.length === 0) {
				throw new Error('No valid holders found for this collection');
			}

			onConfirm(recipients);
			handleClose();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to import NFT holders';
		}
	}
</script>

<Modal
	bind:open
	size="xl"
	on:close={handleClose}
	class="w-full h-full flex items-center"
	classBody="w-full"
	data-modal-import
>
	<div class="w-full flex flex-col max-h-[calc(100vh-4rem)]">
		<div class="flex-none">
			<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-4 sm:mb-6 sm:pr-8">
				<h3 class="pr-8 text-xl font-bold text-gray-900 dark:text-white">Import Recipients</h3>
				{#if importStep === 'preview'}
					<div class="flex items-center gap-2 sm:gap-4">
						<div class="text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
							{parsedData.length}
							{parsedData.length === 1 ? 'row' : 'rows'} found
						</div>
						<Button
							color="light"
							size="sm"
							class="whitespace-nowrap px-3"
							on:click={() => {
								clearSource();
								importStep = 'initial';
								error = null;
							}}
						>
							<i class="fas fa-redo-alt mr-2"></i>
							Clear & Re-import
						</Button>
					</div>
				{/if}
			</div>

			{#if error}
				<div
					class="p-4 mb-4 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 rounded-lg text-sm"
				>
					<div class="flex items-center gap-2">
						<i class="fas fa-exclamation-circle"></i>
						<span>{error}</span>
					</div>
				</div>
			{/if}

			{#if importStep === 'preview'}
				<div class="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
					<div>
						<label
							for="address-column"
							class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
						>
							Address Column
						</label>
						<Select
							id="address-column"
							class="w-full"
							placeholder=""
							bind:value={addressColumnIndex}
						>
							{#if addressColumnIndex < 0}
								<option value={-1}>Choose a column</option>
							{/if}
							{#each columnTitles as title, i}
								<option value={i}>{title}</option>
							{/each}
						</Select>
					</div>
					<div>
						<label
							for="amount-column"
							class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
						>
							Amount Column (Optional)
						</label>
						<Select id="amount-column" class="w-full" placeholder="" bind:value={amountColumnIndex}>
							<option value={-1}>None</option>
							{#each columnTitles as title, i}
								{#if i !== addressColumnIndex && i !== noteColumnIndex}
									<option value={i}>{title}</option>
								{/if}
							{/each}
						</Select>
					</div>
					<div>
						<label
							for="note-column"
							class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
						>
							Note Column (Optional)
						</label>
						<Select
							id="note-column"
							placeholder=""
							class="w-full"
							aria-describedby={noteColumnIndex >= 0 ? 'note-column-warning' : undefined}
							bind:value={noteColumnIndex}
						>
							<option value={-1}>None</option>
							{#each columnTitles as title, i}
								{#if i !== addressColumnIndex && i !== amountColumnIndex}
									<option value={i}>{title}</option>
								{/if}
							{/each}
						</Select>
						{#if noteColumnIndex >= 0}
							<p id="note-column-warning" class="mt-1 text-xs text-amber-700 dark:text-amber-400">
								Notes are public. Anyone can read them on the blockchain.
							</p>
						{/if}
					</div>
				</div>
				{#if mayHideRows}
					<p class="mb-3 text-sm text-amber-700 dark:text-amber-400" role="status">
						One cell has an address inside longer text. If that should be a separate row, remove the
						quote marks (") from your data and import it again.
					</p>
				{/if}
				{#if cutRows}
					<p class="mb-3 text-sm text-amber-700 dark:text-amber-400" role="status">
						Some rows may not line up with the header, so values may be in the wrong column. If a
						value has a comma in it, put quote marks around it, such as "1,000", and import again.
						Or check each row and choose the columns yourself.
					</p>
				{/if}
				{#if addressColumnIndex < 0}
					<p class="mb-3 text-sm text-red-700 dark:text-red-400" role="status">
						Choose the column with the addresses to pay.
					</p>
				{:else if nameLookup.pending}
					<p class="mb-3 text-sm text-gray-600 dark:text-gray-400" role="status">
						Looking up .voi names...
					</p>
				{:else if validRowsCount < parsedData.length}
					<p class="mb-3 text-sm text-red-700 dark:text-red-400" role="status">
						{parsedData.length - validRowsCount}
						{parsedData.length - validRowsCount === 1 ? 'row has' : 'rows have'} no valid recipient and
						will be skipped.
					</p>
				{/if}
			{/if}
		</div>

		<div class="flex-1 min-h-[16rem] sm:min-h-0 overflow-auto">
			{#if importStep === 'initial'}
				<div
					class="h-96 border-2 border-dashed rounded-lg p-8 text-center flex items-center justify-center {isDragging
						? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
						: 'border-gray-300 dark:border-gray-700'}"
					role="button"
					tabindex="0"
					on:dragover={handleDragOver}
					on:dragleave={handleDragLeave}
					on:drop={handleDrop}
				>
					{#if showPasteArea}
						<div class="w-full max-w-4xl mx-auto space-y-4">
							<div class="text-gray-500 dark:text-gray-400">
								<p class="text-lg mb-2">Paste Your Data</p>
								<p class="text-sm">Paste your data here, or type it and press Continue.</p>
							</div>
							<textarea
								class="w-full h-48 p-3 text-sm font-mono bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-600"
								placeholder="Paste your data here..."
								bind:value={pasteText}
								on:paste={handlePasteContent}
							></textarea>
							<div class="flex justify-end gap-3">
								<Button
									color="alternative"
									on:click={() => {
										showPasteArea = false;
										pasteText = '';
										error = null;
									}}
								>
									Cancel
								</Button>
								<Button
									color="blue"
									disabled={!pasteText.trim()}
									on:click={() => showSource(pasteText)}
								>
									Continue
								</Button>
							</div>
						</div>
					{:else}
						<div class="w-full max-w-lg mx-auto space-y-6">
							<div class="text-gray-500 dark:text-gray-400">
								<i class="fas fa-file-import text-4xl mb-4"></i>
								<p class="text-lg mb-2">Import Recipients</p>
								<p class="text-sm">Drag and drop a file here, or choose an import method below</p>
							</div>

							<div class="flex flex-col gap-3">
								<div>
									<input
										type="file"
										id="file-upload"
										class="hidden"
										accept=".txt,.csv,.tsv,.md,.json"
										on:change={handleFileInput}
									/>
									<Button
										color="light"
										class="w-full"
										on:click={() => document.getElementById('file-upload')?.click()}
									>
										<i class="fas fa-folder-open mr-2"></i>
										Choose File
									</Button>
								</div>
								<Button color="light" class="w-full" on:click={handlePasteFromClipboard}>
									<i class="fas fa-paste mr-2"></i>
									Paste from Clipboard
								</Button>
								<Button
									color="light"
									class="w-full"
									on:click={() => {
										error = null;
										importStep = 'nft-collection';
									}}
								>
									<i class="fas fa-users mr-2"></i>
									Import NFT Collection Holders
								</Button>
								<Button
									color="light"
									class="w-full"
									on:click={() => {
										error = null;
										importStep = 'arc200-token';
									}}
								>
									<i class="fas fa-coins mr-2"></i>
									Import ARC200 Token Holders
								</Button>
							</div>

							<p class="text-xs text-gray-500 dark:text-gray-400">
								Supported formats: CSV, TSV, TXT, Markdown tables, or JSON arrays
							</p>
						</div>
					{/if}
				</div>
			{:else if importStep === 'nft-collection'}
				<div
					class="flex items-center justify-center place-self-center border-2 border-dashed border-gray-300 dark:border-gray-700 rounded-lg px-4 py-8 sm:px-28 text-center"
				>
					<div class="w-full max-w-lg mx-auto space-y-6">
						<div class="text-gray-500 dark:text-gray-400">
							<i class="fas fa-users text-4xl mb-4"></i>
							<p class="text-lg mb-2">Import NFT Collection Holders</p>
							<p class="text-sm">
								Enter a collection ID or paste an <a
									href="https://nftnavigator.xyz/"
									target="_blank"
									class="text-blue-500">NFT Navigator</a
								> collection URL
							</p>
						</div>

						<div class="space-y-6">
							<div>
								<Label for="collection-id">Collection ID or URL</Label>
								<div class="flex items-center gap-2">
									<Input
										id="collection-id"
										type="text"
										placeholder="398078 or https://nftnavigator.xyz/collection/398078"
										value={tempCollectionId}
										on:input={handleCollectionIdChange}
										on:change={handleCollectionIdBlur}
									/>
									{#if isLoadingCollectionInfo}
										<div class="text-center py-4">
											<i class="fas fa-spinner fa-spin text-gray-500"></i>
										</div>
									{/if}
								</div>
							</div>

							{#if collectionError && collectionId.trim() && !isLoadingCollectionInfo}
								<div
									class="p-3 text-sm bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 rounded-lg"
								>
									<div class="flex items-center gap-2">
										<i class="fas fa-exclamation-circle"></i>
										<span>{collectionError}</span>
									</div>
								</div>
							{/if}

							{#if collectionReady && (collectionName || collectionImageUrl)}
								<div
									class="p-4 bg-gray-50 dark:bg-gray-900/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-900/40 hover:outline hover:outline-gray-300 dark:hover:outline-gray-700"
								>
									<a
										href={`https://nftnavigator.xyz/collection/${collectionIdOf(collectionId)}`}
										target="_blank"
										class="flex items-start gap-4"
									>
										<div class="flex items-start gap-4">
											{#if collectionImageUrl}
												<img
													src={collectionImageUrl}
													alt="Collection Preview"
													class="w-16 h-16 rounded-lg object-cover"
												/>
											{/if}
											{#if collectionName}
												<div class="flex-1">
													<h4 class="font-medium text-gray-900 dark:text-white">
														{collectionName}
													</h4>
													<p class="text-sm text-gray-500 dark:text-gray-400">
														Collection #{collectionIdOf(collectionId)}
													</p>
													<div class="flex gap-4 mt-2 text-sm justify-center">
														<div>
															<span class="font-medium text-gray-900 dark:text-white"
																>{totalTokens}</span
															>
															<span class="text-gray-500 dark:text-gray-400"> tokens</span>
														</div>
														<div>
															<span class="font-medium text-gray-900 dark:text-white"
																>{uniqueOwners}</span
															>
															<span class="text-gray-500 dark:text-gray-400"> unique owners</span>
														</div>
													</div>
												</div>
											{/if}
										</div>
									</a>
								</div>
							{/if}

							<div>
								<Label for="round-number">Round Number (Optional)</Label>
								<!-- Text: a number field reports what it can't read as empty, which means the current round. -->
								<Input
									id="round-number"
									type="text"
									inputmode="numeric"
									placeholder="Leave empty for current round"
									value={tempRoundNumber}
									on:input={handleRoundNumberChange}
									on:change={handleRoundNumberBlur}
								/>
								<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
									{#if currentRound}
										Current round is {currentRound.toLocaleString()}
									{:else}
										Specify a round number to get historical holder data
									{/if}
								</p>
							</div>

							<div class="space-y-2">
								<Label>Distribution Amount (Optional)</Label>
								<div class="flex flex-wrap justify-center gap-2">
									<Button
										color={amountType === 'none' ? 'blue' : 'light'}
										size="sm"
										on:click={() => {
											amountType = 'none';
											amountValue = '';
										}}
									>
										No Amount
									</Button>
									<Button
										color={amountType === 'per-holder' ? 'blue' : 'light'}
										size="sm"
										on:click={() => (amountType = 'per-holder')}
									>
										Per Holder
									</Button>
									<Button
										color={amountType === 'per-nft' ? 'blue' : 'light'}
										size="sm"
										on:click={() => (amountType = 'per-nft')}
									>
										Per NFT
									</Button>
									<Button
										color={amountType === 'total-pool' ? 'blue' : 'light'}
										size="sm"
										on:click={() => (amountType = 'total-pool')}
									>
										Total Pool
									</Button>
								</div>
								{#if amountType !== 'none'}
									<div class="mt-2">
										<Input
											type="number"
											placeholder={amountType === 'per-holder'
												? 'Amount per holder'
												: amountType === 'per-nft'
													? 'Amount per NFT'
													: 'Total amount to distribute'}
											value={amountValue}
											on:input={(event) => (amountValue = (event.target as HTMLInputElement).value)}
										/>
										<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
											{#if amountType === 'per-holder'}
												Each holder will receive this amount
											{:else if amountType === 'per-nft'}
												Amount will be multiplied by the number of NFTs held
											{:else}
												Total amount will be divided equally among all NFTs
											{/if}
										</p>
									</div>
								{/if}
							</div>

							<div class="flex justify-end gap-3">
								<Button
									color="alternative"
									on:click={() => {
										importStep = 'initial';
										resetCollection();
										error = null;
									}}
								>
									Cancel
								</Button>
								<Button
									color="blue"
									disabled={!collectionReady}
									on:click={handleNFTCollectionImport}
									class={!collectionReady ? 'relative group' : ''}
								>
									Import Holders

									{#if !collectionReady && collectionId.trim()}
										<div
											class="hidden group-hover:block absolute -top-10 left-1/2 transform -translate-x-1/2 w-48 p-2 bg-gray-900 text-white text-xs rounded-lg"
										>
											Please select a valid NFT collection first
										</div>
									{/if}
								</Button>
							</div>
						</div>
					</div>
				</div>
			{:else if importStep === 'arc200-token'}
				<div
					class="flex items-center justify-center place-self-center border-2 border-dashed border-gray-300 dark:border-gray-700 rounded-lg px-4 py-8 sm:px-28 text-center"
				>
					<div class="w-full max-w-lg mx-auto space-y-6">
						<div class="text-gray-500 dark:text-gray-400">
							<i class="fas fa-coins text-4xl mb-4"></i>
							<p class="text-lg mb-2">Import ARC200 Token Holders</p>
							<p class="text-sm">Enter an ARC200 token ID</p>
						</div>

						<div class="space-y-6">
							<div>
								<Label for="arc200-token-id">Token ID</Label>
								<div class="flex items-center gap-2">
									<Input
										id="arc200-token-id"
										type="text"
										placeholder="770561"
										value={tempArc200TokenId}
										on:input={handleArc200TokenIdChange}
										on:change={handleArc200TokenIdBlur}
									/>
									{#if isLoadingArc200TokenInfo}
										<div class="text-center py-4">
											<i class="fas fa-spinner fa-spin text-gray-500"></i>
										</div>
									{/if}
								</div>
							</div>

							{#if arc200TokenError && arc200TokenId.trim() && !isLoadingArc200TokenInfo}
								<div
									class="p-3 text-sm bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 rounded-lg"
								>
									<div class="flex items-center gap-2">
										<i class="fas fa-exclamation-circle"></i>
										<span>{arc200TokenError}</span>
									</div>
								</div>
							{/if}

							{#if arc200Ready && (arc200TokenName || arc200TokenSymbol)}
								<div
									class="p-4 bg-gray-50 dark:bg-gray-900/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-900/40 hover:outline hover:outline-gray-300 dark:hover:outline-gray-700"
								>
									<div class="flex items-start gap-4">
										{#if arc200TokenImageUrl}
											<img
												src={arc200TokenImageUrl}
												alt="Token Icon"
												class="w-16 h-16 rounded-lg object-cover"
											/>
										{/if}
										<div class="flex-1">
											<h4 class="font-medium text-gray-900 dark:text-white">
												{arc200TokenName}
												{arc200TokenSymbol ? `(${arc200TokenSymbol})` : ''}
											</h4>
											<p class="text-sm text-gray-500 dark:text-gray-400">
												Token ID: {arc200TokenId}
											</p>
											<div class="flex gap-4 mt-2 text-sm justify-center">
												<div>
													<span class="font-medium text-gray-900 dark:text-white"
														>{arc200TokenHolders}</span
													>
													<span class="text-gray-500 dark:text-gray-400"> unique holders</span>
												</div>
												<div>
													<span class="font-medium text-gray-900 dark:text-white"
														>{arc200TokenDecimals}</span
													>
													<span class="text-gray-500 dark:text-gray-400"> decimals</span>
												</div>
											</div>
										</div>
									</div>
								</div>
							{/if}

							<div class="space-y-2">
								<Label>Distribution Amount (Optional)</Label>
								<div class="flex flex-wrap justify-center gap-2">
									<Button
										color={arc200DistributionType === 'equal' ? 'blue' : 'light'}
										size="sm"
										on:click={() => {
											arc200DistributionType = 'equal';
											amountValue = '';
										}}
									>
										No Amount
									</Button>
									<Button
										color={arc200DistributionType === 'per-holder' ? 'blue' : 'light'}
										size="sm"
										on:click={() => (arc200DistributionType = 'per-holder')}
									>
										Per Holder
									</Button>
									<Button
										color={arc200DistributionType === 'proportional' ? 'blue' : 'light'}
										size="sm"
										on:click={() => (arc200DistributionType = 'proportional')}
									>
										Proportional
									</Button>
								</div>
								<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
									{#if arc200DistributionType === 'equal'}
										All holders receive an equal distribution
									{:else if arc200DistributionType === 'per-holder'}
										Each holder receives the same amount
									{:else if arc200DistributionType === 'proportional'}
										Distribution based on percentage of holdings
									{/if}
								</p>

								{#if arc200DistributionType !== 'equal'}
									<div class="mt-2">
										<Label for="arc200-amount-value">
											{arc200DistributionType === 'per-holder'
												? 'Amount per holder'
												: 'Total pool amount'}
										</Label>
										<Input
											id="arc200-amount-value"
											type="number"
											placeholder={arc200DistributionType === 'per-holder'
												? 'Amount per holder'
												: 'Total amount to distribute'}
											value={amountValue}
											on:input={(event) => (amountValue = (event.target as HTMLInputElement).value)}
										/>
									</div>
								{/if}
							</div>

							<div>
								<Label for="arc200-min-balance">Minimum Balance (Optional)</Label>
								<Input
									id="arc200-min-balance"
									type="number"
									placeholder="Minimum token balance to include"
									bind:value={arc200MinimumBalance}
								/>
								<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
									Only include holders with at least this many tokens
									{#if arc200Ready && arc200TokenHolders > 0}
										{#if arc200MinimumBalance && parseFloat(arc200MinimumBalance) > 0}
											<span class="ml-1 font-medium">
												({arc200QualifiedHolders} of {arc200TokenHolders} holders qualify)
											</span>
										{:else}
											<span class="ml-1 font-medium">
												({arc200TokenHolders} holders)
											</span>
										{/if}
									{/if}
								</p>
							</div>

							<div class="flex justify-end gap-3">
								<Button
									color="alternative"
									on:click={() => {
										importStep = 'initial';
										resetArc200Token();
										error = null;
									}}
								>
									Cancel
								</Button>
								<Button
									color="blue"
									disabled={!arc200Ready}
									on:click={handleArc200TokenImport}
									class={!arc200Ready ? 'relative group' : ''}
								>
									Import Holders

									{#if !arc200Ready && arc200TokenId.trim()}
										<div
											class="hidden group-hover:block absolute -top-10 left-1/2 transform -translate-x-1/2 w-48 p-2 bg-gray-900 text-white text-xs rounded-lg"
										>
											Please select a valid ARC200 token first
										</div>
									{/if}
								</Button>
							</div>
						</div>
					</div>
				</div>
			{:else}
				<div class="h-full border dark:border-gray-700 rounded-lg overflow-hidden">
					<div class="h-full overflow-auto">
						<table class="w-full text-sm text-left">
							<thead class="text-xs bg-gray-50 dark:bg-gray-900/50 sticky top-0">
								<tr>
									<th class="px-3 py-4 sm:p-4 bg-gray-50 dark:bg-gray-900/50">
										<div class="flex items-center">
											<input
												type="checkbox"
												class="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 dark:border-gray-600 dark:focus:ring-blue-600"
												aria-label="Select all rows"
												checked={allRowsSelected}
												on:change={toggleAllRows}
											/>
										</div>
									</th>
									{#each columnTitles as title, i}
										<th class="px-3 sm:px-4 py-3 font-medium bg-gray-50 dark:bg-gray-900/50">
											<div class="flex flex-wrap items-center gap-x-2">
												<span class="break-words">{title}</span>
												{#if i === addressColumnIndex}
													<span class="text-xs font-normal text-gray-600 dark:text-gray-400"
														>(Address)</span
													>
												{:else if i === amountColumnIndex}
													<span class="text-xs font-normal text-gray-600 dark:text-gray-400"
														>(Amount)</span
													>
												{:else if i === noteColumnIndex}
													<span class="text-xs font-normal text-gray-600 dark:text-gray-400"
														>(Note)</span
													>
												{/if}
											</div>
										</th>
									{/each}
								</tr>
							</thead>
							<tbody class="divide-y dark:divide-gray-700">
								{#each parsedData as row, i}
									<tr class="bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700">
										<td class="px-3 py-4 sm:p-4">
											<div class="flex items-center gap-2">
												<input
													type="checkbox"
													class="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 dark:border-gray-600 dark:focus:ring-blue-600"
													aria-label={`Select row ${i + 1}`}
													checked={selectedRows.has(i)}
													on:change={() => toggleRow(i)}
												/>
												{#if addressColumnIndex >= 0 && !payees[i] && !nameLookup.pending}
													<i
														class="fas fa-ban text-red-500 dark:text-red-400"
														title="This row will be skipped during import due to invalid address"
													></i>
												{/if}
											</div>
										</td>
										{#each columnTitles.keys() as j}
											{@const cell = row[j] ?? ''}
											<td
												class="px-3 sm:px-4 py-3 font-mono {j === addressColumnIndex
													? 'min-w-[11rem] sm:min-w-[14rem]'
													: ''}"
											>
												{#if j === addressColumnIndex}
													{@const name = voiName(cell)}
													{@const waiting = name !== null && nameLookup.pending}
													<div class="flex flex-col gap-1">
														<div class="flex items-center gap-2">
															<span
																class:break-all={isRecipientCell(cell) && name === null}
																class={!payees[i] && !waiting
																	? 'text-red-600 dark:text-red-400 line-through'
																	: 'text-gray-900 dark:text-white'}
															>
																{cell}
															</span>
															{#if !payees[i] && !waiting}
																<i
																	class="fas fa-exclamation-circle text-red-600 dark:text-red-400"
																	title={/\.algo$/i.test(cell)
																		? 'This import takes Voi addresses and .voi names.'
																		: name !== null
																			? 'This name did not resolve to an address.'
																			: 'Invalid address format'}
																></i>
															{/if}
														</div>
														{#if name !== null}
															{#if payees[i]}
																<div
																	class="text-xs font-mono break-all text-gray-600 dark:text-gray-400"
																>
																	{payees[i]}
																</div>
															{:else if waiting}
																<div class="text-xs text-gray-600 dark:text-gray-400 font-normal">
																	Resolving...
																</div>
															{:else}
																<div class="text-xs text-red-600 dark:text-red-400 font-sans">
																	Name not found
																</div>
															{/if}
														{/if}
													</div>
												{:else if j === amountColumnIndex && payees[i] && cell && !amountOf(cell)}
													<span class="text-red-600 dark:text-red-400 line-through">{cell}</span>
													<div class="text-xs text-red-600 dark:text-red-400 font-sans">
														Imported without an amount
													</div>
												{:else}
													<span class="text-gray-600 dark:text-gray-400">{cell}</span>
												{/if}
											</td>
										{/each}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</div>
			{/if}
		</div>

		<div class="flex-none mt-6 pt-4 border-t dark:border-gray-700">
			<div class="flex justify-end gap-2 sm:gap-3">
				<Button color="alternative" class="px-3 sm:px-5" on:click={handleClose}
					>Cancel Import</Button
				>
				{#if importStep === 'preview'}
					<Button
						color="light"
						class="px-3 sm:px-5"
						on:click={() => handleConfirm(true)}
						disabled={nameLookup.pending || validRowsCount === 0}
					>
						Import All ({validRowsCount})
					</Button>
					<Button
						color="blue"
						class="px-3 sm:px-5"
						on:click={() => handleConfirm(false)}
						disabled={nameLookup.pending || validSelectedRowsCount === 0}
					>
						Import Selected ({validSelectedRowsCount})
					</Button>
				{/if}
			</div>
		</div>
	</div>
</Modal>

<style>
	/* Add custom scrollbar styling */
	:global(.overflow-auto::-webkit-scrollbar) {
		width: 8px;
		height: 8px;
	}

	:global(.overflow-auto::-webkit-scrollbar-track) {
		background: transparent;
	}

	:global(.overflow-auto::-webkit-scrollbar-thumb) {
		background: #cbd5e1;
		border-radius: 4px;
	}

	:global(.dark .overflow-auto::-webkit-scrollbar-thumb) {
		background: #475569;
	}

	/* Ensure sticky header works in Firefox */
	:global(thead.sticky) {
		position: -webkit-sticky;
		position: sticky;
		z-index: 1;
	}
</style>
