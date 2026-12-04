import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createHandler, type MarketSnapshot } from './handler.ts';
import { humbleSnapshot, type PoolAggregateLike } from './humble.ts';

// Initialize Supabase client
const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const supabase = createClient(supabaseUrl, supabaseServiceKey);

// Constants
const SOURCE_TIMEOUT_MS = 10_000;

// Helper function to fetch historical price data
async function fetchHistoricalPrice(tradingPairId: number): Promise<number | null> {
	try {
		const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

		// Query for the closest snapshot to 24 hours ago
		const { data, error } = await supabase
			.from('market_snapshots')
			.select('price')
			.eq('trading_pair_id', tradingPairId)
			.lt('timestamp', twentyFourHoursAgo.toISOString())
			.order('timestamp', { ascending: false })
			.limit(1);

		if (error) throw error;
		return data && data.length > 0 ? data[0].price : null;
	} catch (error) {
		console.error('Error fetching historical price:', error);
		return null;
	}
}

// The VOI price source: the Humble aUSDC/VOI pool (395553), read from the Mimir database.
// Required function secrets: MIMIR_URL and MIMIR_ANON_KEY (the site's public Mimir URL and anon
// key). Without them every run writes nothing and the function answers 502.
async function fetchHumbleData(): Promise<MarketSnapshot | null> {
	const mimirUrl = Deno.env.get('MIMIR_URL');
	const mimirKey = Deno.env.get('MIMIR_ANON_KEY');
	if (!mimirUrl || !mimirKey) {
		console.error('Humble price requires MIMIR_URL and MIMIR_ANON_KEY');
		return null;
	}
	try {
		const mimir = createClient(mimirUrl, mimirKey);
		const signal = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
		const [catalog, aggregates, historicalPrice] = await Promise.all([
			mimir
				.from('pool_catalog')
				.select('token_a_id, token_b_id')
				.eq('pool_id', 395553)
				.abortSignal(signal)
				.maybeSingle(),
			mimir.rpc('get_pool_aggregates', { p_pool_ids: [395553] }).abortSignal(signal),
			fetchHistoricalPrice(2)
		]);
		if (catalog.error) throw catalog.error;
		if (aggregates.error) throw aggregates.error;
		const agg = (aggregates.data as (PoolAggregateLike & { pool_id: number })[] | null)?.find(
			(row) => row.pool_id === 395553
		);
		return catalog.data && agg ? humbleSnapshot(catalog.data, agg, historicalPrice) : null;
	} catch (error) {
		console.error('Error fetching Humble data:', error);
		return null;
	}
}

serve(
	createHandler({
		sources: [{ name: 'Humble', fetch: fetchHumbleData }],
		insert: async (snapshots) => {
			const { error } = await supabase.from('market_snapshots').insert(snapshots);
			if (error) throw error;
		},
		requireServiceRole: Deno.env.get('REQUIRE_SERVICE_ROLE') === '1',
		serviceRoleKey: supabaseServiceKey,
		sourceTimeoutMs: SOURCE_TIMEOUT_MS,
		logger: console
	})
);
