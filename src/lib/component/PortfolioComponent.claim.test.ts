import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import algosdk from 'algosdk';
import { readable } from 'svelte/store';
import ts from 'typescript';
import { sendAndConfirm } from '$lib/chain/sendAndConfirm';
import { signerMatchesAccount, wrongSignerMessage } from '$lib/chain/signerGate';
import { expect, test, vi } from 'vitest';
import { renderWithState, signingHarness } from './pageSigningHarness';
// Loaded here, outside the time limit of the test that renders it.
import './PortfolioComponent.svelte';

vi.mock('$lib/chain/wallet.svelte', () => ({
	connectedWallets: readable([{ address: 'Y', app: 'pera', walletId: 'pera' }]),
	signTransactions: vi.fn(),
	capturePageSigner: vi.fn()
}));
vi.mock('$lib/utils/algod', () => ({ algodClient: {}, algodIndexer: {} }));
vi.mock('$lib/mimir', () => ({ mimirClient: {} }));
vi.mock('$lib/supabase', () => ({ supabasePublicClient: {} }));

const source = readFileSync(new URL('./PortfolioComponent.svelte', import.meta.url), 'utf8');

test('signs every bulk claim batch as the captured signer, whatever the picker does', () => {
	const loop = source.slice(source.indexOf('for (const batch of transactionBatches)'));
	const beforeSign = loop.slice(0, loop.indexOf('await signTransactions('));
	// The old stop-when-the-selection-moved checks are gone: the signer is fixed at confirmation.
	expect(beforeSign).not.toContain('$selectedWallet');
	expect(loop).toContain('await signTransactions([grouped], signer)');
	expect(source).toContain('{bulkClaimError}');
});

test('stops the bulk claim on any signer error, with the library message', async () => {
	// SIGNER_DISCONNECTED, SIGNER_WATCH_ONLY, SIGNER_TRANSACTION_MISMATCH and SIGNER_RESULT_MISMATCH
	// will not clear on the next batch, and each retry would prompt the user again.
	const h = bulkClaim(vi.fn());
	const signTransactions = vi
		.fn()
		.mockRejectedValue(
			Object.assign(new Error('The wallet is disconnected.'), { code: 'SIGNER_DISCONNECTED' })
		);
	h.context.signTransactions = signTransactions;
	await h.run();
	expect(signTransactions).toHaveBeenCalledOnce();
	expect(h.context.bulkClaimResults[0]).toMatchObject({
		success: false,
		tokenName: 'First',
		error: 'The wallet is disconnected.'
	});
});

test.each(['PortfolioComponent', 'OptOutModal'])(
	'%s shows a refused signer capture in its error area instead of throwing from the handler',
	(component) => {
		const text = readFileSync(new URL(`./${component}.svelte`, import.meta.url), 'utf8');
		// The stores can lag the rune store by a tick, so a guard can pass and the capture still refuse.
		const capture = text.indexOf('signer = capturePageSigner(target);');
		expect(capture).toBeGreaterThan(-1);
		expect(text.slice(capture - 40, capture)).toMatch(/try \{\s*$/);
		const catchBody = text.slice(capture, text.indexOf('return;', capture));
		expect(catchBody).toMatch(/(optOutError|bulkClaimError) = captureError instanceof Error/);
	}
);

test.each(['FungibleToken', 'ClaimableTokenCard', 'RegisterVoteKey', 'OptOutModal'])(
	'%s has no live selection reads after its signing call',
	(component) => {
		const text = readFileSync(new URL(`./${component}.svelte`, import.meta.url), 'utf8');
		const functions = [...text.matchAll(/\tasync function \w+\([^]*?\n\t\}/g)].map(
			(match) => match[0]
		);
		const signing = functions.filter((body) => /(?:signTransactions|submitKeyreg)\(/.test(body));
		expect(signing.length).toBeGreaterThan(0);
		for (const body of signing) {
			const index = body.search(/(?:signTransactions|submitKeyreg)\(/);
			expect(body.slice(index)).not.toContain('$selectedWallet');
		}
	}
);

test('bulk claim captures its signer before any await and refuses a page without signing membership', () => {
	const start = source.indexOf('async function bulkClaimAllTokens()');
	const fn = source.slice(start, source.indexOf('\n\t}\n', start));
	const capture = fn.indexOf('capturePageSigner(target)');
	expect(capture).toBeGreaterThan(0);
	expect(capture).toBeLessThan(fn.indexOf('await '));
	// The page must be connected in a signing wallet.
	const guard = fn.slice(0, capture);
	expect(guard).toContain("pageAccountState(walletAddress, $connectedWallets).state === 'yours'");
	expect(fn).toMatch(/const claimAccount = signer\.address;/);
});

test('bulk claim refuses a signer that is not the account the page claims for, before building', () => {
	// The readable store can lag the rune store by a tick, so the guard can pass for account A while
	// capturePageSigner returns B. The claims are built for A's approvals from claimAccount: a signer that
	// is not A must stop the run before any transaction is built, or the sender would follow the
	// signer instead of the account the user confirmed.
	const start = source.indexOf('async function bulkClaimAllTokens()');
	const fn = source.slice(start, source.indexOf('\n\t}\n', start));
	const capture = fn.indexOf('capturePageSigner(target)');
	// The whole statement, so a neutralised condition (`false && …`) does not satisfy it.
	const statement = /\n\t\tif \(!signerMatchesAccount\(signer, target\)\) \{\n/.exec(fn);
	expect(statement).not.toBeNull();
	const check = statement?.index ?? -1;
	const marker = fn.indexOf('const claimAccount = signer.address;');
	expect(check).toBeGreaterThan(capture);
	expect(marker).toBeGreaterThan(check);
	expect(check).toBeLessThan(fn.indexOf('await '));
	const refusal = fn.slice(check, fn.indexOf('return;', check));
	expect(refusal).toContain('bulkClaimError = wrongSignerMessage()');
});

test('bulk claim builds its transactions from the captured account, not the live route address', () => {
	const start = source.indexOf('async function bulkClaimAllTokens()');
	const fn = source.slice(start, source.indexOf('\n\t}\n', start));
	const marker = 'const claimAccount = signer.address;';
	expect(fn).toContain(marker);
	const afterCapture = fn.slice(fn.indexOf(marker) + marker.length);
	expect(afterCapture).not.toMatch(/\bwalletAddress\b/);
});

test('each bulk claim result names the account that signed it', () => {
	const start = source.indexOf('async function bulkClaimAllTokens()');
	const fn = source.slice(start, source.indexOf('\n\t}\n', start));
	expect(fn.match(/wallet: claimAccount/g)).toHaveLength(2);
});

test.each(['Y', undefined])(
	'opt-out requires the page account %j before building',
	async (accountAddress) => {
		const text = readFileSync(new URL('./OptOutModal.svelte', import.meta.url), 'utf8');
		const handler = text.match(/async function handleOptOut\([^]*?\n\t\}/)?.[0];
		expect(handler).toBeDefined();
		for (const selected of ['X', 'Y']) {
			const buildAssetTransfer = vi.fn().mockReturnValue({});
			const buildPayment = vi.fn();
			const buildCombinedPayment = vi.fn();
			const signTransactions = vi.fn().mockResolvedValue([[1]]);
			const sendRawTransaction = vi.fn(() => ({ do: async () => ({ txid: 'tx' }) }));
			const context = createContext({
				accountAddress,
				signerMatchesAccount,
				wrongSignerMessage,
				$selectedWallet: { address: selected, app: 'Pera' },
				canSignTransactions: true,
				capturePageSigner: () => ({ address: selected }),
				captureSigner: () => ({ address: selected }),
				buildAssetTransfer,
				buildPayment,
				buildCombinedPayment,
				signTransactions,
				algodClient: { getTransactionParams: () => ({ do: async () => ({}) }), sendRawTransaction },
				algosdk: { waitForConfirmation: vi.fn() },
				token: { id: '1' },
				optOutError: null,
				optOutSuccess: false,
				onTokenOptedOut: vi.fn(),
				setTimeout: vi.fn()
			});
			runInContext(ts.transpileModule(handler!, {}).outputText, context);
			await runInContext('handleOptOut()', context);
			if (selected !== accountAddress) {
				expect(context.optOutError).toBe(wrongSignerMessage());
				for (const call of [
					buildAssetTransfer,
					buildPayment,
					buildCombinedPayment,
					signTransactions,
					sendRawTransaction
				]) {
					expect(call).not.toHaveBeenCalled();
				}
			} else {
				expect(context.optOutError).toBeNull();
				expect(buildAssetTransfer).toHaveBeenCalledWith(
					expect.objectContaining({ from: 'Y', to: 'Y', closeRemainderTo: 'Y' })
				);
				expect(signTransactions).toHaveBeenCalledWith([[{}]], { address: 'Y' });
				expect(sendRawTransaction).toHaveBeenCalledOnce();
				expect(context.optOutSuccess).toBe(true);
			}
		}
	}
);

test.each(['OptOutModal', 'SendTokenModal'])(
	'%s labels the page signer without a selection banner',
	(component) => {
		const text = readFileSync(new URL(`./${component}.svelte`, import.meta.url), 'utf8');
		expect(text).toContain('Signing account:');
		expect(text).not.toContain('selectedWallet');
		expect(text).toContain('{#if canSignTransactions}<Button');
	}
);

test('every send and opt-out mount receives the displayed account', () => {
	const fungible = readFileSync(new URL('./FungibleToken.svelte', import.meta.url), 'utf8');
	for (const name of ['OptOutModal', 'SendTokenModal']) {
		expect(fungible.match(new RegExp(`<${name}\\b[^]*?/>`))?.[0]).toMatch(
			/accountAddress=\{walletId\}/
		);
	}
	expect(source.match(/<svelte:component\s+this=\{SendTokenModal\}[^]*?\/>/)?.[0]).toMatch(
		/accountAddress=\{walletAddress\}/
	);
});

// Two claims in two batches, over the real submission.
function bulkClaim(send: (group: unknown) => Promise<unknown>) {
	const h = signingHarness('PortfolioComponent', 'bulkClaimAllTokens', 'Y');
	const account = algosdk.generateAccount();
	// Nine transactions for each claim, so the two claims do not fit in one group.
	let amount = 0;
	const claimTxns = () =>
		Array.from({ length: 9 }, () => {
			const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
				sender: account.addr,
				receiver: account.addr,
				amount: ++amount,
				suggestedParams: {
					fee: 1000,
					minFee: 1000,
					flatFee: true,
					firstValid: 1,
					lastValid: 95,
					genesisID: 'voimain-v1.0',
					genesisHash: new Uint8Array(32)
				}
			});
			return Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64');
		});
	const signed: string[] = [];
	Object.assign(h.context, {
		algosdk,
		sendAndConfirm,
		createSendDeps: () => ({
			send,
			waitForConfirmation: async () => ({ 'confirmed-round': 11 })
		}),
		algodClient: { sendRawTransaction: (group: unknown) => ({ do: () => send(group) }) },
		signTransactions: async ([group]: algosdk.Transaction[][]) => {
			signed.push(group[0].txID());
			return group.map((txn) => txn.signTxn(account.sk));
		},
		loadClaimBuilder: async () => ({
			arc200: class {
				async arc200_transferFrom() {
					return { success: true, txns: claimTxns() };
				}
			}
		}),
		claimableTokensSummary: ['First', 'Second'].map((name, index) => ({
			token: { type: 'arc200', id: String(index + 1), name },
			approvals: [{ owner: 'OWNER', amount: '1', transactionId: `APPROVAL-${index + 1}` }]
		})),
		refreshPortfolio: vi.fn(),
		refreshTokens: vi.fn()
	});
	return { ...h, signed };
}

const refusal = Object.assign(
	new Error(
		`TransactionPool.Remember: transaction ${'A'.repeat(52)}: transaction rejected by ApprovalProgram`
	),
	{ response: { status: 400 } }
);

test('a batch whose answer was lost is reported as not confirmed yet, and the next one is sent', async () => {
	const send = vi
		.fn()
		.mockRejectedValueOnce(new TypeError('fetch failed'))
		.mockResolvedValueOnce({});
	const { signed, ...h } = bulkClaim(send);
	await h.run();
	expect(send).toHaveBeenCalledTimes(2);
	expect(h.context.bulkClaimResults).toEqual([
		{
			success: true,
			tokenName: 'Second',
			wallet: 'Y',
			approvalId: 'APPROVAL-2',
			txId: signed[1]
		}
	]);
	expect(h.context.pendingBulkClaims).toEqual([
		{
			walletId: 'Y',
			approvalIds: ['APPROVAL-1'],
			tokens: ['First'],
			txId: signed[0],
			lastValid: 95
		}
	]);
	expect(h.context.bulkClaimProgress).toBe(100);
	expect(h.context.bulkClaimError).toBeNull();

	// After the run, with nothing left in the claimable list.
	const { pendingBulkClaims, bulkClaimError, isBulkClaiming } = h.context;
	const body = await renderWithState(
		'PortfolioComponent',
		{ pendingBulkClaims, bulkClaimError, isBulkClaiming },
		{ walletAddress: 'Y' }
	);
	expect(body).toContain(
		'Your claim was sent but is not confirmed yet. Check the transaction before you claim again.'
	);
	expect(body.match(/voiager\.xyz\/transaction\/\w+/g)).toEqual([
		`voiager.xyz/transaction/${signed[0]}`
	]);
	expect(body).toContain('First:');
	expect(body).not.toContain('Second');
});

test('a batch the node refuses is a failure, and the next one is still sent', async () => {
	const send = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce({});
	const { signed, ...h } = bulkClaim(send);
	await h.run();
	expect(send).toHaveBeenCalledTimes(2);
	expect(h.context.bulkClaimResults).toEqual([
		{
			success: false,
			tokenName: 'First',
			wallet: 'Y',
			approvalId: 'APPROVAL-1',
			error: refusal.message
		},
		{
			success: true,
			tokenName: 'Second',
			wallet: 'Y',
			approvalId: 'APPROVAL-2',
			txId: signed[1]
		}
	]);
	expect(h.context.bulkClaimProgress).toBe(100);
	expect(h.context.pendingBulkClaims).toEqual([]);
});

test('a refused retry keeps the notice of the batch sent before it', async () => {
	const send = vi
		.fn()
		.mockRejectedValueOnce(new TypeError('fetch failed'))
		.mockResolvedValueOnce({})
		.mockRejectedValue(refusal);
	const { signed, ...h } = bulkClaim(send);
	await h.run();
	await h.run();
	expect(send).toHaveBeenCalledTimes(4);
	expect(h.context.pendingBulkClaims).toEqual([
		expect.objectContaining({ approvalIds: ['APPROVAL-1'], txId: signed[0] })
	]);
});

// The notice after a run, on a page that still lists both tokens as claimable.
async function failureNotice({ context }: ReturnType<typeof bulkClaim>) {
	const { bulkClaimResults, bulkClaimError, isBulkClaiming, claimableTokensSummary } = context;
	const fungibleTokens = claimableTokensSummary.map(
		({ token, approvals }: { token: object; approvals: object[] }) => ({
			...token,
			approvals,
			symbol: 'TOK',
			balance: 0,
			decimals: 0,
			value: 0,
			imageUrl: '',
			verified: false
		})
	);
	const body = await renderWithState(
		'PortfolioComponent',
		{ bulkClaimResults, bulkClaimError, isBulkClaiming, fungibleTokens },
		{ walletAddress: 'Y' }
	);
	return body.match(/<div role="alert"[^]*?<\/div>/)?.[0] ?? '';
}

test('the page names the token whose batch the node refused, with the reason', async () => {
	const h = bulkClaim(vi.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce({}));
	await h.run();
	const notice = await failureNotice(h);
	expect(notice).toContain('1 claim did not go through.');
	expect(notice).toContain(`First: ${refusal.message}`);
	expect(notice).not.toContain('Second');
});

test('a cancel in the wallet stops the run, and the page names the tokens not tried', async () => {
	const h = bulkClaim(vi.fn());
	const signTransactions = vi.fn().mockRejectedValue(new Error('User Rejected Request'));
	h.context.signTransactions = signTransactions;
	await h.run();
	expect(signTransactions).toHaveBeenCalledOnce();
	const notice = await failureNotice(h);
	expect(notice).toContain('2 claims did not go through.');
	expect(notice).toContain('First: User Rejected Request');
	expect(notice).toContain('Second: Not tried, because Claim All stopped.');
});

test('a token whose claim cannot be built is named with its error, and the other is claimed', async () => {
	const { signed, ...h } = bulkClaim(vi.fn().mockResolvedValue({}));
	const { arc200: Working } = await h.context.loadClaimBuilder();
	h.context.loadClaimBuilder = async () => ({
		arc200: class {
			id: number;
			constructor(id: number) {
				this.id = id;
			}
			async arc200_transferFrom() {
				if (this.id === 1) return { success: false, error: 'Allowance is too low' };
				return new Working().arc200_transferFrom();
			}
		}
	});
	await h.run();
	expect(h.context.bulkClaimResults).toContainEqual(
		expect.objectContaining({ success: true, tokenName: 'Second', txId: signed[0] })
	);
	const notice = await failureNotice({ signed, ...h });
	expect(notice).toContain('First: Allowance is too low');
	expect(notice).not.toContain('Second');
});
