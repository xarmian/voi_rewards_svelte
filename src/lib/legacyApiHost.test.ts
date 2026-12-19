import { existsSync, readdirSync } from 'node:fs';
import { expect, test } from 'vitest';
import { isLegacyApiHost, LEGACY_API_GONE_PATH, legacyApiReroute } from './legacyApiHost';

test.each([
	'https://api.voirewards.com',
	'https://api.voirewards.com:443',
	'http://api.voirewards.com'
])('reroutes the legacy proposers path on %s', (origin) => {
	const url = new URL(`${origin}/proposers/index_main_3.php?action=walletDetails&wallet=X`);
	expect(legacyApiReroute(url)).toBe('/api/proposers');
});

test.each([
	'https://voirewards.com/proposers/index_main_3.php',
	'https://www.voirewards.com/proposers/index_main_3.php',
	'https://api.voirewards.com.evil.example/proposers/index_main_3.php'
])('leaves %s unchanged', (href) => {
	expect(legacyApiReroute(new URL(href))).toBeUndefined();
});

test.each([
	'https://api.voirewards.com/',
	'https://api.voirewards.com/proposers/index_main_3.php/',
	'https://api.voirewards.com/proposers/INDEX_MAIN_3.php',
	'https://api.voirewards.com/proposers/index.php',
	'https://api.voirewards.com/api/proposers',
	'https://api.voirewards.com/api/proposers/',
	'https://api.voirewards.com/calculator/'
])('reroutes %s to the gone path', (href) => {
	expect(legacyApiReroute(new URL(href))).toBe(LEGACY_API_GONE_PATH);
});

test('the legacy API gone path has no route directory or top-level rest parameter', () => {
	expect(existsSync(`src/routes${LEGACY_API_GONE_PATH}`)).toBe(false);
	for (const directory of ['src/routes', 'src/routes/(site)']) {
		const restRoutes = readdirSync(directory, { withFileTypes: true }).filter(
			(entry) => entry.isDirectory() && entry.name.startsWith('[...')
		);
		expect(restRoutes).toEqual([]);
	}
});

test.each([
	['API.VOIREWARDS.COM', true],
	['voirewards.com', false],
	['xapi.voirewards.com', false]
] as const)('checks whether %s is the legacy API host', (host, expected) => {
	expect(isLegacyApiHost(new URL(`https://${host}`))).toBe(expected);
});
