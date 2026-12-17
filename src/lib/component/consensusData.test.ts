import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';

// Exercise the component scripts with controlled dependencies, without a browser or live APIs.
function componentScript(name: string, dependencies: Record<string, unknown>) {
	const source = readFileSync(new URL(`./${name}.svelte`, import.meta.url), 'utf8');
	const script = source
		.split('<script lang="ts">')[1]
		.split('</script>')[0]
		.replace(/^\s*import .*;$/gm, '')
		.replace(/export let /g, 'let ');
	const context = createContext({
		console: { log() {}, error() {} },
		browser: false,
		onMount() {},
		onDestroy() {},
		config: { proposalApiBaseUrl: '/proposals' },
		AbortSignal,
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

const supply = { 'online-money': 1_000_000 };

test('node reports a failed read as an error, logs it and stops loading', async () => {
	const logged: unknown[][] = [];
	const run = componentScript('NodeComponent', {
		console: { log() {}, error: (...args: unknown[]) => void logged.push(args) },
		getSupplyInfo: async () => supply,
		getAccountInfo: async () => {
			throw new Error('algod down');
		}
	});
	await run('walletId = "A"; fetchNodeData()');
	assert.equal(run('loading'), false);
	assert.equal(run('consensusError'), true);
	assert.equal(logged.length, 1);
	assert.equal(logged[0][0], 'Failed to fetch node data:');
});

test('fetchNodeData never calls getConsensusInfo', async () => {
	let consensusCalls = 0;
	const run = componentScript('NodeComponent', {
		getSupplyInfo: async () => supply,
		getAccountInfo: async () => ({ amount: 100 }),
		getConsensusInfo: async () => {
			consensusCalls++;
			throw new Error('walletDetails must not be read');
		}
	});
	await run('walletId = "A"; fetchNodeData()');
	assert.equal(consensusCalls, 0);
	assert.equal(run('consensusError'), false);
	assert.equal(run('loading'), false);
	assert.equal(run('balance'), 100);
});

for (const state of ['yours', 'read-only'] as const) {
	test(`a go-online request is used once for a ${state} account`, () => {
		const source = readFileSync(new URL('./NodeComponent.svelte', import.meta.url), 'utf8');
		const reaction = source.match(/\$: if \(goOnline\) \{[\s\S]*?\n\t\}/)?.[0];
		assert.ok(reaction);
		const run = componentScript('NodeComponent', {
			$connectedWallets: [],
			pageAccountState: () => ({ state })
		});
		run(`goOnline = true; ${reaction}`);
		assert.equal(run('goOnline'), false);
		assert.equal(run('showRegisterVoteKey'), state === 'yours');
		run(`showRegisterVoteKey = false; ${reaction}`);
		assert.equal(run('showRegisterVoteKey'), false);
	});
}

const stages = ['supply', 'account'] as const;
for (const stage of stages) {
	for (const fails of [false, true]) {
		test(`a late wallet A ${stage} ${fails ? 'failure' : 'result'} cannot overwrite wallet B`, async () => {
			const pending = Promise.withResolvers<unknown>();
			const reached = Promise.withResolvers<void>();
			let paused = false;
			const result = (at: string, value: unknown) => {
				if (at === stage && !paused) {
					paused = true;
					reached.resolve();
					return pending.promise;
				}
				return Promise.resolve(value);
			};
			const run = componentScript('NodeComponent', {
				getSupplyInfo: () => result('supply', supply),
				getAccountInfo: (wallet: string) =>
					result('account', { amount: wallet === 'B' ? 200 : 100 })
			});
			const first = run('walletId = "A"; fetchNodeData()');
			await reached.promise;
			await run('walletId = "B"; fetchNodeData()');
			if (fails) pending.reject(new Error('wallet A failed'));
			else
				pending.resolve(
					{
						supply,
						account: { amount: 100 }
					}[stage]
				);
			await first;
			assert.equal(run('balance'), 200);
			assert.equal(run('accountInfo.amount'), 200);
			assert.equal(run('consensusError'), false);
			assert.equal(run('loading'), false);
		});
	}
}

test('a new wallet clears old account data and an obsolete request cannot stop its spinner', async () => {
	const first = Promise.withResolvers<unknown>();
	const second = Promise.withResolvers<unknown>();
	let calls = 0;
	const run = componentScript('NodeComponent', {
		getSupplyInfo: () => (++calls === 1 ? first.promise : second.promise)
	});
	const a = run('walletId = "A"; fetchNodeData()');
	const b = run('accountInfo = { amount: 100 }; balance = 100; walletId = "B"; fetchNodeData()');
	assert.equal(run('accountInfo'), undefined);
	assert.equal(run('balance'), 0);
	first.resolve(null);
	await a;
	assert.equal(run('loading'), true);
	assert.equal(run('consensusError'), false);
	second.resolve(null);
	await b;
	assert.equal(run('loading'), false);
	assert.equal(run('consensusError'), true);
});
