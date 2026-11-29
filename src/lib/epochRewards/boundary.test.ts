import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { expect, test } from 'vitest';

const root = new URL('../../../', import.meta.url).pathname;
const moduleDir = 'src/lib/epochRewards/';

function files(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
	});
}

const sources = files(join(root, 'src'))
	.filter((file) => /\.(ts|js|svelte)$/.test(file))
	.map((file) => ({ path: relative(root, file), text: readFileSync(file, 'utf8') }));
const isTest = (path: string) => /\.test\.ts$/.test(path);
const outside = sources.filter(({ path }) => !path.startsWith(moduleDir));

function specifiers(text: string): string[] {
	return [
		...text.matchAll(/\bfrom\s*(['"])([^'"]+)\1/g),
		...text.matchAll(/\bimport\s*\(?\s*(['"])([^'"]+)\1/g),
		...text.matchAll(/\bvi\.(?:mock|doMock)\(\s*(['"])([^'"]+)\1/g)
	].map((match) => match[2]);
}

/** A relative specifier that lands in the module, rewritten as its `$lib/epochRewards` form. */
function normalize(path: string, spec: string): string {
	if (!spec.startsWith('.')) return spec;
	const target = relative(root, resolve(root, dirname(path), spec)).replace(
		/\.(ts|js|svelte)$/,
		''
	);
	if (target === moduleDir.slice(0, -1) || target === `${moduleDir}index`)
		return '$lib/epochRewards';
	return target.startsWith(moduleDir)
		? `$lib/epochRewards/${target.slice(moduleDir.length)}`
		: spec;
}

test('relative imports into the module are checked like $lib ones', () => {
	expect(normalize('src/lib/home/x.ts', '../epochRewards/headline')).toBe(
		'$lib/epochRewards/headline'
	);
	expect(normalize('src/routes/(site)/x.svelte', '../../lib/epochRewards')).toBe(
		'$lib/epochRewards'
	);
	expect(normalize('src/lib/home/x.ts', '../epochRewards/index.ts')).toBe('$lib/epochRewards');
	expect(normalize('src/lib/home/x.ts', './headline')).toBe('./headline');
});

/** The epoch-rewards internals that only the module may reach. */
function internals(text: string): string[] {
	const hits = new Set<string>();
	for (const spec of specifiers(text))
		for (const path of [
			'stores/dataTable',
			'rewards/calculateEpochRewards',
			'rewards/calculatorModel',
			'utils/epoch-utils',
			'ds/EpochStepper'
		])
			if (spec.includes(path)) hits.add(path);
	for (const name of ['getTokensByEpoch', 'extrapolateRewardPerBlock'])
		if (new RegExp(`\\b${name}\\b`).test(text)) hits.add(name);
	if (text.includes('/api/epochs')) hits.add('/api/epochs');
	return [...hits];
}

test('code outside the module reaches epoch rewards only through its public entries', () => {
	const violations: string[] = [];
	for (const { path, text } of outside)
		for (const spec of specifiers(text).map((raw) => normalize(path, raw))) {
			if (/^\$lib\/(epochs|home\/rewards|home\/balance)$/.test(spec))
				violations.push(`${path}: ${spec} moved into $lib/epochRewards`);
			if (!spec.startsWith('$lib/epochRewards/')) continue;
			const entry = spec.slice('$lib/epochRewards/'.length);
			if (entry === 'components' || entry === 'client' || entry === 'config') continue;
			if (entry === 'home.server' && path.startsWith('src/lib/server/')) continue;
			// Tests mock and fixture whichever module file they exercise.
			if (isTest(path)) continue;
			violations.push(`${path}: ${spec}`);
		}
	expect(violations).toEqual([]);
});

test('the epoch half of the home headline lives in the module', () => {
	const moved = ['blocksForEpoch', 'deriveHeadline', 'headlineValues', 'accountsDetail'];
	const headline = readFileSync(join(root, 'src/lib/home/headline.ts'), 'utf8');
	for (const name of [...moved, 'rewardsRefreshMode', 'type Epoch'])
		expect(headline, `${name} belongs in ${moduleDir}headline.ts`).not.toMatch(
			new RegExp(`export (function |const )?${name}\\b`)
		);
});

const homeSurfaces = (path: string) =>
	[
		'src/routes/(site)/+page.svelte',
		'src/routes/(site)/HomeTop.svelte',
		'src/routes/(site)/+page.server.ts',
		'src/routes/(site)/+layout.svelte',
		'src/lib/server/home.ts'
	].includes(path) ||
	path.startsWith('src/lib/home/') ||
	path.startsWith('src/lib/ds/Header/');

/**
 * The only files outside the module that reach an epoch internal, for good: the emission
 * formula's definition, and the frozen TestNet archive, which keeps its own reward pools.
 * A new entry means new code bypassed the module.
 */
const ARCHIVE = [
	'src/lib/utils.ts',
	'src/routes/(site)/archive/testnet/relays/+page.svelte',
	'src/routes/api/relay-rewards/+server.ts'
];
/** All the archive may use: the emission formula and the epoch clock. */
const ARCHIVE_INTERNALS = ['getTokensByEpoch', 'utils/epoch-utils'];

test('the home and header surfaces reach no epoch internals', () => {
	const hits = outside
		.filter(({ path, text }) => !isTest(path) && homeSurfaces(path) && internals(text).length)
		.map(({ path }) => path);
	expect(hits).toEqual([]);
});

test('only the emission formula and the TestNet archive reach epoch internals', () => {
	const hits = outside
		.filter(({ path, text }) => !isTest(path) && internals(text).length)
		.map(({ path }) => path)
		.sort();
	expect(hits).toEqual(ARCHIVE);
	for (const { path, text } of outside.filter(({ path }) => ARCHIVE.includes(path)))
		expect(
			internals(text).filter((hit) => !ARCHIVE_INTERNALS.includes(hit)),
			path
		).toEqual([]);
});

test('the shared barrels no longer export the moved epoch helpers', () => {
	const utils = readFileSync(join(root, 'src/lib/utils.ts'), 'utf8');
	expect(utils).not.toMatch(
		/export\s+(?:async\s+)?(?:function|const)\s+extrapolateRewardPerBlock\b/
	);
	const ds = readFileSync(join(root, 'src/lib/ds/index.ts'), 'utf8');
	expect(ds).not.toMatch(/\bEpochStepper\b/);
});

test('the public entry pulls in neither the history source nor the server half', () => {
	// index.ts is in the layout chunk (the header badge): the live source brings the
	// client rewards cache (so does client.ts), and home.server is server-only. Types are
	// erased, so they may pass.
	const index = readFileSync(join(root, moduleDir, 'index.ts'), 'utf8');
	const values = [...index.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s*'([^']+)'/gm)].map(
		(match) => match[1]
	);
	expect(
		values.filter((spec) =>
			/^\.\/(source|home\.server|client|dataTable)$|stores\/dataTable/.test(spec)
		)
	).toEqual([]);
	expect(values).toContain('./calendar');
});

test('the layout and header import only the public entry, never the client one', () => {
	const chrome = outside.filter(
		({ path }) =>
			!isTest(path) &&
			(path === 'src/routes/(site)/+layout.svelte' || path.startsWith('src/lib/ds/Header/'))
	);
	expect(chrome.length).toBeGreaterThan(0);
	const reached = chrome.flatMap(({ path, text }) =>
		specifiers(text)
			.map((raw) => normalize(path, raw))
			.filter((spec) => spec.startsWith('$lib/epochRewards/'))
			.map((spec) => `${path}: ${spec}`)
	);
	expect(reached).toEqual([]);
});

test('the copy switch is a dependency-free leaf entry', () => {
	expect(specifiers(readFileSync(join(root, moduleDir, 'config.ts'), 'utf8'))).toEqual([]);
});
