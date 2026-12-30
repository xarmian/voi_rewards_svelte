import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import algosdk from 'algosdk';
import { expect, test, vi } from 'vitest';
import type { FungibleTokenType } from '$lib/types/assets';
import type { Recipient } from '$lib/types/recipients';
// Loads the component's imports before the test starts, so they don't count against its timeout.
import './SendTokenModal.svelte';

const params = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const wallet = vi.hoisted(() => ({
	sign: vi.fn(),
	account: vi.fn((): Promise<unknown> => new Promise(() => {}))
}));
const PAGE = vi.hoisted(() => 'A'.repeat(52) + 'Y5HFKQ');
vi.mock('$lib/utils/algod', () => ({
	algodClient: {
		getTransactionParams: () => ({ do: params.get }),
		sendRawTransaction: () => ({ do: params.post })
	},
	algodIndexer: {}
}));
vi.mock('$lib/stores/accounts', () => ({ requireAccountInfo: wallet.account }));
vi.mock('$lib/chain/wallet.svelte', async () => ({
	connectedWallets: (await import('svelte/store')).writable([{ address: PAGE, app: 'pera' }]),
	signTransactions: wallet.sign,
	capturePageSigner: (address: string) => ({ address, walletId: 'pera' })
}));

type FormState = {
	recipients: (Recipient & { id?: number })[];
	isSending: boolean;
	txState: string;
	error: string | null;
	selectedToken?: FungibleTokenType;
};
type Form = {
	handleSend: () => Promise<void>;
	handlePasteModalConfirm: (rows: Recipient[]) => Promise<void>;
	handleTokenChange: (token: FungibleTokenType) => void;
	roundAllDown: () => void;
	addRecipient: () => void;
	removeRecipient: (index: number) => void;
	clearAllRecipients: () => void;
	combineRecipients: (method: 'sum') => void;
	handleRetryFailedTransactions: () => void;
	state: () => FormState;
};

// Vitest has no DOM here, so the real component is compiled for the server. Its own handleSend and
// state are handed out, and each state is drawn by its real template.
async function loadModal() {
	const source = readFileSync(new URL('./SendTokenModal.svelte', import.meta.url), 'utf8');
	const seeded = source.replace(
		'</script>',
		`	({ recipients = recipients, isSending, txState, error, selectedToken = selectedToken } = testSeed);
			testForm = {
				handleSend, handlePasteModalConfirm, handleTokenChange, roundAllDown,
				addRecipient, removeRecipient, clearAllRecipients, combineRecipients,
				handleRetryFailedTransactions,
				state: () => ({ recipients, isSending, txState, error, selectedToken })
			};
		</script>`
	);
	const code = compile(seeded, { generate: 'server', filename: 'SendTokenModal.svelte' }).js.code;
	const modules: Record<string, unknown> = {};
	for (const [, id] of code.matchAll(/^(?:import|\} from)\b[^'"\n]*['"]([^'"]+)['"];$/gm)) {
		modules[id] = await import(/* @vite-ignore */ id);
	}
	const context = createContext({
		exports: {},
		require: (id: string) => modules[id],
		console: { error: vi.fn() },
		Error,
		AbortController,
		TextEncoder,
		testSeed: undefined as Partial<FormState> | undefined,
		testForm: undefined as Form | undefined
	});
	runInContext(
		ts.transpileModule(code, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText,
		context
	);
	return (state: Partial<FormState>) => {
		context.testSeed = state;
		const { body } = render(context.exports.default, {
			props: {
				open: true,
				accountAddress: PAGE,
				tokens: [],
				token: { type: 'native', symbol: 'VOI', decimals: 6, balance: 9e6, name: 'Voi' },
				onTokenSent: () => {}
			}
		});
		return { html: body.replace(/<!--[\s\S]*?-->/g, ''), form: context.testForm! };
	};
}

// A control is disabled by its own attribute or by a disabled fieldset around it.
function isDisabled(html: string, control: RegExp) {
	const at = html.search(control);
	expect(at, `${control} is in the form`).toBeGreaterThan(-1);
	const disabled = /\sdisabled(?:=""|(?=[\s>]))/;
	const own = html.slice(at).match(/^<[^>]*>/)![0];
	const fieldset = html.slice(0, at).match(/<fieldset\b[^>]*>(?![\s\S]*<\/fieldset>)/)?.[0] ?? '';
	return disabled.test(own) || disabled.test(fieldset);
}
const button = (label: string) =>
	new RegExp(`<button\\b[^>]*>(?:(?!</button>)[\\s\\S])*\\b${label}\\s*</button>`);
const amount = /<input\b[^>]*type="number"[^>]*>/;
const locks = (html: string) => ({
	amount: isDisabled(html, amount),
	add: isDisabled(html, button('Add Another Recipient')),
	bulk: isDisabled(html, button('Set All')),
	cancel: isDisabled(html, button('Cancel'))
});

test('locks the recipients while a send is in progress and unlocks them after it fails', async () => {
	let failPreparation!: (reason: Error) => void;
	params.get.mockReturnValue(new Promise((_, reject) => (failPreparation = reject)));
	const recipient = {
		address: PAGE,
		amount: '1.25',
		note: '',
		info: { balance: 1e6 },
		isLoading: false,
		isValid: true
	} as Recipient;
	const draw = await loadModal();
	const unlocked = { amount: false, add: false, bulk: false, cancel: false };

	const idle = draw({ recipients: [recipient], isSending: false, txState: 'idle', error: null });
	expect(locks(idle.html)).toEqual(unlocked);

	const send = idle.form.handleSend();
	const sending = idle.form.state();
	expect(sending).toMatchObject({ isSending: true, txState: 'building' });
	expect(locks(draw(sending).html)).toEqual({
		amount: true,
		add: true,
		bulk: true,
		cancel: false
	});

	failPreparation(new Error('Node unavailable'));
	await send;
	const failed = idle.form.state();
	expect(failed.error).toBe('Node unavailable');
	const { html } = draw(failed);
	expect(locks(html)).toEqual(unlocked);
	expect(html.match(amount)?.[0]).toContain('value="1.25"');
});

const token = (id: string, decimals: number) =>
	({ type: 'vsa', id, symbol: 'ABC', name: 'ABC', decimals, balance: 1e12 }) as FungibleTokenType;
const ABC = token('7', 2);
const row = (amount: string): Recipient => ({
	address: PAGE,
	amount,
	note: '',
	info: { balance: 1e6, hasOptedIn: true },
	isLoading: false,
	isValid: true
});
const idleForm = (recipients: Recipient[], selectedToken: FungibleTokenType): FormState => ({
	recipients,
	isSending: false,
	txState: 'idle',
	error: null,
	selectedToken
});
const amounts = (html: string) =>
	[...html.matchAll(new RegExp(amount, 'g'))].map(([input]) => input.match(/value="([^"]*)"/)?.[1]);

function acceptPayments() {
	wallet.sign.mockReset().mockResolvedValue(null);
	wallet.account.mockResolvedValue({
		amount: 1000000n,
		minBalance: 100000n,
		pendingRewards: 0n,
		round: 1n,
		status: 'Offline',
		assets: [
			{ assetId: 7n, amount: 0n },
			{ assetId: 8n, amount: 0n }
		]
	});
	params.get.mockResolvedValue({
		fee: 1000,
		minFee: 1000,
		flatFee: true,
		firstValid: 1,
		lastValid: 1000,
		genesisHash: new Uint8Array(32),
		genesisID: 'test'
	});
}

test('two groups with the same payments never reach the wallet', async () => {
	acceptPayments();
	const group = Array.from({ length: 16 }, (_, i) => String(i + 1));
	const draw = await loadModal();
	const { form } = draw(idleForm([...group, ...group].map(row), ABC));
	await form.handleSend();
	expect(wallet.sign).not.toHaveBeenCalled();
	expect(draw(form.state()).html).toContain(
		'Some payments are exact copies of each other, so the network would only accept one of them. Combine them, or give each a different note.'
	);
});

test('imported amounts with too many decimals are only sent once they are rounded down', async () => {
	acceptPayments();
	const draw = await loadModal();
	const { form } = draw(idleForm([{ ...row(''), address: null }], ABC));
	const other = algosdk.generateAccount().addr.toString();
	await form.handlePasteModalConfirm([row('1.239'), { ...row('1.239'), address: other }]);

	const marked = draw(form.state());
	expect(isDisabled(marked.html, button('Send'))).toBe(true);
	expect(amounts(marked.html)).toEqual(['1.239', '1.239']);
	expect(marked.html).toContain('2 amounts have more decimal places than ABC allows.');
	await marked.form.handleSend();
	expect(wallet.sign).not.toHaveBeenCalled();
	expect(isDisabled(marked.html, button('Round all down'))).toBe(false);
	marked.form.roundAllDown();

	const rounded = draw(marked.form.state());
	expect(amounts(rounded.html)).toEqual(['1.23', '1.23']);
	expect(isDisabled(rounded.html, button('Send'))).toBe(false);
	await rounded.form.handleSend();
	const [[transactions]] = wallet.sign.mock.calls[0] as [algosdk.Transaction[][]];
	expect(transactions.map((txn) => txn.assetTransfer?.amount)).toEqual([123n, 123n]);
});

test('a token with fewer decimals marks the amounts that no longer fit', async () => {
	acceptPayments();
	const draw = await loadModal();
	const before = draw(idleForm([row('1.239')], token('8', 6)));
	expect(before.html).not.toContain('decimal place');
	expect(isDisabled(before.html, button('Send'))).toBe(false);

	before.form.handleTokenChange(ABC);
	await vi.waitFor(() => expect(before.form.state().recipients[0].isValid).toBe(true));
	const { html } = draw(before.form.state());
	expect(amounts(html)).toEqual(['1.239']);
	expect(html).toContain('ABC has 2 decimal places.');
	expect(isDisabled(html, button('Use 1.23'))).toBe(false);
	expect(html).toContain('1 amount has more decimal places than ABC allows.');
	expect(isDisabled(html, button('Send'))).toBe(true);
});

test('every way to fill the rows gives each row its own id', async () => {
	acceptPayments();
	const draw = await loadModal();
	const { form }: { form: Form } = draw({
		isSending: false,
		txState: 'idle',
		error: null,
		selectedToken: ABC
	});
	const other = algosdk.generateAccount().addr.toString();
	const ids = (count: number) => {
		const found = form.state().recipients.map(({ id }) => id);
		expect(found).toHaveLength(count);
		expect(found).not.toContain(undefined);
		expect(new Set(found).size).toBe(count);
		return found;
	};

	const [initial] = ids(1);
	form.addRecipient();
	const [first, second] = ids(2);
	expect(first).toBe(initial);
	form.removeRecipient(0);
	expect(ids(1)).toEqual([second]);

	await form.handlePasteModalConfirm([row('1'), row('2')]);
	ids(2);
	await form.handlePasteModalConfirm([row('4'), { ...row('5'), address: other }]);
	const imported = ids(4);
	form.combineRecipients('sum');
	expect(ids(2)).toEqual([imported[0], imported[3]]);
	expect(form.state().recipients.map(({ amount }) => amount)).toEqual(['7', '5']);

	const refusal = `TransactionPool.Remember: transaction ${'A'.repeat(52)}: overspend`;
	params.post.mockRejectedValue(Object.assign(new Error(refusal), { response: { status: 400 } }));
	wallet.sign.mockImplementation(async ([group]: algosdk.Transaction[][]) =>
		group.map((txn) => algosdk.encodeUnsignedSimulateTransaction(txn))
	);
	await form.handleSend();
	form.clearAllRecipients();
	form.handleRetryFailedTransactions();
	ids(2);
	expect(form.state().recipients.map(({ amount }) => amount)).toEqual(['7', '5']);

	form.clearAllRecipients();
	const [cleared] = ids(1);
	form.clearAllRecipients();
	expect(ids(1)).not.toEqual([cleared]);
});

test('the recipient rows are keyed by their id', () => {
	const source = readFileSync(new URL('./SendTokenModal.svelte', import.meta.url), 'utf8');
	expect(source.match(/\{#each [^}]*\}(?=\s*<RecipientRow\s)/)?.[0]).toBe(
		'{#each recipients as recipient, index (recipient.id)}'
	);
});
