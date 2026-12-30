import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import * as algosdk from 'algosdk';
import { render } from 'svelte/server';
import {
	buildWalletKeyregTxn,
	contractKeyregCost,
	INCENTIVE_KEYREG_FEE,
	incentiveKeyregFee,
	keyregSubmitError,
	MIN_KEYREG_FEE,
	onChainKeyregOffer,
	participateGroupTxns,
	participatePayment,
	sendKeyreg
} from '$lib/chain/keyreg';
import { signerMatchesAccount, wrongSignerMessage } from '$lib/chain/signerGate';
import { FALLBACK_BLOCK_TIME } from '$lib/chain/blockTime';
import {
	dropKeyregLock,
	KEYREG_LOCKED_MESSAGE,
	loadKeyregLocks,
	lockKeyreg,
	resetKeyregLocks
} from '$lib/chain/keyregLock';
import { trackPending, type TrackingDependencies } from '$lib/chain/sendAndConfirm';
import {
	BLOCK_REWARD_MAX_MICROVOI,
	BLOCK_REWARD_MIN_MICROVOI
} from '$lib/rewards/blockRewardConstants';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import Panel from './OnChainEligibilityPanel.svelte';
import RegisterVoteKey from './RegisterVoteKey.svelte';

vi.mock('$lib/chain/wallet.svelte', async () => ({
	connectedWallets: (await import('svelte/store')).readable([]),
	signTransactions: vi.fn(),
	capturePageSigner: vi.fn()
}));
vi.mock('$lib/utils/algod', () => ({ algodClient: {}, algodIndexer: {} }));

// One click for an account that is online without the incentive fee: re-register the keys already
// on chain with the 2 VOI fee. There is no DOM runner (TASK-124), so the handlers run from the
// component source and the panel renders on the server.
const source = readFileSync(new URL('./RegisterVoteKey.svelte', import.meta.url), 'utf8');

const WALLET = algosdk.generateAccount().addr.toString();
const OWNER = algosdk.generateAccount().addr.toString();
const CONTRACT_ID = 4321;
const CONTRACT_ACCOUNT = algosdk.getApplicationAddress(CONTRACT_ID).toString();
const ROUND = 5_000_000;
const vote = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
const selection = Uint8Array.from({ length: 32 }, (_, i) => 160 + i);
const stateProof = Uint8Array.from({ length: 64 }, (_, i) => 192 + i);
const BALANCE_RANGE = { min: BLOCK_REWARD_MIN_MICROVOI, max: BLOCK_REWARD_MAX_MICROVOI };
// The last valid round of every transaction these tests build.
const LAST_VALID = 5_001_000;

// Locks are module state shared by every harness, as by every modal mount.
beforeEach(() => resetKeyregLocks());

// A definite refusal: the node names the transaction it looked up.
const REFUSAL = `TransactionPool.Remember: transaction ${'A'.repeat(52)}: overspend`;
const nodeRefusal = () => Object.assign(new Error(REFUSAL), { response: { status: 400 } });

function record(
	changes: Record<string, unknown> = {},
	participation: Record<string, unknown> = {}
) {
	return {
		status: 'Online',
		incentiveEligible: false,
		amount: 100_000_000_000n,
		round: BigInt(ROUND),
		participation: {
			voteParticipationKey: vote,
			selectionParticipationKey: selection,
			stateProofKey: stateProof,
			voteFirstValid: 4_000_000n,
			voteLastValid: 9_000_000n,
			voteKeyDilution: 2237n,
			...participation
		},
		...changes
	};
}

const params = {
	fee: 0n,
	minFee: 1000n,
	flatFee: false,
	firstValid: 5_000_000n,
	lastValid: BigInt(LAST_VALID),
	genesisID: 'voimain-v1.0',
	genesisHash: new Uint8Array(32).fill(1)
};

// The participate group as CONTRACT.custom returns it: the payment, then the app call. Any key signs.
const signingKey = algosdk.generateAccount();
const group = algosdk.assignGroupID([
	algosdk.makePaymentTxnWithSuggestedParamsFromObject({
		sender: OWNER,
		receiver: CONTRACT_ACCOUNT,
		amount: 1000,
		suggestedParams: params
	}),
	algosdk.makeApplicationNoOpTxnFromObject({
		sender: OWNER,
		appIndex: CONTRACT_ID,
		suggestedParams: params
	})
]);
const groupTxns = group.map((txn) =>
	Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64')
);
const APP_TXID = group[1].txID();

// What the network says about a transaction being tracked.
const never = () => new Promise<never>(() => {});
const unsettled: TrackingDependencies = {
	pendingInfo: never,
	algodRound: never,
	indexerHasBlock: never,
	indexerSearch: never
};
const landed: TrackingDependencies = {
	...unsettled,
	pendingInfo: async () => ({ 'confirmed-round': ROUND + 1 })
};
const neverLanded: TrackingDependencies = {
	pendingInfo: async () => ({}),
	algodRound: async () => LAST_VALID + 10,
	indexerHasBlock: async () => true,
	indexerSearch: async () => ({ 'current-round': LAST_VALID + 10, transactions: [] })
};

type Sign = (groups: algosdk.Transaction[][], signer: unknown) => Promise<Uint8Array[]>;

function harness(opts: {
	contract?: boolean;
	contractIncentive?: string;
	reads?: unknown[];
	recheck?: string;
	// What the signer funds check returns (its own algod read is tested in the send tests).
	fundsError?: string | null;
	tracking?: TrackingDependencies;
}) {
	const functions = [
		'signerOrError',
		'submitKeyreg',
		'handleSubmit',
		'registerWalletVoteKey',
		'registerStakingContractVoteKey',
		'registerOnChainKeys',
		'goOfflineWalletVoteKey',
		'goOfflineStakingContractVoteKey',
		'loadAccountRecord',
		'syncLocks',
		'refuseIfLocked',
		'trackLock',
		'settledText'
	]
		.map((fn) => {
			const body = source.match(new RegExp(`(?:async )?function ${fn}\\([^]*?\\n\\t\\}`))?.[0];
			if (!body) throw new Error(`Missing ${fn}`);
			return body;
		})
		.join('\n');
	// The offer the panel shows; extracted when present, so the send tests run without it.
	const displayed = source.match(/function displayedOffer\([^]*?\n\t\}/)?.[0] ?? '';
	const contract = opts.contract ?? false;
	const reads = [...(opts.reads ?? [record()])];
	const accountInformation = vi.fn(() => ({
		exclude: () => ({
			do: async () => {
				const next = reads.length > 1 ? reads.shift() : reads[0];
				if (next instanceof Error) throw next;
				return next;
			}
		})
	}));
	const getTransactionParams = vi.fn(() => ({ do: async () => params }));
	const signTransactions = vi.fn<Sign>(async (groups) =>
		groups.flat().map((txn) => txn.signTxn(signingKey.sk))
	);
	const sendDeps = {
		send: vi.fn().mockResolvedValue({}),
		waitForConfirmation: vi.fn().mockResolvedValue({ 'confirmed-round': ROUND + 1 })
	};
	const setExtraTxns = vi.fn();
	const participate = vi.fn().mockResolvedValue({ obj: {} });
	const custom = vi.fn().mockResolvedValue({ txns: groupTxns });
	const CONTRACT = vi.fn(function () {
		return {
			participate,
			custom,
			setFee: vi.fn(),
			setEnableGroupResourceSharing: vi.fn(),
			setExtraTxns
		};
	});
	const contractIncentiveOf = vi.fn().mockResolvedValue(opts.recheck ?? 'capable');
	const signerFundsError = vi.fn().mockResolvedValue(opts.fundsError ?? null);
	const contractIncentive = opts.contractIncentive ?? (contract ? 'capable' : 'checking');
	const signer = contract ? OWNER : WALLET;
	const context = createContext({
		console: { log: vi.fn(), error: vi.fn() },
		Error,
		Buffer,
		Number,
		String,
		AbortController,
		Uint8Array,
		canSignTransactions: true,
		capturePageSigner: () => ({ address: signer }),
		signerMatchesAccount,
		wrongSignerMessage,
		pageAddress: signer,
		walletAddress: contract ? CONTRACT_ACCOUNT : WALLET,
		parentWalletAddress: contract ? OWNER : null,
		contractId: contract ? CONTRACT_ID : null,
		currentAccount: contract ? CONTRACT_ACCOUNT : WALLET,
		isStakingContract: contract,
		contractIncentive,
		contractCanPay: contract && contractIncentive === 'capable',
		error: null,
		isLoading: false,
		transactionStatus: 'idle',
		transactionId: null,
		CONTRACT,
		abi: { custom: {} },
		algodClient: { accountInformation, getTransactionParams },
		algosdk: { decodeUnsignedTransaction: algosdk.decodeUnsignedTransaction },
		votingKey: '',
		selectionKey: '',
		stateProofKey: '',
		firstRound: '',
		lastRound: '',
		keyDilution: '',
		payIncentiveFee: false,
		keyregPasteAccount: 'SOMEONE',
		pastedUriFee: 1000,
		incentiveNotice: 'old notice',
		signTransactions,
		sendDeps,
		sendingTxid: null,
		onSuccess: vi.fn(),
		onChainKeyregOffer,
		buildWalletKeyregTxn,
		sendKeyreg,
		incentiveKeyregFee,
		keyregSubmitError,
		participatePayment,
		contractIncentiveOf,
		signerFundsError,
		contractKeyregCost,
		participateGroupTxns,
		MIN_KEYREG_FEE,
		NO_OFFER: { kind: 'none' },
		BALANCE_RANGE,
		loadKeyregLocks,
		dropKeyregLock,
		KEYREG_LOCKED_MESSAGE,
		trackPending,
		trackingDeps: opts.tracking ?? unsettled,
		trackers: new Map(),
		trackedAccount: null,
		lockAccount: contract ? CONTRACT_ACCOUNT : WALLET,
		destroyed: false,
		locks: [],
		settled: [],
		accountRecord: null
	});
	runInContext(
		ts.transpileModule(`${functions}\n${displayed}`, {
			compilerOptions: { target: ts.ScriptTarget.ES2022 }
		}).outputText,
		context
	);
	return {
		context,
		accountInformation,
		getTransactionParams,
		signTransactions,
		sendDeps,
		participate,
		setExtraTxns,
		contractIncentiveOf,
		signerFundsError,
		sends: [CONTRACT, participate, custom, setExtraTxns, signTransactions, sendDeps.send],
		run: () => runInContext('registerOnChainKeys()', context) as Promise<void>,
		call: (name: string) => runInContext(`${name}()`, context) as Promise<void>,
		// The mount read of the keyreg account's record.
		mount: () => runInContext('loadAccountRecord()', context) as Promise<void>,
		// The offer the panel shows from the record the component holds now.
		shown: () =>
			runInContext(
				'displayedOffer(accountRecord, currentAccount, isStakingContract, contractIncentive)',
				context
			),
		// A Register Key click, until its send (which handleSubmit doesn't wait for) has ended.
		submit: async () => {
			await runInContext('handleSubmit()', context);
			await vi.waitFor(() => expect(context.transactionStatus).toMatch(/^(idle|success)$/));
		},
		// The component's reactive statement: on open, an account change or a storage event.
		sync: () => runInContext('syncLocks(lockAccount)', context),
		// The pending changes the footer shows.
		shownLocks: () => context.locks,
		settledTexts: () => runInContext('settled.map((entry) => settledText(entry, locks))', context)
	};
}

const bytes = (key: Uint8Array | undefined) => Array.from(key ?? []);

// The dialog as it opens, rendered on the server over the locks held now.
const dialog = (contract = false) =>
	render(RegisterVoteKey, {
		props: {
			pageAddress: contract ? OWNER : WALLET,
			walletAddress: contract ? CONTRACT_ACCOUNT : WALLET,
			parentWalletAddress: contract ? OWNER : null,
			contractId: contract ? CONTRACT_ID : null,
			onSuccess: vi.fn()
		}
	}).body.replace(/\s+/g, ' ');

function sentWalletTxn(h: ReturnType<typeof harness>): algosdk.Transaction {
	expect(h.signTransactions).toHaveBeenCalledOnce();
	const [groups] = h.signTransactions.mock.calls[0];
	expect(groups).toHaveLength(1);
	expect(groups[0]).toHaveLength(1);
	return groups[0][0];
}

describe('re-registering the on-chain keys', () => {
	test('an account sends one keyreg with the on-chain keys and the flat 2 VOI fee', async () => {
		const h = harness({});
		await h.run();
		expect(h.context.error).toBeNull();
		const tx = sentWalletTxn(h);
		expect(tx.type).toBe('keyreg');
		expect(tx.sender.toString()).toBe(WALLET);
		expect(tx.fee).toBe(2_000_000n);
		expect(bytes(tx.keyreg?.voteKey)).toEqual(Array.from(vote));
		expect(bytes(tx.keyreg?.selectionKey)).toEqual(Array.from(selection));
		expect(bytes(tx.keyreg?.stateProofKey)).toEqual(Array.from(stateProof));
		expect(tx.keyreg?.voteFirst).toBe(4_000_000n);
		expect(tx.keyreg?.voteLast).toBe(9_000_000n);
		expect(tx.keyreg?.voteKeyDilution).toBe(2237n);
		expect(h.accountInformation).toHaveBeenCalledExactlyOnceWith(WALLET);
		expect(h.context.transactionStatus).toBe('success');
	});

	test('the click leaves the form, the fee option and the paste state untouched', async () => {
		const h = harness({});
		const before = {
			votingKey: 'FORM VOTE',
			selectionKey: 'FORM SELECTION',
			stateProofKey: 'FORM STATE PROOF',
			firstRound: '11',
			lastRound: '22',
			keyDilution: '33',
			payIncentiveFee: false,
			keyregPasteAccount: 'SOMEONE',
			pastedUriFee: 1000,
			incentiveNotice: 'old notice'
		};
		Object.assign(h.context, before);
		await h.run();
		expect(sentWalletTxn(h).fee).toBe(2_000_000n);
		expect(Object.fromEntries(Object.keys(before).map((key) => [key, h.context[key]]))).toEqual(
			before
		);
	});

	test('a failed one-click send leaves the form untouched', async () => {
		const h = harness({ contract: true });
		h.context.payIncentiveFee = true;
		h.context.votingKey = 'FORM VOTE';
		h.contractIncentiveOf.mockResolvedValueOnce('unverified');
		await h.run();
		expect(h.context.error).toMatch(/nothing was sent/);
		expect(h.context.payIncentiveFee).toBe(true);
		expect(h.context.votingKey).toBe('FORM VOTE');
	});

	test('a contract sends the 2 VOI payment even with the form fee option off', async () => {
		const h = harness({ contract: true });
		h.context.payIncentiveFee = false;
		await h.run();
		expect(h.contractIncentiveOf).toHaveBeenCalledOnce();
		expect(h.setExtraTxns.mock.calls[0][0][0].payment).toBe(2_000_000);
	});

	test('an edit to the form while the registration builds does not change what is sent', async () => {
		const h = harness({});
		h.getTransactionParams.mockImplementationOnce(() => ({
			do: async () => {
				Object.assign(h.context, {
					votingKey: Buffer.alloc(32, 9).toString('base64'),
					lastRound: '1',
					payIncentiveFee: false
				});
				return params;
			}
		}));
		await h.run();
		const tx = sentWalletTxn(h);
		expect(bytes(tx.keyreg?.voteKey)).toEqual(Array.from(vote));
		expect(tx.keyreg?.voteLast).toBe(9_000_000n);
		expect(tx.fee).toBe(2_000_000n);
	});

	test('a capable contract sends the participate group with the 2 VOI payment and on-chain keys', async () => {
		const h = harness({ contract: true });
		await h.run();
		expect(h.context.error).toBeNull();
		expect(h.accountInformation).toHaveBeenCalledExactlyOnceWith(CONTRACT_ACCOUNT);
		expect(h.contractIncentiveOf).toHaveBeenCalledOnce();
		const args = h.participate.mock.calls[0];
		expect(
			args.map((arg: unknown) => (typeof arg === 'number' ? arg : Array.from(arg as Uint8Array)))
		).toEqual([
			Array.from(vote),
			Array.from(selection),
			4_000_000,
			9_000_000,
			2237,
			Array.from(stateProof)
		]);
		expect(h.setExtraTxns.mock.calls[0][0][0].payment).toBe(2_000_000);
		expect(h.signTransactions).toHaveBeenCalledOnce();
		expect(h.signTransactions.mock.calls[0][1]).toEqual({ address: OWNER });
		expect(h.context.transactionStatus).toBe('success');
	});

	test('a contract whose fresh program check fails sends nothing and returns to idle', async () => {
		const h = harness({ contract: true, recheck: 'incapable' });
		await h.run();
		for (const call of h.sends) expect(call).not.toHaveBeenCalled();
		expect(h.context.error).toMatch(/nothing was sent/);
		// The one-click does not use the form's fee option, so its message does not point there.
		expect(h.context.error).not.toMatch(/fee option/);
		// An incapable contract loses the offer, so the message does not invite a retry.
		expect(h.context.error).toMatch(/can't pay the incentive fee/);
		expect(h.context.error).not.toMatch(/Try again/);
		expect(h.context.transactionStatus).toBe('idle');
	});

	test('a contract whose fresh program read cannot be verified invites a retry', async () => {
		const h = harness({ contract: true, recheck: 'unverified' });
		await h.run();
		for (const call of h.sends) expect(call).not.toHaveBeenCalled();
		expect(h.context.error).toMatch(/could not be confirmed[^]*nothing was sent\. Try again\./);
		expect(h.context.error).not.toMatch(/fee option/);
	});

	test.each(['checking', 'incapable', 'unverified'])(
		'a contract that is %s sends nothing',
		async (contractIncentive) => {
			const h = harness({ contract: true, contractIncentive });
			await h.run();
			for (const call of h.sends) expect(call).not.toHaveBeenCalled();
			expect(h.context.error).toMatch(/nothing was sent/);
			expect(h.context.transactionStatus).toBe('idle');
		}
	);

	test.each([
		['now eligible', record({ incentiveEligible: true })],
		['now offline', record({ status: 'Offline' })],
		['expired', record({ round: 9_000_001n })],
		['without a state proof key', record({}, { stateProofKey: undefined })],
		['unreadable', new Error('algod down')]
	])('a fresh read that finds the account %s sends nothing', async (_, fresh) => {
		const h = harness({ reads: [fresh] });
		h.context.votingKey = 'UNCHANGED';
		await h.run();
		expect(h.signTransactions).not.toHaveBeenCalled();
		expect(h.getTransactionParams).not.toHaveBeenCalled();
		expect(h.context.error).toMatch(/nothing was sent/);
		expect(h.context.transactionStatus).toBe('idle');
		expect(h.context.votingKey).toBe('UNCHANGED');
		expect(h.context.payIncentiveFee).toBe(false);
	});

	test('the keys come from the fresh read at the click, not an earlier one', async () => {
		const rotated = Uint8Array.from({ length: 32 }, (_, i) => i);
		const h = harness({ reads: [record({}, { voteParticipationKey: rotated })] });
		await h.run();
		expect(bytes(sentWalletTxn(h).keyreg?.voteKey)).toEqual(Array.from(rotated));
	});

	test('a second click while the first is running starts nothing', async () => {
		const h = harness({});
		const first = h.run();
		expect(h.context.transactionStatus).toBe('building');
		const second = h.run();
		await Promise.all([first, second]);
		expect(h.accountInformation).toHaveBeenCalledOnce();
		expect(h.signTransactions).toHaveBeenCalledOnce();
	});

	test('a click during a paste or another transaction does nothing', async () => {
		for (const state of [{ isLoading: true }, { transactionStatus: 'success' }]) {
			const h = harness({});
			Object.assign(h.context, state);
			await h.run();
			expect(h.accountInformation).not.toHaveBeenCalled();
		}
	});

	test('a page that is not the signing account sends nothing and stays idle', async () => {
		const h = harness({});
		h.context.canSignTransactions = false;
		await h.run();
		expect(h.accountInformation).not.toHaveBeenCalled();
		expect(h.context.error).toBe(wrongSignerMessage());
		expect(h.context.transactionStatus).toBe('idle');
	});

	test('a registration that stops at the signer check returns to idle', async () => {
		const h = harness({ contract: true });
		h.context.capturePageSigner = () => ({ address: 'SOMEONE ELSE' });
		await h.run();
		for (const call of h.sends) expect(call).not.toHaveBeenCalled();
		expect(h.context.error).toBe(wrongSignerMessage());
		expect(h.context.transactionStatus).toBe('idle');
	});
});

// The manual form holding the keys that are on chain, as partkeyinfo prints them.
function fillForm(h: ReturnType<typeof harness>) {
	Object.assign(h.context, {
		votingKey: Buffer.from(vote).toString('base64'),
		selectionKey: Buffer.from(selection).toString('base64'),
		stateProofKey: Buffer.from(stateProof).toString('base64'),
		firstRound: '4000000',
		lastRound: '9000000',
		keyDilution: '2237',
		keyregPasteAccount: null
	});
}

describe('every keyreg send that may have landed locks its account', () => {
	// Manual registration runs the same send functions handleSubmit calls, with the form filled.
	test.each([
		['manual registration', 'registerWalletVoteKey', 'register'],
		['one-click', 'registerOnChainKeys', 'register'],
		['go offline', 'goOfflineWalletVoteKey', 'offline']
	])('%s from a wallet: a send not confirmed in time', async (_, name, action) => {
		const h = harness({});
		fillForm(h);
		h.sendDeps.waitForConfirmation.mockRejectedValueOnce(new Error('timeout'));
		await h.call(name);
		const tx = sentWalletTxn(h);
		// The footer's pending change says it, so there is no error beside it.
		expect(h.context.error).toBeNull();
		const lock = {
			account: WALLET,
			txid: tx.txID(),
			lastValid: LAST_VALID,
			action,
			createdAt: expect.any(Number)
		};
		expect(loadKeyregLocks(WALLET)).toEqual([lock]);
		expect(h.shownLocks()).toEqual([lock]);
	});

	test.each([
		['manual registration', 'registerStakingContractVoteKey', 'register'],
		['one-click', 'registerOnChainKeys', 'register'],
		['go offline', 'goOfflineStakingContractVoteKey', 'offline']
	])('%s from a staking contract', async (_, name, action) => {
		for (const outcome of ['unconfirmed', 'no answer'] as const) {
			resetKeyregLocks();
			const h = harness({ contract: true });
			fillForm(h);
			if (outcome === 'unconfirmed')
				h.sendDeps.waitForConfirmation.mockRejectedValueOnce(new Error('timeout'));
			else h.sendDeps.send.mockRejectedValueOnce(new Error('network disconnected'));
			await h.call(name);
			expect(h.signTransactions).toHaveBeenCalledOnce();
			const lock = {
				account: CONTRACT_ACCOUNT,
				txid: APP_TXID,
				lastValid: LAST_VALID,
				action,
				createdAt: expect.any(Number)
			};
			expect(loadKeyregLocks(CONTRACT_ACCOUNT), outcome).toEqual([lock]);
			expect(h.shownLocks(), outcome).toEqual([lock]);
		}
	});

	test.each([
		['registerWalletVoteKey', 'account: sender', 'register'],
		['registerStakingContractVoteKey', 'account', 'register'],
		['goOfflineWalletVoteKey', 'account: sender', 'offline'],
		['goOfflineStakingContractVoteKey', 'account', 'offline']
	])('%s sets the lock in the send path itself', (name, account, action) => {
		const body = source.match(new RegExp(`async function ${name}\\([^]*?\\n\\t\\}`))?.[0] ?? '';
		expect(body).toMatch(
			new RegExp(`submitKeyreg\\(\\s*\\{ ${account}, action: '${action}', txns`)
		);
	});
});

describe('a failure that cannot have landed does not lock', () => {
	test.each([
		['a refused signature', 'User rejected'],
		['a definite refusal by the node', REFUSAL]
	])('%s shows its error, leaves no lock and keeps the one-click available', async (_, message) => {
		for (const contract of [false, true]) {
			resetKeyregLocks();
			const account = contract ? CONTRACT_ACCOUNT : WALLET;
			const h = harness({ contract });
			const lockedAtSend: number[] = [];
			if (message === REFUSAL) {
				h.sendDeps.send.mockImplementationOnce(async () => {
					lockedAtSend.push(loadKeyregLocks(account).length);
					throw nodeRefusal();
				});
			} else h.signTransactions.mockRejectedValueOnce(new Error(message));
			await h.run();
			expect(h.context.error).toBe(message);
			expect(lockedAtSend).toEqual(message === REFUSAL ? [1] : []);
			expect(h.sendDeps.waitForConfirmation).not.toHaveBeenCalled();
			expect(loadKeyregLocks(account)).toEqual([]);
			expect(h.shownLocks()).toEqual([]);
			await h.run();
			expect(h.signTransactions).toHaveBeenCalledTimes(2);
			expect(h.context.transactionStatus).toBe('success');
		}
	});

	test.each([
		'registerWalletVoteKey',
		'registerStakingContractVoteKey',
		'goOfflineWalletVoteKey',
		'goOfflineStakingContractVoteKey'
	])('a wallet rejection in %s does not lock', async (name) => {
		const h = harness({ contract: name.includes('StakingContract') });
		fillForm(h);
		h.signTransactions.mockRejectedValueOnce(new Error('User rejected'));
		await h.call(name);
		expect(h.signTransactions).toHaveBeenCalledOnce();
		expect(h.context.error).toBe('User rejected');
		expect(loadKeyregLocks(WALLET)).toEqual([]);
		expect(loadKeyregLocks(CONTRACT_ACCOUNT)).toEqual([]);
	});

	test('a failure before signing keeps the one-click available', async () => {
		const h = harness({});
		h.getTransactionParams.mockImplementationOnce(() => ({
			do: async () => {
				throw new Error('algod down');
			}
		}));
		await h.run();
		expect(h.context.error).toBe('algod down');
		expect(loadKeyregLocks(WALLET)).toEqual([]);
		await h.run();
		expect(h.signTransactions).toHaveBeenCalledOnce();
		expect(h.context.transactionStatus).toBe('success');
	});

	test.each([
		['an unreadable account', { reads: [new Error('algod down')] }],
		['a refused fresh read', { reads: [record({ incentiveEligible: true })] }],
		['a refused contract check', { contract: true, recheck: 'unverified' }]
	])('%s keeps the one-click available', async (_, opts) => {
		const h = harness(opts);
		await h.run();
		expect(h.context.error).toMatch(/nothing was sent/);
		expect(loadKeyregLocks(WALLET)).toEqual([]);
		expect(loadKeyregLocks(CONTRACT_ACCOUNT)).toEqual([]);
	});

	test.each([
		['an account', false],
		['a staking contract', true]
	])('%s whose signer cannot pay sends nothing and ends idle', async (_, contract) => {
		const h = harness({ contract, fundsError: 'short of funds' });
		await h.run();
		expect(h.signerFundsError).toHaveBeenCalledExactlyOnceWith(
			contract ? OWNER : WALLET,
			contract ? contractKeyregCost(INCENTIVE_KEYREG_FEE) : INCENTIVE_KEYREG_FEE,
			'register'
		);
		expect(h.context.error).toBe('short of funds');
		for (const call of h.sends) expect(call).not.toHaveBeenCalled();
		expect(h.context.transactionStatus).toBe('idle');
		expect(loadKeyregLocks(WALLET)).toEqual([]);
		expect(loadKeyregLocks(CONTRACT_ACCOUNT)).toEqual([]);
	});

	test('a signer refused before the send keeps the one-click available', async () => {
		const h = harness({ contract: true });
		h.context.capturePageSigner = () => ({ address: 'SOMEONE ELSE' });
		await h.run();
		expect(loadKeyregLocks(CONTRACT_ACCOUNT)).toEqual([]);
	});
});

describe('the one-click while a keyreg may still land', () => {
	const LOCKED = /may still go through, so nothing was sent/;

	test('a manual registration that timed out blocks the one-click', async () => {
		const h = harness({});
		fillForm(h);
		h.sendDeps.waitForConfirmation.mockRejectedValueOnce(new Error('timeout'));
		await h.call('registerWalletVoteKey');
		const txid = sentWalletTxn(h).txID();
		await h.run();
		expect(h.accountInformation).toHaveBeenCalledOnce();
		expect(h.signTransactions).toHaveBeenCalledOnce();
		expect(h.getTransactionParams).toHaveBeenCalledOnce();
		expect(h.context.error).toMatch(LOCKED);
		expect(h.context.transactionStatus).toBe('idle');
		expect(h.shownLocks()).toMatchObject([{ txid }]);
	});

	test('a one-click that timed out blocks it again after the modal is reopened', async () => {
		const first = harness({});
		first.sendDeps.waitForConfirmation.mockRejectedValueOnce(new Error('timeout'));
		await first.run();
		const txid = sentWalletTxn(first).txID();

		const reopened = harness({});
		await reopened.mount();
		reopened.sync();
		expect(reopened.shown()).toMatchObject({ kind: 'offer' });
		expect(reopened.shownLocks()).toMatchObject([{ account: WALLET, txid, lastValid: LAST_VALID }]);
		const body = render(Panel, {
			props: {
				offer: reopened.shown(),
				cost: 2,
				canRegister: true,
				disabled: false,
				onRegister: vi.fn(),
				locked: reopened.shownLocks().length > 0
			}
		}).body.replace(/\s+/g, ' ');
		expect(body).not.toContain('<button');
		const footer = dialog();
		expect(footer).toContain('may still go through');
		expect(footer).toContain(`href="https://block.voi.network/explorer/transaction/${txid}"`);

		await reopened.run();
		expect(reopened.signTransactions).not.toHaveBeenCalled();
		expect(reopened.getTransactionParams).not.toHaveBeenCalled();
		expect(reopened.context.error).toMatch(LOCKED);
	});

	test('a contract one-click with no answer blocks it again after the modal is reopened', async () => {
		const first = harness({ contract: true });
		first.sendDeps.send.mockRejectedValueOnce(new Error('network disconnected'));
		await first.run();
		const reopened = harness({ contract: true });
		reopened.sync();
		expect(reopened.shownLocks()).toMatchObject([{ txid: APP_TXID }]);
		await reopened.run();
		for (const call of reopened.sends) expect(call).not.toHaveBeenCalled();
		expect(reopened.context.error).toMatch(LOCKED);
	});

	test("another account's lock does not block the one-click", async () => {
		lockKeyreg(OWNER, 'OTHER', LAST_VALID, 'register');
		const h = harness({});
		h.sync();
		expect(h.shownLocks()).toEqual([]);
		await h.run();
		expect(h.signTransactions).toHaveBeenCalledOnce();
	});

	test('the lock is shown only for the account it was read for', () => {
		lockKeyreg(OWNER, 'OTHER', LAST_VALID, 'register');
		const h = harness({});
		h.sync();
		expect(h.shownLocks()).toEqual([]);
		lockKeyreg(WALLET, 'MINE', LAST_VALID, 'register');
		h.sync();
		expect(h.shownLocks()).toMatchObject([{ txid: 'MINE' }]);
	});

	test('a mount read that fails shows no offer, and the lock is still shown', async () => {
		lockKeyreg(WALLET, 'OLD', LAST_VALID, 'register');
		const h = harness({ reads: [new Error('algod down')] });
		h.sync();
		await h.mount();
		expect(h.shown()).toEqual({ kind: 'none' });
		expect(h.shownLocks()).toMatchObject([{ txid: 'OLD' }]);
	});
});

describe('a keyreg that may still land', () => {
	// A send whose confirmation is lost.
	const loseAnswer = (h: ReturnType<typeof harness>) =>
		h.sendDeps.waitForConfirmation.mockRejectedValueOnce(new Error('timeout'));

	test.each([
		['a wallet account', false],
		['a staking contract', true]
	])('Register Key again after a timeout asks %s to sign once in total', async (_, contract) => {
		const h = harness({ contract });
		fillForm(h);
		loseAnswer(h);
		await h.submit();
		expect(h.signTransactions).toHaveBeenCalledOnce();
		await h.submit();
		expect(h.signTransactions).toHaveBeenCalledOnce();
		expect(h.context.error).toBe(KEYREG_LOCKED_MESSAGE);
	});

	test.each([
		['a wallet account', false, 'goOfflineWalletVoteKey'],
		['a staking contract', true, 'goOfflineStakingContractVoteKey']
	])('going offline still reaches signing for %s', async (_, contract, goOffline) => {
		const account = contract ? CONTRACT_ACCOUNT : WALLET;
		lockKeyreg(account, 'REGISTRATION', LAST_VALID, 'register');
		const h = harness({ contract });
		h.sync();
		await h.call(goOffline);
		expect(h.signTransactions).toHaveBeenCalledOnce();
		expect(h.context.transactionStatus).toBe('success');
		expect(h.shownLocks()).toMatchObject([{ txid: 'REGISTRATION' }]);
	});

	test('a tracked confirmation drops the lock, says so and sends nothing', async () => {
		lockKeyreg(WALLET, 'OLD', LAST_VALID, 'register');
		const h = harness({ tracking: landed, reads: [record({ incentiveEligible: true })] });
		h.context.accountRecord = { account: WALLET, info: record() };
		h.sync();
		expect(h.shownLocks()).toMatchObject([{ txid: 'OLD' }]);
		await vi.waitFor(() => expect(h.context.onSuccess).toHaveBeenCalledExactlyOnceWith(true));
		expect(loadKeyregLocks(WALLET)).toEqual([]);
		expect(h.shownLocks()).toEqual([]);
		expect(h.settledTexts()).toEqual(['The earlier registration went through.']);
		await vi.waitFor(() => expect(h.context.accountRecord).not.toBeNull());
		expect(h.shown()).toEqual({ kind: 'none' });
		for (const call of h.sends) expect(call).not.toHaveBeenCalled();
	});

	test('an expired one drops the lock, says so and lets Register Key send again', async () => {
		const h = harness({ tracking: neverLanded });
		fillForm(h);
		loseAnswer(h);
		await h.submit();
		await vi.waitFor(() => expect(h.settledTexts()).toHaveLength(1));
		expect(h.settledTexts()).toEqual([
			'The earlier registration did not go through. You can make it again.'
		]);
		expect(loadKeyregLocks(WALLET)).toEqual([]);
		expect(h.context.onSuccess).not.toHaveBeenCalled();
		expect(h.signTransactions).toHaveBeenCalledOnce();
		await h.submit();
		expect(h.signTransactions).toHaveBeenCalledTimes(2);
		expect(h.context.transactionStatus).toBe('success');
	});
});

describe('a keyreg being sent', () => {
	const accounts = [
		['a wallet account', false],
		['a staking contract', true]
	] as const;

	// A Register Key click that has been submitted and waits for its confirmation.
	async function submitting(opts: Parameters<typeof harness>[0]) {
		const h = harness(opts);
		fillForm(h);
		const confirmation = Promise.withResolvers<{ 'confirmed-round': number }>();
		h.sendDeps.waitForConfirmation.mockReturnValueOnce(confirmation.promise);
		const done = h.submit();
		await vi.waitFor(() => expect(h.sendDeps.waitForConfirmation).toHaveBeenCalledOnce());
		return {
			h,
			confirm: async () => {
				confirmation.resolve({ 'confirmed-round': ROUND + 1 });
				await done;
			}
		};
	}

	test.each(accounts)(
		'a second dialog lists it and asks for no signature, for %s',
		async (_, contract) => {
			const account = contract ? CONTRACT_ACCOUNT : WALLET;
			const first = await submitting({ contract });
			const txid = first.h.signTransactions.mock.calls[0][0][0].at(-1)?.txID();

			const second = harness({ contract });
			fillForm(second);
			second.sync();
			expect(second.shownLocks()).toMatchObject([{ account, txid, action: 'register' }]);
			await second.submit();
			expect(second.signTransactions).not.toHaveBeenCalled();
			expect(second.context.error).toBe(KEYREG_LOCKED_MESSAGE);

			await first.confirm();
			expect(first.h.context.transactionStatus).toBe('success');
			expect(loadKeyregLocks(account)).toEqual([]);
		}
	);

	test.each(accounts)(
		'of two dialogs that both reached signing only the first submits, for %s',
		async (_, contract) => {
			const [first, second] = [harness({ contract }), harness({ contract })];
			const signatures = [first, second].map((h) => {
				fillForm(h);
				const asked = Promise.withResolvers<void>();
				const sign = h.signTransactions.getMockImplementation()!;
				h.signTransactions.mockImplementationOnce(async (groups, signer) => {
					await asked.promise;
					return sign(groups, signer);
				});
				return asked;
			});
			first.sendDeps.waitForConfirmation.mockReturnValueOnce(never());
			void runInContext('handleSubmit()', first.context);
			const secondDone = second.submit();
			await vi.waitFor(() => {
				expect(first.signTransactions).toHaveBeenCalledOnce();
				expect(second.signTransactions).toHaveBeenCalledOnce();
			});

			signatures[0].resolve();
			await vi.waitFor(() => expect(first.sendDeps.send).toHaveBeenCalledOnce());
			signatures[1].resolve();
			await secondDone;
			expect(second.sendDeps.send).not.toHaveBeenCalled();
			expect(second.context.error).toBe(KEYREG_LOCKED_MESSAGE);
			expect(second.context.transactionStatus).toBe('idle');
			// The first one's lock is untouched, and the second dialog now lists it.
			expect(loadKeyregLocks(contract ? CONTRACT_ACCOUNT : WALLET)).toHaveLength(1);
			expect(second.shownLocks()).toHaveLength(1);
		}
	);

	test('a storage event does not list it in its own dialog, and onSuccess runs once', async () => {
		const { h, confirm } = await submitting({ tracking: landed });
		expect(loadKeyregLocks(WALLET)).toHaveLength(1);
		h.sync();
		expect(h.shownLocks()).toEqual([]);
		// Time for a tracker, had one started, to report that it landed.
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(h.context.onSuccess).not.toHaveBeenCalled();
		await confirm();
		expect(h.context.onSuccess).toHaveBeenCalledExactlyOnceWith(true);
		expect(h.settledTexts()).toEqual([]);
	});
});

describe('the displayed offer', () => {
	test('a fresh read that refuses hides the panel', async () => {
		const fresh = record({ incentiveEligible: true });
		const h = harness({ reads: [fresh] });
		h.context.accountRecord = { account: WALLET, info: record() };
		expect(h.shown()).toMatchObject({ kind: 'offer' });
		await h.run();
		expect(h.context.accountRecord).toEqual({ account: WALLET, info: fresh });
		expect(h.shown()).toEqual({ kind: 'none' });
	});

	test('a fresh read with a different end round updates the shown offer', async () => {
		const fresh = record({}, { voteLastValid: 7_000_000n });
		const h = harness({ reads: [fresh] });
		h.context.accountRecord = { account: WALLET, info: record() };
		await h.run();
		expect(h.shown()).toMatchObject({
			kind: 'offer',
			keys: { lastRound: 7_000_000 },
			roundsLeft: 7_000_000 - ROUND
		});
	});

	test('a record read for another account offers nothing', () => {
		const h = harness({});
		h.context.accountRecord = { account: OWNER, info: record() };
		expect(h.shown()).toEqual({ kind: 'none' });
		h.context.accountRecord = { account: WALLET, info: record() };
		expect(h.shown()).toMatchObject({ kind: 'offer' });
		h.context.accountRecord = null;
		expect(h.shown()).toEqual({ kind: 'none' });
	});
});

describe('the eligibility panel', () => {
	const offer = (roundsLeft: number, amount = 100_000_000_000n) => {
		const result = onChainKeyregOffer(
			WALLET,
			record({ amount }, { voteLastValid: BigInt(ROUND + roundsLeft) }),
			{ isStakingContract: false, contractIncentive: 'checking', balanceRange: BALANCE_RANGE }
		);
		if (result.kind !== 'offer') throw new Error('expected an offer');
		return result;
	};
	const now = Date.UTC(2026, 10, 20);
	const html = (props: Record<string, unknown>) =>
		render(Panel, {
			props: {
				offer: offer(4_000_000),
				cost: 2,
				canRegister: true,
				disabled: false,
				now,
				onRegister: vi.fn(),
				...props
			}
		}).body.replace(/\s+/g, ' ');

	test('explains the re-registration and shows the key end and the button', () => {
		const body = html({});
		expect(body).toContain('Make your current registration eligible');
		expect(body).toContain(
			'Your keys are already registered on chain. Pay the 2 VOI incentive fee to re-register the same keys and become eligible for real-time block rewards. Your node stays online.'
		);
		const end = new Date(now + 4_000_000 * FALLBACK_BLOCK_TIME * 1000).toLocaleDateString(
			undefined,
			{ dateStyle: 'medium' }
		);
		expect(body).toContain(`Keys valid until round ${(ROUND + 4_000_000).toLocaleString()}`);
		expect(body).toContain(`(about ${end})`);
		expect(body).toContain(
			'This re-registers the keys on chain now. If your node has newer keys, register those instead.'
		);
		expect(body).toMatch(/<button[^>]*>[^]*Pay 2 VOI and re-register[^]*\(2 VOI\)[^]*<\/button>/);
		expect(body).not.toMatch(/<button[^>]*\sdisabled(?:=|[\s>])/);
		expect(body).not.toContain('poor deal');
	});

	test('shows the contract cost on the button', () => {
		expect(html({ cost: contractKeyregCost(INCENTIVE_KEYREG_FEE) / 1e6 })).toContain('(2.002 VOI)');
	});

	test('disables the button while a transaction or paste is in progress', () => {
		expect(html({ disabled: true })).toMatch(/<button[^>]*\sdisabled(?:=|[\s>])/);
	});

	test('after a send that may have landed, shows no button and the footer links the transaction', () => {
		expect(html({ locked: true })).not.toContain('<button');
		for (const [contract, account] of [
			[false, WALLET],
			[true, CONTRACT_ACCOUNT]
		] as const) {
			lockKeyreg(account, 'TXID123', LAST_VALID, 'register');
			const body = dialog(contract);
			expect(body).toContain(
				'A registration was sent but is not confirmed yet. It may still go through.'
			);
			expect(body).toContain('You can register again once it is settled.');
			expect(body).toContain('href="https://block.voi.network/explorer/transaction/TXID123"');
		}
	});

	test('shows the text without a button for an account that cannot sign here', () => {
		const body = html({ canRegister: false });
		expect(body).toContain('Make your current registration eligible');
		expect(body).not.toContain('<button');
	});

	const RANGE_NOTE =
		"This account's balance is outside the 30,000–70,000,000 VOI range, so it won't earn real-time block rewards until its balance is in range. The eligibility you pay for now stays.";

	test.each([
		['below', BigInt(BLOCK_REWARD_MIN_MICROVOI - 1)],
		['above', BigInt(BLOCK_REWARD_MAX_MICROVOI + 1)]
	])('notes a balance %s the block reward range and keeps the button', (_, amount) => {
		const body = html({ offer: offer(4_000_000, amount) });
		expect(body).toContain(RANGE_NOTE);
		expect(body).toMatch(/<button[^>]*>[^]*Pay 2 VOI and re-register/);
		expect(body).not.toMatch(/<button[^>]*\sdisabled(?:=|[\s>])/);
	});

	test('adds no range note for a balance inside the range', () => {
		for (const amount of [
			BigInt(BLOCK_REWARD_MIN_MICROVOI),
			100_000_000_000n,
			BigInt(BLOCK_REWARD_MAX_MICROVOI)
		]) {
			expect(html({ offer: offer(4_000_000, amount) })).not.toContain('outside the');
		}
	});

	test('warns about keys ending soon and keeps the button available', () => {
		const days = 10;
		const body = html({ offer: offer(Math.round((days * 86_400) / FALLBACK_BLOCK_TIME)) });
		expect(body).toContain(
			`These keys end in about ${days} days. Paying 2 VOI for keys that end soon is a poor deal: consider generating new keys and registering them with the 2 VOI option below.`
		);
		expect(body).toContain('text-amber-700');
		expect(body).not.toMatch(/<button[^>]*\sdisabled(?:=|[\s>])/);
	});
});

describe('the modal wiring', () => {
	test('the panel shows only for an offer from the mount read, and hides after success', () => {
		expect(source).toMatch(
			/\$: onChainOffer = displayedOffer\(\s*accountRecord,\s*currentAccount,\s*isStakingContract,\s*contractIncentive\s*\);/
		);
		expect(source).toMatch(
			/\{#if onChainOffer\.kind === 'offer' && transactionStatus !== 'success'\}\s*<OnChainEligibilityPanel/
		);
	});

	test('the button renders only where Register Key does and is disabled unless idle', () => {
		const panel = source.match(/<OnChainEligibilityPanel[^]*?\/>/)?.[0] ?? '';
		expect(panel).toContain(
			'canRegister={canSignTransactions && pageAddress === (parentWalletAddress ?? walletAddress)}'
		);
		expect(panel).toContain("disabled={transactionStatus !== 'idle' || isLoading}");
		expect(panel).toContain('onRegister={registerOnChainKeys}');
		expect(panel).toContain('locked={locks.length > 0}');
		expect(panel).toMatch(
			/cost=\{isStakingContract\s*\? contractKeyregCost\(INCENTIVE_KEYREG_FEE\) \/ 1e6\s*: walletKeyregFee\(INCENTIVE_KEYREG_FEE, minFee\) \/ 1e6\}/
		);
	});

	test('the mount reads the account record', () => {
		expect(source).toMatch(
			/onMount\(async \(\) => \{[^]*?\n\t\tawait loadAccountRecord\(\);\n\t\}\);/
		);
	});

	test('the offer is computed with the block reward balance range', () => {
		expect(source).toMatch(
			/const BALANCE_RANGE = \{ min: BLOCK_REWARD_MIN_MICROVOI, max: BLOCK_REWARD_MAX_MICROVOI \};/
		);
		const calls = source.match(/onChainKeyregOffer\([^)]*\)/g) ?? [];
		expect(calls).toHaveLength(2);
		for (const call of calls) expect(call).toContain('balanceRange: BALANCE_RANGE');
	});

	test('the mount read keeps the account record for the offer', () => {
		expect(source).toMatch(
			/const account = currentAccount;\s*accountRecord = \{\s*account,\s*info: await algodClient\.accountInformation\(account\)\.exclude\('all'\)\.do\(\)\s*\};/
		);
		expect(source).toMatch(
			/\$: alreadyEligible = accountRecord\?\.info\.incentiveEligible === true;/
		);
	});
});
