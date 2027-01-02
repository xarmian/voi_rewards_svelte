import dexLogs from '$lib/chain/fixtures/dexLogs.json';
import { ABIType } from 'algosdk';
import { FEE_SINK_ADDRESS } from '$lib/rewards/blockRewardConstants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FungibleTokenType, LPToken } from '$lib/types/assets';
import { algodClient, algodIndexer } from '$lib/utils/algod';
import { getEnvoiNames } from '$lib/utils/envoi';
import {
	fetchTokenTransfers,
	fetchCurrentPoolBalance,
	TransfersUnavailableError
} from './tokenTransfers';

vi.mock('$lib/utils/algod', () => ({
	algodClient: { getApplicationByID: vi.fn() },
	algodIndexer: { searchForTransactions: vi.fn(), lookupTransactionByID: vi.fn() }
}));
vi.mock('$lib/utils/envoi', () => ({ getEnvoiNames: vi.fn() }));
const token: FungibleTokenType = {
	id: '1',
	name: 'Token',
	symbol: 'T',
	balance: 100,
	decimals: 2,
	verified: true,
	imageUrl: '',
	value: 0,
	type: 'native'
};
const lp: LPToken = {
	...token,
	contractId: '1',
	type: 'arc200',
	poolInfo: {
		tokAId: '2',
		tokBId: '3',
		tokASymbol: 'A',
		tokBSymbol: 'B',
		tokABalance: '10000',
		tokBBalance: '20000',
		totalSupply: 1000,
		poolId: '4',
		apr: 0,
		tokADecimals: 2,
		tokBDecimals: 2,
		tvl: 0,
		provider: 'nomadex'
	}
};
const transaction = {
	sender: 'wallet',
	confirmedRound: 10n,
	id: 'tx',
	roundTime: 20,
	fee: 1n,
	note: new TextEncoder().encode('memo')
};
const arcTransfer = {
	from: 'other',
	to: 'wallet',
	amount: '200',
	round: 10,
	transactionid: 'tx',
	timestamp: 20
};
const fetchMock = vi.fn<typeof fetch>();
const query = {
	address: vi.fn().mockReturnThis(),
	assetID: vi.fn().mockReturnThis(),
	limit: vi.fn().mockReturnThis(),
	nextToken: vi.fn().mockReturnThis(),
	do: vi.fn()
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('fetch', fetchMock);
	vi.mocked(algodIndexer.searchForTransactions).mockReturnValue(
		query as unknown as ReturnType<typeof algodIndexer.searchForTransactions>
	);
	vi.mocked(getEnvoiNames).mockResolvedValue([
		{ address: 'wallet', name: 'wallet.voi', metadata: {}, cached: true }
	]);
});
afterEach(() => vi.unstubAllGlobals());

// Characterization of the moved branches. Every upstream is stubbed.
describe('fetchTokenTransfers', () => {
	const unavailable = "Couldn't load transfers right now. The history service isn't responding.";
	it.each([
		['native', 'fetch failed'],
		['native', `Unexpected token 'S', "Service Unavailable" is not valid JSON`],
		['vsa', 'fetch failed'],
		['vsa', `Unexpected token 'S', "Service Unavailable" is not valid JSON`]
	] as const)('wraps %s indexer rejection: %s', async (type, message) => {
		const original = new Error(message);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const onPagination = vi.fn();
		query.do.mockRejectedValueOnce(original);
		try {
			const failure = await fetchTokenTransfers({
				token: { ...token, type },
				walletId: 'wallet',
				onPagination
			}).catch((error: unknown) => error);
			expect(failure).toBeInstanceOf(TransfersUnavailableError);
			expect(failure).toMatchObject({ message: unavailable, cause: original });
			expect((failure as Error).message).not.toContain(message);
			expect(logged).toHaveBeenCalledWith(expect.any(String), original);
			expect(onPagination).toHaveBeenCalledOnce();
		} finally {
			logged.mockRestore();
		}
	});
	it.each(['rejected fetch', 'non-OK', 'non-JSON', 'mimir error'])(
		'wraps ARC-200 failure: %s',
		async (mode) => {
			const original = new Error('fetch failed');
			if (mode === 'rejected fetch') fetchMock.mockRejectedValueOnce(original);
			if (mode === 'non-OK') {
				fetchMock.mockResolvedValueOnce(Response.json({ data: [] }, { status: 503 }));
			}
			if (mode === 'non-JSON') {
				fetchMock.mockResolvedValueOnce(new Response('Service Unavailable'));
			}
			if (mode === 'mimir error') fetchMock.mockResolvedValueOnce(Response.json({ error: 'x' }));
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const onPagination = vi.fn();
			try {
				const failure = await fetchTokenTransfers({
					token: { ...token, type: 'arc200' },
					walletId: 'wallet',
					onPagination
				}).catch((error: unknown) => error);
				expect(failure).toBeInstanceOf(TransfersUnavailableError);
				expect(failure).toMatchObject({ message: unavailable, cause: expect.any(Error) });
				if (mode === 'rejected fetch') expect((failure as Error).cause).toBe(original);
				expect(logged).toHaveBeenCalledWith(expect.any(String), (failure as Error).cause);
				expect(onPagination).toHaveBeenCalledOnce();
			} finally {
				logged.mockRestore();
			}
		}
	);
	it.each(['rejection', 'missing transaction'])(
		'keeps all LP transfers and flags only the failed lookup: %s',
		async (mode) => {
			fetchMock.mockResolvedValueOnce(
				Response.json({
					data: ['first', 'failed', 'last'].map((transactionid) => ({
						...arcTransfer,
						transactionid
					}))
				})
			);
			vi.mocked(algodIndexer.lookupTransactionByID).mockImplementation(
				(id) =>
					({
						do: () => {
							if (id !== 'failed') return Promise.resolve({ transaction: {} });
							return mode === 'rejection'
								? Promise.reject(new Error('lookup failed'))
								: Promise.resolve({});
						}
					}) as ReturnType<typeof algodIndexer.lookupTransactionByID>
			);
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
				expect(result.transfers.map((transfer) => transfer.transactionid)).toEqual([
					'first',
					'failed',
					'last'
				]);
				expect(result.transfers[1]).toHaveProperty('lpLabelUnavailable', true);
				expect(result.transfers[0]).not.toHaveProperty('lpLabelUnavailable');
				expect(result.transfers[2]).not.toHaveProperty('lpLabelUnavailable');
				expect(logged).toHaveBeenCalledOnce();
			} finally {
				logged.mockRestore();
			}
		}
	);
	it('looks up four LP transactions at once and keeps the row order', async () => {
		const ids = Array.from({ length: 8 }, (_, i) => `tx${i}`);
		fetchMock.mockResolvedValueOnce(
			Response.json({ data: ids.map((transactionid) => ({ ...arcTransfer, transactionid })) })
		);
		const held: (() => void)[] = [];
		let active = 0;
		let most = 0;
		vi.mocked(algodIndexer.lookupTransactionByID).mockImplementation(
			() =>
				({
					do: () => {
						most = Math.max(most, ++active);
						return new Promise((resolve) => {
							held.push(() => {
								active--;
								resolve({ transaction: {} });
							});
						});
					}
				}) as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>
		);
		const pending = fetchTokenTransfers({ token: lp, walletId: 'wallet' });
		await vi.waitFor(() => expect(active).toBe(4));
		// Release the newest lookup first, so the lookups finish out of row order.
		for (let released = 0; released < ids.length; released++) {
			await vi.waitFor(() => expect(held).not.toHaveLength(0));
			held.pop()!();
		}
		const result = await pending;
		expect(most).toBe(4);
		expect(algodIndexer.lookupTransactionByID).toHaveBeenCalledTimes(8);
		expect(result.transfers.map((transfer) => transfer.transactionid)).toEqual(ids);
	});
	it('normalizes native payments, inner payments and standalone fees and enriches names', async () => {
		query.do.mockResolvedValue({
			transactions: [
				{
					...transaction,
					txType: 'pay',
					paymentTransaction: { receiver: 'other', amount: 200n },
					innerTxns: [
						{
							id: 'inner',
							sender: 'other',
							txType: 'pay',
							paymentTransaction: { receiver: 'wallet', amount: 50n }
						}
					]
				},
				{ ...transaction, id: 'app', txType: 'appl' }
			]
		});
		const result = await fetchTokenTransfers({
			token,
			walletId: 'wallet',
			nextToken: 'cursor',
			append: true,
			limit: 50
		});
		expect(query.nextToken).toHaveBeenCalledWith('cursor');
		expect(result.hasMore).toBe(false);
		// The native branch retains the previous token when it reaches the end.
		expect(result.nextToken).toBe('cursor');
		expect(result.transfers).toMatchObject([
			{ amount: '0.5', type: 'inner-payment', parentTxId: 'tx', to_name: 'wallet.voi' },
			{ amount: '2', type: 'payment', note: 'memo', from_name: 'wallet.voi' },
			{ amount: '0.01', type: 'fee', to_name: 'Fee Sink' }
		]);
	});
	it('counts only the wallet leg of a root native close-out to the wallet', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					sender: 'other',
					txType: 'pay',
					paymentTransaction: {
						receiver: 'other2',
						amount: 1_000_000n,
						closeRemainderTo: 'wallet',
						closeAmount: 3_000_000n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ from: 'other', to: 'wallet', amount: '3', type: 'payment', fee: 0 }
		]);
	});
	it('lists both outgoing native close-out legs, close leg first, with one payment fee', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					fee: 1000n,
					txType: 'pay',
					paymentTransaction: {
						receiver: 'other',
						amount: 1_000_000n,
						closeRemainderTo: 'other2',
						closeAmount: 4_000_000n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ from: 'wallet', to: 'other2', amount: '4', type: 'payment', fee: 0 },
			{ from: 'wallet', to: 'other', amount: '1', type: 'payment', fee: 1000 }
		]);
	});
	it('counts a zero-amount native close-out without a zero row and keeps its fee', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					fee: 1000n,
					txType: 'pay',
					paymentTransaction: {
						receiver: 'other',
						amount: 0n,
						closeRemainderTo: 'other',
						closeAmount: 5_000_000n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ from: 'wallet', to: 'other', amount: '5', type: 'payment', fee: 1000 }
		]);
	});
	it('falls back to the transaction closing amount for a native close-out', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					txType: 'pay',
					closingAmount: 2_000_000n,
					paymentTransaction: {
						receiver: 'other',
						amount: 0n,
						closeRemainderTo: 'other'
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([{ to: 'other', amount: '2', type: 'payment' }]);
	});
	it('counts an inner native close-out to the wallet with root metadata', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					sender: 'other',
					txType: 'appl',
					innerTxns: [
						{
							sender: 'other',
							txType: 'pay',
							fee: 1000n,
							note: new TextEncoder().encode('close memo'),
							paymentTransaction: {
								receiver: 'other2',
								amount: 0n,
								closeRemainderTo: 'wallet',
								closeAmount: 7_000_000n
							}
						}
					]
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{
				from: 'other',
				to: 'wallet',
				amount: '7',
				type: 'inner-payment',
				parentTxId: 'root',
				transactionid: '',
				round: 10,
				timestamp: 20,
				note: 'close memo',
				fee: 1000
			}
		]);
	});
	it('preserves the fee on an inner native payment sent by the wallet', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					sender: 'other',
					txType: 'appl',
					innerTxns: [
						{
							id: 'inner',
							sender: 'wallet',
							txType: 'pay',
							fee: 2000n,
							paymentTransaction: { receiver: 'other', amount: 1_000_000n }
						}
					]
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([{ type: 'inner-payment', from: 'wallet', fee: 2000 }]);
	});

	it.each(['appl', 'axfer'])(
		'includes only wallet-paid positive inner %s fees with root metadata',
		async (txType) => {
			query.do.mockResolvedValueOnce({
				transactions: [
					{
						...transaction,
						id: 'root',
						sender: 'other',
						txType: 'appl',
						innerTxns: [
							{
								id: 'charged',
								sender: 'wallet',
								txType,
								fee: 1000n,
								confirmedRound: 99n,
								roundTime: 99,
								note: new TextEncoder().encode('inner memo')
							},
							{ id: 'free', sender: 'wallet', txType, fee: 0n },
							{ id: 'other-paid', sender: 'other', txType, fee: 1000n }
						]
					}
				]
			});
			const result = await fetchTokenTransfers({
				token: { ...token, decimals: 6 },
				walletId: 'wallet'
			});
			expect(result.transfers).toHaveLength(1);
			expect(result.transfers[0]).toMatchObject({
				from: 'wallet',
				to: FEE_SINK_ADDRESS,
				amount: '0.001',
				type: 'fee',
				transactionid: 'charged',
				parentTxId: 'root',
				round: 10,
				timestamp: 20,
				note: 'inner memo'
			});
		}
	);

	it('orders native inner payments and fees newest first ahead of root rows', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					txType: 'appl',
					fee: 1000n,
					innerTxns: [
						{
							id: 'A',
							sender: 'other',
							txType: 'pay',
							paymentTransaction: { receiver: 'wallet', amount: 1_000_000n }
						},
						{ id: 'B', sender: 'wallet', txType: 'appl', fee: 1000n },
						{
							id: 'C',
							sender: 'other',
							txType: 'pay',
							paymentTransaction: { receiver: 'wallet', amount: 2_000_000n }
						}
					]
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ transactionid: 'C', type: 'inner-payment', amount: '2' },
			{ transactionid: 'B', type: 'fee', parentTxId: 'root', amount: '0.001' },
			{ transactionid: 'A', type: 'inner-payment', amount: '1' },
			{ transactionid: 'root', type: 'fee', amount: '0.001' }
		]);
	});
	it('lists native inner rows newest first before the root fee and older transactions', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					txType: 'appl',
					fee: 1000n,
					innerTxns: [
						{
							id: 'A',
							sender: 'other',
							txType: 'pay',
							paymentTransaction: { receiver: 'wallet', amount: 1_000_000n }
						},
						{
							id: 'B',
							sender: 'other',
							txType: 'pay',
							paymentTransaction: { receiver: 'wallet', amount: 2_000_000n }
						}
					]
				},
				{
					...transaction,
					id: 'older',
					confirmedRound: 9n,
					roundTime: 19,
					txType: 'pay',
					paymentTransaction: { receiver: 'other', amount: 3_000_000n }
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ transactionid: 'B', type: 'inner-payment', amount: '2' },
			{ transactionid: 'A', type: 'inner-payment', amount: '1' },
			{ transactionid: 'root', type: 'fee', amount: '0.001' },
			{ transactionid: 'older', type: 'payment', amount: '3' }
		]);
	});
	it('keeps a native close-out amount above 2^53 exact', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					txType: 'pay',
					paymentTransaction: {
						receiver: 'other',
						amount: 0n,
						closeRemainderTo: 'other',
						closeAmount: 9007199254740993n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, decimals: 6 },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([{ to: 'other', amount: '9007199254.740993' }]);
	});
	it('keeps amounts above 2^53 exact for native and asset transfers', async () => {
		// 2^53 + 1 is the first integer a JS number cannot hold; Number() would show ...992.
		const big = 9007199254740993n;
		query.do.mockResolvedValue({
			transactions: [
				{
					...transaction,
					txType: 'pay',
					paymentTransaction: { receiver: 'other', amount: big }
				}
			]
		});
		const native = await fetchTokenTransfers({ token, walletId: 'wallet' });
		expect(native.transfers[0].amount).toBe('90071992547409.93');
		query.do.mockResolvedValue({
			transactions: [
				{
					...transaction,
					txType: 'axfer',
					assetTransferTransaction: { receiver: 'other', amount: big }
				}
			]
		});
		const vsa = await fetchTokenTransfers({ token: { ...token, type: 'vsa' }, walletId: 'wallet' });
		expect(vsa.transfers[0].amount).toBe('90071992547409.93');
	});
	it.each([
		[0, 9007199254740993n, '9007199254740993'],
		[0, 200n, '200'],
		[6, 0n, '0'],
		[6, 5n, '0.000005'],
		[2, 100n, '1'],
		[2, 150n, '1.5']
	] as const)('scales %i decimals of %s base units to %s', async (decimals, amount, expected) => {
		query.do.mockResolvedValue({
			transactions: [
				{
					...transaction,
					txType: 'pay',
					paymentTransaction: { receiver: 'other', amount }
				}
			]
		});
		const result = await fetchTokenTransfers({ token: { ...token, decimals }, walletId: 'wallet' });
		expect(result.transfers[0].amount).toBe(expected);
	});
	it.each(['vsa', 'native'] as const)(
		'retains the original %s cursor when the page fails',
		async (type) => {
			const onPagination = vi.fn();
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			if (type === 'vsa') {
				query.do.mockResolvedValueOnce({
					nextToken: 'advanced',
					transactions: [{ ...transaction, txType: 'axfer' }]
				});
			} else {
				query.do
					.mockResolvedValueOnce({ nextToken: 'advanced', transactions: [] })
					.mockRejectedValueOnce(new Error('page two unavailable'));
			}
			try {
				await expect(
					fetchTokenTransfers({
						token: { ...token, type },
						walletId: 'wallet',
						append: true,
						nextToken: 'original',
						hasMore: false,
						onPagination
					})
				).rejects.toThrow(unavailable);
				expect(onPagination).toHaveBeenCalledExactlyOnceWith({
					nextToken: 'original',
					hasMore: false
				});
				if (type === 'native') {
					expect(query.do).toHaveBeenCalledTimes(2);
					expect(query.nextToken.mock.calls.slice(-2)).toEqual([['original'], ['advanced']]);
				}
			} finally {
				logged.mockRestore();
			}
		}
	);
	it('passes through VSA pagination and scales asset transfers', async () => {
		query.do.mockResolvedValue({
			nextToken: 'next',
			transactions: [
				{
					...transaction,
					txType: 'axfer',
					assetTransferTransaction: { receiver: 'other', amount: 300n }
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet',
			append: true,
			nextToken: 'cursor'
		});
		expect(query.assetID).toHaveBeenCalledWith(1);
		expect(query.nextToken).toHaveBeenCalledWith('cursor');
		expect(result).toMatchObject({
			nextToken: 'next',
			hasMore: true,
			transfers: [{ amount: '3', note: 'memo' }]
		});
	});
	it('uses ARC200 offset pagination and includes previous senders in name enrichment', async () => {
		fetchMock.mockResolvedValue(Response.json({ data: [arcTransfer] }));
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'arc200' },
			walletId: 'wallet',
			offset: 50,
			limit: 1,
			transfers: [{ ...arcTransfer, from: 'previous' }]
		});
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/mimir?action=get_arc200_transfers&p_contractid=1&p_user=wallet&p_limit=1&p_offset=50'
		);
		expect(result).toMatchObject({
			hasMore: true,
			transfers: [{ amount: '2', to_name: 'wallet.voi' }]
		});
		expect(getEnvoiNames).toHaveBeenCalledWith(['previous', 'other', 'wallet']);
	});
	it.each([
		['123456789012345678901', 6, '123456789012345.678901'],
		['9007199254740993', 0, '9007199254740993'],
		['1', 7, '0.0000001'],
		['200', 2, '2'],
		['0', 2, '0'],
		[200, 2, '2'],
		[123456789, 4, '12345.6789'],
		['1.5', 2, (Number('1.5') / Math.pow(10, 2)).toString()],
		[' 42 ', 1, '4.2'],
		['', 2, (Number('') / Math.pow(10, 2)).toString()],
		[null, 2, (Number(null) / Math.pow(10, 2)).toString()],
		[2 ** 60, 0, (2 ** 60).toString()],
		['200', 2.5, (Number('200') / Math.pow(10, 2.5)).toString()],
		['200', -1, (Number('200') / Math.pow(10, -1)).toString()]
	] as const)(
		'scales ARC200 amount %j at %i decimals to %s',
		async (amount, decimals, expected) => {
			fetchMock.mockResolvedValue(Response.json({ data: [{ ...arcTransfer, amount }] }));
			const result = await fetchTokenTransfers({
				token: { ...token, type: 'arc200', decimals },
				walletId: 'wallet'
			});
			expect(result.transfers[0].amount).toBe(expected);
		}
	);
	it('enriches an LP transfer from its Deposit log', async () => {
		fetchMock.mockResolvedValue(Response.json({ data: [arcTransfer] }));
		const deposit = Buffer.concat([
			Buffer.from('3d013e7d', 'hex'),
			ABIType.from('(address,(uint256,uint256),uint256,(uint256,uint256))').encode([
				'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
				[100n, 200n],
				5n,
				[1000n, 2000n]
			])
		]);
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({ transaction: { logs: [deposit] } })
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
		const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
		expect(result.transfers[0]).toMatchObject({
			isLpExchange: true,
			lpExchangeType: 'add',
			exchangedTokens: { tokenA: { amount: '1.00' }, tokenB: { amount: '2.00' } }
		});
	});

	it.each([
		['nomadexDeposit', 'add', '7000000.00', '88830.00'],
		['nomadexWithdraw', 'remove', '43113245.80', '284288.95']
	] as const)('labels %s with its decoded amounts', async (fixture, type, amountA, amountB) => {
		const transfer = type === 'add' ? arcTransfer : { ...arcTransfer, from: 'wallet', to: 'other' };
		fetchMock.mockResolvedValueOnce(Response.json({ data: [transfer] }));
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({
				transaction: { logs: dexLogs[fixture].map((log) => Buffer.from(log, 'base64')) }
			})
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
		const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
		expect(result.transfers[0]).toMatchObject({
			isLpExchange: true,
			lpExchangeType: type,
			exchangedTokens: { tokenA: { amount: amountA }, tokenB: { amount: amountB } }
		});
	});
	it.each([
		['nomadexSwap', 'incoming'],
		['nomadexSwap', 'outgoing'],
		['humbleSwap', 'incoming'],
		['humbleSwap', 'outgoing']
	] as const)('does not label %s with an %s LP transfer', async (fixture, direction) => {
		const transfer =
			direction === 'incoming' ? arcTransfer : { ...arcTransfer, from: 'wallet', to: 'other' };
		fetchMock.mockResolvedValueOnce(Response.json({ data: [transfer] }));
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({
				transaction: { logs: dexLogs[fixture].map((log) => Buffer.from(log, 'base64')) }
			})
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
		const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
		expect(result.transfers[0].isLpExchange).toBeUndefined();
		expect(result.transfers[0].lpExchangeType).toBeUndefined();
	});
	it('does not label a Transfer followed by a long ARC-4 return', async () => {
		const returned = Buffer.alloc(200, 1);
		Buffer.from('151f7c75', 'hex').copy(returned);
		fetchMock.mockResolvedValueOnce(Response.json({ data: [arcTransfer] }));
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({
				transaction: { logs: [Buffer.from(dexLogs.nomadexDeposit[0], 'base64'), returned] }
			})
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
		const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
		expect(result.transfers[0].isLpExchange).toBeUndefined();
		expect(result.transfers[0].lpExchangeType).toBeUndefined();
	});
	it.each(['native', 'arc200', 'vsa'] as const)(
		'returns an empty %s page without appending or name lookup and preserves branch pagination',
		async (type) => {
			query.do.mockResolvedValue({
				transactions: [],
				nextToken: type === 'native' ? undefined : 'next'
			});
			fetchMock.mockResolvedValue(Response.json({ data: [] }));
			const previous = [{ ...arcTransfer }];
			const result = await fetchTokenTransfers({
				token: { ...token, type },
				walletId: 'wallet',
				append: true,
				transfers: previous
			});
			expect(result.transfers).toEqual([]);
			expect(previous).toEqual([arcTransfer]);
			expect(result.hasMore).toBe(type === 'vsa');
			expect(result.nextToken).toBe(type === 'vsa' ? 'next' : undefined);
			expect(getEnvoiNames).not.toHaveBeenCalled();
		}
	);
	it('preserves the fifth native cursor when five pages yield no wallet transfers', async () => {
		for (let page = 1; page <= 5; page++) {
			query.do.mockResolvedValueOnce({
				nextToken: `cursor-${page}`,
				transactions: [
					{
						...transaction,
						sender: 'other',
						txType: 'pay',
						paymentTransaction: { receiver: 'another', amount: 200n }
					}
				]
			});
		}
		const result = await fetchTokenTransfers({ token, walletId: 'wallet' });
		expect(result).toEqual({ transfers: [], hasMore: true, nextToken: 'cursor-5' });
		expect(query.do).toHaveBeenCalledTimes(5);
		expect(getEnvoiNames).not.toHaveBeenCalled();
	});
	it('includes nested native inner payments with root metadata', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					sender: 'other',
					txType: 'appl',
					innerTxns: [
						{
							txType: 'appl',
							innerTxns: [
								{
									txType: 'pay',
									sender: 'other',
									note: new TextEncoder().encode('inner memo'),
									paymentTransaction: { receiver: 'wallet', amount: 125n }
								}
							]
						}
					]
				}
			]
		});
		const result = await fetchTokenTransfers({ token, walletId: 'wallet' });
		expect(result.transfers).toHaveLength(1);
		expect(result.transfers[0]).toMatchObject({
			from: 'other',
			to: 'wallet',
			amount: '1.25',
			type: 'inner-payment',
			parentTxId: 'root',
			transactionid: '',
			round: 10,
			timestamp: 20,
			note: 'inner memo',
			fee: 0
		});
	});
	it('counts a root VSA close-out from the wallet without a zero amount row', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					txType: 'axfer',
					assetTransferTransaction: {
						assetId: 1n,
						receiver: 'creator',
						amount: 0n,
						closeTo: 'creator',
						closeAmount: 400n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{
				from: 'wallet',
				to: 'creator',
				amount: '4',
				transactionid: 'tx',
				round: 10,
				timestamp: 20,
				note: 'memo'
			}
		]);
		expect(result.transfers[0]).not.toHaveProperty('type');
	});
	it('counts only the wallet leg of a root VSA close-out to the wallet', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					sender: 'other',
					txType: 'axfer',
					assetTransferTransaction: {
						assetId: 1n,
						receiver: 'another',
						amount: 100n,
						closeTo: 'wallet',
						closeAmount: 250n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([{ from: 'other', to: 'wallet', amount: '2.5' }]);
	});
	it('attributes a root VSA clawback to the wallet holder', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					sender: 'clawback',
					txType: 'axfer',
					assetTransferTransaction: {
						assetId: 1n,
						receiver: 'other',
						amount: 300n,
						sender: 'wallet'
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([{ from: 'wallet', to: 'other', amount: '3' }]);
	});
	it('uses the transaction sender for a root VSA transfer with a zero-address sender', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					txType: 'axfer',
					assetTransferTransaction: {
						assetId: 1n,
						receiver: 'other',
						amount: 300n,
						sender: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ'
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([{ from: 'wallet', to: 'other', amount: '3' }]);
	});
	it('counts an inner VSA close-out to the wallet with root metadata', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					txType: 'appl',
					innerTxns: [
						{
							id: 'close',
							sender: 'other',
							txType: 'axfer',
							note: new TextEncoder().encode('close memo'),
							assetTransferTransaction: {
								assetId: 1n,
								receiver: 'another',
								amount: 100n,
								closeTo: 'wallet',
								closeAmount: 250n
							}
						}
					]
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{
				from: 'other',
				to: 'wallet',
				amount: '2.5',
				type: 'inner-payment',
				parentTxId: 'root',
				transactionid: 'close',
				round: 10,
				timestamp: 20,
				note: 'close memo'
			}
		]);
	});
	it('lists inner VSA rows newest first while preserving root transaction order', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					id: 'root',
					txType: 'appl',
					innerTxns: [
						{
							id: 'incoming',
							sender: 'other',
							txType: 'axfer',
							assetTransferTransaction: { assetId: 1n, receiver: 'wallet', amount: 125n }
						},
						{
							id: 'outgoing',
							sender: 'wallet',
							txType: 'axfer',
							assetTransferTransaction: { assetId: 1n, receiver: 'other', amount: 250n }
						}
					]
				},
				{
					...transaction,
					id: 'older',
					confirmedRound: 9n,
					roundTime: 19,
					sender: 'other',
					txType: 'axfer',
					assetTransferTransaction: { assetId: 1n, receiver: 'wallet', amount: 300n }
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ transactionid: 'outgoing', from: 'wallet', to: 'other', amount: '2.5' },
			{ transactionid: 'incoming', from: 'other', to: 'wallet', amount: '1.25' },
			{ transactionid: 'older', from: 'other', to: 'wallet', amount: '3' }
		]);
	});
	it('lists the VSA close leg before the amount leg of the same transaction', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					sender: 'clawback',
					txType: 'axfer',
					assetTransferTransaction: {
						assetId: 1n,
						sender: 'other',
						receiver: 'wallet',
						amount: 100n,
						closeTo: 'wallet',
						closeAmount: 50n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toMatchObject([
			{ from: 'other', to: 'wallet', amount: '0.5', transactionid: 'tx' },
			{ from: 'other', to: 'wallet', amount: '1', transactionid: 'tx' }
		]);
	});
	it('lists both outgoing legs of a full VSA close-out by the wallet, close leg first', async () => {
		query.do.mockResolvedValueOnce({
			transactions: [
				{
					...transaction,
					sender: 'wallet',
					txType: 'axfer',
					assetTransferTransaction: {
						assetId: 1n,
						receiver: 'other',
						amount: 100n,
						closeTo: 'creator',
						closeAmount: 50n
					}
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toHaveLength(2);
		expect(result.transfers).toMatchObject([
			{ from: 'wallet', to: 'creator', amount: '0.5', transactionid: 'tx' },
			{ from: 'wallet', to: 'other', amount: '1', transactionid: 'tx' }
		]);
	});
	it('filters VSA rows to the wallet and matching inner asset recursively, newest inner first', async () => {
		const inner = {
			id: 'incoming',
			txType: 'axfer',
			sender: 'other',
			note: new TextEncoder().encode('asset memo'),
			assetTransferTransaction: { assetId: 1n, receiver: 'wallet', amount: 125n }
		};
		query.do.mockResolvedValueOnce({
			nextToken: 'next',
			transactions: [
				{
					...transaction,
					id: 'root',
					txType: 'appl',
					innerTxns: [
						inner,
						{
							...inner,
							assetTransferTransaction: { ...inner.assetTransferTransaction, assetId: 2n }
						},
						{
							...inner,
							assetTransferTransaction: { ...inner.assetTransferTransaction, receiver: 'another' }
						},
						{
							txType: 'appl',
							innerTxns: [
								{
									...inner,
									id: undefined,
									sender: 'wallet',
									assetTransferTransaction: { assetId: 1n, receiver: 'other', amount: 250n }
								}
							]
						}
					]
				},
				{
					...transaction,
					id: 'plain',
					sender: 'other',
					txType: 'axfer',
					assetTransferTransaction: { assetId: 1n, receiver: 'another', amount: 300n }
				}
			]
		});
		const result = await fetchTokenTransfers({
			token: { ...token, type: 'vsa' },
			walletId: 'wallet'
		});
		expect(result.transfers).toHaveLength(2);
		expect(result.transfers).toMatchObject([
			{
				from: 'wallet',
				to: 'other',
				amount: '2.5',
				transactionid: '',
				type: 'inner-payment',
				parentTxId: 'root',
				round: 10,
				timestamp: 20,
				note: 'asset memo'
			},
			{
				from: 'other',
				to: 'wallet',
				amount: '1.25',
				transactionid: 'incoming',
				type: 'inner-payment',
				parentTxId: 'root',
				round: 10,
				timestamp: 20,
				note: 'asset memo'
			}
		]);
		expect(result).toMatchObject({ nextToken: 'next', hasMore: true });
	});
	it.each(['incoming', 'outgoing'] as const)(
		'does not label a plain %s LP transfer as liquidity',
		async (direction) => {
			const transfer =
				direction === 'incoming' ? arcTransfer : { ...arcTransfer, from: 'wallet', to: 'other' };
			fetchMock.mockResolvedValueOnce(Response.json({ data: [transfer] }));
			const address = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
			const log = Buffer.concat([
				Buffer.from('7983c35c', 'hex'),
				ABIType.from('(address,address,uint256)').encode([address, address, 200n])
			]);
			// arc200_transfer(address,uint256)bool also logs its ARC-4 return value: prefix 151f7c75, then true.
			const returned = Buffer.from('151f7c7580', 'hex');
			vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
				do: vi.fn().mockResolvedValue({ transaction: { logs: [log, returned] } })
			} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
			const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
			expect(result.transfers).toHaveLength(1);
			expect(result.transfers[0].isLpExchange).toBeUndefined();
			expect(result.transfers[0].lpExchangeType).toBeUndefined();
		}
	);
	it('keeps the liquidity label for a compact Deposit event whose amounts do not decode', async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ data: [arcTransfer] }));
		const compactDeposit = Buffer.concat([Buffer.from('3d013e7d', 'hex'), Buffer.alloc(40)]);
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({ transaction: { logs: [compactDeposit] } })
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
		const result = await fetchTokenTransfers({ token: lp, walletId: 'wallet' });
		expect(result.transfers[0]).toMatchObject({
			isLpExchange: true,
			lpExchangeType: 'add',
			exchangedTokens: { tokenA: { amount: 'Unknown' }, tokenB: { amount: 'Unknown' } }
		});
	});
});

describe('fetchCurrentPoolBalance', () => {
	it('returns the existing synchronous pool fallback in decimal form', () => {
		expect(fetchCurrentPoolBalance(lp, null)).toEqual({ tokenA: 10, tokenB: 20 });
		expect(fetchMock).not.toHaveBeenCalled();
	});
	it('returns Humble balances from base-unit reserves, like Nomadex (TASK-97)', () => {
		expect(
			fetchCurrentPoolBalance({ ...lp, poolInfo: { ...lp.poolInfo, provider: 'humble' } }, null)
		).toEqual({ tokenA: 10, tokenB: 20 });
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('Humble LP transfers (TASK-97)', () => {
	// The Deposit event lists amounts in the contract's token order. Mimir's order is
	// arbitrary per pool: live 2026-10-30, 24 of 30 Humble pools were reversed.
	const deposit = Buffer.concat([
		Buffer.from('192a776c', 'hex'),
		ABIType.from('(address,(uint256,uint256),uint256,(uint256,uint256))').encode([
			'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
			[1875n, 8888626604n],
			5n,
			[1000n, 2000n]
		])
	]);
	const humble: LPToken = {
		...lp,
		poolInfo: {
			...lp.poolInfo,
			provider: 'humble',
			poolId: '40180060',
			tokAId: '0',
			tokBId: '40153368',
			tokASymbol: 'VOI',
			tokBSymbol: 'aBTC',
			tokADecimals: 6,
			tokBDecimals: 8
		}
	};
	function contractOrder(tokA: number, tokB: number) {
		const state = Buffer.alloc(16);
		state.writeBigUInt64BE(BigInt(tokA), 0);
		state.writeBigUInt64BE(BigInt(tokB), 8);
		vi.mocked(algodClient.getApplicationByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({
				params: {
					globalState: [{ key: Uint8Array.of(0), value: { type: 1n, bytes: state, uint: 0n } }]
				}
			})
		} as unknown as ReturnType<typeof algodClient.getApplicationByID>);
	}
	beforeEach(() => {
		fetchMock.mockResolvedValue(Response.json({ data: [arcTransfer] }));
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({ transaction: { logs: [deposit] } })
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
	});

	it('labels the amounts by the contract order when it is the reverse of the pool info', async () => {
		contractOrder(40153368, 390001);
		const result = await fetchTokenTransfers({ token: humble, walletId: 'wallet' });
		expect(result.transfers[0].exchangedTokens).toMatchObject({
			tokenA: { symbol: 'VOI', amount: '8888.626604' },
			tokenB: { symbol: 'aBTC', amount: '0.00001875' }
		});
		expect(algodClient.getApplicationByID).toHaveBeenCalledWith(40180060);
	});
	it('keeps the order when the contract order matches', async () => {
		contractOrder(390001, 40153368);
		const result = await fetchTokenTransfers({
			token: {
				...humble,
				poolInfo: {
					...humble.poolInfo,
					tokADecimals: 8,
					tokBDecimals: 6,
					tokASymbol: 'X',
					tokBSymbol: 'Y'
				}
			},
			walletId: 'wallet'
		});
		expect(result.transfers[0].exchangedTokens).toMatchObject({
			tokenA: { amount: '0.00001875' },
			tokenB: { amount: '8888.626604' }
		});
	});

	it('labels the Humble Withdraw fixture with amounts in matching contract order', async () => {
		contractOrder(390001, 40153368);
		fetchMock.mockResolvedValueOnce(
			Response.json({ data: [{ ...arcTransfer, from: 'wallet', to: 'other' }] })
		);
		vi.mocked(algodIndexer.lookupTransactionByID).mockReturnValue({
			do: vi.fn().mockResolvedValue({
				transaction: { logs: dexLogs.humbleWithdraw.map((log) => Buffer.from(log, 'base64')) }
			})
		} as unknown as ReturnType<typeof algodIndexer.lookupTransactionByID>);
		const result = await fetchTokenTransfers({ token: humble, walletId: 'wallet' });
		expect(result.transfers[0]).toMatchObject({
			isLpExchange: true,
			lpExchangeType: 'remove',
			exchangedTokens: { tokenA: { amount: '0.032869' }, tokenB: { amount: '0.01682536' } }
		});
	});
	it('shows Unknown amounts when the contract order cannot be read', async () => {
		vi.mocked(algodClient.getApplicationByID).mockReturnValue({
			do: vi.fn().mockRejectedValue(new Error('algod down'))
		} as unknown as ReturnType<typeof algodClient.getApplicationByID>);
		const result = await fetchTokenTransfers({ token: humble, walletId: 'wallet' });
		expect(result.transfers[0]).toMatchObject({
			isLpExchange: true,
			lpExchangeType: 'add',
			exchangedTokens: { tokenA: { amount: 'Unknown' }, tokenB: { amount: 'Unknown' } }
		});
	});
});
