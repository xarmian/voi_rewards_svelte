import { readFileSync } from 'node:fs';
import { runInContext } from 'node:vm';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { decimalToBaseUnits } from '$lib/chain/baseUnits';
import { isDecimalAmount } from '$lib/chain/sendAmounts';
import { signingHarness } from './pageSigningHarness';

const source = readFileSync(new URL('./ManageApprovalsModal.svelte', import.meta.url), 'utf8');

// The real handler and the real amount parser, with the send path's own amount helpers.
function approve(amount: string, decimals: number) {
	const h = signingHarness('ManageApprovalsModal', 'handleCreateApproval', 'Y');
	const parser = source.match(/\tfunction parseTokenAmount\([^]*?\n\t\}/)?.[0];
	expect(parser, 'Extract parseTokenAmount from the actual modal').toBeDefined();
	Object.assign(h.context, { decimalToBaseUnits, isDecimalAmount, BigInt, Math });
	runInContext(
		ts.transpileModule(parser!, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
		h.context
	);
	const arc200Approve = vi.fn().mockResolvedValue({ status: 'confirmed', txId: 'tx' });
	Object.assign(h.context, { arc200Approve, approvalAmount: amount, tokenDecimals: decimals });
	return { h, arc200Approve, done: h.run() as Promise<void> };
}

test.each([
	['0.29', 2, 29n],
	['1,000.5', 6, 1000500000n],
	['12,345,678', 0, 12345678n],
	['1.10', 1, 11n],
	['42', 0, 42n]
])('%s at %i decimals approves %s base units', async (amount, decimals, units) => {
	const { h, arc200Approve, done } = approve(amount, decimals);
	await done;
	expect(arc200Approve).toHaveBeenCalledOnce();
	expect(arc200Approve.mock.calls[0][2]).toBe(units);
	expect(h.context.approvalError).toBeNull();
});

test.each([
	['0.291', 2],
	['1.5', 0],
	['0', 6],
	['0.00', 2],
	['abc', 6],
	['1e3', 6],
	['-1', 6],
	[',', 6],
	// A comma is only a thousands separator: '1,5' (a decimal comma) must never sign 15.
	['1,5', 6],
	['1,2', 0],
	['1,0000', 0],
	['1,000,00', 0],
	[',100', 0],
	['100,', 0],
	['1,000.5,0', 6]
])('%s at %i decimals is refused in the form and never signed', async (amount, decimals) => {
	const { h, arc200Approve, done } = approve(amount, decimals);
	await done;
	expect(arc200Approve).not.toHaveBeenCalled();
	expect(h.context.approvalError).toBe('Invalid amount');
	expect(h.context.isApproving).toBe(false);
});
