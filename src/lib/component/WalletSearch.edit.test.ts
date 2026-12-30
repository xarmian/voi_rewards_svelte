import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import algosdk from 'algosdk';
import { debounce } from 'lodash-es';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { decimalToBaseUnits } from '../chain/baseUnits';
import { nextLookupId, tokenKey } from '../chain/recipientInfo';
import { roundDownIfCut } from '../chain/sendAmounts';

// There is no DOM runner, so the whole script of each component runs in a VM and the handlers are
// read from the markup. Reactive statements run until nothing changes, as the framework does.
type Context = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const search = read('./WalletSearch.svelte');
const row = read('./RecipientRow.svelte');
const approvals = read('./ManageApprovalsModal.svelte');
const send = read('./SendTokenModal.svelte');

function runComponent(source: string, props: Context, bound: Record<string, [Context, string]>) {
	const script = source.match(/<script lang="ts">([^]*?)<\/script>/)![1];
	const ast = ts.createSourceFile('component.ts', script, ts.ScriptTarget.Latest, true);
	const reactive: string[] = [];
	const body: string[] = [];
	const context: Context = createContext({ ...props });
	for (const [name, [parent, key]] of Object.entries(bound)) {
		Object.defineProperty(context, name, {
			get: () => parent[key],
			set: (value) => (parent[key] = value)
		});
	}
	for (const node of ast.statements) {
		if (ts.isImportDeclaration(node)) continue;
		if (ts.isLabeledStatement(node) && node.label.text === '$') {
			reactive.push(node.statement.getText(ast));
		} else if (ts.isVariableStatement(node)) {
			for (const { name, initializer } of node.declarationList.declarations) {
				const key = name.getText(ast);
				if (key in props || key in bound) continue;
				body.push(`${key} = ${initializer?.getText(ast) ?? 'undefined'};`);
			}
		} else {
			body.push(node.getText(ast));
		}
	}
	const js = (code: string) =>
		ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	runInContext(js(body.join('\n')), context);
	const updates = js(reactive.join('\n'));
	const update = () => {
		for (let i = 0; i < 3; i++) runInContext(updates, context);
	};
	update();
	return { context, update, run: (code: string) => runInContext(js(code), context) };
}

const account = () => algosdk.generateAccount().addr.toString();
const [ALICE, BOB, CAROL, WALLET] = [account(), account(), account(), account()];
const wrongChecksum = ALICE.slice(0, -2) + (ALICE.endsWith('AA') ? 'BA' : 'AA');
const hit = (name: string, address: string) => ({ name, address, metadata: {}, cached: true });

let destroys: (() => void)[] = [];
beforeEach(() => {
	vi.useFakeTimers();
	destroys = [];
});
afterEach(() => {
	destroys.forEach((destroy) => destroy());
	vi.useRealTimers();
});
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function searchField(
	props: Context,
	bound: Record<string, [Context, string]> = {},
	parentUpdate = () => {}
) {
	const requests: { text: string; answer: (results: unknown[]) => Promise<void> }[] = [];
	const names = Promise.withResolvers<unknown[]>();
	const storage = new Map<string, string>(Object.entries(props.stored ?? {}));
	const toast = vi.fn();
	const listeners: Record<string, (event: unknown) => void> = {};
	const mounts: (() => void)[] = [];
	const field = runComponent(
		search,
		{
			algosdk,
			debounce,
			nextId: 0,
			console,
			window: {},
			document: {
				addEventListener: (type: string, listener: () => void) => (listeners[type] = listener),
				removeEventListener: () => {}
			},
			localStorage: {
				getItem: (key: string) => storage.get(key) ?? null,
				setItem: (key: string, value: string) => storage.set(key, value),
				removeItem: (key: string) => storage.delete(key)
			},
			onMount: (callback: () => void) => mounts.push(callback),
			onDestroy: (callback: () => void) => destroys.push(callback),
			toast: { push: toast },
			$connectedWallets: [],
			searchEnvoi: (text: string) => {
				const { promise, resolve } = Promise.withResolvers<unknown[]>();
				requests.push({
					text,
					answer: async (results) => {
						resolve(results);
						await settle();
						update();
					}
				});
				return promise;
			},
			getEnvoiNames: () => names.promise,
			...props
		},
		bound
	);
	const update = () => {
		parentUpdate();
		field.update();
	};
	const { context, run } = field;
	context.componentElement = { contains: (target: unknown) => target === 'inside' };
	mounts.forEach((mount) => mount());
	update();
	const input = search.match(/<input\b[^]*?\/>/)![0];
	const setter = input.match(/bind:value=\{\(\) => searchText, (\w+)\}/)?.[1];
	const click = input.match(/on:click=\{([^]*?)\}\s*on:blur/)?.[1];
	return {
		context,
		update,
		requests,
		storage,
		toast,
		names: async (results: unknown[]) => {
			names.resolve(results);
			await settle();
			update();
		},
		shown: () => context.addressList.map((result: { name: string }) => result.name),
		status: () => context.statusText,
		type(text: string) {
			run(`${setter}(${JSON.stringify(text)})`);
			update();
		},
		press(key: string) {
			context.event = { key, preventDefault() {}, stopPropagation() {} };
			run('handleKeydown(event)');
			update();
		},
		click() {
			run(`(${click})()`);
			update();
			listeners.click({ target: 'inside' });
			update();
		},
		clickOutside() {
			listeners.click({ target: 'outside' });
			update();
		},
		clear() {
			run('clearSearchText()');
			update();
			listeners.click({ target: 'inside' });
			update();
		},
		pick(index: number) {
			const handler = search.match(/on:click=\{\(\) => (\w+\(result[^]*?\))\}/)![1];
			context.result = context.addressList[index];
			context.index = index;
			run(handler);
			update();
		},
		submitButton() {
			run(search.match(/aria-label="Search wallet"\s*on:click=\{\(\) => ([^}]*)\}/)![1]);
			update();
			listeners.click({ target: 'inside' });
			update();
		}
	};
}

// The attributes a parent really passes to the field.
function fieldIn(source: string, parent: ReturnType<typeof runComponent>, textKey: string) {
	const tag = source.match(/<WalletSearch\b[^]*?\/>/)![0];
	const props: Context = {};
	for (const name of ['onEdit', 'onSubmit']) {
		props[name] = parent.run(`(${tag.match(new RegExp(`${name}=\\{([^\\n]*)\\}\\n`))![1]})`);
	}
	for (const [, name, value] of tag.matchAll(/(\w+)=\{(true|false)\}/g)) {
		props[name] = value === 'true';
	}
	expect(tag).toContain(`bind:searchText={${textKey}}`);
	return (extra: Context = {}) =>
		searchField({ ...props, ...extra }, { searchText: [parent.context, textKey] }, parent.update);
}

function sendRow(address: string | null = null, extra: Context = {}) {
	const recipient = {
		address,
		amount: '1',
		note: '',
		info: address ? { balance: 5, hasOptedIn: true } : null,
		isLoading: false,
		isValid: !!address
	};
	const parent = runComponent(
		row,
		{
			recipient,
			index: 0,
			isLastRecipient: true,
			selectedToken: { type: 'native', symbol: 'VOI', decimals: 6 },
			maxAmount: '10',
			decimals: 6,
			onRemove: vi.fn(),
			onAmountChange: vi.fn(),
			onNoteChange: vi.fn(),
			onError: vi.fn(),
			decimalToBaseUnits,
			roundDownIfCut,
			nextLookupId,
			tokenKey,
			onMount: vi.fn(),
			onDestroy: vi.fn(),
			console,
			loadRecipientInfo: async () => ({ status: 'loaded', info: { balance: 7, hasOptedIn: true } })
		},
		{}
	);
	const field = fieldIn(row, parent, 'recipientText')(extra);
	const canSubmit = send.match(/\$: canSubmit =([^]*?);\n\n\t\$:/)![1];
	return {
		...field,
		recipient,
		text: () => parent.context.recipientText,
		setFromOutside(next: string | null) {
			Object.assign(recipient, {
				address: next,
				isValid: !!next,
				info: next ? { balance: 5, hasOptedIn: true } : null
			});
			field.update();
		},
		// Who a press on Send would pay, or null while Send is disabled.
		async paid() {
			await settle();
			field.update();
			const enabled = runInContext(
				canSubmit,
				createContext({
					recipients: [recipient],
					selectedToken: { type: 'native' },
					isNativeToken: () => true,
					isARC200Token: () => false,
					isValidTotalAmount: true,
					decimalsError: null,
					isSending: false
				})
			);
			return enabled ? recipient.address : null;
		}
	};
}

function spender(address = '', extra: Context = {}) {
	const parent = runComponent(
		approvals,
		{
			algosdk,
			open: false,
			token: { id: '1', type: 'arc200', name: 'T', symbol: 'T', decimals: 6 },
			walletId: WALLET,
			$connectedWallets: [],
			pageAccountState: () => ({ state: 'yours' }),
			createEventDispatcher: () => vi.fn(),
			onMount: vi.fn(),
			onDestroy: vi.fn(),
			createTrackingDeps: vi.fn(),
			algodClient: {},
			algodIndexer: {},
			console
		},
		{}
	);
	parent.context.spenderAddress = address;
	parent.context.spenderText = address;
	parent.context.approvalAmount = '1';
	const field = fieldIn(approvals, parent, 'spenderText')(extra);
	const disabled = approvals.match(
		/on:click=\{handleCreateApproval\}[^]*?disabled=\{([^]*?)\}\s*>/
	)![1];
	return {
		...field,
		text: () => parent.context.spenderText,
		setFromOutside(next: string | null) {
			parent.context.spenderAddress = next ?? '';
			parent.context.spenderText = next ?? '';
			field.update();
		},
		// Who a press on Create Approval would approve, or null while it is disabled.
		async paid() {
			await settle();
			return parent.run(`(${disabled})`) ? null : parent.context.spenderAddress;
		}
	};
}

describe.each([
	['a recipient', sendRow],
	['the spender of an approval', spender]
])('%s', (_, open) => {
	test('one deleted character ends an address set before the field was opened', async () => {
		const field = open(ALICE);
		expect(await field.paid()).toBe(ALICE);
		field.type(ALICE.slice(0, -1));
		expect(await field.paid()).toBeNull();
		field.type(BOB);
		expect(await field.paid()).toBe(BOB);
		expect(field.text()).toBe(BOB);
	});

	test('one deleted character ends an address set from outside later', async () => {
		const field = open();
		field.setFromOutside(ALICE);
		expect(field.text()).toBe(ALICE);
		expect(await field.paid()).toBe(ALICE);
		field.type(ALICE.slice(1));
		expect(await field.paid()).toBeNull();
		field.type(BOB);
		expect(await field.paid()).toBe(BOB);
	});

	test('Enter never takes a suggestion of an earlier text', async () => {
		const field = open();
		field.type('ali');
		await settle(300);
		await field.requests[0].answer([hit('alice.voi', ALICE)]);
		expect(field.shown()).toEqual(['alice.voi']);

		field.type('bob');
		expect(field.shown()).toEqual([]);
		expect(field.status()).toBe('Searching…');
		field.press('Enter');
		await settle(150);
		field.press('Enter');
		await settle(150);
		expect(field.requests.map((request) => request.text)).toEqual(['ali', 'bob']);
		field.press('Enter');
		expect(await field.paid()).toBeNull();
		expect(field.toast).not.toHaveBeenCalled();

		await field.requests[1].answer([hit('bob.voi', BOB), hit('bobby.voi', CAROL)]);
		expect(field.status()).toBe('');
		field.press('Enter');
		expect(field.text()).toBe('bob.voi');
		expect(await field.paid()).toBe(BOB);
	});

	test('only the answer for the text in the field is used', async () => {
		const field = open();
		field.type('ali');
		await settle(300);
		field.type('bob');
		await settle(300);
		await field.requests[1].answer([hit('bob.voi', BOB)]);
		await field.requests[0].answer([hit('alice.voi', ALICE)]);
		expect(field.shown()).toEqual(['bob.voi']);
		field.press('Enter');
		expect(await field.paid()).toBe(BOB);
	});

	test('an old answer is dropped when the same text is typed again', async () => {
		const field = open();
		field.type('ali');
		await settle(300);
		field.type('al');
		field.type('ali');
		await field.requests[0].answer([hit('alice.voi', ALICE)]);
		expect(field.shown()).toEqual([]);
		expect(field.status()).toBe('Searching…');
	});

	test('58 characters with a wrong checksum are no address', async () => {
		const field = open();
		field.type(wrongChecksum);
		field.press('Enter');
		expect(await field.paid()).toBeNull();
		await settle(300);
		await field.requests[0].answer([]);
		expect(field.status()).toMatch(/isn't a valid address/);
		field.press('Enter');
		expect(field.toast).toHaveBeenCalledExactlyOnceWith('Invalid address');
		expect(await field.paid()).toBeNull();
	});

	test('a pasted address may have spaces around it', async () => {
		const field = open();
		field.type(` ${ALICE}\n`);
		expect(field.text()).toBe(ALICE);
		expect(await field.paid()).toBe(ALICE);
	});

	test('a click into a filled field changes and starts nothing', async () => {
		const byAddress = open(ALICE);
		byAddress.click();
		await settle(1000);
		expect(byAddress.requests).toEqual([]);
		expect(await byAddress.paid()).toBe(ALICE);

		const byName = open();
		byName.type('bob');
		await settle(300);
		await byName.requests[0].answer([hit('bob.voi', BOB)]);
		byName.press('Enter');
		byName.click();
		await settle(1000);
		byName.press('Enter');
		expect(byName.requests).toHaveLength(1);
		expect(byName.toast).not.toHaveBeenCalled();
		expect(await byName.paid()).toBe(BOB);
	});

	test('a change from outside drops the search that was waiting', async () => {
		const field = open();
		field.type('ali');
		await settle(300);
		field.setFromOutside(BOB);
		await field.requests[0].answer([hit('alice.voi', ALICE)]);
		expect(field.shown()).toEqual([]);
		field.press('Enter');
		expect(await field.paid()).toBe(BOB);
	});
});

describe('late answers', () => {
	const ends: [string, (field: ReturnType<typeof sendRow>) => void][] = [
		['Escape', (field) => field.press('Escape')],
		['a click outside', (field) => field.clickOutside()],
		['Clear', (field) => field.clear()],
		['unmount', () => destroys.forEach((destroy) => destroy())],
		['a full address', (field) => field.type(BOB)]
	];
	test.each(ends)('stay closed after %s, in the pause and during the request', async (_, end) => {
		const inPause = sendRow();
		inPause.type('ali');
		await settle(100);
		end(inPause);
		await settle(1000);
		expect(inPause.requests).toEqual([]);

		const inRequest = sendRow();
		inRequest.type('ali');
		await settle(300);
		end(inRequest);
		await inRequest.requests[0].answer([hit('alice.voi', ALICE)]);
		expect(inRequest.shown()).toEqual([]);
		expect(inRequest.status()).toBe('');
	});

	test('names of connected wallets fill the list they were asked for and no other', async () => {
		const wallets = { $connectedWallets: [{ address: WALLET, name: 'Mine' }] };
		const open = sendRow(null, wallets);
		open.click();
		expect(open.shown()).toEqual(['Mine']);
		await open.names([hit('mine.voi', WALLET)]);
		expect(open.shown()).toEqual(['mine.voi']);
		open.press('Enter');
		expect(await open.paid()).toBe(WALLET);

		const moved = sendRow(null, wallets);
		moved.click();
		moved.type('min');
		await settle(300);
		await moved.requests[0].answer([hit('minty.voi', WALLET)]);
		await moved.names([hit('mine.voi', WALLET)]);
		expect(moved.shown()).toEqual(['minty.voi']);

		const closed = sendRow(null, wallets);
		closed.click();
		closed.press('Escape');
		await closed.names([hit('mine.voi', WALLET)]);
		expect(closed.shown()).toEqual([]);
	});
});

test('a click takes the suggestion clicked, not the one highlighted', async () => {
	const field = sendRow();
	field.type('b');
	await settle(300);
	await field.requests[0].answer([hit('alice.voi', ALICE), hit('bob.voi', BOB)]);
	field.press('ArrowDown');
	field.pick(1);
	expect(field.text()).toBe('bob.voi');
	expect(await field.paid()).toBe(BOB);
});

test('Enter takes the highlighted suggestion', async () => {
	const field = sendRow();
	field.type('b');
	await settle(300);
	await field.requests[0].answer([hit('alice.voi', ALICE), hit('bob.voi', BOB)]);
	field.press('ArrowUp');
	field.press('Enter');
	expect(await field.paid()).toBe(BOB);
});

test('an answer with nothing says so', async () => {
	const field = sendRow();
	field.type('nobody');
	await settle(300);
	await field.requests[0].answer([]);
	expect(field.status()).toMatch(/^No wallet found/);
	expect(search).toContain('<p class="sr-only" role="status">{statusText}</p>');
});

test('Clear and an emptied field leave no recipient', async () => {
	for (const empty of ['clear', 'type'] as const) {
		const field = sendRow(ALICE);
		field[empty]('');
		expect(field.text()).toBe('');
		expect(field.recipient).toMatchObject({ address: null, info: null, isValid: false });
	}
});

describe('a page that opens a wallet', () => {
	test('opens it by name, by address and from the button', async () => {
		const onSubmit = vi.fn();
		const field = searchField({ onSubmit });
		field.type('bob');
		await settle(300);
		await field.requests[0].answer([hit('bob.voi', BOB)]);
		field.press('Enter');
		expect(onSubmit.mock.lastCall?.[0]).toBe(BOB);
		expect(field.context.searchText).toBe('');
		expect(field.storage.get('searchText')).toBe(BOB);

		field.type(ALICE);
		expect(onSubmit.mock.lastCall?.[0]).toBe(ALICE);
		expect(field.context.searchText).toBe('');
		expect(onSubmit).toHaveBeenCalledTimes(2);
	});

	test('searches a name that the page filled in', async () => {
		const onSubmit = vi.fn();
		const field = searchField({ onSubmit, stored: { searchText: 'bob.voi' } });
		field.click();
		await settle(300);
		await field.requests[0].answer([hit('bob.voi', BOB)]);
		field.press('Enter');
		expect(onSubmit.mock.calls.map((call) => call[0])).toEqual([BOB]);
	});

	test.each(['Enter', 'button'])('opens the stored wallet with %s, not with a click', (way) => {
		const onSubmit = vi.fn();
		const field = searchField({ onSubmit, stored: { searchText: ALICE } });
		expect(field.context.searchText).toBe(ALICE);
		field.click();
		expect(onSubmit).not.toHaveBeenCalled();
		if (way === 'Enter') field.press('Enter');
		else field.submitButton();
		expect(onSubmit.mock.calls.map((call) => call[0])).toEqual([ALICE]);
	});
});

test('the picked-name avatar only shows while the input still holds the picked name', () => {
	expect(search).toMatch(
		/\$: pickedShown =\s*pickedResult && searchText === pickedResult\.name \? pickedResult : null;/
	);
	expect(search).toContain('{#if pickedShown}');
	expect(search).toContain('style:padding-left={pickedShown ?');
	expect(search).not.toMatch(/\{#if pickedResult\}|style:padding-left=\{pickedResult/);
});
