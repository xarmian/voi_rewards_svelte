export const LEGACY_API_HOST = 'api.voirewards.com';
export const LEGACY_PROPOSERS_PATH = '/proposers/index_main_3.php';

export function isLegacyApiHost(url: URL): boolean {
	return url.hostname === LEGACY_API_HOST;
}

export function legacyApiReroute(url: URL): string | undefined {
	if (isLegacyApiHost(url) && url.pathname === LEGACY_PROPOSERS_PATH) {
		return '/api/proposers';
	}
}
