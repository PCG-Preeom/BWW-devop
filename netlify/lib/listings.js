// For-sale / for-lease listings from Apify scrapers (LoopNet + Crexi, BizBuySell).
// Needs APIFY_TOKEN in the Netlify environment; without it this source is skipped.
//
// Apify runs take minutes, longer than a Netlify function may run, so each scan:
//   1. collects the results of the run started on the previous scan (if it finished), then
//   2. starts the next run.
// Run ids are kept in the `apify_runs` table (supabase-listings.sql).
const { rest } = require('./supabase');

const APIFY_API = 'https://api.apify.com/v2';
const CRE_ACTOR = 'kazkn~commercial-real-estate-brokerage-intel';
const BBS_ACTOR = 'scrapesage~bizbuysell-scraper';

const maxPerSource = () => Number(process.env.OPP_LISTING_MAX_PER_SOURCE) || 100;

// One entry per Apify run we keep going. Monitoring mode makes every run after the
// first return only listings the scraper has not returned before, which keeps cost low.
function jobs() {
    const cre = (state) => ({
        actor: CRE_ACTOR,
        input: {
            state,
            assetClasses: ['retail'],
            transactionTypes: ['sale', 'lease'],
            sourcesEnabled: ['loopnet', 'crexi'],
            maxResultsPerSource: maxPerSource(),
            monitoringMode: true,
            deduplicate: true,
            includeListingDetails: false,
        },
    });
    return {
        cre_pa: cre('PA'),
        cre_nj: cre('NJ'),
        bizbuysell: {
            actor: BBS_ACTOR,
            input: {
                states: ['Pennsylvania', 'New Jersey'],
                categories: ['Restaurants & Food'],
                maxItems: maxPerSource() * 2,
                monitorMode: true,
                monitorStoreName: 'pcg-map-restaurants-pa-nj',
                includeDetails: false,
            },
        },
    };
}

async function apify(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${APIFY_API}${path}`, {
        method,
        headers: { Authorization: `Bearer ${process.env.APIFY_TOKEN}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
        const msg = data && data.error ? data.error.message || data.error.type : `status ${res.status}`;
        throw new Error(`Apify ${method} ${path.split('?')[0]} failed: ${msg}`);
    }
    return data;
}

const titleCase = (s) => String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
const money = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? `$${Math.round(Number(n)).toLocaleString('en-US')}` : null);
const joinAddress = (street, city, state, zip) => [street, city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

function creEvent(x) {
    if (!x || !(x.listing_url || x.source_listing_id)) return null; // skip summary/non-listing rows
    const site = String(x.source || 'listing').toLowerCase();
    const tx = String(x.transaction_type || '').toLowerCase();
    const kind = titleCase(x.sub_type || x.asset_class || 'Commercial');
    const size = Number(x.building_size_sqft || x.total_available_sqft);
    const cap = Number(x.cap_rate);
    return {
        source: 'listing',
        source_key: `listing:${site}:${x.source_listing_id || x.listing_url}`,
        kind: 'listing',
        title: `${kind} property ${tx.includes('lease') ? 'for lease' : tx.includes('sale') ? 'for sale' : 'listed'} (${titleCase(site)})`,
        address: joinAddress(x.address, x.city, x.state, x.zip),
        lat: null,
        lng: null,
        event_date: x.scraped_at ? String(x.scraped_at).slice(0, 10) : null,
        url: x.listing_url || null,
        details: [
            x.asking_price_or_rent || money(x.asking_amount_usd),
            Number.isFinite(size) && size > 0 ? `${Math.round(size).toLocaleString('en-US')} sq ft` : null,
            Number.isFinite(cap) && cap > 0 ? `${cap}% cap` : null,
            x.broker_company || null,
        ].filter(Boolean).join(' · ') || null,
    };
}

function bizEvent(x) {
    if (!x || !(x.url || x.listingId)) return null;
    const lat = Number(x.latitude);
    const lng = Number(x.longitude);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;
    return {
        source: 'listing',
        source_key: `listing:bizbuysell:${x.listingId || x.url}`,
        kind: 'listing',
        title: `${x.name || 'Restaurant business'} – business for sale (BizBuySell)`,
        address: joinAddress(x.streetAddress, x.city, x.state, x.zipCode) || x.location || null,
        lat: hasCoords ? lat : null,
        lng: hasCoords ? lng : null,
        event_date: x.scrapedAt ? String(x.scrapedAt).slice(0, 10) : null,
        url: x.url || null,
        details: [
            money(x.askingPrice) ? `Asking ${money(x.askingPrice)}` : null,
            money(x.cashFlow) ? `cash flow ${money(x.cashFlow)}` : null,
            money(x.grossRevenue) ? `revenue ${money(x.grossRevenue)}` : null,
            x.realEstateIncluded ? 'real estate included' : null,
        ].filter(Boolean).join(' · ') || null,
    };
}

const MAPPERS = { cre_pa: creEvent, cre_nj: creEvent, bizbuysell: bizEvent };

async function loadRunState() {
    const r = await rest('/apify_runs?select=job,run_id,dataset_id,collected_at&limit=100');
    if (!r.ok) throw new Error(`Could not read apify_runs (status ${r.status}). Did you run supabase-listings.sql?`);
    return new Map((r.data || []).map((row) => [row.job, row]));
}

// Collects finished runs and starts new ones. Returns listing events; problems per job go to `errors`.
async function fetchListings({ errors = [] } = {}) {
    if (!process.env.APIFY_TOKEN) return [];
    const state = await loadRunState();
    const events = [];

    for (const [job, cfg] of Object.entries(jobs())) {
        try {
            const prev = state.get(job);
            if (prev && !prev.collected_at) {
                const run = await apify(`/actor-runs/${encodeURIComponent(prev.run_id)}`);
                const status = run && run.data ? run.data.status : null;
                if (status === 'READY' || status === 'RUNNING') continue; // still working; check next scan
                if (status === 'SUCCEEDED') {
                    const items = await apify(`/datasets/${encodeURIComponent(prev.dataset_id)}/items?clean=true&format=json&limit=2000`);
                    (Array.isArray(items) ? items : []).map(MAPPERS[job]).filter(Boolean).forEach((e) => events.push(e));
                } else {
                    errors.push(`${job}: Apify run ${status || 'unknown status'}`);
                }
                const mark = await rest(`/apify_runs?job=eq.${job}`, {
                    method: 'PATCH',
                    body: { collected_at: new Date().toISOString(), final_status: status },
                });
                if (!mark.ok) throw new Error(`Could not update apify_runs (status ${mark.status})`);
            }

            const started = await apify(`/acts/${cfg.actor}/runs`, { method: 'POST', body: cfg.input });
            const d = started && started.data;
            if (!d || !d.id) throw new Error('Apify did not return a run id');
            const save = await rest('/apify_runs', {
                method: 'POST',
                prefer: 'resolution=merge-duplicates',
                body: { job, run_id: d.id, dataset_id: d.defaultDatasetId, started_at: new Date().toISOString(), collected_at: null, final_status: null },
            });
            if (!save.ok) throw new Error(`Could not save apify run (status ${save.status})`);
        } catch (err) {
            errors.push(`${job}: ${err.message}`);
        }
    }
    return events;
}

module.exports = { CRE_ACTOR, BBS_ACTOR, jobs, creEvent, bizEvent, fetchListings };
