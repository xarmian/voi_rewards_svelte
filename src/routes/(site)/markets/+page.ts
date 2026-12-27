import type { PageLoad } from './$types';
import type { MarketTokenInfo } from '$lib/markets/derive';
import { hasVoiPriceHistory, readPriceHistory } from '$lib/markets/priceHistory';

export const load: PageLoad = async ({ fetch, url }) => {
	// Read token from URL; support numeric ID or symbol. Default to VOI (id=0).
	const rawToken = url.searchParams.get('token') || '0';

	let ogImageUrl: string | null = null;
	let tokenSymbolResolved = 'VOI';
	let tokenIdResolved: number = 0;
	let tokenInfo: MarketTokenInfo | null = null;

	const fetchJson = async (path: string) => (await fetch(path)).json();
	const fetchTokenAnalytics = async (tokenId: number) => {
		try {
			const anaJson = await fetchJson(`/api/token-analytics?tokenId=${tokenId}`);
			return anaJson?.analytics ? { ...anaJson.analytics, partial: !!anaJson.partial } : null;
		} catch {
			return null;
		}
	};

	// A numeric ID starts markets and analytics immediately. Resolve symbols through token-info first.
	let marketDataPromise: ReturnType<typeof fetchJson>;
	let tokenAnalyticsPromise: ReturnType<typeof fetchTokenAnalytics>;
	if (/^\d+$/.test(rawToken)) {
		tokenIdResolved = parseInt(rawToken, 10);
		marketDataPromise = fetchJson(`/api/markets?tokenId=${tokenIdResolved}`);
		// Observed now so a failure during the token-info await is not an unhandled rejection;
		// Promise.all below still rejects with it.
		marketDataPromise.catch(() => {});
		tokenAnalyticsPromise = fetchTokenAnalytics(tokenIdResolved);
		// Try to get token info via tokenId
		try {
			const imgJson = await fetchJson(`/api/token-info?tokenId=${tokenIdResolved}`);
			tokenInfo = imgJson?.info ?? null;
			ogImageUrl = imgJson?.info?.imageUrl || null;
		} catch {
			// Token info is optional. Keep the requested ID.
		}
		tokenSymbolResolved =
			tokenInfo?.symbol || (tokenIdResolved === 0 ? 'VOI' : `Token ${tokenIdResolved}`);
	} else {
		const symbol = rawToken.toUpperCase();
		try {
			const imgJson = await fetchJson(`/api/token-info?symbol=${encodeURIComponent(symbol)}`);
			if (imgJson?.info?.tokenId != null) {
				tokenInfo = imgJson.info;
				ogImageUrl = imgJson.info.imageUrl || null;
				tokenIdResolved = imgJson.info.tokenId;
				tokenSymbolResolved = imgJson.info.symbol || symbol;
			}
		} catch {
			// An unresolved symbol keeps the VOI defaults.
		}
		marketDataPromise = fetchJson(`/api/markets?tokenId=${tokenIdResolved}`);
		tokenAnalyticsPromise = fetchTokenAnalytics(tokenIdResolved);
	}

	const [marketData, priceHistory, tokenAnalytics] = await Promise.all([
		marketDataPromise,
		hasVoiPriceHistory(tokenIdResolved)
			? fetch('/api/price-history?period=24h')
					.then(readPriceHistory)
					.catch(() => [])
			: [],
		tokenAnalyticsPromise
	]);

	// Fallback: if no markets found, provide token pairs for the UI to list selectable pools
	let tokenPairs: unknown[] = [];
	if (!marketData?.marketData || marketData.marketData.length === 0) {
		try {
			const pairsJson = await fetchJson(
				`/api/token-pairs?tokenSymbol=${encodeURIComponent(tokenSymbolResolved)}&limit=50`
			);
			tokenPairs = pairsJson?.pairs || [];
		} catch {
			// The fallback pair list is optional: the page renders without it.
		}
	}

	// Compose page OG/Twitter metadata used by +layout.svelte
	const title = tokenSymbolResolved === 'VOI' ? 'VOI Markets' : `${tokenSymbolResolved} Markets`;
	const description =
		tokenSymbolResolved === 'VOI'
			? 'Track VOI token prices, charts, and market activity across exchanges.'
			: `Live ${tokenSymbolResolved} price, charts, and top trading pools on Voi.`;

	const pageMetaTags = {
		title,
		description,
		imageUrl: ogImageUrl || 'https://voirewards.com/android-chrome-192x192.png',
		siteName: 'Voi Rewards Auditor',
		cardType: 'summary_large_image'
	};

	return {
		...marketData,
		priceHistory,
		tokenPairs,
		tokenAnalytics,
		// Seed token info so hydration does not refetch /api/token-info.
		tokenInfo,
		pageMetaTags,
		// Return resolved token info for component initialization
		resolvedToken: {
			symbol: tokenSymbolResolved,
			id: tokenIdResolved
		}
	};
};
