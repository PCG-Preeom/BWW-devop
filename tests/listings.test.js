const test = require('node:test');
const assert = require('node:assert/strict');
const { setEnv, mockFetch, router } = require('./helpers');
const listings = require('../netlify/lib/listings');
const opp = require('../netlify/lib/opportunities');

test.beforeEach(() => { setEnv(); delete process.env.APIFY_TOKEN; });

const CRE_ITEM = {
    source: 'loopnet', source_listing_id: '12345', listing_url: 'https://www.loopnet.com/Listing/12345/',
    state: 'PA', city: 'Philadelphia', zip: '19104', address: '3700 Lancaster Ave', asset_class: 'retail',
    sub_type: 'storefront', building_size_sqft: 3200, asking_price_or_rent: '$28/SF/YR', cap_rate: 'not public',
    transaction_type: 'lease', broker_company: 'Example Realty', scraped_at: '2026-12-17T10:00:00Z',
};
const BIZ_ITEM = {
    listingId: '2479537', name: 'Established Wing Restaurant', url: 'https://www.bizbuysell.com/business-opportunity/x/2479537/',
    city: 'Philadelphia', state: 'PA', streetAddress: null, zipCode: null, location: 'Philadelphia, PA',
    latitude: null, longitude: null, askingPrice: 450000, cashFlow: 120000, realEstateIncluded: false, scrapedAt: '2026-12-17T09:00:00Z',
};

test('creEvent maps a LoopNet/Crexi listing and skips non-listing rows', () => {
    const e = listings.creEvent(CRE_ITEM);
    assert.equal(e.source_key, 'listing:loopnet:12345');
    assert.equal(e.kind, 'listing');
    assert.equal(e.title, 'Storefront property for lease (Loopnet)');
    assert.equal(e.address, '3700 Lancaster Ave, Philadelphia, PA 19104');
    assert.equal(e.details, '$28/SF/YR · 3,200 sq ft · Example Realty');
    assert.equal(listings.creEvent({ runSummary: true }), null);
});

test('bizEvent maps a BizBuySell listing with a city-only location', () => {
    const e = listings.bizEvent(BIZ_ITEM);
    assert.equal(e.source_key, 'listing:bizbuysell:2479537');
    assert.equal(e.address, 'Philadelphia, PA');
    assert.equal(e.lat, null);
    assert.equal(e.details, 'Asking $450,000 · cash flow $120,000');
});

test('fetchListings is skipped without APIFY_TOKEN', async () => {
    const calls = mockFetch(() => ({ status: 500, body: {} }));
    assert.deepEqual(await listings.fetchListings(), []);
    assert.equal(calls.length, 0);
});

test('fetchListings collects finished runs, waits on running ones, and starts new runs', async () => {
    process.env.APIFY_TOKEN = 'apify_api_test';
    const saved = [];
    const patched = [];
    let started = 0;
    const calls = mockFetch(router([
        ['GET', '/rest/v1/apify_runs', { status: 200, body: [
            { job: 'cre_pa', run_id: 'run-pa', dataset_id: 'ds-pa', collected_at: null },
            { job: 'cre_nj', run_id: 'run-nj', dataset_id: 'ds-nj', collected_at: null },
            { job: 'bizbuysell', run_id: 'run-b', dataset_id: 'ds-b', collected_at: '2026-12-16T10:00:00Z' },
        ] }],
        ['GET', '/actor-runs/run-pa', { status: 200, body: { data: { status: 'SUCCEEDED' } } }],
        ['GET', '/actor-runs/run-nj', { status: 200, body: { data: { status: 'RUNNING' } } }],
        ['GET', '/datasets/ds-pa/items', { status: 200, body: [CRE_ITEM, { note: 'summary' }] }],
        ['PATCH', '/rest/v1/apify_runs?job=eq.cre_pa', (url, opts) => { patched.push(JSON.parse(opts.body)); return { status: 204 }; }],
        ['POST', '/acts/', () => { started += 1; return { status: 201, body: { data: { id: `new-${started}`, defaultDatasetId: `nds-${started}` } } }; }],
        ['POST', '/rest/v1/apify_runs', (url, opts) => { saved.push(JSON.parse(opts.body)); return { status: 201 }; }],
    ]));
    const errors = [];
    const events = await listings.fetchListings({ errors });

    assert.deepEqual(errors, []);
    assert.equal(events.length, 1);
    assert.equal(events[0].source_key, 'listing:loopnet:12345');
    assert.equal(patched[0].final_status, 'SUCCEEDED');
    // cre_nj is still running, so only cre_pa and bizbuysell get new runs.
    assert.equal(started, 2);
    assert.deepEqual(saved.map((s) => s.job), ['cre_pa', 'bizbuysell']);
    const startCall = calls.find((c) => c.method === 'POST' && c.url.includes('/acts/kazkn~commercial-real-estate-brokerage-intel/runs'));
    assert.equal(startCall.body.state, 'PA');
    assert.equal(startCall.body.monitoringMode, true);
    assert.equal(startCall.headers.Authorization, 'Bearer apify_api_test');
});

test('fetchListings reports a failed run and an Apify error per job without throwing', async () => {
    process.env.APIFY_TOKEN = 'apify_api_test';
    mockFetch(router([
        ['GET', '/rest/v1/apify_runs', { status: 200, body: [{ job: 'cre_pa', run_id: 'r1', dataset_id: 'd1', collected_at: null }] }],
        ['GET', '/actor-runs/r1', { status: 200, body: { data: { status: 'FAILED' } } }],
        ['PATCH', '/rest/v1/apify_runs', { status: 204 }],
        ['POST', '/acts/', { status: 402, body: { error: { type: 'not-enough-usage', message: 'Monthly usage limit reached' } } }],
    ]));
    const errors = [];
    assert.deepEqual(await listings.fetchListings({ errors }), []);
    assert.ok(errors[0].includes('cre_pa: Apify run FAILED'));
    assert.ok(errors.some((e) => e.includes('Monthly usage limit reached')));
});

test('addressParts handles full and city-only addresses in PA and NJ', () => {
    assert.deepEqual(opp.addressParts('3700 Lancaster Ave, Philadelphia, PA 19104'), { street: '3700 Lancaster Ave', city: 'Philadelphia', state: 'pa' });
    assert.deepEqual(opp.addressParts('Cherry Hill, NJ'), { street: null, city: 'Cherry Hill', state: 'nj' });
    assert.equal(opp.addressParts('Somewhere, TX 75001'), null);
});

test('geocodeMissing uses the Census geocoder, then falls back to an approximate city centre', async () => {
    mockFetch(router([
        ['GET', 'geocoding.geo.census.gov', (url) => (url.includes('Lancaster')
            ? { status: 200, body: { result: { addressMatches: [{ coordinates: { x: -75.196, y: 39.959 } }] } } }
            : { status: 200, body: { result: { addressMatches: [] } } })],
        ['GET', 'nominatim.openstreetmap.org', { status: 200, body: [{ lat: '39.9526', lon: '-75.1652' }] }],
    ]));
    const list = [
        { address: '3700 Lancaster Ave, Philadelphia, PA 19104', lat: null, lng: null },
        { address: 'Philadelphia, PA', lat: null, lng: null, details: 'Asking $450,000' },
    ];
    const placed = await opp.geocodeMissing(list, { sleepMs: 0 });
    assert.equal(placed, 2);
    assert.deepEqual([list[0].lat, list[0].lng], [39.959, -75.196]);
    assert.equal(list[1].lat, 39.9526);
    assert.equal(list[1].details, 'Asking $450,000 · approx. location (city only)');
});
