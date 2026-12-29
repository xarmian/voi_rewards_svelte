import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { expect, test, vi } from 'vitest';
import type { Recipient } from '$lib/types/recipients';
// Loads the component's imports before the test starts, so they don't count against its timeout.
import './SendTokenModal.svelte';

const params = vi.hoisted(() => ({ get: vi.fn() }));
const PAGE = vi.hoisted(() => 'A'.repeat(52) + 'Y5HFKQ');
vi.mock('$lib/utils/algod', () => ({
	algodClient: { getTransactionParams: () => ({ do: params.get }) },
	algodIndexer: {}
}));
vi.mock('$lib/stores/accounts', () => ({ requireAccountInfo: () => new Promise(() => {}) }));
vi.mock('$lib/chain/wallet.svelte', async () => ({
	connectedWallets: (await import('svelte/store')).writable([{ address: PAGE, app: 'pera' }]),
	signTransactions: vi.fn(),
	capturePageSigner: (address: string) => ({ address, walletId: 'pera' })
}));

type FormState = {
	recipients: Recipient[];
	isSending: boolean;
	txState: string;
	error: string | null;
};
type Form = { handleSend: () => Promise<void>; state: () => FormState };

// Vitest has no DOM here, so the real component is compiled for the server. Its own handleSend and
// state are handed out, and each state is drawn by its real template.
async function loadModal() {
	const source = readFileSync(new URL('./SendTokenModal.svelte', import.meta.url), 'utf8');
	const seeded = source.replace(
		'</script>',
		`	({ recipients, isSending, txState, error } = testSeed);
			testForm = { handleSend, state: () => ({ recipients, isSending, txState, error }) };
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
		testSeed: undefined as FormState | undefined,
		testForm: undefined as Form | undefined
	});
	runInContext(
		ts.transpileModule(code, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText,
		context
	);
	return (state: FormState) => {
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
