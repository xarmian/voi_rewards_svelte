import { expect, test } from 'vitest';
import { isLegacyApiHost, legacyApiReroute } from './legacyApiHost';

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
	'https://api.voirewards.com/',
	'https://api.voirewards.com/proposers/index_main_3.php/',
	'https://api.voirewards.com/proposers/INDEX_MAIN_3.php',
	'https://api.voirewards.com/proposers/index.php',
	'https://api.voirewards.com/api/proposers',
	'https://api.voirewards.com.evil.example/proposers/index_main_3.php'
])('leaves %s unchanged', (href) => {
	expect(legacyApiReroute(new URL(href))).toBeUndefined();
});

test.each([
	['API.VOIREWARDS.COM', true],
	['voirewards.com', false],
	['xapi.voirewards.com', false]
] as const)('checks whether %s is the legacy API host', (host, expected) => {
	expect(isLegacyApiHost(new URL(`https://${host}`))).toBe(expected);
});
