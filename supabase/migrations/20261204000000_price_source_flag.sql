-- Restrict VOI price history to valid price sources and preserve zero-volume prices.
-- Pairs are opted in: only the Humble aUSDC/VOI pair (id 2) is a price source. A pair that is
-- not a source returns no history, whether or not it is requested explicitly.
-- Apply after the fetch-market-data deploy has written a fresh pair-2 snapshot, so the
-- default history is never empty.
ALTER TABLE public.trading_pairs ADD COLUMN IF NOT EXISTS is_price_source boolean NOT NULL DEFAULT false;
UPDATE public.trading_pairs SET is_price_source = (id = 2);

CREATE OR REPLACE FUNCTION get_price_history(
    p_period text DEFAULT '24h',
    p_trading_pair_id integer DEFAULT NULL
)
RETURNS TABLE (
    bucket_time bigint,
    value double precision
) LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE
    interval_size interval;
    start_date timestamp with time zone;
BEGIN
    -- Set the interval size and start date based on the period
    CASE p_period
        WHEN '24h' THEN
            interval_size := '5 minutes'::interval;
            start_date := now() - '24 hours'::interval;
        WHEN '7d' THEN
            interval_size := '1 hour'::interval;
            start_date := now() - '7 days'::interval;
        WHEN '30d' THEN
            interval_size := '4 hours'::interval;
            start_date := now() - '30 days'::interval;
        WHEN '90d' THEN
            interval_size := '12 hours'::interval;
            start_date := now() - '90 days'::interval;
        ELSE
            interval_size := '5 minutes'::interval;
            start_date := now() - '24 hours'::interval;
    END CASE;

    RETURN QUERY
    WITH bucketed_data AS (
        SELECT
            date_trunc(
                CASE
                    WHEN interval_size = '5 minutes'::interval THEN 'hour'
                    WHEN interval_size = '1 hour'::interval THEN 'hour'
                    WHEN interval_size = '4 hours'::interval THEN 'day'
                    WHEN interval_size = '12 hours'::interval THEN 'day'
                END,
                ms.timestamp
            ) +
            CASE
                WHEN interval_size = '5 minutes'::interval THEN
                    ((EXTRACT(MINUTE FROM ms.timestamp)::integer / 5) * 5 || ' minutes')::interval
                WHEN interval_size = '4 hours'::interval THEN
                    ((EXTRACT(HOUR FROM ms.timestamp)::integer / 4) * 4 || ' hours')::interval
                WHEN interval_size = '12 hours'::interval THEN
                    ((EXTRACT(HOUR FROM ms.timestamp)::integer / 12) * 12 || ' hours')::interval
                ELSE interval '0'
            END AS bucket,
            SUM(ms.price * ms.volume_24h) FILTER (WHERE ms.volume_24h > 0)::double precision AS price_volume,
            SUM(ms.volume_24h) FILTER (WHERE ms.volume_24h > 0)::double precision AS total_volume,
            AVG(ms.price)::double precision AS average_price
        FROM public.market_snapshots ms
        JOIN public.trading_pairs tp ON tp.id = ms.trading_pair_id
        WHERE
            ms.timestamp >= start_date
            AND ms.price > 0
            AND tp.is_price_source
            AND (p_trading_pair_id IS NULL OR ms.trading_pair_id = p_trading_pair_id)
        GROUP BY bucket
        ORDER BY bucket
    )
    SELECT
        EXTRACT(EPOCH FROM bucket)::bigint AS bucket_time,
        (CASE
            WHEN total_volume > 0 THEN price_volume / total_volume
            ELSE average_price
        END)::double precision AS value
    FROM bucketed_data
    ORDER BY bucket;
END;
$$;
