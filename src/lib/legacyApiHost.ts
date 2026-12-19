export const LEGACY_API_HOST = 'api.voirewards.com';
export const LEGACY_PROPOSERS_PATH = '/proposers/index_main_3.php';
// This deliberately matches no route, so SvelteKit skips the trailing-slash redirect and handle returns 410.
export const LEGACY_API_GONE_PATH = '/__legacy-api-gone';

export function isLegacyApiHost(url: URL): boolean {
	return url.hostname === LEGACY_API_HOST;
}

export function legacyApiReroute(url: URL): string | undefined {
	if (!isLegacyApiHost(url)) return undefined;
	return url.pathname === LEGACY_PROPOSERS_PATH ? '/api/proposers' : LEGACY_API_GONE_PATH;
}
