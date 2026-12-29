import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';

const source = readFileSync(new URL('./ManageApprovalsModal.svelte', import.meta.url), 'utf8');
const approval = {
	contractId: 7,
	owner: 'OWNER',
	spender: 'SPENDER',
	amount: '5',
	timestamp: 1,
	round: 1,
	transactionId: 'tx'
};

function modal(fetchOutgoingApprovals: ReturnType<typeof vi.fn>) {
	const context = createContext({
		Error,
		fetchOutgoingApprovals,
		console: { error: vi.fn() },
		token: { id: '7', type: 'arc200' },
		walletId: 'OWNER',
		isLoading: false,
		isRefreshing: false,
		latestLoad: 0,
		approvalError: null,
		loadFailed: false,
		outgoingApprovals: [approval]
	});
	const functions = ['loadApprovals', 'refreshApprovals'].map(
		(name) => source.match(new RegExp(`\\t(?:async )?function ${name}\\([^]*?\\n\\t\\}`))?.[0]
	);
	for (const body of functions) expect(body, 'Extract the handler from the modal').toBeDefined();
	runInContext(
		ts.transpileModule(functions.join('\n'), {
			compilerOptions: { target: ts.ScriptTarget.ES2022 }
		}).outputText,
		context
	);
	return {
		context,
		load: () => runInContext('loadApprovals()', context) as Promise<void>,
		retry: () => runInContext('refreshApprovals()', context) as Promise<void>
	};
}

// The list area: loading, then the failure, then the empty answer, then the rows.
const listArea =
	source.match(/\{#if isLoading\}([^]*?)\{:else\}\s*<div class="space-y-4/)?.[1] ?? '';

test('a failed lookup shows the error state with Retry, not the empty state', async () => {
	const m = modal(vi.fn().mockRejectedValue(new Error('Failed to fetch outgoing approvals')));
	await m.load();
	expect(m.context.loadFailed).toBe(true);
	expect(m.context.outgoingApprovals).toEqual([]);
	expect(m.context.isLoading).toBe(false);
	const failure = listArea.match(/\{:else if loadFailed\}([^]*?)\{:else if/)?.[1];
	expect(failure, 'The failure branch precedes the empty state').toBeDefined();
	expect(failure).toContain("Approvals couldn't be loaded.");
	expect(failure).toMatch(/<button[^>]*on:click=\{refreshApprovals\}[^>]*>\s*Retry\s*<\/button>/);
	expect(failure).not.toContain('No approvals found');
});

test('a successful empty answer shows the empty state only', async () => {
	const m = modal(vi.fn().mockResolvedValue([]));
	await m.load();
	expect(m.context.loadFailed).toBe(false);
	expect(m.context.outgoingApprovals).toEqual([]);
	expect(listArea).toMatch(
		/\{:else if loadFailed\}[^]*\{:else if outgoingApprovals\.length === 0\}\s*<p[^>]*>\s*No approvals found for this token\./
	);
});

test('Retry after a failure loads the list', async () => {
	const fetch = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed'));
	fetch.mockResolvedValueOnce([approval, { ...approval, contractId: 8, transactionId: 'other' }]);
	const m = modal(fetch);
	await m.load();
	expect(m.context.loadFailed).toBe(true);
	await m.retry();
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(m.context.loadFailed).toBe(false);
	expect(m.context.outgoingApprovals).toEqual([approval]);
});
