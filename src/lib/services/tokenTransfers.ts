import { calculateUserPoolAmounts, calculateUserPoolShare, isLPToken } from '$lib/tokens/lpStats';
import type { FungibleTokenType, LPToken } from '$lib/types/assets';
import { globalStateEntries } from '$lib/chain/algodShapes';
import { runBounded } from '$lib/chain/boundedPool';
import { algodClient, algodIndexer } from '$lib/utils/algod';
import { getEnvoiNames } from '$lib/utils/envoi';
import {
	isDepositOrWithdrawEvent,
	decodeDepositEvent,
	decodeWithdrawEvent
} from '$lib/chain/arc200Events';
import { FEE_SINK_ADDRESS } from '$lib/rewards/blockRewardConstants';
import type { indexerModels } from 'algosdk';

export class TransfersUnavailableError extends Error {
	constructor(cause: unknown) {
		super("Couldn't load transfers right now. The history service isn't responding.", { cause });
		this.name = 'TransfersUnavailableError';
	}
}

export interface Transfer {
	contractid?: string;
	from: string;
	to: string;
	amount: string;
	round: number;
	transactionid: string;
	timestamp: number;
	from_name?: string;
	to_name?: string;
	note?: string;
	type?: 'payment' | 'fee' | 'inner-payment';
	parentTxId?: string;
	fee?: number;
	isLpExchange?: boolean;
	lpExchangeType?: 'add' | 'remove';
	lpLabelUnavailable?: boolean;
	exchangedTokens?: {
		tokenA?: {
			id: string;
			symbol: string;
			amount: string;
		};
		tokenB?: {
			id: string;
			symbol: string;
			amount: string;
		};
	};
	groupId?: string;
}

interface FetchTokenTransfersOptions {
	token: FungibleTokenType | LPToken;
	walletId: string;
	nextToken?: string;
	hasMore?: boolean;
	append?: boolean;
	limit?: number;
	offset?: number;
	transfers?: Transfer[];
	// Preserve pagination changes even when a later upstream request fails.
	onPagination?: (pagination: { nextToken: string | undefined; hasMore: boolean }) => void;
}

// A transaction the indexer calls a payment or asset transfer always carries that body. One that
// does not is a broken response, and it fails the page, so the caller keeps its cursor and retries.
function requirePayment(tx: indexerModels.Transaction) {
	if (!tx.paymentTransaction) {
		throw new Error(`Indexer transaction ${tx.id ?? ''} is a payment without a payment body`);
	}
	return tx.paymentTransaction;
}

// Base units to a decimal string without passing through a JS number, which rounds above 2^53.
// Trailing zeros are trimmed, so 200n at 2 decimals is "2", as the number path gave.
function scaleAmount(amount: bigint, decimals: number): string {
	const negative = amount < 0n;
	const digits = (negative ? -amount : amount).toString().padStart(decimals + 1, '0');
	const whole = digits.slice(0, digits.length - decimals);
	const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
	return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

// ARC-200 rows carry base units as a string (sometimes a number). Integers scale exactly;
// anything else, or decimals that are not a non-negative integer, keeps the number path so
// an odd row still renders instead of throwing.
function scaleArc200Amount(amount: unknown, decimals: number): string {
	if (!Number.isInteger(decimals) || decimals < 0) {
		return (Number(amount) / Math.pow(10, decimals)).toString();
	}
	if (typeof amount === 'string' && /^-?\d+$/.test(amount.trim())) {
		return scaleAmount(BigInt(amount.trim()), decimals);
	}
	if (typeof amount === 'number' && Number.isSafeInteger(amount)) {
		return scaleAmount(BigInt(amount), decimals);
	}
	return (Number(amount) / Math.pow(10, decimals)).toString();
}

function requireAssetTransfer(tx: indexerModels.Transaction) {
	if (!tx.assetTransferTransaction) {
		throw new Error(`Indexer transaction ${tx.id ?? ''} is an asset transfer without a body`);
	}
	return tx.assetTransferTransaction;
}

function assetTransferLegs(
	body: indexerModels.TransactionAssetTransfer,
	tx: indexerModels.Transaction,
	walletId: string,
	decimals: number,
	metadata: Omit<Transfer, 'from' | 'to' | 'amount'>
): Transfer[] {
	const holder =
		typeof body.sender === 'string' &&
		body.sender !== '' &&
		body.sender !== 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ'
			? body.sender
			: tx.sender;
	const amount = BigInt(body.amount);
	const closeTo = typeof body.closeTo === 'string' ? body.closeTo : '';
	const legs = [];
	if (!closeTo || amount !== 0n) {
		legs.push({ from: holder, to: body.receiver, amount });
	}
	if (closeTo) {
		legs.push({ from: holder, to: closeTo, amount: BigInt(body.closeAmount ?? 0) });
	}
	return legs
		.filter((leg) => leg.from === walletId || leg.to === walletId)
		.map((leg) => ({ ...metadata, ...leg, amount: scaleAmount(leg.amount, decimals) }));
}

function paymentLegs(
	payment: indexerModels.TransactionPayment,
	tx: indexerModels.Transaction,
	walletId: string,
	decimals: number,
	metadata: Omit<Transfer, 'from' | 'to' | 'amount'>
): Transfer[] {
	const amount = BigInt(payment.amount);
	const closeTo = typeof payment.closeRemainderTo === 'string' ? payment.closeRemainderTo : '';
	const legs = [];
	if (!closeTo || amount !== 0n) {
		legs.push({ from: tx.sender, to: payment.receiver, amount });
	}
	if (closeTo) {
		legs.push({
			from: tx.sender,
			to: closeTo,
			amount: BigInt(payment.closeAmount ?? tx.closingAmount ?? 0)
		});
	}
	return legs
		.map((leg, index) => ({
			...metadata,
			...leg,
			amount: scaleAmount(leg.amount, decimals),
			fee: index === 0 ? metadata.fee : 0
		}))
		.filter((leg) => leg.from === walletId || leg.to === walletId);
}

function walkInner(
	tx: indexerModels.Transaction,
	visit: (inner: indexerModels.Transaction) => void
) {
	for (const inner of tx.innerTxns ?? []) {
		visit(inner);
		walkInner(inner, visit);
	}
}

export async function fetchTokenTransfers({
	token,
	walletId,
	nextToken,
	hasMore = true,
	append = false,
	limit = 50,
	offset = 0,
	transfers = [],
	onPagination
}: FetchTokenTransfersOptions) {
	let newTransfers: Transfer[] = [];

	async function fetchNativeTransfers() {
		// Continue fetching until we have enough transfers or reach the end
		let continueSearching = true;
		let currentNextToken = append && nextToken ? nextToken : '';
		let attempts = 0;
		const maxAttempts = 5; // Limit the number of attempts to prevent infinite loops

		while (continueSearching && attempts < maxAttempts) {
			attempts++;

			// Fetch all transactions involving this address
			const txns = await algodIndexer
				.searchForTransactions()
				.address(walletId)
				.limit(limit)
				.nextToken(currentNextToken)
				.do();

			// Store the next token for pagination
			currentNextToken = txns.nextToken ?? '';

			// Process transactions from this batch
			const batchTransfers: Transfer[] = [];

			txns.transactions.forEach((tx) => {
				const transactionTransfers: Transfer[] = [];

				// Handle different transaction types that affect VOI balance
				if (tx.txType === 'pay') {
					// Regular payment transaction
					const payment = requirePayment(tx);
					transactionTransfers.push(
						...paymentLegs(payment, tx, walletId, token.decimals, {
							round: Number(tx.confirmedRound),
							transactionid: tx.id ?? '',
							timestamp: Number(tx.roundTime),
							note: tx.note?.length ? Buffer.from(tx.note).toString() : undefined,
							type: 'payment',
							fee: Number(tx.fee)
						})
					);
				} else if (tx.sender === walletId && tx.fee > 0 && tx.txType !== 'pay') {
					// Only add standalone fee transfer if this is not a payment transaction
					transactionTransfers.push({
						from: tx.sender,
						to: FEE_SINK_ADDRESS,
						amount: scaleAmount(tx.fee, token.decimals),
						round: Number(tx.confirmedRound),
						transactionid: tx.id ?? '',
						timestamp: Number(tx.roundTime),
						note: tx.note?.length ? Buffer.from(tx.note).toString() : undefined,
						type: 'fee'
					});
				}

				// Handle inner transactions for all transaction types
				walkInner(tx, (innerTx) => {
					if (innerTx.txType === 'pay') {
						const innerPayment = requirePayment(innerTx);
						transactionTransfers.push(
							...paymentLegs(innerPayment, innerTx, walletId, token.decimals, {
								round: Number(tx.confirmedRound),
								transactionid: innerTx.id ?? '',
								timestamp: Number(tx.roundTime),
								note: innerTx.note?.length ? Buffer.from(innerTx.note).toString() : undefined,
								type: 'inner-payment',
								parentTxId: tx.id,
								fee: Number(innerTx.fee ?? 0)
							})
						);
					} else if (innerTx.sender === walletId && Number(innerTx.fee ?? 0) > 0) {
						transactionTransfers.push({
							from: innerTx.sender,
							to: FEE_SINK_ADDRESS,
							amount: scaleAmount(innerTx.fee, token.decimals),
							round: Number(tx.confirmedRound),
							transactionid: innerTx.id ?? '',
							timestamp: Number(tx.roundTime),
							note: innerTx.note?.length ? Buffer.from(innerTx.note).toString() : undefined,
							type: 'fee',
							parentTxId: tx.id
						});
					}
				});

				batchTransfers.push(...transactionTransfers.reverse());
			});

			// Add batch transfers to our result set
			newTransfers.push(...batchTransfers);

			// Determine if we should continue searching
			if (!currentNextToken) {
				// No more data available
				continueSearching = false;
				hasMore = false;
			} else if (newTransfers.length >= limit) {
				// We have enough transfers to display
				continueSearching = false;
				hasMore = true;
				nextToken = currentNextToken;
			}
		}

		// Sort by timestamp descending (most recent first)
		newTransfers.sort((a, b) => b.timestamp - a.timestamp);

		// If we hit max attempts but still have more data
		if (attempts >= maxAttempts && currentNextToken) {
			hasMore = true;
			nextToken = currentNextToken;
		}
	}

	async function fetchArc200Transfers() {
		// Check if this is an LP token
		const isLp = isLPToken(token);

		// Fetch ARC200 transfers
		const response = await fetch(
			`/api/mimir?action=get_arc200_transfers&p_contractid=${token.id}&p_user=${walletId}&p_limit=${limit}&p_offset=${offset}`
		);
		if (!response.ok) {
			throw new Error(`History service returned HTTP ${response.status}`);
		}
		const result = await response.json();

		if (result.error) {
			throw new Error(result.error);
		}

		newTransfers = result.data.map((transfer: Transfer) => ({
			...transfer,
			amount: scaleArc200Amount(transfer.amount, token.decimals)
		}));

		// For LP tokens, fetch additional atomic transaction info
		if (
			isLp &&
			'poolInfo' in token &&
			token.poolInfo &&
			'tokAId' in token.poolInfo &&
			'tokBId' in token.poolInfo &&
			'tokASymbol' in token.poolInfo &&
			'tokBSymbol' in token.poolInfo &&
			'tokADecimals' in token.poolInfo &&
			'tokBDecimals' in token.poolInfo
		) {
			const poolInfo = token.poolInfo as LPToken['poolInfo'];
			// Humble events list amounts in contract order; null when it is unknown.
			let humbleReversed: boolean | null = false;
			if (poolInfo.provider === 'humble' && newTransfers.length > 0) {
				humbleReversed = await humbleContractOrderReversed(poolInfo).catch((error) => {
					console.error('Error reading Humble pool token order:', error);
					return null;
				});
			}
			// Process each transfer to find potential atomic group transactions
			await runBounded(newTransfers, 4, async (transfer) => {
				try {
					// Get the transaction details to check for atomic group
					const txInfo = await algodIndexer.lookupTransactionByID(transfer.transactionid).do();

					// Check if transaction has logs (for Nomadex events)
					if (txInfo.transaction.logs && txInfo.transaction.logs.length > 0) {
						// Process logs to find Deposit or Withdraw events
						let isDeposit = false;
						let isWithdraw = false;
						let tokenAAmount: bigint | null = null;
						let tokenBAmount: bigint | null = null;
						for (const log of txInfo.transaction.logs) {
							const logBuffer = Buffer.from(log);
							const { isDeposit: d, isWithdraw: w } = isDepositOrWithdrawEvent(logBuffer);
							if (d) {
								isDeposit = true;
								isWithdraw = false;
								const depositData = decodeDepositEvent(logBuffer);
								if (depositData) {
									tokenAAmount = depositData.inAmts[0];
									tokenBAmount = depositData.inAmts[1];
								}
							} else if (w) {
								isDeposit = false;
								isWithdraw = true;
								const withdrawData = decodeWithdrawEvent(logBuffer);
								if (withdrawData) {
									tokenAAmount = withdrawData.outAmts[0];
									tokenBAmount = withdrawData.outAmts[1];
								}
							}
						}

						// If we found a Deposit or Withdraw event, update the transfer with LP exchange details
						if (
							(isDeposit || isWithdraw) &&
							(tokenAAmount !== null || tokenBAmount !== null) &&
							humbleReversed !== null
						) {
							transfer.isLpExchange = true;

							// SIMPLIFIED APPROACH: Use token transfer direction to determine operation type
							// If user is receiving LP tokens, it's Add Liquidity
							// If user is sending LP tokens, it's Remove Liquidity
							if (transfer.to === walletId) {
								transfer.lpExchangeType = 'add';
							} else if (transfer.from === walletId) {
								transfer.lpExchangeType = 'remove';
							} else {
								// Fallback to event-based detection if transfer doesn't involve the user directly
								transfer.lpExchangeType = isDeposit ? 'add' : 'remove';
							}

							if (humbleReversed && tokenAAmount !== null && tokenBAmount !== null) {
								// Swap token A and B
								[tokenAAmount, tokenBAmount] = [tokenBAmount, tokenAAmount];
							}

							// Convert BigInt to string with proper decimal places
							// Handle potential numeric conversion issues
							let tokenAAmountStr = 'Unknown';
							let tokenBAmountStr = 'Unknown';

							try {
								// For very large numbers, BigInt to Number conversion might lose precision
								// Use a safer approach for display purposes
								if (tokenAAmount !== null) {
									if (tokenAAmount < 9007199254740991n) {
										// Max safe integer in JS
										tokenAAmountStr = (
											Number(tokenAAmount) / Math.pow(10, poolInfo.tokADecimals)
										).toFixed(poolInfo.tokADecimals);
									} else {
										// For very large numbers, format manually
										const divisor = BigInt(10 ** poolInfo.tokADecimals);
										const wholePart = tokenAAmount / divisor;
										const fractionalPart = tokenAAmount % divisor;
										tokenAAmountStr =
											wholePart.toString() +
											'.' +
											fractionalPart.toString().padStart(poolInfo.tokADecimals, '0');
									}
								}

								if (tokenBAmount !== null) {
									if (tokenBAmount < 9007199254740991n) {
										// Max safe integer in JS
										tokenBAmountStr = (
											Number(tokenBAmount) / Math.pow(10, poolInfo.tokBDecimals)
										).toFixed(poolInfo.tokBDecimals);
									} else {
										// For very large numbers, format manually
										const divisor = BigInt(10 ** poolInfo.tokBDecimals);
										const wholePart = tokenBAmount / divisor;
										const fractionalPart = tokenBAmount % divisor;
										tokenBAmountStr =
											wholePart.toString() +
											'.' +
											fractionalPart.toString().padStart(poolInfo.tokBDecimals, '0');
									}
								}
							} catch (e) {
								console.error('Error formatting token amounts:', e);
							}

							transfer.exchangedTokens = {
								tokenA: {
									id: poolInfo.tokAId,
									symbol: poolInfo.tokASymbol,
									amount: tokenAAmountStr
								},
								tokenB: {
									id: poolInfo.tokBId,
									symbol: poolInfo.tokBSymbol,
									amount: tokenBAmountStr
								}
							};
						}
						// If we couldn't extract token amounts but we know it's an LP exchange
						else if (isDeposit || isWithdraw) {
							transfer.isLpExchange = true;

							// SIMPLIFIED APPROACH: Use token transfer direction
							if (transfer.to === walletId) {
								transfer.lpExchangeType = 'add';
							} else if (transfer.from === walletId) {
								transfer.lpExchangeType = 'remove';
							} else {
								// Fallback to event-based detection
								transfer.lpExchangeType = isDeposit ? 'add' : 'remove';
							}

							// Set placeholder token amounts
							transfer.exchangedTokens = {
								tokenA: {
									id: poolInfo.tokAId,
									symbol: poolInfo.tokASymbol,
									amount: 'Unknown'
								},
								tokenB: {
									id: poolInfo.tokBId,
									symbol: poolInfo.tokBSymbol,
									amount: 'Unknown'
								}
							};
						}
					}
				} catch (err) {
					transfer.lpLabelUnavailable = true;
					console.error('Error processing LP transaction:', err);
				}
			});
		}

		// For ARC200, use length-based pagination
		hasMore = newTransfers.length === limit;
	}

	async function fetchVsaTransfers() {
		// Fetch VSA transfers
		const assetId = Number(token.id);
		const txns = await algodIndexer
			.searchForTransactions()
			.assetID(assetId)
			.address(walletId)
			.limit(limit)
			.nextToken(append && nextToken ? nextToken : '')
			.do();

		const next = txns.nextToken;

		const innerAssetId = BigInt(token.id);
		for (const tx of txns.transactions) {
			const transactionTransfers: Transfer[] = [];
			if (tx.txType === 'axfer') {
				const transfer = requireAssetTransfer(tx);
				transactionTransfers.push(
					...assetTransferLegs(transfer, tx, walletId, token.decimals, {
						round: Number(tx.confirmedRound),
						transactionid: tx.id ?? '',
						timestamp: Number(tx.roundTime),
						note: tx.note?.length ? Buffer.from(tx.note).toString() : undefined
					})
				);
			}
			walkInner(tx, (inner) => {
				if (inner.txType !== 'axfer') return;
				const transfer = requireAssetTransfer(inner);
				if (transfer.assetId !== innerAssetId) return;
				transactionTransfers.push(
					...assetTransferLegs(transfer, inner, walletId, token.decimals, {
						round: Number(tx.confirmedRound),
						transactionid: inner.id ?? '',
						timestamp: Number(tx.roundTime),
						note: inner.note?.length ? Buffer.from(inner.note).toString() : undefined,
						type: 'inner-payment',
						parentTxId: tx.id
					})
				);
			});
			// The indexer orders roots newest first; reverse execution order within each root too.
			newTransfers.push(...transactionTransfers.reverse());
		}
		nextToken = next;
		hasMore = !!next;
	}

	try {
		if (token.type === 'native') {
			await fetchNativeTransfers();
		} else if (token.type === 'arc200') {
			await fetchArc200Transfers();
		} else {
			await fetchVsaTransfers();
		}
		// Don't append empty results.
		if (newTransfers.length === 0) {
			return { transfers: newTransfers, nextToken, hasMore };
		}
		// collect unique addresses
		const uniqueAddresses = [
			...new Set([
				...transfers.map((t: Transfer) => t.from),
				...newTransfers.map((t: Transfer) => t.from),
				...newTransfers.map((t: Transfer) => t.to)
			])
		];
		const envoiNames = await getEnvoiNames(uniqueAddresses);
		newTransfers.forEach((t: Transfer) => {
			if (t.to === FEE_SINK_ADDRESS) {
				t.to_name = 'Fee Sink';
			} else {
				t.to_name = envoiNames.find((n) => n.address === t.to)?.name || undefined;
			}
			t.from_name = envoiNames.find((n) => n.address === t.from)?.name || undefined;
		});

		return { transfers: newTransfers, nextToken, hasMore };
	} catch (err) {
		console.error('Error fetching token transfers:', err);
		throw new TransfersUnavailableError(err);
	} finally {
		onPagination?.({ nextToken, hasMore });
	}
}

export function fetchCurrentPoolBalance(
	token: FungibleTokenType | LPToken,
	currentPoolBalance: { tokenA: number; tokenB: number } | null
) {
	if (!isLPToken(token) || !token.poolInfo || currentPoolBalance) return;
	// Humble reserves are base units like Nomadex's (TASK-97).
	if (!(calculateUserPoolShare(token) > 0)) return;
	return calculateUserPoolAmounts(token);
}

/**
 * Whether a Humble pool contract lists its tokens in the reverse of poolInfo's order.
 * Its events carry amounts in contract order, and Mimir's pool order is arbitrary
 * (TASK-97). Global key 0x00 starts with the tokA and tokB ids as uint64s.
 */
async function humbleContractOrderReversed(poolInfo: LPToken['poolInfo']): Promise<boolean> {
	const app = await algodClient.getApplicationByID(Number(poolInfo.poolId)).do();
	const state = globalStateEntries(app.params?.globalState);
	const entry = state.find((kv) => kv.key === 'AA==');
	const bytes = entry?.value.bytes ? Buffer.from(entry.value.bytes, 'base64') : null;
	if (!bytes || bytes.length < 16) throw new Error(`No token ids in pool ${poolInfo.poolId}`);
	// Mimir keys wVOI (390001) as VOI ('0').
	const id = (offset: number) => {
		const value = bytes.readBigUInt64BE(offset).toString();
		return value === '390001' ? '0' : value;
	};
	const [contractA, contractB] = [id(0), id(8)];
	if (contractA === poolInfo.tokAId && contractB === poolInfo.tokBId) return false;
	if (contractA === poolInfo.tokBId && contractB === poolInfo.tokAId) return true;
	throw new Error(`Pool ${poolInfo.poolId} tokens ${contractA}/${contractB} do not match`);
}
