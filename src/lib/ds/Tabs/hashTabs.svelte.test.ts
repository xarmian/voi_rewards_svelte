import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { canFixByRegistering, type BlockRewardStatus } from '$lib/rewards/blockRewardStatus';
import { parse, compileModule } from 'svelte/compiler';
// Runtime required by the compiler output below, rather than handwritten rune internals.
const client = await vi.importActual('svelte/internal/client');
const { flushSync, untrack } = await vi.importActual<typeof import('svelte')>('svelte');
import { afterEach, expect, it, vi } from 'vitest';
import { createHashTabs } from './hashTabs.svelte';
import { WALLET_TABS } from './hash';
const hooks = vi.hoisted(() => ({
	mounts: [] as (() => (() => void) | void)[],
	navigations: [] as (() => void)[]
}));
vi.mock('svelte', () => ({
	tick: async () => {},
	onMount: (fn: () => (() => void) | void) => hooks.mounts.push(fn)
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: { state: {} } }));
vi.mock('$app/navigation', () => ({
	afterNavigate: (fn: () => void) => hooks.navigations.push(fn),
	replaceState: vi.fn((hash: string) => {
		window.location.hash = hash;
	})
}));
afterEach(() => {
	vi.unstubAllGlobals();
	hooks.mounts = [];
	hooks.navigations = [];
});
it('follows navigation from owner contracts to a hashless contract and back', () => {
	const location = new URL('https://example.test/wallet/O#contracts');
	vi.stubGlobal('window', { location, addEventListener: vi.fn(), removeEventListener: vi.fn() });
	const dispose = $effect.root(() => {
		const tabs = createHashTabs({ ids: WALLET_TABS });
		const cleanups = hooks.mounts.map((mount) => mount());
		expect(tabs.current).toBe('contracts');
		location.href = 'https://example.test/wallet/C';
		hooks.navigations.forEach((navigate) => navigate());
		expect(tabs.current).toBe('overview');
		location.href = 'https://example.test/wallet/O#contracts';
		hooks.navigations.forEach((navigate) => navigate());
		expect(tabs.current).toBe('contracts');
		location.href = 'https://example.test/wallet/X#epochs';
		hooks.navigations.forEach((navigate) => navigate());
		expect(tabs.current).toBe('rewards');
		cleanups.forEach((cleanup) => cleanup?.());
	});
	dispose();
});

function mockWindow(hash = '') {
	const location = new URL('https://example.test/wallet/O' + hash);
	const listeners: Record<string, () => void> = {};
	vi.stubGlobal('window', {
		location,
		matchMedia: () => ({ matches: true }),
		addEventListener: (type: string, listener: () => void) => (listeners[type] = listener),
		removeEventListener: vi.fn()
	});
	return {
		location,
		change(hash: string) {
			location.hash = hash;
			listeners.hashchange();
		},
		navigate() {
			hooks.navigations.forEach((navigate) => navigate());
		}
	};
}

it('reveals only the latest request once and keeps panel focus for unhandled hashes', async () => {
	const { change, navigate, location } = mockWindow('#consensus');
	const focus = vi.fn();
	const reveal = vi.fn((hash: string) => hash === '#go-online');
	const dispose = $effect.root(() => {
		createHashTabs({
			ids: WALLET_TABS,
			reveal,
			panel: () => ({ focus }) as unknown as HTMLElement
		});
		const cleanups = hooks.mounts.map((mount) => mount());
		return () => cleanups.forEach((cleanup) => cleanup?.());
	});
	try {
		change('#go-online');
		navigate();
		await vi.waitFor(() => expect(location.hash).toBe('#overview'));
		expect(reveal.mock.calls).toEqual([['#go-online']]);
		change('#go-online');
		await vi.waitFor(() => expect(location.hash).toBe('#overview'));
		expect(reveal.mock.calls).toEqual([['#go-online'], ['#go-online']]);
		expect(focus).not.toHaveBeenCalled();
		change('#holdings');
		await vi.waitFor(() => expect(focus).toHaveBeenCalledWith({ preventScroll: true }));
		expect(reveal).toHaveBeenLastCalledWith('#holdings');
	} finally {
		dispose();
	}
});

// Compile the page's real effects, tab options and reveal handler with a stand-in for the details element.
function pageNodePanel(hash = '') {
	const navigation = mockWindow(hash);
	const consensus = { focus: vi.fn(), scrollIntoView: vi.fn() };
	const goto = vi.fn();
	const source = readFileSync('src/routes/(site)/wallet/[...id]/+page.svelte', 'utf8');
	const ast = parse(source, { modern: true });
	const code = (node: unknown) => {
		const { start, end } = node as { start: number; end: number };
		return source.slice(start, end);
	};
	const statements = ast.instance!.content.body.map(code);
	const effects = statements.filter(
		(line) => line.startsWith('$effect(') && line.includes('showNode')
	);
	expect(effects, 'page must keep the automatic and hash opening effects').toHaveLength(2);
	const declarations = statements.filter((line) =>
		/^(?:let|const|function) (?:tabs|consensusHashes|showNode|goOnline|nodeAddress|autoOpened|viewOwner|revealConsensus|openNodeHealth)\b/.test(
			line
		)
	);
	const script = `function createPanel() {
		const panel = undefined;
		let walletId = $state('O'), parentWalletId = $state(null), snapshot = $state(null);
		const ownerLookup = 'ok', snapshotMatches = true;
		let yours = $state(true);
		${declarations.join('\n')}
		${effects.join('\n')}
		return {
			get open() { return showNode; },
			get requested() { return goOnline; },
			openNodeHealth,
			setSigner(value) { yours = value; },
			collapse() { showNode = false; },
			load(address, status, parent) {
				walletId = address;
				parentWalletId = parent;
				snapshot = { owner: { health: { eligibility: { status } } } };
			}
		};
	}`;
	const compiled = compileModule(ts.transpile(script, { target: ts.ScriptTarget.ES2022 }), {
		filename: 'consensus.svelte.js',
		generate: 'client'
	}).js.code;
	const create = runInNewContext(
		compiled.replace(/import \* as \$ from ['"]svelte\/internal\/client['"];?/, '') +
			'\n createPanel',
		{
			$: client,
			untrack,
			createHashTabs,
			WALLET_TABS,
			canFixByRegistering,
			consensus,
			goto,
			window
		}
	);
	let panel!: {
		open: boolean;
		requested: boolean;
		openNodeHealth: (event: Partial<MouseEvent>) => void;
		setSigner: (value: boolean) => void;
		collapse: () => void;
		load: (address: string, status: BlockRewardStatus, parent?: string) => void;
	};
	const dispose = $effect.root(() => {
		panel = create();
		const cleanups = hooks.mounts.map((mount) => mount());
		return () => cleanups.forEach((cleanup) => cleanup?.());
	});
	flushSync();
	return { ...navigation, consensus, goto, panel, dispose };
}

const offline: BlockRewardStatus = {
	registered: false,
	reasons: [{ code: 'offline', text: 'Offline' }]
};
const registered: BlockRewardStatus = { registered: true, reasons: [] };

it('opens automatically once per offline main account without moving focus or requesting registration', () => {
	const { panel, consensus, change, dispose } = pageNodePanel();
	try {
		expect(panel.open).toBe(false);
		flushSync(() => panel.load('O', offline));
		expect(panel.open).toBe(true);
		expect(panel.requested).toBe(false);
		expect(consensus.focus).not.toHaveBeenCalled();
		expect(consensus.scrollIntoView).not.toHaveBeenCalled();
		flushSync(panel.collapse);
		flushSync(() => panel.load('O', offline));
		flushSync(() => change('#rewards'));
		flushSync(() => change('#overview'));
		expect(panel.open).toBe(false);
		flushSync(() => panel.load('Y', offline));
		expect(panel.open).toBe(true);
	} finally {
		dispose();
	}
});

it('keeps registered accounts and contract pages collapsed', () => {
	const { panel, dispose } = pageNodePanel();
	try {
		flushSync(() => panel.load('Y', offline));
		expect(panel.open).toBe(true);
		flushSync(() => panel.load('O', registered));
		expect(panel.open).toBe(false);
		flushSync(() => panel.load('C', offline, 'O'));
		expect(panel.open).toBe(false);
	} finally {
		dispose();
	}
});

it('opens and focuses consensus without requesting the dialog, including on another route', async () => {
	const { panel, consensus, change, navigate, location, dispose } = pageNodePanel();
	try {
		change('#consensus');
		flushSync();
		expect(panel.open).toBe(true);
		await vi.waitFor(() => expect(location.hash).toBe('#overview'));
		expect(consensus.focus).toHaveBeenCalledWith({ preventScroll: true });
		expect(consensus.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' });
		expect(panel.requested).toBe(false);
		flushSync(panel.collapse);
		expect(panel.open).toBe(false);
		location.href = 'https://example.test/wallet/Y#consensus';
		navigate();
		flushSync();
		expect(panel.open).toBe(true);
		await vi.waitFor(() => expect(consensus.focus).toHaveBeenCalledTimes(2));
		expect(panel.requested).toBe(false);
	} finally {
		dispose();
	}
});

it('navigates for every plain click on See node health, so the router cannot ignore a repeat', () => {
	const { panel, goto, dispose } = pageNodePanel();
	const source = readFileSync('src/routes/(site)/wallet/[...id]/+page.svelte', 'utf8');
	expect(source).toContain(
		'onclick={transitionWarning === viewOwner ? openNodeHealth : undefined}'
	);
	try {
		for (let click = 1; click <= 2; click++) {
			const preventDefault = vi.fn();
			panel.openNodeHealth({ preventDefault });
			expect(preventDefault).toHaveBeenCalledOnce();
			expect(goto).toHaveBeenCalledTimes(click);
			expect(goto).toHaveBeenLastCalledWith('#consensus', { noScroll: true, keepFocus: true });
		}
		const preventDefault = vi.fn();
		panel.openNodeHealth({ preventDefault, ctrlKey: true });
		expect(preventDefault).not.toHaveBeenCalled();
		expect(goto).toHaveBeenCalledTimes(2);
	} finally {
		dispose();
	}
});

it('consumes a read-only go-online request and lets a fresh request open registration', async () => {
	const { panel, consensus, change, location, dispose } = pageNodePanel('#go-online');
	try {
		flushSync(() => panel.setSigner(false));
		await vi.waitFor(() => expect(location.hash).toBe('#overview'));
		expect(panel.open).toBe(true);
		expect(consensus.focus).toHaveBeenCalledTimes(1);
		expect(consensus.scrollIntoView).toHaveBeenCalledOnce();
		flushSync(() => panel.setSigner(true));
		expect(panel.requested).toBe(false);
		change('#go-online');
		await vi.waitFor(() => expect(panel.requested).toBe(true));
		// Focused before the dialog opens, so closing it returns here.
		expect(consensus.focus).toHaveBeenCalledTimes(2);
	} finally {
		dispose();
	}
});

it('focuses the panel after a user hash change without scrolling the page', async () => {
	const focus = vi.fn();
	const { change } = mockWindow('#overview');
	const dispose = $effect.root(() => {
		createHashTabs({ ids: WALLET_TABS, panel: () => ({ focus }) as unknown as HTMLElement });
		hooks.mounts.forEach((mount) => mount());
	});
	change('#holdings');
	await new Promise((resolve) => setTimeout(resolve));
	expect(focus).toHaveBeenCalledTimes(1);
	expect(focus).toHaveBeenCalledWith({ preventScroll: true });
	dispose();
});
