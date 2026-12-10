import { readFileSync } from 'node:fs';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import ts from 'typescript';
import { beforeEach, expect, test, vi } from 'vitest';
import { render } from 'svelte/server';

// The calculator and node panel: no epoch read starts and no epoch figure shows.
const mocks = vi.hoisted(() => ({
	supply: vi.fn(),
	account: vi.fn(),
	price: vi.fn()
}));
vi.mock('$lib/stores/accounts', () => ({
	requireAccountInfo: mocks.account,
	getAccountInfo: mocks.account,
	getSupplyInfo: mocks.supply
}));
vi.mock('$lib/stores/price', async () => {
	const { writable } = await import('svelte/store');
	return {
		fetchVoiPrice: mocks.price,
		voiPrice: writable({ price: 0.001, error: null, lastUpdated: null })
	};
});
import { createReadSource } from '$lib/wallet/read';
import { loadCalculatorBalance, loadCalculatorPrice } from '$lib/wallet/calculator';
import CalculatorComponent from '$lib/component/CalculatorComponent.svelte';
import CalculatorPage from '../../routes/(site)/calculator/+page.svelte';

beforeEach(() => {
	vi.clearAllMocks();
	mocks.supply.mockResolvedValue({ 'online-money': 1e12 });
	mocks.account.mockResolvedValue({ amount: 1e9 });
	mocks.price.mockResolvedValue(undefined);
});

const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ');

test('the calculator shows the stake, price and real-time block rewards, and no epoch estimate', () => {
	for (const walletAddress of [undefined, 'Y']) {
		const html = render(CalculatorComponent, { props: { walletAddress } }).body;
		const shown = text(html);
		for (const gone of [
			'Your estimated rewards',
			'View Reward Schedule',
			'Download CSV',
			'Monthly node cost',
			'Cost and price'
		])
			expect(shown).not.toContain(gone);
		expect(shown).not.toMatch(/epoch/i);
		expect(shown).toContain('Your stake');
		expect(html).toContain('aria-label="Price"');
		expect(html).toMatch(/<h2 class="text-h2">Price<\/h2>/);
		for (const control of ['Custom', 'Refresh price']) expect(shown).toContain(control);
		expect(html).toContain('id="estimated-block-rewards-heading"');
		// With no node cost field or price alert above it, the price block opens without a rule.
		expect(html).not.toContain('class="space-y-3 border-t border-line pt-4"');
	}
});

test('the calculator keeps a disclaimer worded for the block rewards estimate', () => {
	for (const walletAddress of [undefined, 'Y']) {
		const html = render(CalculatorComponent, { props: { walletAddress } }).body;
		const shown = text(html);
		for (const line of [
			'* Calculations assume current network conditions.',
			'* Actual rewards may vary based on network participation and other factors.',
			'* This tool is for entertainment purposes only. It is not financial advice.',
			'Market price timestamp unavailable.'
		])
			expect(shown.split(line)).toHaveLength(2);
		expect(shown).not.toContain('weekly compounding');
		expect(shown).not.toContain('rates may vary');
		// The disclaimer follows the block rewards estimate it qualifies.
		const clean = html.replace(/<!--[\s\S]*?-->/g, '');
		expect(clean.indexOf('* Calculations assume')).toBeGreaterThan(
			clean.indexOf('aria-labelledby="estimated-block-rewards-heading"')
		);
	}
});

test('the calculator page describes the real-time block rewards estimate', () => {
	const shown = text(render(CalculatorPage).body);
	expect(shown).toContain(
		'Estimate your real-time block rewards at your chosen stake and VOI price.'
	);
	expect(shown).not.toContain('node rewards and costs');
});

/** CalculatorComponent's readers and changeAddress, evaluated with the real loaders. */
function calculatorScript() {
	const source = readFileSync(
		new URL('../component/CalculatorComponent.svelte', import.meta.url),
		'utf8'
	);
	const script = source.split('<script lang="ts">')[1].split('</script>')[0];
	const ast = ts.createSourceFile('component.ts', script, ts.ScriptTarget.Latest, true);
	const names = ['balanceReader', 'priceReader'];
	const wanted = ast.statements.filter(
		(node) =>
			(ts.isVariableStatement(node) &&
				node.declarationList.declarations.some(
					(d) => ts.isIdentifier(d.name) && names.includes(d.name.text)
				)) ||
			(ts.isFunctionDeclaration(node) && node.name?.text === 'changeAddress')
	);
	expect(wanted).toHaveLength(3);
	const code = wanted.map((node) => ts.transpile(node.getText(ast))).join('\n');
	const context = {
		createReadSource,
		loadCalculatorBalance,
		loadCalculatorPrice,
		applyBalance: () => {}
	};
	return (statement: string) => runInNewContext(`${code}\n${statement}`, context);
}

test('the calculator reads only the balance and the price', async () => {
	const run = calculatorScript();
	run('changeAddress("Y")');
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(mocks.account).toHaveBeenCalledWith('Y', { force: false });
	expect(mocks.price).toHaveBeenCalled();
	expect(mocks.supply).not.toHaveBeenCalled();
});

const nodeSource = readFileSync(
	new URL('../component/NodeComponent.svelte', import.meta.url),
	'utf8'
);

/** NodeComponent's script with controlled dependencies, as consensusData.test runs it. */
function nodeScript(dependencies: Record<string, unknown>) {
	const script = nodeSource
		.split('<script lang="ts">')[1]
		.split('</script>')[0]
		.replace(/^\s*import .*;$/gm, '')
		.replace(/export let /g, 'let ');
	const context = createContext({
		console: { log() {}, error() {} },
		browser: false,
		onMount() {},
		...dependencies
	});
	runInContext(
		ts.transpileModule(script, {
			compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
		}).outputText,
		context
	);
	return (code: string) => runInContext(code, context);
}

test('the node panel loads its consensus data', async () => {
	const run = nodeScript({
		getSupplyInfo: async () => ({ 'online-money': 1_000_000 }),
		getAccountInfo: async () => ({ amount: 100 })
	});
	await run('walletId = "A"; fetchNodeData()');
	expect(run('consensusError')).toBe(false);
	expect(run('loading')).toBe(false);
	expect(run('balance')).toBe(100);
});

test('the node panel shows no reward figure or APR row', () => {
	const markup = nodeSource.split('</script>').slice(1).join('</script>');
	expect(markup).not.toMatch(/estimatedRewardsPer|Approx APR|\bVOI\b/);
});
