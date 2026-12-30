import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import type { Component } from 'svelte';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import { vi } from 'vitest';
import {
	contractKeyregCost,
	MIN_KEYREG_FEE,
	participateGroupTxns,
	participatePayment,
	sendKeyreg
} from '$lib/chain/keyreg';
import { pageAccountState, signerMatchesAccount, wrongSignerMessage } from '$lib/chain/signerGate';
import { isUnsettled, settleClaim, withoutApprovals } from './pendingClaims';
export function handlerSource(component: string, names: string[]) {
	const source = readFileSync(new URL(`./${component}.svelte`, import.meta.url), 'utf8');
	return names
		.map((name) => {
			const body = source.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\t\\}`))?.[0];
			if (!body) throw new Error(`Missing handler ${component}.${name}`);
			return body;
		})
		.join('\n');
}

// Renders a component on the server as it looks with the given values in its own variables. There
// is no DOM runner, so this is how the state a handler leaves behind is shown to the real template.
export async function renderWithState(
	component: string,
	state: Record<string, unknown>,
	props: Record<string, unknown>
): Promise<string> {
	const key = [component, ...Object.keys(state)].join();
	const built = builds.get(key) ?? buildWithState(component, Object.keys(state));
	builds.set(key, built);
	const { code, modules } = await built;
	const exports: { default?: Component<Record<string, unknown>> } = {};
	new Function('exports', 'require', '__state', code)(
		exports,
		(name: string) => modules[name],
		state
	);
	return render(exports.default!, { props })
		.body.replace(/<!--.*?-->/g, '')
		.replace(/\s+/g, ' ');
}

const builds = new Map<string, ReturnType<typeof buildWithState>>();
async function buildWithState(component: string, names: string[]) {
	let source = readFileSync(new URL(`./${component}.svelte`, import.meta.url), 'utf8');
	for (const name of names) {
		const declaration = new RegExp(`\\n\\tlet ${name}\\b[^=]*= [^;]*;`);
		if (!declaration.test(source)) throw new Error(`Missing variable ${component}.${name}`);
		source = source.replace(declaration, () => `\n\tlet ${name}: any = __state.${name};`);
	}
	const { js } = compile(source, { generate: 'server', filename: `${component}.svelte` });
	const modules: Record<string, unknown> = {};
	for (const { fileName } of ts.preProcessFile(js.code).importedFiles) {
		modules[fileName] = await import(/* @vite-ignore */ fileName);
	}
	const code = ts.transpileModule(js.code, {
		compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
	}).outputText;
	return { code, modules };
}

export function signingHarness(component: string, name: string, captured = 'X') {
	const io = vi.fn(() => {
		throw new Error('Transaction construction was reached');
	});
	const capturePageSigner = vi.fn(() => Object.freeze({ address: captured, walletId: 'pera' }));
	const context = createContext({
		setTimeout: vi.fn(),
		clearTimeout: vi.fn(),
		console: { log: vi.fn(), error: vi.fn() },
		Error,
		Buffer,
		AbortController,
		pageAccountState,
		signerMatchesAccount,
		wrongSignerMessage,
		capturePageSigner,
		captureSigner: () =>
			Object.freeze({ address: context.$selectedWallet.address, walletId: 'pera' }),
		accountAddress: 'Y',
		pageAddress: 'Y',
		walletAddress: 'Y',
		currentAccount: 'Y',
		walletId: 'Y',
		parentWalletAddress: name.includes('StakingContract') ? 'Y' : null,
		contractId: 1,
		contract: { owner: 'Y', contractId: 1 },
		accountState: { state: 'yours', signingEntry: { address: 'Y', app: 'pera', walletId: 'pera' } },
		canSignTransactions: true,
		$connectedWallets: [{ address: 'Y', app: 'pera', walletId: 'pera' }],
		$selectedWallet: { address: 'Y', app: 'pera' },
		isSending: false,
		isClaiming: false,
		isBulkClaiming: false,
		isApproving: false,
		isRevoking: null,
		signingPinned: false,
		error: null,
		bridgeError: null,
		optOutError: null,
		approvalError: null,
		claimingApproval: null,
		claimingError: null,
		claimError: null,
		pendingClaims: [],
		pendingBulkClaims: [],
		refreshDue: false,
		isUnsettled,
		settleClaim,
		withoutApprovals,
		bulkClaimError: null,
		claimableTokensSummary: [
			{ token: { type: 'arc200', id: '1' }, approvals: [{ owner: 'OWNER', amount: '1' }] }
		],
		bridgeStatus: 'idle',
		isVoiToAlgorand: true,
		destinationAddress: 'DEST',
		destinationNetwork: 'algorand',
		amount: '1',
		recipients: [{ address: 'DEST', amount: '1' }],
		decimalToBaseUnits: () => 1n,
		withinBalance: () => true,
		isARC200Token: () => false,
		abi: { custom: {} },
		algodIndexer: {},
		loadClaimBuilder: async () => ({
			arc200: class {
				constructor() {
					io();
				}
			}
		}),
		selectedToken: { symbol: 'VOI', decimals: 6, algorandAssetId: '0', voiAssetId: '0' },
		feeAmount: 0,
		destinationAmount: 1,
		amountInAtomicUnits: 1000000,
		token: { type: 'arc200', id: '1' },
		approvals: [{ owner: 'OWNER', amount: '1' }],
		spenderAddress: 'SPENDER',
		approvalAmount: '1',
		tokenDecimals: 6,
		parseTokenAmount: () => 1n,
		flow: { pinned: false, pin: vi.fn(), current: () => 'Y' },
		tracker: {},
		pinTick: 0,
		pendingController: null,
		dispatch: vi.fn(),
		refreshTrigger: 0,
		onSuccess: vi.fn(),
		transactionStatus: 'idle',
		isLoading: false,
		txStatus: 'idle',
		withdrawAmountVOI: 1,
		availableBalanceVOI: 2,
		canOfferWithdraw: io,
		algosdk: { isValidAddress: () => true },
		algodClient: { getTransactionParams: () => ({ do: io }), sendRawTransaction: io },
		buildPayment: io,
		buildAssetTransfer: io,
		buildCombinedPayment: io,
		buildWalletKeyregTxn: io,
		arc200Approve: io,
		arc200RevokeApproval: io,
		arc200TransferFrom: io,
		hasPendingApproval: () => false,
		addPendingApproval: vi.fn(),
		holdPendingApproval: vi.fn(),
		removePendingApproval: vi.fn(),
		syncPending: vi.fn(),
		pendingWallet: 'Y',
		submittingTxId: null,
		unconfirmedMessage: 'unconfirmed',
		CONTRACT: io,
		signTransactions: io,
		// RegisterVoteKey signs and sends through sendKeyreg, up to the wallet prompt.
		sendKeyreg,
		sendDeps: {},
		syncLocks: vi.fn(),
		lockAccount: 'Y',
		// RegisterVoteKey's signer funds check reads algod before any wallet prompt.
		signerFundsError: io,
		contractKeyregCost,
		participateGroupTxns,
		participatePayment,
		MIN_KEYREG_FEE,
		payIncentiveFee: false,
		contractCanPay: false
	});
	const names = component === 'RegisterVoteKey' ? ['signerOrError', 'submitKeyreg', name] : [name];
	runInContext(
		ts.transpileModule(
			handlerSource(component, names).replace("await import('ulujs')", 'await loadClaimBuilder()'),
			{
				compilerOptions: { target: ts.ScriptTarget.ES2022 }
			}
		).outputText,
		context
	);
	return {
		context,
		io,
		capturePageSigner,
		run: () =>
			runInContext(
				`${name}({transactionId: 'approval', spender: 'SPENDER', owner: 'OWNER', amount: '1'})`,
				context
			)
	};
}
