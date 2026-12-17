-- ============================================================
-- PCG Map - Nearby Opportunities (closings and listings near our sites)
-- Run this in the Supabase SQL editor BEFORE deploying the
-- opportunity scan. Safe to run more than once.
-- ============================================================

-- Optional district label on every location, e.g. 'District 3'.
-- Alerts name the district of the site an opportunity is near.
alter table public.locations add column if not exists district text;

-- One row per event we have seen (bank branch closing, WARN closure, listing).
-- Every event is kept, even ones outside all radii, so the daily scan never
-- re-processes or re-geocodes the same event twice.
create table if not exists public.opportunities (
    id               serial primary key,
    source           text not null check (source in ('fdic', 'warn_pa', 'listing')),
    source_key       text not null unique,          -- stable id from the source, used to skip duplicates
    kind             text not null check (kind in ('bank', 'closure', 'listing')),
    title            text not null,
    address          text,
    lat              float8,
    lng              float8,
    event_date       date,                          -- closing / effective date when the source gives one
    url              text,
    details          text,                          -- short extra info (e.g. workers affected)
    location_id      int references public.locations(id) on delete set null,
    location_label   text,                          -- nearest of our sites, e.g. 'MP 20678'
    location_type    text,
    district         text,
    distance_mi      float8,
    radius_mi        float8,
    status           text not null default 'pending'
                     check (status in ('pending', 'approved', 'dismissed', 'out_of_range', 'no_coords')),
    first_seen       timestamptz not null default now(),
    reviewed_at      timestamptz
);

create index if not exists opportunities_status_idx on public.opportunities (status);

create table if not exists public.opportunity_scan_runs (
    id          serial primary key,
    ran_at      timestamptz not null default now(),
    checked     int,       -- events read from all sources
    new_events  int,       -- events not seen before
    new_matches int,       -- new events inside a site's radius
    note        text       -- per-source errors, if any
);

-- Row-level security ON with no policies: only the service-role key
-- (used by the Netlify functions) can read or write these tables.
alter table public.opportunities         enable row level security;
alter table public.opportunity_scan_runs enable row level security;
