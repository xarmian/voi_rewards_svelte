import { runInContext } from 'node:vm';
import ts from 'typescript';
import { readable } from 'svelte/store';
import { render } from 'svelte/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as store from '$lib/chain/pendingApprovals';
import { handlerSource, signingHarness } from './pageSigningHarness';
import ManageApprovalsModal from './ManageApprovalsModal.svelte';

vi.mock('$lib/utils/arc200', () => ({
	arc200Approve: vi.fn(),
	arc200RevokeApproval: vi.fn(),
	fetchOutgoingApprovals: vi.fn(() => new Promise(() => {}))
}));
vi.mock('$lib/chain/wallet.svelte', () => ({
	connectedWallets: readable([{ address: 'Y', app: 'pera', walletId: 'pera' }]),
	signTransactions: vi.fn(),
	capturePageSigner: vi.fn()
}));
vi.mock('$lib/chain/sendAndConfirm', async (original) => ({
	...(await original<typeof import('$lib/chain/sendAndConfirm')>()),
	trackPending: vi.fn(() => new Promise(() => {}))
}));

const values = new Map<string, string>();
const setItem = vi.fn();
beforeEach(() => {
	values.clear();
	setItem.mockImplementation((key: string, value: string) => void values.set(key, value));
	vi.stubGlobal('localStorage', {
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem,
		removeItem: (key: string) => void values.delete(key)
	});
	// A revoke that couldn't be saved is kept in memory, also from one test to the next.
	for (const { txId } of store.loadPendingApprovals('Y')) store.removePendingApproval('Y', txId);
});
afterEach(() => vi.unstubAllGlobals());

type Hooks = { beforeSend(pending: { txId: string; lastValid: number }): void };

// The real handler over the real records. The node takes every change and its answer is lost.
function modal(name: 'handleCreateApproval' | 'handleRevokeApproval', txId: string) {
	const h = signingHarness('ManageApprovalsModal', name, 'Y');
	const sign = vi.fn().mockResolvedValue([[1]]);
	const submitted = vi.fn();
	const submit = async (sign: (txns: unknown[]) => Promise<unknown>, hooks: Hooks) => {
		await sign(['transaction']);
		hooks.beforeSend({ txId, lastValid: 95 });
		submitted();
		return { status: 'pending', txId, lastValid: 95 };
	};
	Object.assign(h.context, {
		...store,
		signTransactions: sign,
		arc200Approve: (...args: unknown[]) =>
			submit(args[4] as Parameters<typeof submit>[0], args[5] as Hooks),
		arc200RevokeApproval: (...args: unknown[]) =>
			submit(args[3] as Parameters<typeof submit>[0], args[4] as Hooks),
		trackers: new Map(),
		trackRecord: vi.fn(),
		destroyed: false
	});
	runInContext(
		ts.transpileModule(handlerSource('ManageApprovalsModal', ['syncPending']), {
			compilerOptions: { target: ts.ScriptTarget.ES2022 }
		}).outputText,
		h.context
	);
	return { ...h, sign, submitted, run: h.run as () => Promise<void> };
}

function rendered(): string {
	const token = {
		id: '1',
		name: 'Token',
		symbol: 'TOK',
		balance: 5,
		decimals: 0,
		verified: false,
		imageUrl: '',
		value: 0,
		type: 'arc200' as const
	};
	return render(ManageApprovalsModal, { props: { open: true, token, walletId: 'Y' } })
		.body.replace(/<!--.*?-->/g, '')
		.replace(/\s+/g, ' ');
}

test('a pending grant is not a failure, and a second grant to that spender is refused unsigned', async () => {
	const first = modal('handleCreateApproval', 'GRANT');
	await first.run();
	expect(first.submitted).toHaveBeenCalledOnce();
	expect(first.context.approvalError).toBeNull();
	expect(first.context.approvalSuccess).toBe(false);
	expect(first.context.spenderAddress).toBe('');
	expect(first.context.pendingApprovals).toEqual([
		expect.objectContaining({ wallet: 'Y', tokenId: '1', spender: 'SPENDER', txId: 'GRANT' })
	]);
	const body = rendered();
	expect(body).toMatch(/Unconfirmed changes.*Approval of 1 TOK.*SPENDER.*Existing Approvals/);
	expect(body).toContain('This was sent but is not confirmed yet, and it may still take effect.');

	const second = modal('handleCreateApproval', 'SECOND');
	await second.run();
	expect(second.sign).not.toHaveBeenCalled();
	expect(second.context.approvalError).toBe(second.context.unconfirmedMessage);

	const other = modal('handleCreateApproval', 'OTHER');
	other.context.spenderAddress = 'OTHER-SPENDER';
	await other.run();
	expect(other.submitted).toHaveBeenCalledOnce();
});

test('a revoke is still signed and sent while the grant is pending, also when saving it fails', async () => {
	await modal('handleCreateApproval', 'GRANT').run();
	const saved = modal('handleRevokeApproval', 'REVOKE-1');
	await saved.run();
	expect(saved.sign).toHaveBeenCalledOnce();
	expect(saved.submitted).toHaveBeenCalledOnce();

	setItem.mockImplementation(() => {
		throw new Error('quota');
	});
	const unsaved = modal('handleRevokeApproval', 'REVOKE-2');
	await unsaved.run();
	expect(unsaved.sign).toHaveBeenCalledOnce();
	expect(unsaved.submitted).toHaveBeenCalledOnce();
	expect(unsaved.context.approvalError).toBeNull();
	expect(
		unsaved.context.pendingApprovals.map((record: store.PendingApproval) => record.txId).sort()
	).toEqual(['GRANT', 'REVOKE-1', 'REVOKE-2']);
});

const GRANT: store.PendingApproval = {
	wallet: 'Y',
	tokenId: '1',
	spender: 'SPENDER',
	kind: 'grant',
	amount: '1',
	txId: 'GRANT',
	lastValid: 95,
	createdAt: 1
};
const savedIds = () => store.loadPendingApprovals('Y').map((record) => record.txId);

// The helper as it answers a refusal by the node, or a beforeSend hook that throws.
function answering(m: ReturnType<typeof modal>, status: 'rejected' | 'pending', txId: string) {
	m.context.arc200Approve = async (...args: unknown[]) => {
		await (args[4] as (txns: unknown[]) => Promise<unknown>)(['transaction']);
		try {
			(args[5] as Hooks).beforeSend({ txId, lastValid: 95 });
		} catch (error) {
			return { status: 'not-sent', error: (error as Error).message };
		}
		m.submitted();
		return { status, txId, lastValid: 95, error: 'overspend' };
	};
	return m;
}

test('a grant that the node refused leaves no record, so it can be made again', async () => {
	const m = answering(modal('handleCreateApproval', 'GRANT'), 'rejected', 'GRANT');
	await m.run();
	expect(m.submitted).toHaveBeenCalledOnce();
	expect(m.context.approvalError).toBe('overspend');
	expect(savedIds()).toEqual([]);
});

test('a grant is not sent when another tab sent one meanwhile, or when it cannot be saved', async () => {
	const raced = answering(modal('handleCreateApproval', 'SECOND'), 'pending', 'SECOND');
	raced.sign.mockImplementation(async () => {
		store.addPendingApproval(GRANT);
		return [[1]];
	});
	await raced.run();
	expect(raced.sign).toHaveBeenCalledOnce();
	expect(raced.submitted).not.toHaveBeenCalled();
	expect(raced.context.approvalError).toBe(raced.context.unconfirmedMessage);
	expect(savedIds()).toEqual(['GRANT']);

	values.clear();
	setItem.mockImplementation(() => {
		throw new Error('quota');
	});
	const unsaved = answering(modal('handleCreateApproval', 'GRANT'), 'pending', 'GRANT');
	await unsaved.run();
	expect(unsaved.submitted).not.toHaveBeenCalled();
	expect(unsaved.context.approvalError).toContain('nothing was sent');
});

test('tracking removes a record once it is settled, and never when it was stopped', async () => {
	const track = async (status: string, stop = false) => {
		values.clear();
		store.addPendingApproval(GRANT);
		const m = modal('handleCreateApproval', 'UNUSED');
		const trackers = new Map<string, AbortController>();
		Object.assign(m.context, {
			trackers,
			trackingDeps: {},
			expiredApprovals: [],
			trackPending: async () => {
				if (stop) trackers.get('GRANT')?.abort();
				return { status };
			}
		});
		runInContext(
			ts.transpileModule(handlerSource('ManageApprovalsModal', ['trackRecord']), {
				compilerOptions: { target: ts.ScriptTarget.ES2022 }
			}).outputText,
			m.context
		);
		m.context.record = GRANT;
		await runInContext('trackRecord(record)', m.context);
		return { left: savedIds(), expired: m.context.expiredApprovals.length };
	};
	expect(await track('confirmed')).toEqual({ left: [], expired: 0 });
	expect(await track('expired')).toEqual({ left: [], expired: 1 });
	expect(await track('pending')).toEqual({ left: ['GRANT'], expired: 0 });
	expect(await track('confirmed', true)).toEqual({ left: ['GRANT'], expired: 0 });
});
