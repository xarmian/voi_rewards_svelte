import { runInContext, type Context } from 'node:vm';
import { readable } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import { repeatsTransaction } from '$lib/chain/groupSend';
import { roundDownIfCut, senderCost, spendableNative } from '$lib/chain/sendAmounts';
import { renderWithState, signingHarness } from './pageSigningHarness';
// Loaded here, outside the time limit of the tests that render them.
import './ClaimableTokenCard.svelte';
import './FungibleToken.svelte';

vi.mock('$lib/chain/wallet.svelte', () => ({
	connectedWallets: readable([{ address: 'Y', app: 'pera', walletId: 'pera' }]),
	signTransactions: vi.fn(),
	capturePageSigner: vi.fn()
}));
vi.mock('$lib/utils/algod', () => ({ algodClient: {}, algodIndexer: {} }));

const refusal = "This page's account isn't connected in a signing wallet. Nothing was signed.";
const paths = [
	['SendTokenModal', 'handleSend', 'error'],
	['BridgeModal', 'handleSubmit', 'bridgeError'],
	['WithdrawModal', 'handleWithdraw', 'error'],
	['OptOutModal', 'handleOptOut', 'optOutError'],
	['ManageApprovalsModal', 'handleCreateApproval', 'approvalError'],
	['ManageApprovalsModal', 'handleRevokeApproval', 'approvalError'],
	['RegisterVoteKey', 'registerStakingContractVoteKey', 'error'],
	['RegisterVoteKey', 'registerWalletVoteKey', 'error'],
	['RegisterVoteKey', 'goOfflineWalletVoteKey', 'error'],
	['RegisterVoteKey', 'goOfflineStakingContractVoteKey', 'error'],
	['PortfolioComponent', 'bulkClaimAllTokens', 'bulkClaimError'],
	['FungibleToken', 'claimTokens', 'claimingError'],
	['ClaimableTokenCard', 'handleClaim', 'claimError']
] as const;

test.each(paths)(
	'%s %s refuses a captured account different from its own page before construction',
	async (component, name, errorKey) => {
		const h = signingHarness(component, name);
		await h.run().catch((error: unknown) => {
			if (!h.io.mock.calls.length) throw error;
		});
		expect(h.io).not.toHaveBeenCalled();
		expect(h.context[errorKey]).toBe(refusal);
		expect(h.capturePageSigner).toHaveBeenCalledExactlyOnceWith('Y');
	}
);

test.each(paths)(
	'%s %s refuses when the page signer disappears after render',
	async (component, name, errorKey) => {
		const h = signingHarness(component, name, 'Y');
		h.capturePageSigner.mockImplementation(() => {
			throw new Error(refusal);
		});
		await h.run().catch((error: unknown) => {
			if (!h.io.mock.calls.length) throw error;
		});
		expect(h.io).not.toHaveBeenCalled();
		expect(h.context[errorKey]).toBe(refusal);
		expect(h.capturePageSigner).toHaveBeenCalledExactlyOnceWith('Y');
	}
);

test.each(paths)(
	'%s %s compares capture with the page at the start of the attempt',
	async (component, name, errorKey) => {
		const h = signingHarness(component, name);
		h.capturePageSigner.mockImplementation(() => {
			for (const prop of ['accountAddress', 'pageAddress', 'walletAddress', 'walletId'])
				h.context[prop] = 'X';
			if (h.context.parentWalletAddress) h.context.parentWalletAddress = 'X';
			h.context.contract.owner = 'X';
			return Object.freeze({ address: 'X', walletId: 'pera' });
		});
		await h.run().catch((error: unknown) => {
			if (!h.io.mock.calls.length) throw error;
		});
		expect(h.io).not.toHaveBeenCalled();
		expect(h.context[errorKey]).toBe(refusal);
		expect(h.capturePageSigner).toHaveBeenCalledExactlyOnceWith('Y');
	}
);

test.each(['registerStakingContractVoteKey', 'goOfflineStakingContractVoteKey'])(
	'%s refuses a row whose owner is not the page',
	async (name) => {
		const h = signingHarness('RegisterVoteKey', name, 'Y');
		h.context.parentWalletAddress = 'OWNER';
		await h.run();
		expect(h.context.error).toBe(refusal);
		expect(h.io).not.toHaveBeenCalled();
	}
);

test('withdraw refuses a row whose owner is not the page', async () => {
	const h = signingHarness('WithdrawModal', 'handleWithdraw', 'Y');
	h.context.contract.owner = 'OWNER';
	await h.run();
	expect(h.context.error).toBe(refusal);
	expect(h.io).not.toHaveBeenCalled();
});

test.each(paths)(
	'%s %s signs with the page pair while another account was last used',
	async (component, name) => {
		const h = signingHarness(component, name, 'Y');
		const c = h.context;
		c.$selectedWallet = { address: 'X', app: 'defly' };
		const txn = { sender: 'Y', fee: 1000n, txID: () => 'tx' };
		const sign = vi.fn(async () => {
			throw new Error('Mock signing complete');
		});
		c.signTransactions = sign;
		c.algodClient = { getTransactionParams: () => ({ do: async () => ({}) }) };
		c.signerFundsError = async () => null;
		c.algosdk = {
			...c.algosdk,
			decodeUnsignedTransaction: () => txn,
			assignGroupID: (txns: unknown) => txns
		};
		c.BRIDGE_ADDRESS = 'BRIDGE';
		c.TextEncoder = TextEncoder;
		c.buildPayment = vi.fn((args: { from: string }) => {
			expect(args.from).toBe('Y');
			return txn;
		});
		c.buildAssetTransfer = vi.fn((args: { from: string }) => {
			expect(args.from).toBe('Y');
			return txn;
		});
		c.buildWalletKeyregTxn = vi.fn((args: { sender: string }) => {
			expect(args.sender).toBe('Y');
			return txn;
		});
		c.recipients = [{ address: 'DEST', amount: '1' }];
		c.decimalToBaseUnits = () => 1n;
		c.withinBalance = () => true;
		c.MIN_TXN_FEE = 1000n;
		c.sumBaseUnits = () => 1n;
		c.getSpendableBalance = () => 1n;
		c.spendableNative = spendableNative;
		c.senderCost = senderCost;
		c.roundDownIfCut = roundDownIfCut;
		c.repeatsTransaction = repeatsTransaction;
		c.requireAccountInfo = vi.fn().mockResolvedValue({ amount: 5000000n, minBalance: 100000n });
		c.isARC200Token = () => false;
		c.isNativeToken = () => true;
		c.MAX_TXN_PER_GROUP = 16;
		c.MAX_GROUPS_PER_SIGNING = 16;
		c.buildVOITransaction = vi.fn((_token: unknown, sender: string) => {
			expect(sender).toBe('Y');
			return txn;
		});
		c.canOfferWithdraw = () => true;
		c.VOIToMicroVOI = () => 1000000;
		c.sendDeps = {};
		c.sendWithdrawal = async (
			_args: unknown,
			deps: { sign: (groups: unknown) => Promise<unknown> }
		) => deps.sign([[txn]]);
		c.votingKey = c.selectionKey = c.stateProofKey = '';
		c.firstRound = 1;
		c.lastRound = 2;
		c.keyDilution = 1;
		c.payIncentiveFee = false;
		c.incentiveKeyregFee = () => 1000n;
		c.abi = { custom: {} };
		c.CONTRACT = vi.fn(function (...args: unknown[]) {
			expect(args[4]).toEqual(expect.objectContaining({ addr: 'Y' }));
			return {
				participate: async () => ({ obj: {} }),
				withdraw: async () => ({ obj: {} }),
				custom: async () => ({ txns: ['one', 'two'] }),
				setFee: vi.fn(),
				setEnableGroupResourceSharing: vi.fn(),
				setExtraTxns: vi.fn()
			};
		});
		c.arc200Approve = async (
			_id: unknown,
			_spender: unknown,
			_amount: unknown,
			sender: string,
			callback: (txns: unknown[]) => Promise<unknown>
		) => {
			expect(sender).toBe('Y');
			return callback([txn]);
		};
		c.arc200RevokeApproval = async (
			_id: unknown,
			_spender: unknown,
			sender: string,
			callback: (txns: unknown[]) => Promise<unknown>
		) => {
			expect(sender).toBe('Y');
			return callback([txn]);
		};
		c.arc200TransferFrom = async (
			_id: unknown,
			_from: unknown,
			to: string,
			_amount: unknown,
			sender: string,
			callback: (txns: unknown[]) => Promise<unknown>
		) => {
			expect(to).toBe('Y');
			expect(sender).toBe('Y');
			return callback([txn]);
		};
		c.claimableTokensSummary = [{ token: c.token, approvals: c.approvals }];
		c.algodIndexer = {};
		c.loadClaimBuilder = async () => ({
			arc200: class {
				constructor(
					_id: unknown,
					_algod: unknown,
					_indexer: unknown,
					opts: { acc: { addr: string } }
				) {
					expect(opts.acc.addr).toBe('Y');
				}
				async arc200_transferFrom(_from: unknown, to: string) {
					expect(to).toBe('Y');
					return { success: true, txns: ['one'] };
				}
			}
		});
		await h.run();
		expect(h.capturePageSigner).toHaveBeenCalledExactlyOnceWith('Y');
		expect(sign).toHaveBeenCalledOnce();
		const [groups, signer] = sign.mock.calls[0] as unknown as [unknown, unknown];
		expect(Array.isArray(groups)).toBe(true);
		expect(signer).toEqual({ address: 'Y', walletId: 'pera' });
	}
);

const claimToken = {
	id: '1',
	name: 'Token',
	symbol: 'TOK',
	balance: 5,
	decimals: 0,
	verified: false,
	imageUrl: '',
	value: 0,
	type: 'arc200' as const
};
const approvals = ['A', 'B'].map((id) => ({
	contractId: 1,
	owner: `OWNER-${id}`,
	spender: 'Y',
	amount: '1',
	timestamp: 1,
	round: 1,
	transactionId: `APPROVAL-${id}`
}));
const unconfirmed =
	'Your claim was sent but is not confirmed yet. Check the transaction before you claim again.';
const pendingLink = 'href="https://voiager.xyz/transaction/PENDING"';

const renderCard = ({ claimError, claimSuccess, isClaiming, pendingClaims }: Context) =>
	renderWithState(
		'ClaimableTokenCard',
		{ claimError, claimSuccess, isClaiming, pendingClaims },
		{ token: claimToken, approvals, totalAmount: 2, totalValue: 0, walletId: 'Y' }
	);

test('a card goes on to its second approval when the first claim is pending', async () => {
	const h = signingHarness('ClaimableTokenCard', 'handleClaim', 'Y');
	const transfer = vi
		.fn()
		.mockResolvedValueOnce({ status: 'pending', txId: 'PENDING', lastValid: 95 })
		.mockResolvedValueOnce({ status: 'confirmed', txId: 'CONFIRMED' });
	Object.assign(h.context, { approvals, arc200TransferFrom: transfer });
	await h.run();
	expect(transfer.mock.calls.map((args) => args[1])).toEqual(['OWNER-A', 'OWNER-B']);
	expect(h.context.claimError).toBeNull();
	expect(h.context.dispatch).toHaveBeenCalledExactlyOnceWith('tokenClaimed', {
		tokenId: '1',
		success: false,
		pending: true
	});

	const body = await renderCard(h.context);
	expect(body).toContain(unconfirmed);
	expect(body.match(/voiager\.xyz\/transaction\/\w+/g)).toEqual([
		'voiager.xyz/transaction/PENDING'
	]);
	expect(body).not.toContain('Claimed');
});

test('a card keeps the notice of a pending claim when the signature of a retry is refused', async () => {
	const h = signingHarness('ClaimableTokenCard', 'handleClaim', 'Y');
	const transfer = vi
		.fn()
		.mockResolvedValueOnce({ status: 'pending', txId: 'PENDING', lastValid: 95 })
		.mockResolvedValueOnce({ status: 'not-sent', error: 'Signature refused' });
	Object.assign(h.context, { approvals: approvals.slice(0, 1), arc200TransferFrom: transfer });
	await h.run();
	await h.run();
	expect(transfer).toHaveBeenCalledTimes(2);
	expect(h.context.pendingClaims).toEqual([
		{ approvalIds: ['APPROVAL-A'], txId: 'PENDING', lastValid: 95 }
	]);
	const body = await renderCard(h.context);
	expect(body).toContain(unconfirmed);
	expect(body).toContain(pendingLink);
	expect(body).toContain('Signature refused');
});

const renderRow = (context: Context, props = {}, token = {}) => {
	const { claimingApproval, claimingError, claimSuccess, claimTxId, isExpanded, pendingClaims } =
		context;
	return renderWithState(
		'FungibleToken',
		{ claimingApproval, claimingError, claimSuccess, claimTxId, isExpanded, pendingClaims },
		{ token: { ...claimToken, approvals, ...token }, walletId: 'Y', fungibleTokens: [], ...props }
	);
};

test('a pending claim keeps its notice after 3 seconds, for its own wallet and token only', async () => {
	const h = signingHarness('FungibleToken', 'claimTokens', 'Y');
	const timers: (() => void)[] = [];
	Object.assign(h.context, {
		setTimeout: (callback: () => void) => timers.push(callback),
		isExpanded: true,
		approval: approvals[0],
		arc200TransferFrom: async () => ({ status: 'pending', txId: 'PENDING', lastValid: 95 })
	});
	await runInContext('claimTokens(approval)', h.context);
	expect(h.context.dispatch).toHaveBeenCalledExactlyOnceWith('tokenSent');

	const shown = (props = {}, token = {}) => renderRow(h.context, props, token);
	const poolInfo = { tokAId: '1', tokBId: '2', tokASymbol: 'A', tokBSymbol: 'B' };
	const check = async () => {
		for (const token of [{}, { poolInfo }]) {
			const body = await shown({}, token);
			expect(body.split(unconfirmed)).toHaveLength(2);
			expect(body).toContain(pendingLink);
			expect(body).not.toMatch(/Claiming\.\.\.|Claimed|Transaction successful/);
		}
	};
	await check();
	for (const timer of timers) timer();
	await check();
	expect(await shown({ walletId: 'Z' })).not.toContain(unconfirmed);
	expect(await shown({}, { id: '2' })).not.toContain(unconfirmed);
});

test('claiming another approval of a token keeps the notice of the pending one', async () => {
	const h = signingHarness('FungibleToken', 'claimTokens', 'Y');
	Object.assign(h.context, {
		isExpanded: true,
		approvals,
		arc200TransferFrom: async (_id: unknown, from: string) =>
			from === 'OWNER-A'
				? { status: 'pending', txId: 'PENDING', lastValid: 95 }
				: { status: 'confirmed', txId: 'CONFIRMED' }
	});
	await runInContext('claimTokens(approvals[0])', h.context);
	await runInContext('claimTokens(approvals[1])', h.context);
	expect(h.context.claimTxId).toBe('CONFIRMED');
	h.context.isExpanded = true;
	const body = await renderRow(h.context);
	expect(body.split(unconfirmed)).toHaveLength(2);
	expect(body).toContain(pendingLink);
});
