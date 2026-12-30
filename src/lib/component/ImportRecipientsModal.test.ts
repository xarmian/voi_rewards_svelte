import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { parse } from 'svelte/compiler';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import algosdk from 'algosdk';
import { decimalToBaseUnits, sumBaseUnits } from '../chain/baseUnits';

const source = readFileSync(new URL('./ImportRecipientsModal.svelte', import.meta.url), 'utf8');
// The ARC-200 holder step that builds recipient amounts lives in this module, beside the filters.
const holderSource = readFileSync(new URL('../utils/arc200Holders.ts', import.meta.url), 'utf8');

const modules = import.meta.glob([
	'../utils/*.ts',
	'../chain/{sendAmounts,baseUnits}.ts',
	'!**/*.test.ts'
]);

interface Row {
	address: string;
	amount: string;
	note?: string;
}

interface TemplateNode {
	type: string;
	name?: string;
	data?: string;
	attributes?: TemplateNode[];
	expression?: { start: number; end: number };
	children?: TemplateNode[];
}

/** The code that the paste box and its Continue button have in the template. */
function pasteArea() {
	const nodes: TemplateNode[] = [];
	const visit = (node: unknown) => {
		if (!node || typeof node !== 'object') return;
		if ('type' in node) nodes.push(node as TemplateNode);
		Object.values(node).forEach(visit);
	};
	visit(parse(source, { modern: false }).html);
	const code = (node: TemplateNode | undefined, name: string) => {
		const attribute = node?.attributes?.find((a) => a.name === name);
		const [value] = (attribute as { value?: TemplateNode[] })?.value ?? [];
		const expression = attribute?.expression ?? value?.expression;
		return expression && source.slice(expression.start, expression.end);
	};
	const box = nodes.find(({ type, name }) => type === 'Element' && name === 'textarea');
	const button = nodes.find(
		({ name, children }) =>
			name === 'Button' && children?.some(({ data }) => data?.trim() === 'Continue')
	);
	return {
		text: code(box, 'value'),
		onPaste: code(box, 'paste'),
		onInput: code(box, 'input'),
		onContinue: code(button, 'click'),
		continueDisabled: code(button, 'disabled')
	};
}

/** Run the component's whole script, with its reactive statements, without a DOM renderer. */
async function openModal() {
	const script = source.split('</script>')[0].replace('<script lang="ts">', '');
	const ast = ts.createSourceFile('modal.ts', script, ts.ScriptTarget.Latest, true);
	const globals: Record<string, unknown> = { algosdk };
	const variables = new Set<string>();
	const body: string[] = [];
	const reactive: ts.LabeledStatement[] = [];
	for (const node of ast.statements) {
		if (ts.isImportDeclaration(node)) {
			const path = (node.moduleSpecifier as ts.StringLiteral).text;
			const load = modules[path.replace('$lib/', '../') + '.ts'];
			const bindings = node.importClause?.namedBindings;
			if (!load || !bindings || !ts.isNamedImports(bindings)) continue;
			const loaded = (await load()) as Record<string, unknown>;
			for (const { name } of bindings.elements) globals[name.text] = loaded[name.text];
		} else if (ts.isLabeledStatement(node)) {
			reactive.push(node);
		} else {
			if (ts.isVariableStatement(node)) {
				node.declarationList.declarations.forEach((d) => variables.add(d.name.getText(ast)));
			}
			body.push(node.getText(ast).replace(/^export let/, 'let'));
		}
	}
	const steps = reactive.map(({ statement }) => {
		const target =
			ts.isExpressionStatement(statement) &&
			ts.isBinaryExpression(statement.expression) &&
			statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
				? statement.expression.left.getText(ast)
				: null;
		if (target && !variables.has(target)) {
			variables.add(target);
			body.push(`let ${target}: any;`);
		}
		return { target, statement };
	});
	// Like Svelte, run a statement when a component variable that it names has changed.
	const flush = steps.map(({ target, statement }) => {
		const reads = new Set<string>();
		const visit = (node: ts.Node) => {
			if (ts.isIdentifier(node) && variables.has(node.text) && node.text !== target) {
				reads.add(node.text);
			}
			ts.forEachChild(node, visit);
		};
		visit(statement);
		return `{ reads: () => [${[...reads]}], run: () => { ${statement.getText(ast)} } }`;
	});
	const code = ts.transpileModule(
		`${body.join('\n')}\nreturn { steps: [${flush}], run: (code: string) => eval(code) };`,
		{ compilerOptions: { target: ts.ScriptTarget.ES2022 }, reportDiagnostics: false }
	).outputText;
	const instance = new Function(...Object.keys(globals), code)(...Object.values(globals)) as {
		steps: { reads: () => unknown[]; run: () => void; last?: unknown[] }[];
		run: (code: string) => unknown;
	};
	function update() {
		for (let pass = 0, changed = true; changed; pass++) {
			if (pass > 20) throw new Error('The reactive statements never settle');
			changed = false;
			for (const step of instance.steps) {
				const now = step.reads();
				if (step.last?.every((value, i) => Object.is(value, now[i]))) continue;
				step.last = now;
				step.run();
				changed = true;
			}
		}
	}
	const imports: Row[][] = [];
	const scope = globalThis as unknown as { confirmImport: (rows: Row[]) => void };
	scope.confirmImport = (rows) =>
		imports.push(rows.map(({ address, amount, note }) => ({ address, amount, note })));
	instance.run('onConfirm = globalThis.confirmImport; decimals = 8');
	update();

	const get = <T>(expression: string) => instance.run(expression) as T;
	const act = async (action: string) => {
		const done = instance.run(action);
		update();
		await Promise.race([done, settle()]);
		update();
	};
	const area = pasteArea();
	const typeInBox = async (value: string) => {
		if (area.text) await act(`${area.text} = ${JSON.stringify(value)}`);
		if (area.onInput) {
			const handler = get<(event: unknown) => void>(`(${area.onInput})`);
			handler({ currentTarget: { value } });
			update();
		}
	};
	return {
		imports,
		typeInBox,
		/** Like a browser, put the pasted text in the box unless the handler prevents that. */
		paste: async (text: string) => {
			let prevented = false;
			const handler = get<(event: unknown) => void>(`(${area.onPaste})`);
			handler(
				Object.assign(new ClipboardEvent('paste'), {
					clipboardData: { getData: () => text },
					preventDefault: () => (prevented = true)
				})
			);
			update();
			await settle();
			update();
			if (!prevented && get('importStep') !== 'preview') {
				await typeInBox(get<string>(area.text!) + text);
			}
		},
		canContinue: () => !get<boolean>(area.continueDisabled!),
		pressContinue: () => act(`(${area.onContinue})()`),
		get,
		act,
		settle: async () => {
			await settle();
			update();
		},
		selectRow: (row: number) => act(`toggleRow(${row})`),
		type: (field: 'Arc200TokenId' | 'CollectionId' | 'RoundNumber', value: string) =>
			act(`handle${field}Change({ target: { value: ${JSON.stringify(value)} } })`),
		leave: (field: 'Arc200TokenId' | 'CollectionId' | 'RoundNumber') => act(`handle${field}Blur()`),
		importAll: () => act('handleConfirm(true)'),
		importSelected: () => act('handleConfirm(false)')
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const [A, B, C, D] = Array.from({ length: 4 }, () => algosdk.generateAccount().addr.toString());

/** Every request waits until the test answers it. */
let requests: { url: string; answer: (body: unknown, ok?: boolean) => void }[] = [];
const request = (part: string) => {
	const index = requests.findIndex(({ url }) => decodeURIComponent(url).includes(part));
	if (index < 0) throw new Error(`No open request for ${part}`);
	return requests.splice(index, 1)[0];
};
const names = (...pairs: [string, string][]) => ({
	results: pairs.map(([name, address]) => ({ name, address }))
});

beforeEach(() => {
	requests = [];
	vi.stubGlobal('ClipboardEvent', class {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal(
		'fetch',
		(url: string) =>
			new Promise((resolve) =>
				requests.push({
					url: String(url),
					answer: (body, ok = true) => resolve({ ok, json: async () => body })
				})
			)
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

// Per-holder imports preserve string amounts for the send path, including the shared holder
// helper, which also accepts numeric callers.
test('per-holder import amounts are coerced to a string', () => {
	const both = `${source}\n${holderSource}`;
	expect(
		both,
		'assign String(amountValue), never amountValue itself, to a recipient amount'
	).not.toMatch(/\bamount\s*=\s*amountValue\s*;/);
	expect(both.match(/\bamount\s*=\s*String\(amountValue\)\s*;/g)).toHaveLength(2);
});

test('import cells show full resolved addresses and explain invalid name kinds', () => {
	expect(source, 'Imported name receivers must never be shortened').not.toMatch(
		/payees\[i\]\.slice\(/
	);
	expect(source).toMatch(/class="[^"]*font-mono[^"]*break-all[^"]*"[^>]*>\s*\{payees\[i\]\}/);
	expect(source).toContain('This name did not resolve to an address.');
	expect(source).toContain('This import takes Voi addresses and .voi names.');
});

test('amount inputs preserve typed strings for validation and multiplication', () => {
	expect(source).not.toContain('bind:value={amountValue}');
});

// --- Who is paid ---

test('a late name answer never replaces the plain addresses of another column', async () => {
	const modal = await openModal();
	await modal.paste(`name,direct,amount\nalice.voi,${A},5\nbob.voi,${B},6`);
	await modal.act('addressColumnIndex = 0');
	const late = request('alice.voi');
	await modal.act('addressColumnIndex = 1');
	late.answer(names(['alice.voi', C], ['bob.voi', D]));
	await modal.settle();
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([
		[A, '5'],
		[B, '6']
	]);
});

test('a late answer for an older source is dropped, also for a name that is in both', async () => {
	const modal = await openModal();
	await modal.paste('alice.voi,5\nbob.voi,6');
	const late = request('alice.voi');
	await modal.paste('bob.voi,1\nalice.voi,2');
	late.answer(names(['alice.voi', C], ['bob.voi', D]));
	await modal.settle();
	expect(modal.get('validRowsCount')).toBe(0);
	request('bob.voi').answer(names(['bob.voi', B], ['alice.voi', A]));
	await modal.settle();
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([
		[B, '1'],
		[A, '2']
	]);
});

test('closing drops a name lookup that is still running', async () => {
	const modal = await openModal();
	await modal.paste('alice.voi,5');
	const late = request('alice.voi');
	await modal.act('handleClose()');
	late.answer(names(['alice.voi', C]));
	await modal.settle();
	expect(modal.get('validRowsCount')).toBe(0);
	await modal.importAll();
	expect(modal.imports).toEqual([]);
});

test('nothing is imported while names are still being looked up', async () => {
	const modal = await openModal();
	await modal.paste(`${A},5\nalice.voi,6`);
	await modal.importAll();
	await modal.act('toggleAllRows()');
	await modal.importSelected();
	expect(modal.imports).toEqual([]);
	expect(
		source.match(/disabled=\{nameLookup\.pending \|\| valid\w*RowsCount === 0\}/g)
	).toHaveLength(2);

	request('alice.voi').answer(names(['alice.voi', C]));
	await modal.settle();
	await modal.importAll();
	expect(modal.imports[0].map((r) => r.address)).toEqual([A, C]);
});

test('names are looked up once per source and column', async () => {
	const modal = await openModal();
	await modal.paste('alice.voi,5\nALICE.voi,6');
	expect(requests.map(({ url }) => url)).toEqual(['https://api.envoi.sh/api/address/alice.voi']);
	request('alice.voi').answer(names(['alice.voi', A]));
	await modal.settle();
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([
		[A, '5'],
		[A, '6']
	]);
	expect(requests).toEqual([]);
});

test('a name whose answer is not an address is no recipient', async () => {
	const modal = await openModal();
	await modal.paste('alice.voi,5\nbob.voi,6\ncarol.voi,7');
	request('alice.voi').answer(names(['alice.voi', 'nonsense'], ['bob.voi', B]));
	await modal.settle();
	expect(modal.get('validRowsCount')).toBe(1);
	await modal.importAll();
	expect(modal.imports[0].map((r) => r.address)).toEqual([B]);
});

test('only the chosen address column decides whether a row counts', async () => {
	const modal = await openModal();
	await modal.paste(`${A},5,${B}\nnobody,6,${C}`);
	await modal.act('addressColumnIndex = 0');
	expect(modal.get('validRowsCount')).toBe(1);
	await modal.act('toggleAllRows()');
	expect(modal.get('validSelectedRowsCount')).toBe(1);
	await modal.importSelected();
	expect(modal.imports[0].map((r) => r.address)).toEqual([A]);
});

test('the counts equal what is imported, for all and for the selected rows', async () => {
	const text = `address,amount\n${A},1\nalice.voi,2\nmissing.voi,3\nnot an address,4\n${B},5`;
	for (const selected of [false, true]) {
		const modal = await openModal();
		await modal.paste(text);
		request('alice.voi').answer(names(['alice.voi', C]));
		await modal.settle();
		for (const row of selected ? [1, 2, 3, 4] : []) await modal.selectRow(row);
		const count = modal.get(selected ? 'validSelectedRowsCount' : 'validRowsCount');
		await (selected ? modal.importSelected() : modal.importAll());
		expect(modal.imports[0].map((r) => r.address)).toEqual(selected ? [C, B] : [A, C, B]);
		expect(count).toBe(modal.imports[0].length);
	}
});

test('a slow file never replaces the source that was chosen after it', async () => {
	const modal = await openModal();
	let finish: (text: string) => void = () => {};
	const slow = { name: 'slow.csv', text: () => new Promise<string>((r) => (finish = r)) };
	(globalThis as unknown as { slowFile: unknown }).slowFile = slow;
	await modal.act('importFile(globalThis.slowFile)');
	await modal.paste(`${A},5`);
	finish(`${B},9`);
	await modal.settle();
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([[A, '5']]);
});

test('a slow file is dropped when an unsupported one is chosen after it', async () => {
	const modal = await openModal();
	let finish: (text: string) => void = () => {};
	const slow = { name: 'slow.csv', text: () => new Promise<string>((r) => (finish = r)) };
	(globalThis as unknown as { slowFile: unknown }).slowFile = slow;
	await modal.act('importFile(globalThis.slowFile)');
	await modal.act(`importFile({ name: 'new.xlsx' })`);
	finish(`${B},9`);
	await modal.settle();
	expect(modal.get('importStep')).toBe('initial');
	expect(modal.get('error')).toMatch(/Excel files are not supported/);
});

// --- Amounts and notes ---

test('CSV imports leave invalid amount cells blank', async () => {
	const modal = await openModal();
	const values = ['1e3', '0x10', '1.000,5', '-1', ' ', '0', '0.5'];
	await modal.paste(values.map((amount) => `${A}\t${amount}\t`).join('\n'));
	await modal.importAll();
	expect(modal.imports[0].map((r) => r.amount)).toEqual(['', '', '', '', '', '', '0.5']);
});

test.each([`address,amount,email\n`, ''])(
	'a text column stays private until it is chosen as the note (header %j)',
	async (header) => {
		const modal = await openModal();
		await modal.paste(`${header}${A},5,ann@example.com\n${B},6,ben@example.com`);
		expect(modal.get('noteColumnIndex')).toBe(-1);
		await modal.importAll();
		expect(modal.imports[0].map((r) => [r.amount, r.note])).toEqual([
			['5', ''],
			['6', '']
		]);

		await modal.paste(`${header}${A},5,ann@example.com`);
		await modal.act('noteColumnIndex = 2');
		await modal.importAll();
		expect(modal.imports[1].map((r) => r.note)).toEqual(['ann@example.com']);
	}
);

test('a column named note is preselected and its first note is kept', async () => {
	const modal = await openModal();
	await modal.paste(`address,amount,note\n${A},5,Wallet refund\n${B},6,Fee refund`);
	expect(modal.get('noteColumnIndex')).toBe(2);
	await modal.importAll();
	expect(modal.imports).toEqual([
		[
			{ address: A, amount: '5', note: 'Wallet refund' },
			{ address: B, amount: '6', note: 'Fee refund' }
		]
	]);
});

test('with several address columns nothing is paid until one is chosen', async () => {
	const modal = await openModal();
	await modal.paste(`from,to,amount\n${A},${B},5`);
	expect(modal.get('validRowsCount')).toBe(0);
	await modal.importAll();
	expect(modal.imports).toEqual([]);
	await modal.act('addressColumnIndex = 1');
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([[B, '5']]);
});

test('one column never serves two purposes', async () => {
	const modal = await openModal();
	await modal.paste(`address,amount,note\n${A},5,${B}`);
	await modal.act('addressColumnIndex = 2');
	expect([modal.get('amountColumnIndex'), modal.get('noteColumnIndex')]).toEqual([1, -1]);
	await modal.act('addressColumnIndex = 1');
	expect(modal.get('amountColumnIndex')).toBe(-1);
	expect(source).toContain('{#if i !== addressColumnIndex && i !== noteColumnIndex}');
	expect(source).toContain('{#if i !== addressColumnIndex && i !== amountColumnIndex}');
});

test('a chosen note column comes with a warning that notes are public', () => {
	expect(source).toMatch(
		/\{#if noteColumnIndex >= 0\}\s*<p[^>]*>\s*Notes are public\. Anyone can read them on the blockchain\.\s*<\/p>/
	);
});

test('JSON fields are read by name, whatever their order', async () => {
	const modal = await openModal();
	await modal.paste(
		JSON.stringify([
			{ address: A, amount: '5', refund: '900' },
			{ refund: '901', amount: '6', address: B },
			{ refund: '902', address: C }
		])
	);
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([
		[A, '5'],
		[B, '6'],
		[C, '']
	]);
});

test('words like wallet, address and amount in a row do not make it a header', async () => {
	const modal = await openModal();
	await modal.paste(`${A},5,Wallet refund\naddress,amount,reason\n${B},6,Fee refund`);
	expect(modal.get('parsedData.length')).toBe(3);
	expect(modal.get('validRowsCount')).toBe(2);
	await modal.importAll();
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([
		[A, '5'],
		[B, '6']
	]);
});

// --- Holders of an ARC-200 token ---

const holders = (...accounts: string[]) => ({
	balances: accounts.map((accountId) => ({
		accountId,
		balance: '100',
		decimals: 0,
		symbol: 'TOK'
	})),
	'total-count': accounts.length
});

test('of two token lookups only the newest one counts, whichever answers last', async () => {
	const modal = await openModal();
	await modal.type('Arc200TokenId', '111');
	await modal.leave('Arc200TokenId');
	await modal.type('Arc200TokenId', '222');
	await modal.leave('Arc200TokenId');
	const older = request('contractId=111');
	request('contractId=222').answer(holders(B));
	await modal.settle();
	older.answer(holders(A, C));
	await modal.settle();
	expect(modal.get('arc200TokenHolders')).toBe(1);
	await modal.act('handleArc200TokenImport()');
	expect(modal.imports[0].map((r) => r.address)).toEqual([B]);
});

test.each([true, false])(
	'an older token lookup neither ends the loading state nor shows its error (ok %s)',
	async (ok) => {
		const modal = await openModal();
		await modal.type('Arc200TokenId', '111');
		await modal.leave('Arc200TokenId');
		await modal.type('Arc200TokenId', '222');
		await modal.leave('Arc200TokenId');
		request('contractId=111').answer(holders(A), ok);
		await modal.settle();
		expect(modal.get('isLoadingArc200TokenInfo')).toBe(true);
		expect(modal.get('arc200TokenError')).toBeNull();
		expect(modal.get('isArc200TokenValid')).toBe(false);
	}
);

test('holders are not imported after the token ID was edited, also before the field is left', async () => {
	const modal = await openModal();
	await modal.type('Arc200TokenId', '111');
	await modal.leave('Arc200TokenId');
	request('contractId=111').answer(holders(A));
	await modal.settle();
	await modal.type('Arc200TokenId', '1112');
	await modal.act('handleArc200TokenImport()');
	expect(modal.imports).toEqual([]);
	await modal.type('Arc200TokenId', '111');
	await modal.act('handleArc200TokenImport()');
	expect(modal.imports[0].map((r) => r.address)).toEqual([A]);
});

test('a token is only imported with its complete list of holders', async () => {
	for (const pages of [15, Infinity]) {
		const modal = await openModal();
		await modal.type('Arc200TokenId', '111');
		await modal.leave('Arc200TokenId');
		let page = 0;
		for (; requests.length > 0 && page < 1000; page++) {
			const next = page + 1 < pages ? { 'next-token': String(page + 1) } : {};
			const account = algosdk.generateAccount().addr.toString();
			request('contractId=111').answer({ ...holders(account), 'total-count': pages, ...next });
			await modal.settle();
		}
		expect(modal.get('arc200Ready')).toBe(pages === 15);
		if (pages === 15) expect(page).toBe(15);
		else expect(modal.get('arc200TokenError')).toMatch(/too many holders/);
	}
});

test('a holder listed on two pages is paid once, and the hidden one is not left out', async () => {
	const modal = await openModal();
	await modal.type('Arc200TokenId', '111');
	await modal.leave('Arc200TokenId');
	// B moved down between the two reads: it comes twice and C, now before it, not at all.
	for (const [first, second] of [
		[holders(A, B), holders(B)],
		[holders(A, C), holders(B)]
	]) {
		request('contractId=111').answer({ ...first, 'total-count': 3, 'next-token': '2' });
		await modal.settle();
		request('next-token=2').answer({ ...second, 'total-count': 3 });
		await modal.settle();
	}
	expect(modal.get('arc200TokenHolders')).toBe(3);
	await modal.act(
		`arc200DistributionType = 'per-holder'; amountValue = '5'; handleArc200TokenImport()`
	);
	expect(modal.imports[0].map((r) => [r.address, r.amount])).toEqual([
		[A, '5'],
		[C, '5'],
		[B, '5']
	]);
});

test('an invalid token ID drops the lookup before it', async () => {
	const modal = await openModal();
	await modal.type('Arc200TokenId', '111');
	await modal.leave('Arc200TokenId');
	await modal.type('Arc200TokenId', 'abc');
	await modal.leave('Arc200TokenId');
	request('contractId=111').answer(holders(A));
	await modal.settle();
	await modal.act('handleArc200TokenImport()');
	expect(modal.imports).toEqual([]);
	expect(modal.get('arc200TokenError')).toBe('Invalid token ID format');
});

// --- Holders of an NFT collection ---

const tokensOf = (...owners: string[]) => ({
	tokens: owners.map((owner, tokenId) => ({ owner, tokenId })),
	'total-count': owners.length
});

async function openCollection(owners: string[], id = '398078') {
	const modal = await openModal();
	await modal.type('CollectionId', id);
	await modal.leave('CollectionId');
	request(`contractId=${id}`).answer(tokensOf(...owners));
	await modal.settle();
	return modal;
}

test('of two collection lookups only the newest one counts, whichever answers last', async () => {
	const modal = await openModal();
	await modal.type('CollectionId', '398078');
	await modal.leave('CollectionId');
	await modal.type('CollectionId', '398079');
	await modal.leave('CollectionId');
	const older = request('contractId=398078');
	request('contractId=398079').answer(tokensOf(B));
	await modal.settle();
	older.answer(tokensOf(A, C));
	await modal.settle();
	expect(modal.get('uniqueOwners')).toBe(1);
});

test('NFT holders are not imported after the collection or round was edited', async () => {
	const modal = await openCollection([A]);
	for (const [field, edited, original] of [
		['CollectionId', '398079', '398078'],
		['RoundNumber', '5', '']
	] as const) {
		await modal.type(field, edited);
		await modal.act('void handleNFTCollectionImport()');
		requests.splice(0).forEach(({ answer }) => answer(tokensOf(A)));
		await modal.settle();
		expect(modal.imports).toEqual([]);
		await modal.type(field, original);
	}
	await modal.act('handleNFTCollectionImport()');
	expect(modal.imports[0].map((r) => r.address)).toEqual([A]);
});

/** Three tokens on two pages: A on the first, B twice on the second. */
async function openTwoPages() {
	const modal = await openModal();
	await modal.type('CollectionId', '398078');
	await modal.leave('CollectionId');
	request('contractId=398078').answer({
		tokens: [{ owner: A, tokenId: '1' }],
		'next-token': '1',
		'total-count': 3
	});
	await modal.settle();
	return modal;
}

test('a total pool is divided over the holders on every page', async () => {
	const modal = await openTwoPages();
	request('next-token=1').answer({
		tokens: [
			{ owner: B, tokenId: '2' },
			{ owner: B, tokenId: '3' }
		],
		'next-token': null,
		'total-count': 3
	});
	await modal.settle();
	await modal.act(`amountType = 'total-pool'; amountValue = '3'; handleNFTCollectionImport()`);
	expect(modal.imports[0].map(({ address, amount }) => [address, Number(amount)])).toEqual([
		[A, 1],
		[B, 2]
	]);
});

test('NFT holders are not imported when a later page fails', async () => {
	const modal = await openTwoPages();
	request('next-token=1').answer({}, false);
	await modal.settle();
	await modal.act('handleNFTCollectionImport()');
	expect(modal.imports).toEqual([]);
});

test('a collection link imports the holders that were shown', async () => {
	const modal = await openModal();
	await modal.type('CollectionId', 'https://nftnavigator.xyz/collection/398078?tab=1');
	await modal.leave('CollectionId');
	request('contractId=398078').answer(tokensOf(A, B, B));
	await modal.settle();
	await modal.act('handleNFTCollectionImport()');
	expect(modal.imports[0].map((r) => r.address)).toEqual([A, B]);
});

test.each(['1e3', '0x10', '1,000', '-1', ' ', '0', '0.00'])(
	'import rejects %j with existing error messages',
	async (amountValue) => {
		const value = JSON.stringify(amountValue);
		const nft = await openCollection([A]);
		await nft.act(`amountType = 'per-nft'; amountValue = ${value}; handleNFTCollectionImport()`);
		expect(nft.get('error')).toBe('Please enter a valid amount');

		const token = await openModal();
		await token.type('Arc200TokenId', '111');
		await token.leave('Arc200TokenId');
		request('contractId=111').answer(holders(A));
		await token.settle();
		for (const [type, message] of [
			['per-holder', 'Please enter a valid amount'],
			['proportional', 'Please enter a valid total amount for the pool']
		]) {
			await token.act(
				`arc200DistributionType = '${type}'; amountValue = ${value}; handleArc200TokenImport()`
			);
			expect(token.get('error')).toBe(message);
		}
		expect([...nft.imports, ...token.imports]).toEqual([]);
	}
);

test.each([
	['0.1', '0.3'],
	['0.0000001', '0.0000003']
])('per-NFT import multiplies %s exactly', async (amountValue, expected) => {
	const modal = await openCollection([A, A, A]);
	await modal.act(
		`amountType = 'per-nft'; amountValue = '${amountValue}'; handleNFTCollectionImport()`
	);
	expect(modal.imports[0].map((r) => r.amount)).toEqual([expected]);
});

test.each([
	['2', 8, [A, B, B], ['0.66666666', '1.33333333']],
	['1', 8, [A, B, C], ['0.33333333', '0.33333333', '0.33333333']],
	['10', 0, [A, A, A, B, B, B, C], ['4', '4', '1']]
])(
	'total NFT pool %s at %i decimals rounds each holder down once',
	async (amountValue, decimals, owners, expected) => {
		const modal = await openCollection(owners);
		await modal.act(
			`decimals = ${decimals}; amountType = 'total-pool'; amountValue = '${amountValue}'; handleNFTCollectionImport()`
		);
		const amounts = modal.imports[0].map((r) => r.amount);
		expect(amounts).toEqual(expected);
		expect(sumBaseUnits(amounts, 8)).toBeLessThanOrEqual(decimalToBaseUnits(amountValue, 8));
	}
);

test('typed text waits for Continue, and only a paste into an empty box is read at once', async () => {
	const modal = await openModal();
	await modal.typeInBox(A[0]);
	expect(modal.get('importStep')).toBe('initial');
	await modal.typeInBox(' \n');
	expect(modal.canContinue()).toBe(false);
	await modal.typeInBox(`${A},1\n`);
	expect(modal.canContinue()).toBe(true);
	await modal.paste(`${B},2`);
	expect(modal.get('importStep')).toBe('initial');
	await modal.pressContinue();
	expect(modal.get('importStep')).toBe('preview');
	await modal.importAll();
	expect(modal.imports[0]).toMatchObject([
		{ address: A, amount: '1' },
		{ address: B, amount: '2' }
	]);

	const empty = await openModal();
	await empty.paste(`${A},1`);
	expect(empty.get('importStep')).toBe('preview');
});
