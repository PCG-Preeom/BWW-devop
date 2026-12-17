-- ============================================================
-- PCG Map - Apify listing runs (LoopNet, Crexi, BizBuySell)
-- Run this in the Supabase SQL editor BEFORE deploying the
-- listings update. Safe to run more than once.
-- ============================================================

-- Apify scrapers take a few minutes, longer than a Netlify function may run.
-- Each daily scan collects the results of the run it started the day before
-- and starts the next one. This table remembers the run per job.
create table if not exists public.apify_runs (
    job          text primary key,      -- e.g. 'cre_pa', 'cre_nj', 'bizbuysell'
    run_id       text not null,
    dataset_id   text not null,
    started_at   timestamptz not null default now(),
    collected_at timestamptz,           -- set once its results were read
    final_status text                   -- SUCCEEDED / FAILED / ABORTED / TIMED-OUT
);

alter table public.apify_runs enable row level security;
