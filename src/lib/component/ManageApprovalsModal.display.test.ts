import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import { readable } from 'svelte/store';
import { render } from 'svelte/server';
import { expect, test, vi } from 'vitest';
import { baseUnitsToDecimal } from '$lib/chain/sendAmounts';
import ManageApprovalsModal from './ManageApprovalsModal.svelte';

vi.mock('$lib/utils/arc200', () => ({
	arc200Approve: vi.fn(),
	arc200RevokeApproval: vi.fn(),
	fetchOutgoingApprovals: vi.fn(() => new Promise(() => {}))
}));
vi.mock('$lib/chain/wallet.svelte', () => ({
	connectedWallets: readable([{ address: 'OWNER', app: 'pera', walletId: 'pera' }]),
	signTransactions: vi.fn(),
	capturePageSigner: vi.fn()
}));

const source = readFileSync(new URL('./ManageApprovalsModal.svelte', import.meta.url), 'utf8');

function token(decimals: number, balance: number, balanceRaw?: string) {
	return {
		id: '7',
		name: 'Token',
		symbol: 'TOK',
		balance,
		balanceRaw,
		decimals,
		verified: false,
		imageUrl: '',
		value: 0,
		type: 'arc200' as const
	};
}

// The approval rows render after an async load, so their amount formatter runs here on its own.
function formatter() {
	const body = source.match(/\tfunction formatTokenAmount\([^]*?\n\t\}/)?.[0];
	expect(body, 'Extract formatTokenAmount from the actual modal').toBeDefined();
	const context = createContext({ baseUnitsToDecimal, BigInt, Math, Error });
	runInContext(
		ts.transpileModule(body!, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
		context
	);
	return (amount: unknown, decimals: number) =>
		runInContext('formatTokenAmount', context)(amount, decimals) as string;
}

for (const decimals of [0, 1]) {
	test(`a ${decimals}-decimal token renders its balance line without throwing`, () => {
		const { body } = render(ManageApprovalsModal, {
			props: { open: true, token: token(decimals, 12345), walletId: 'OWNER' }
		});
		const expected = decimals === 0 ? '12,345' : '1,234.5';
		expect(body).toMatch(new RegExp(`Your balance: ${expected}\\s+TOK`));
	});

	test(`a ${decimals}-decimal approval row amount formats from base units`, () => {
		const format = formatter();
		const row = source.match(/Amount:<\/span>[^]*?\{formatTokenAmount\(([^)]*\)?)\s*,/)?.[1];
		expect(row, 'Approval rows convert the base-unit string with BigInt').toBe(
			'BigInt(approval.amount)'
		);
		expect(format(BigInt('98765'), decimals)).toBe(decimals === 0 ? '98,765' : '9,876.5');
	});
}

test('the balance line uses the exact base-unit balance', () => {
	const { body } = render(ManageApprovalsModal, {
		props: {
			open: true,
			token: token(6, 9007199254740992, '9007199254740993123456'),
			walletId: 'OWNER'
		}
	});
	expect(body).toMatch(/Your balance: 9,007,199,254,740,993\.123456\s+TOK/);
});

test('approval amounts above 2^53 keep every digit', () => {
	expect(formatter()(BigInt('123456789012345678901'), 6)).toBe('123,456,789,012,345.678901');
});
