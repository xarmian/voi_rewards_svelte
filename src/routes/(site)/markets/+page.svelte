<script lang="ts">
	import {
		weightedAveragePrice as getWeightedAveragePrice,
		displayPrice as getDisplayPrice,
		circulatingMarketCap as getCirculatingMarketCap,
		tokenTotalSupplyAdjusted as getTokenTotalSupplyAdjusted,
		fullyDilutedMarketCap as getFullyDilutedMarketCap,
		filterMarkets as getFilteredMarkets,
		type MarketTokenInfo
	} from '$lib/markets/derive';
	import {
		createVoiUsdReference,
		fetchTokenChartData as loadTokenChartData,
		fetchVOIChartData as loadVOIChartData
	} from '$lib/markets/chartData';
	import {
		resetChartSelection,
		pickMarket,
		selectionForToken,
		visibleChart,
		applyChartResult,
		refreshChart,
		applyPairResult,
		applyTokenResult,
		createRequestGate,
		convertsPairToUsd,
		type ChartMarket
	} from '$lib/markets/chartSelection';
	import { hasVoiPriceHistory, readPriceHistory } from '$lib/markets/priceHistory';
	import { InlineAlert } from '$lib/ds/InlineAlert';
	import { Tabs } from '$lib/ds/Tabs';
	import { onMount } from 'svelte';
	import { createMarketDataLoader, type MarketDataState } from '$lib/markets/marketDataLoader';
	import type { PageData } from './$types';
	import { page } from '$app/stores';
	import { browser } from '$app/environment';
	import PriceChart from '$lib/components/PriceChart.svelte';
	import MarketHeader from './MarketHeader.svelte';
	import KeyMetrics from './KeyMetrics.svelte';
	import MarketsPanel from './MarketsPanel.svelte';
	import ChartPanel from './ChartPanel.svelte';
	// Enhanced components (keep only used ones for now)
	import CommandPalette from '$lib/components/CommandPalette.svelte';
	import type { UniqueToken } from '../../api/tokens/+server';
	import type {
		TokenPair,
		OHLCVData,
		VolumeData,
		Resolution,
		ChartSettings
	} from '$lib/types/ohlcv.types';
	import { DEFAULT_CHART_SETTINGS } from '$lib/types/ohlcv.types';
	import { convertVoiQuotedCandlesToUsd } from '$lib/utils/price-conversion';
	import { getDefaultChartType, getDefaultResolution } from '$lib/utils/chart-adapters';

	export let data: PageData;
	let { marketData, aggregates, circulatingSupply, tokenPairs, tokenAnalytics, resolvedToken } =
		data;
	$: ({ marketData, aggregates, circulatingSupply, tokenPairs, tokenAnalytics, resolvedToken } =
		data);

	// Debug logs removed to reduce noise - page data reactive statement still exists but is silent

	// Use page data as primary source - don't let reactive statements override
	let realMarketData = Array.isArray(marketData) ? marketData : [];
	let fallbackPairs = Array.isArray(tokenPairs) ? tokenPairs : [];
	// TASK-107: null when the supply upstream failed; KeyMetrics renders it as "—".
	let realCirculatingSupply: { circulatingSupply: number; percentDistributed: number } | null =
		circulatingSupply ?? null;

	// Cache to prevent duplicate API requests
	const voiUsdReference = createVoiUsdReference((url) => fetch(url));
	const getVoiUsdReferenceData = voiUsdReference.get;
	let serverDataToken: string | null = null;

	// Initialize selectedToken from page load data
	let selectedToken: UniqueToken | null = null;

	// Initialize from resolved token data when available
	$: if (resolvedToken && !selectedToken && !_userClearedToken) {
		selectedToken = {
			id: resolvedToken.id || 0,
			symbol: resolvedToken.symbol || 'VOI',
			decimals: resolvedToken.symbol === 'VOI' ? 6 : 0, // Will be updated by fetchTokenInfo
			type: resolvedToken.symbol === 'VOI' ? 'VOI' : 'ARC200',
			poolCount: 0, // Will be updated by fetchTokenInfo
			imageUrl: null
		};
		// Track that this token's data was loaded from the server
		serverDataToken = resolvedToken.symbol || 'VOI';
	}

	// Token overview and analytics state. Seeded by +page.ts so hydration does not refetch it, but
	// never for VOI: VOI's overview runs without token info, and SSR must match (TASK-27 r1).
	let tokenInfo: MarketTokenInfo | null =
		data.resolvedToken?.id && data.resolvedToken.symbol !== 'VOI' ? (data.tokenInfo ?? null) : null;

	// Enhanced UI state
	let commandPaletteOpen = false;
	let commandPaletteShortcut = '';

	let allTokens: UniqueToken[] = [];

	// Simple search functionality
	let searchQuery = '';
	let filteredMarketData = realMarketData;

	// Track user-initiated token clearing to prevent URL re-initialization
	let _userClearedToken = false;

	onMount(() => {
		commandPaletteShortcut = /Mac/i.test(navigator.platform) ? '⌘K' : 'Ctrl K';
		loadAllTokens();
	});

	async function loadAllTokens() {
		try {
			const response = await fetch('/api/tokens?limit=100');
			const data = await response.json();
			if (data.tokens) {
				allTokens = data.tokens;
			}
		} catch (error) {
			console.error('Failed to load tokens:', error);
		}
	}

	// Simple search function for markets
	function filterMarkets(query: string) {
		filteredMarketData = getFilteredMarkets(realMarketData, query);
	}

	// Fetch token info when token changes (but not for VOI)
	$: if (browser && selectedToken) {
		if (selectedToken.id === 0 || selectedToken.symbol === 'VOI') {
			// Clear token info for VOI
			tokenInfo = null;
		} else {
			fetchTokenInfo(selectedToken.id);
		}
	}

	// Fetch market data when token changes (including initialization)
	$: if (browser && selectedToken && selectedToken.id !== undefined) {
		console.log('Triggering market data fetch for tokenId:', selectedToken.id);
		fetchMarketDataForToken(selectedToken.id);
	}

	// Fetch token info when token changes
	async function fetchTokenInfo(tokenId: number) {
		// Skip if we already have token info from server data for the same token
		if (selectedToken?.symbol === serverDataToken && tokenInfo?.tokenId === tokenId) {
			console.log(
				'Skipping fetchTokenInfo - already have data from server for',
				selectedToken.symbol
			);
			return;
		}

		try {
			const response = await fetch(`/api/token-info?tokenId=${tokenId}`);
			const data = await response.json();
			if (data.info) {
				tokenInfo = data.info;
				console.log('Token info fetched:', {
					tokenId,
					symbol: data.info.symbol,
					totalSupply: data.info.totalSupply,
					decimals: data.info.decimals,
					imageUrl: data.info.imageUrl
				});
			} else {
				tokenInfo = null;
				console.log('No token info found for ID:', tokenId);
			}
		} catch (error) {
			console.error('Failed to fetch token info:', error);
			tokenInfo = null;
		}
	}

	// Use the real market data from server, filter by search query, and exclude zero TVL markets
	$: {
		let baseData = realMarketData.filter((market) => (market.tvl || 0) > 0); // Exclude zero TVL markets
		if (searchQuery.trim()) {
			const searchTerm = searchQuery.toLowerCase();
			filteredMarketData = baseData.filter(
				(market) =>
					market.pair.toLowerCase().includes(searchTerm) ||
					market.exchange.toLowerCase().includes(searchTerm) ||
					market.network.toLowerCase().includes(searchTerm)
			);
		} else {
			filteredMarketData = baseData;
		}
	}

	// Aggregate metrics with fallbacks when markets are empty
	let totalVolume24h: number | null;
	let totalTvlAll: number | null;
	let activeMarketsCount: number | null;
	$: totalVolume24h = (() => {
		if (realMarketData.length > 0) {
			const sum = realMarketData.reduce((s, m) => s + (m.volume_24h || 0), 0);
			const ana = tokenAnalytics?.volume?.volume24h ?? 0;

			// For VOI, use market data (includes cross-chain), for others prefer analytics
			if ((selectedToken?.symbol || 'VOI') === 'VOI') {
				console.log('VOI Volume calculation - using market data instead of inflated analytics:', {
					marketSum: sum,
					analyticsSum: ana,
					using: 'market data (correct)'
				});
				return sum; // Use market data, ignore inflated analytics
			} else {
				// For non-VOI tokens, use market sum (analytics data is inflated)
				console.log(
					'Non-VOI Volume calculation - using market data instead of inflated analytics:',
					{
						token: selectedToken?.symbol || 'VOI',
						marketSum: sum,
						analyticsSum: ana,
						using: 'market data (correct)'
					}
				);
				return sum; // Use market data, ignore inflated analytics
			}
		}
		return tokenAnalytics?.volume?.volume24h ?? null;
	})();

	$: totalTvlAll = (() => {
		if (realMarketData.length > 0) {
			const sum = realMarketData.reduce((s, m) => s + (m.tvl || 0), 0);
			const ana = tokenAnalytics?.tvl?.totalTvl ?? 0;

			// For VOI, use market data (includes cross-chain), for others prefer analytics
			if ((selectedToken?.symbol || 'VOI') === 'VOI') {
				console.log('VOI TVL calculation:', {
					marketSum: sum,
					analyticsSum: ana,
					using: sum > 0 ? 'market' : 'analytics'
				});
				return sum > 0 ? sum : ana;
			} else {
				// For non-VOI tokens, use market sum (analytics data is inflated)
				console.log('Non-VOI TVL calculation - using market data instead of inflated analytics:', {
					token: selectedToken?.symbol || 'VOI',
					marketSum: sum,
					analyticsSum: ana,
					using: 'market data (correct)'
				});
				return sum; // Use market data, ignore inflated analytics
			}
		}
		return tokenAnalytics?.tvl?.totalTvl ?? null;
	})();
	$: activeMarketsCount =
		realMarketData.length > 0
			? realMarketData.length
			: (fallbackPairs?.length ??
				(tokenAnalytics?.tvl?.poolCount === null ? null : (tokenAnalytics?.tvl?.poolCount ?? 0)));

	// Debug active markets count
	$: console.log('Active markets calculation:', {
		realMarketDataLength: realMarketData.length,
		fallbackPairsLength: fallbackPairs?.length,
		tokenAnalyticsPoolCount: tokenAnalytics?.tvl?.poolCount,
		activeMarketsCount
	});

	let fetchingMarketData = false;
	let marketDataError: string | null = null;
	let voiUsdStatus: MarketDataState['voiUsdStatus'] = data.voiUsdStatus ?? null;
	let voiUsdAsOf: string | null = data.voiUsdAsOf ?? null;
	const loader = createMarketDataLoader(
		(url) => fetch(url),
		(state) => {
			realMarketData = state.marketData;
			aggregates = state.aggregates;
			realCirculatingSupply = state.circulatingSupply;
			fetchingMarketData = state.loading;
			marketDataError = state.error;
			voiUsdStatus = state.voiUsdStatus;
			voiUsdAsOf = state.voiUsdAsOf;
		},
		{
			tokenId: data.resolvedToken?.id ?? 0,
			marketData: realMarketData,
			aggregates,
			circulatingSupply: realCirculatingSupply,
			voiUsdStatus,
			voiUsdAsOf,
			// A failed server load is not a settled result: the loader retries it after hydration
			error: data.error ? String(data.error) : null
		}
	);

	// Fetch market data for a specific token by ID
	async function fetchMarketDataForToken(tokenId: number, force = false) {
		// Never show the previous token's analytics under the new token (UX-01, TASK-21 r1)
		if (tokenAnalytics && tokenAnalytics.tokenId !== tokenId) tokenAnalytics = null;
		const applied = await loader.load(tokenId, { force });
		if (!applied || loader.state.tokenId !== tokenId || loader.state.error) return;

		// For non-VOI tokens, token analytics is fetched by +page.ts on initial load
		// Only fetch here if we don't have it (client-side token switch without page reload)
		if (tokenId !== 0) {
			if (!tokenAnalytics || tokenAnalytics.tokenId !== tokenId) {
				const requestId = loader.currentRequestId;
				try {
					const analyticsResponse = await fetch(`/api/token-analytics?tokenId=${tokenId}`);
					const analyticsData = await analyticsResponse.json();
					if (loader.isCurrent(requestId) && analyticsData.analytics) {
						tokenAnalytics = { ...analyticsData.analytics, partial: !!analyticsData.partial };
					}
				} catch (e) {
					console.warn('Failed to fetch token analytics:', e);
				}
			} else {
				console.log('Skipping token-analytics fetch - already have data for tokenId', tokenId);
			}
		} else {
			// Clear analytics for VOI
			tokenAnalytics = null;
		}
	}

	// Handle token selection
	function handleTokenSelect(event: CustomEvent<UniqueToken>) {
		selectedToken = event.detail;
		// Reset server data tracking and cache when user manually selects a token
		serverDataToken = null;
		// Clear cache when switching tokens to ensure fresh data
		voiUsdReference.reset();

		// If switching to VOI, do exactly what the Reset button was doing
		if (hasVoiPriceHistory(selectedToken.id)) {
			_userClearedToken = true; // Prevent URL re-initialization
			selectedToken = {
				id: 0,
				symbol: 'VOI',
				decimals: 6,
				type: 'VOI',
				poolCount: 0,
				imageUrl: null
			};

			if (browser) {
				// Market and chart data will be fetched by reactive statements
				// Update URL with token ID (0 for VOI) without triggering page load
				const url = new URL($page.url);
				url.searchParams.set('token', '0');
				url.searchParams.delete('pool');
				history.replaceState(history.state, '', url.toString());
			}
		} else {
			// Reset clear flag when selecting non-VOI tokens
			_userClearedToken = false;

			if (browser) {
				// Chart data will be fetched by reactive statement automatically
				// Update URL with token ID to avoid symbol lookup on page reload
				const url = new URL($page.url);
				url.searchParams.set('token', String(selectedToken.id));
				url.searchParams.delete('pool');
				// Use replaceState to update URL without triggering page load
				history.replaceState(history.state, '', url.toString());
			}
		}
	}

	// Sorting state - default to TVL descending (largest first)
	let sortColumn = 'tvl';
	let sortDirection: 'asc' | 'desc' = 'desc';

	// Calculate volume-weighted average price
	$: weightedAveragePrice = getWeightedAveragePrice(realMarketData, selectedToken);

	$: shownPriceHistory = hasVoiPriceHistory(selectedToken?.id) ? priceHistory : [];
	$: displayPrice = getDisplayPrice(weightedAveragePrice, aggregates, shownPriceHistory);

	// Market caps use the price the page shows, so the two always go together.
	// VOI: use circulating supply from server; Others: use totalSupply from tokenInfo (FDV)
	$: circulatingMarketCap = getCirculatingMarketCap(
		selectedToken,
		displayPrice,
		realCirculatingSupply
	);
	$: tokenTotalSupplyAdjusted = getTokenTotalSupplyAdjusted(tokenInfo);
	$: fullyDilutedMarketCap = getFullyDilutedMarketCap(
		tokenTotalSupplyAdjusted,
		displayPrice,
		selectedToken
	);

	let isRefreshing = false;
	async function refreshData() {
		if (!browser) return;
		isRefreshing = true;
		try {
			// Refresh market data for the currently selected token
			const tokenIdToFetch = selectedToken?.id ?? 0;
			await fetchMarketDataForToken(tokenIdToFetch, true);
			// Skip invalidateAll to prevent full page reload - we already fetched what we need
			// await invalidateAll();
		} finally {
			isRefreshing = false;
		}
	}

	let selectedPeriod: '24h' | '7d' = '24h';
	let priceHistory = data.priceHistory;
	let historyPeriod: '24h' | '7d' | null = hasVoiPriceHistory(data.resolvedToken?.id)
		? '24h'
		: null;
	const historyGate = createRequestGate();

	$: if (browser && hasVoiPriceHistory(selectedToken?.id) && historyPeriod !== selectedPeriod) {
		historyPeriod = selectedPeriod;
		const request = historyGate.begin();
		fetch(`/api/price-history?period=${selectedPeriod}`)
			.then(readPriceHistory)
			.catch(() => [])
			.then((points) => {
				if (historyGate.isCurrent(request)) priceHistory = points;
			});
	}

	function handlePeriodChange(period: '24h' | '7d') {
		selectedPeriod = period;
	}

	// Read through a function: at the top level of a reactive block TypeScript narrows selectedToken.
	const currentTokenId = (): number | null => selectedToken?.id ?? null;
	let pairChart = resetChartSelection(currentTokenId());
	let pairRequest = 0;
	$: {
		void selectedToken; // Track token changes directly because currentTokenId reads it indirectly.
		const next = selectionForToken(pairChart, currentTokenId());
		if (next !== pairChart) {
			pairChart = next;
			tokenChartData = [];
			tokenChartVolumes = [];
			tokenChartError = '';
			tokenChartQuote = null;
			showTokenChart = false;
		}
	}
	$: chartView = visibleChart(pairChart, {
		data: tokenChartData,
		volumes: tokenChartVolumes,
		loading: tokenChartLoading,
		error: tokenChartError,
		show: showTokenChart,
		quote: tokenChartQuote
	});
	$: selectedTradingPairId = chartView.selectedTradingPairId;
	$: selectedMarket = chartView.selectedMarket;

	function handleChartBack() {
		pairRequest++;
		pairChart = resetChartSelection(selectedToken?.id ?? null);
	}

	// Click market row: load pool chart normalized to USD when possible
	async function handleMarketRowClick(market: ChartMarket) {
		pairChart = pickMarket(pairChart, market);
		await fetchPairChartData(market, chartSettings.resolution);
	}

	async function fetchPairChartData(
		market: ChartMarket,
		resolution: Resolution,
		quote: 'VOI' | 'USD' = currentQuoteCurrency
	) {
		const request = ++pairRequest;
		const tokenId = selectedToken?.id ?? null;
		pairChart = { ...pairChart, loading: true, error: '' };
		const isCurrent = () =>
			request === pairRequest && pairChart.market === market && tokenId === selectedToken?.id;

		// Prefer OHLCV so we can normalize to USD when quote is VOI
		const baseId = market.base_token_id;
		const quoteId = market.quote_token_id;
		try {
			const res = await fetch(
				`/api/ohlcv?baseTokenId=${baseId}&quoteTokenId=${quoteId}&resolution=${resolution}&limit=500`
			);
			if (!res.ok) throw new Error(`Failed to load market OHLCV (${res.status})`);
			const json = await res.json();
			let candles = json?.candles || [];
			let converted = false;
			// If quote is VOI or WVOI, convert to USD using VOI reference series (with caching)
			if (candles.length && convertsPairToUsd(market.pair, quote)) {
				try {
					const refJson = await getVoiUsdReferenceData();
					if (refJson) {
						const convertedCandles = convertVoiQuotedCandlesToUsd(candles, refJson);
						// An unusable reference returns the same array: only a real conversion changes the label.
						converted = convertedCandles !== candles;
						candles = convertedCandles;
					}
				} catch (e) {
					console.warn('USD normalization failed; showing VOI quote');
				}
			}
			if (isCurrent()) {
				pairChart = applyPairResult(pairChart, candles, converted);
			}
		} catch (e) {
			console.warn('Failed to load market OHLCV:', e);
			if (isCurrent()) {
				pairChart = {
					...pairChart,
					...applyChartResult(pairChart, {
						error: e instanceof Error ? e.message : 'Failed to load chart data'
					})
				};
			}
		}
	}

	// Chart settings
	let chartSettings: ChartSettings = {
		chartType: 'line',
		resolution: '1h',
		autoRefresh: DEFAULT_CHART_SETTINGS.autoRefresh,
		refreshInterval: DEFAULT_CHART_SETTINGS.refreshInterval,
		showVolume: false,
		theme: 'light'
	};

	// Chart display state
	let showTokenChart = false;
	let tokenChartData: OHLCVData[] = [];
	let tokenChartVolumes: VolumeData[] = [];
	let tokenChartLoading = false;
	let tokenChartError = '';
	// The quote the kept candles were loaded in, which a failed change of quote leaves as it was
	let tokenChartQuote: 'VOI' | 'USD' | null = null;
	let currentQuoteCurrency: 'VOI' | 'USD' = 'USD';

	// Initialize chart settings when token symbol actually changes
	let chartSettingsInitToken: string | null = null;
	$: if (selectedToken?.symbol && selectedToken.symbol !== chartSettingsInitToken) {
		chartSettings = {
			...chartSettings,
			chartType: getDefaultChartType(selectedToken.symbol),
			resolution: getDefaultResolution(selectedToken.symbol)
		};
		chartSettingsInitToken = selectedToken.symbol;
	}

	function receiveTokenChartResult(
		result: {
			data?: OHLCVData[];
			volumes?: VolumeData[];
			error: string;
		},
		quote: 'VOI' | 'USD'
	) {
		const next = applyTokenResult(
			{
				data: tokenChartData,
				volumes: tokenChartVolumes,
				loading: tokenChartLoading,
				error: tokenChartError,
				show: showTokenChart,
				quote: tokenChartQuote
			},
			result,
			quote
		);
		tokenChartData = next.data;
		tokenChartVolumes = next.volumes;
		tokenChartError = next.error;
		tokenChartQuote = next.quote;
		showTokenChart = next.show;
	}

	// Token and VOI chart requests share one gate: only the newest may publish.
	const tokenGate = createRequestGate();

	// Fetch chart data for selected token paired with VOI or USD
	async function fetchTokenChartData(
		tokenId: number,
		resolution: Resolution = '1h',
		quoteCurrency: 'VOI' | 'USD' = 'USD'
	) {
		if (!tokenId || tokenId === 0) return; // Skip for native VOI

		const request = tokenGate.begin();
		tokenChartLoading = true;
		tokenChartError = '';

		try {
			const result = await loadTokenChartData(
				fetch,
				getVoiUsdReferenceData,
				tokenId,
				resolution,
				quoteCurrency
			);
			if (!result || !tokenGate.isCurrent(request)) return;
			receiveTokenChartResult(result, quoteCurrency);
		} finally {
			if (tokenGate.isCurrent(request)) tokenChartLoading = false;
		}
	}

	// Fetch OHLCV chart data for VOI (using VOI/aUSDC pool from MIMIR)
	async function fetchVOIChartData(
		resolution: Resolution = '1h',
		quoteCurrency: 'VOI' | 'USD' = 'USD'
	) {
		const request = tokenGate.begin();
		tokenChartLoading = true;
		tokenChartError = '';

		try {
			const result = await loadVOIChartData(fetch, resolution, quoteCurrency);
			if (!tokenGate.isCurrent(request)) return;
			receiveTokenChartResult(result, quoteCurrency);
		} finally {
			if (tokenGate.isCurrent(request)) tokenChartLoading = false;
		}
	}

	// A value of its own, so that a change of chart type does not reload the chart below
	$: chartResolution = chartSettings.resolution;

	// Watch for token, resolution and quote changes and fetch chart data
	// A selected pair shows its own chart, so Quote and resolution changes must not
	// request the hidden token chart; Back re-runs this with the current settings.
	$: if (browser && selectedToken && !selectedMarket && selectedToken.id !== 0) {
		fetchTokenChartData(selectedToken.id, chartResolution, currentQuoteCurrency);
	} else if (browser && selectedToken && !selectedMarket && selectedToken.id === 0) {
		// For VOI, fetch OHLCV from VOI/aUSDC pool
		fetchVOIChartData(chartResolution, currentQuoteCurrency);
	}

	// Handle chart resolution changes. The reactive statement above loads the token chart;
	// it does not cover a selected pair, so that loads here.
	async function handleChartResolutionChange(resolution: Resolution) {
		chartSettings = { ...chartSettings, resolution };
		if (selectedMarket) await fetchPairChartData(selectedMarket, resolution);
	}

	// Handle chart type changes
	function handleChartTypeChange(chartType: 'candlestick' | 'line') {
		chartSettings = { ...chartSettings, chartType };
	}

	function handleChartRefresh(
		event: CustomEvent<{ tokenPair: TokenPair; resolution: Resolution }>
	) {
		return refreshChart(
			pairChart,
			selectedToken?.id ?? null,
			event.detail.resolution,
			currentQuoteCurrency,
			{
				pair: fetchPairChartData,
				voi: fetchVOIChartData,
				token: fetchTokenChartData
			}
		);
	}
</script>

<div class="min-h-screen bg-canvas text-ink">
	<div class="container-page flex flex-col gap-bento py-6">
		<nav aria-label="Breadcrumb">
			<ol class="flex flex-wrap items-center gap-2 text-label text-ink-muted">
				<li><a href="/directory" class="text-accent hover:underline">Ecosystem</a></li>
				<li class="flex items-center gap-2">
					<span aria-hidden="true">/</span>
					<span aria-current="page">Markets</span>
				</li>
			</ol>
		</nav>
		<Tabs
			variant="nav"
			label="Explore the ecosystem"
			onHero={false}
			current="markets"
			items={[
				{ id: 'projects', label: 'Projects', href: '/directory' },
				{ id: 'markets', label: 'Markets Beta', href: '/markets' }
			]}
		/>
		<MarketHeader
			{selectedToken}
			{tokenInfo}
			{data}
			{realMarketData}
			{fetchingMarketData}
			{displayPrice}
			quoteAsOf={voiUsdAsOf}
			{commandPaletteShortcut}
			{allTokens}
			{handleTokenSelect}
			{refreshData}
			{isRefreshing}
			onSearch={() => (commandPaletteOpen = true)}
		/>
		<InlineAlert
			tone="warn"
			message="Beta Feature: Markets data is currently in beta and under active development. All information should be verified independently before making any trading decisions."
		/>

		<KeyMetrics
			{selectedToken}
			{fetchingMarketData}
			{totalVolume24h}
			{totalTvlAll}
			{circulatingMarketCap}
			{tokenTotalSupplyAdjusted}
			{fullyDilutedMarketCap}
			{realCirculatingSupply}
			{activeMarketsCount}
			{realMarketData}
		/>

		<section class="grid grid-cols-1 gap-bento">
			<ChartPanel
				showTokenChart={chartView.show}
				showFallbackChart={hasVoiPriceHistory(selectedToken?.id)}
				{selectedToken}
				tokenChartLoading={chartView.loading}
				tokenChartError={chartView.error}
				tokenChartData={chartView.data}
				tokenChartVolumes={chartView.volumes}
				bind:currentQuoteCurrency
				{chartSettings}
				{handleChartResolutionChange}
				{handleChartTypeChange}
				{fetchPairChartData}
				on:refreshData={handleChartRefresh}
				{selectedMarket}
				selectedQuote={chartView.selectedQuote}
				onBack={handleChartBack}
			>
				<PriceChart
					data={shownPriceHistory}
					{selectedPeriod}
					onPeriodChange={handlePeriodChange}
					{selectedMarket}
				/>
			</ChartPanel>
			<MarketsPanel
				{voiUsdStatus}
				{voiUsdAsOf}
				{tokenAnalytics}
				sortedMarketData={filteredMarketData}
				{searchQuery}
				onSearchQueryChange={(query) => (searchQuery = query)}
				{filterMarkets}
				bind:sort={
					() => ({ key: sortColumn, dir: sortDirection }),
					(value) => {
						sortColumn = value.key;
						sortDirection = value.dir;
					}
				}
				{fetchingMarketData}
				{selectedTradingPairId}
				onRowClick={handleMarketRowClick}
				{marketDataError}
				{refreshData}
				{isRefreshing}
			/>
		</section>
	</div>
</div>
<CommandPalette
	bind:open={commandPaletteOpen}
	onselect={(token) => handleTokenSelect(new CustomEvent('tokenSelect', { detail: token }))}
/>
