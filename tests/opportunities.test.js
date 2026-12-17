const test = require('node:test');
const assert = require('node:assert/strict');
const { setEnv, mockFetch, router, event } = require('./helpers');
const opp = require('../netlify/lib/opportunities');

const NOW = new Date('2026-12-17T12:00:00Z');

// A real FDIC branch closing (Univest, University City branch, Philadelphia), trimmed to the fields we read.
const FDIC_PAYLOAD = {
    meta: { total: 2 },
    data: [
        { data: {
            ID: '2dd748fd2ca65a954f9afb4d416d591f', CERT: 7759, INSTNAME: 'Univest Bank and Trust Co.',
            OFF_NAME: 'UNIVERSITY CITY BRANCH', OFF_PADDR: '3601 MARKET ST', OFF_PCITY: 'PHILADELPHIA', OFF_PSTALP: 'PA',
            OFF_PZIP5: '19104', OFF_LATITUDE: 39.95665200518289, OFF_LONGITUDE: -75.19447499662381,
            EFFDATE: '2026-12-04T00:00:00', OFF_SERVTYPE_DESC: 'FULL SERVICE - BRICK AND MORTAR',
        } },
        { data: {
            ID: 'far-away', CERT: 1, INSTNAME: 'Erie Bank', OFF_NAME: 'MAIN', OFF_PADDR: '1 STATE ST', OFF_PCITY: 'ERIE',
            OFF_PSTALP: 'PA', OFF_PZIP5: '16501', OFF_LATITUDE: 42.13, OFF_LONGITUDE: -80.08, EFFDATE: '2026-11-20T00:00:00',
        } },
    ],
};

const WARN_HTML = `
<h2>2026</h2>
<h3>December</h3>
<h4>Gap, LLC</h4>
<p>1800 Arch Street<br>Philadelphia, PA 19103</p>
<p>COUNTY: Philadelphia<br># AFFECTED: 34<br>EFFECTIVE DATE: 1/18/2027<br>CLOSURE OR LAYOFF: Closure</p>
<h4>Some Logistics Co.</h4>
<p>575 Research Drive, Pittston, PA 18640</p>
<p>COUNTY: Luzerne<br># AFFECTED: 226<br>EFFECTIVE DATE: 2/1/2027<br>CLOSURE OR LAYOFF: Layoff</p>
<h4>Old Navy, LLC</h4>
<p>1 Kresge Road, Fairless Hills, PA 19030 (12 affected)<br>516 North Bethlehem Pike<br>Ambler, PA 19002 (8 affected)</p>
<p>COUNTY: Bucks and Montgomery<br># AFFECTED: 20<br>EFFECTIVE DATE: 1/30/2027<br>CLOSURE OR LAYOFF: Closing</p>
<h3>January</h3>
<h4>Old Closed Plant &amp; Co</h4>
<p>50 Rausch Creek Road, Tremont, PA 17981</p>
<p>COUNTY: Schuylkill<br># AFFECTED: 10<br>EFFECTIVE DATE: 1/10/2026<br>CLOSURE OR LAYOFF: Closure</p>
<a href="#top">Return to top</a>`;

const LOCATIONS = [
    { id: 1, type: 'mp', external_id: 'MP 21521', lat: 39.9539052600824, lng: -75.199227479263, radius_miles: 0.5, district: 'District 3' },
    { id: 2, type: 'dunkin', external_id: '304863', property_name: '18th St', lat: 39.95, lng: -75.17 },
    { id: 3, type: 'bww_pa', name: 'Buffalo Wild Wings - Langhorne', lat: 40.17, lng: -74.91 },
];

test.beforeEach(setEnv);

test('radiusFor uses MP radius, 5 mi for BWW, 1 mi for Dunkin', () => {
    assert.equal(opp.radiusFor({ type: 'mp', radius_miles: 1.5 }), 1.5);
    assert.equal(opp.radiusFor({ type: 'bww_nj' }), 5);
    assert.equal(opp.radiusFor({ type: 'dunkin' }), 1);
});

test('matchPoint picks the closest site whose radius contains the point', () => {
    const m = opp.matchPoint({ lat: 39.95665, lng: -75.19447 }, LOCATIONS);
    assert.equal(m.inRange, true);
    assert.equal(m.location_label, 'MP 21521');
    assert.equal(m.district, 'District 3');
    assert.ok(m.distance_mi < 0.5);

    const far = opp.matchPoint({ lat: 42.13, lng: -80.08 }, LOCATIONS);
    assert.equal(far.inRange, false);
    assert.ok(far.distance_mi > 100);
});

test('fdicQueryUrl asks for PA/NJ branch closings (code 721) in the lookback window', () => {
    const full = opp.fdicQueryUrl(NOW);
    assert.ok(full.startsWith(opp.FDIC_URL));
    const url = new URL(full).searchParams.get('filters');
    assert.ok(url.includes('CHANGECODE:721'));
    assert.ok(url.includes('OFF_PSTALP:PA OR OFF_PSTALP:NJ'));
    assert.ok(url.includes('EFFDATE:["2026-08-19" TO *]'));
});

test('parseFdic turns history records into bank events with branch coordinates', () => {
    const [e] = opp.parseFdic(FDIC_PAYLOAD);
    assert.equal(e.source_key, 'fdic:2dd748fd2ca65a954f9afb4d416d591f');
    assert.equal(e.kind, 'bank');
    assert.equal(e.title, 'Univest Bank and Trust Co. – University City Branch closing');
    assert.equal(e.address, '3601 Market St, Philadelphia, PA 19104');
    assert.equal(e.event_date, '2026-12-04');
    assert.equal(e.lat, 39.95665200518289);
    assert.ok(e.url.endsWith('/7759'));
});

test('parseWarnHtml reads year, month, company, addresses and fields', () => {
    const entries = opp.parseWarnHtml(WARN_HTML);
    assert.equal(entries.length, 4);
    assert.equal(entries[0].company, 'Gap, LLC');
    assert.equal(entries[0].year, 2026);
    assert.equal(entries[0].month, 'December');
    assert.equal(entries[0].county, 'Philadelphia');
    assert.equal(entries[0].type, 'Closure');
    assert.equal(entries[3].company, 'Old Closed Plant & Co');
});

test('extractAddresses splits multi-site notices and joins two-line addresses', () => {
    assert.deepEqual(opp.extractAddresses(['1 Kresge Road, Fairless Hills, PA 19030 (12 affected)', '516 North Bethlehem Pike', 'Ambler, PA 19002 (8 affected)']), [
        '1 Kresge Road, Fairless Hills, PA 19030',
        '516 North Bethlehem Pike, Ambler, PA 19002',
    ]);
    assert.deepEqual(opp.splitAddress('1800 Arch Street, Philadelphia, PA 19103'), { street: '1800 Arch Street', city: 'Philadelphia', zip: '19103' });
});

test('warnEvents keeps recent closures only, one event per address', () => {
    const events = opp.warnEvents(opp.parseWarnHtml(WARN_HTML), NOW);
    assert.deepEqual(events.map((e) => e.address), [
        '1800 Arch Street, Philadelphia, PA 19103',
        '1 Kresge Road, Fairless Hills, PA 19030',
        '516 North Bethlehem Pike, Ambler, PA 19002',
    ]);
    assert.equal(events[0].event_date, '2027-01-18');
    assert.equal(events[0].details, '34 workers affected · Philadelphia County');
    assert.ok(events.every((e) => e.source_key.startsWith('warn_pa:')));
});

function scanRoutes({ existing = [], inserted = [], runs = [] } = {}) {
    return router([
        ['GET', '/rest/v1/locations', { status: 200, body: LOCATIONS }],
        ['GET', '/rest/v1/opportunities', { status: 200, body: existing }],
        ['POST', '/rest/v1/opportunities', (url, opts) => { inserted.push(...JSON.parse(opts.body)); return { status: 201, body: [] }; }],
        ['POST', '/rest/v1/opportunity_scan_runs', (url, opts) => { runs.push(JSON.parse(opts.body)); return { status: 201, body: [] }; }],
        ['GET', 'api.fdic.gov', { status: 200, body: FDIC_PAYLOAD }],
        ['GET', 'pa.gov', { status: 200, body: WARN_HTML }],
        ['GET', 'nominatim.openstreetmap.org', (url) => (url.includes('Arch')
            ? { status: 200, body: [{ lat: '39.9555', lon: '-75.1695' }] }
            : { status: 200, body: [] })],
    ]);
}

test('runOpportunityScan stores every new event and marks in-radius ones pending', async () => {
    const inserted = [];
    const runs = [];
    mockFetch(scanRoutes({ inserted, runs }));
    const result = await opp.runOpportunityScan({ sleepMs: 0, now: NOW });

    assert.equal(result.checked, 5);
    assert.equal(result.newEvents, 5);
    assert.deepEqual(result.errors, []);
    const byKey = Object.fromEntries(inserted.map((r) => [r.title, r]));
    assert.equal(byKey['Univest Bank and Trust Co. – University City Branch closing'].status, 'pending');
    assert.equal(byKey['Univest Bank and Trust Co. – University City Branch closing'].location_label, 'MP 21521');
    assert.equal(byKey['Erie Bank – Main closing'].status, 'out_of_range');
    // Gap at 1800 Arch St geocodes ~0.03 mi from the 18th St Dunkin (1 mi radius).
    assert.equal(byKey['Gap, LLC closing'].status, 'pending');
    assert.equal(byKey['Gap, LLC closing'].location_label, 'Dunkin #304863 (18th St)');
    assert.equal(inserted.filter((r) => r.status === 'no_coords').length, 2);
    // PostgREST bulk inserts need identical keys on every row.
    const keySets = new Set(inserted.map((r) => Object.keys(r).sort().join(',')));
    assert.equal(keySets.size, 1);
    assert.equal(result.newMatches, 2);
    assert.equal(runs[0].new_matches, 2);
});

test('runOpportunityScan skips events it has already stored and records source errors', async () => {
    const inserted = [];
    const runs = [];
    const routes = scanRoutes({ existing: [{ id: 9, source_key: 'fdic:2dd748fd2ca65a954f9afb4d416d591f', status: 'approved' }, { id: 10, source_key: 'fdic:far-away', status: 'out_of_range' }], inserted, runs });
    mockFetch((url, opts) => (url.includes('pa.gov') ? { status: 503, body: 'down' } : routes(url, opts)));
    const result = await opp.runOpportunityScan({ sleepMs: 0, now: NOW });
    assert.equal(result.newEvents, 0);
    assert.equal(inserted.length, 0);
    assert.equal(result.errors.length, 1);
    assert.ok(result.errors[0].startsWith('warn_pa:'));
    assert.ok(runs[0].note.includes('warn_pa'));
});

test('sendAlert emails matches only when Resend is configured', async () => {
    const calls = mockFetch(router([['POST', 'api.resend.com/emails', { status: 200, body: { id: 'x' } }]]));
    const match = { kind: 'bank', title: 'Bank closing', address: '1 Main St', distance_mi: 0.4, location_label: 'MP 21521', district: 'District 3', event_date: '2026-12-04' };
    delete process.env.RESEND_API_KEY;
    assert.equal(await opp.sendAlert([match]), false);
    process.env.RESEND_API_KEY = 'k';
    process.env.ALERT_EMAIL_TO = 'a@pcg.com, b@pcg.com';
    assert.equal(await opp.sendAlert([match]), true);
    assert.deepEqual(calls[0].body.to, ['a@pcg.com', 'b@pcg.com']);
    assert.ok(calls[0].body.text.includes('0.4 mi from MP 21521 (District 3)'));
    assert.ok(calls[0].body.html.includes('PEOPLE CAPITAL GROUP'));
    assert.ok(calls[0].body.html.includes('0.4 mi from MP 21521 · District 3'));
    assert.equal(calls[0].body.subject, 'PCG Map: Bank branch closing 0.4 mi from District 3');
    assert.ok(!opp.alertHtml([{ ...match, title: '<script>x</script>' }], 'https://x').includes('<script>x'));
    delete process.env.RESEND_API_KEY;
    delete process.env.ALERT_EMAIL_TO;
});

test('sendAlert uses Gmail SMTP when a Google app password is set', async () => {
    const sent = [];
    let options;
    const createTransport = (o) => { options = o; return { sendMail: async (m) => { sent.push(m); } }; };
    const match = { kind: 'closure', title: 'Gap, LLC closing', address: '1800 Arch St', distance_mi: 0.42, location_label: 'Dunkin #304863', radius_mi: 1 };
    process.env.ALERT_EMAIL_TO = 'ops@pcg.com';
    process.env.GMAIL_USER = 'alerts@pcg.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
    process.env.RESEND_API_KEY = 'should-not-be-used';
    assert.equal(await opp.sendAlert([match], new Date(), { createTransport }), true);
    assert.equal(options.host, 'smtp.gmail.com');
    assert.equal(options.auth.pass, 'abcdefghijklmnop');
    assert.equal(sent[0].from, 'PCG Map <alerts@pcg.com>');
    assert.equal(sent[0].to, 'ops@pcg.com');
    assert.ok(sent[0].html.includes('PEOPLE CAPITAL GROUP'));
    ['ALERT_EMAIL_TO', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'RESEND_API_KEY'].forEach((k) => delete process.env[k]);
});

test('admin-opportunities requires an admin and approves pending items', async () => {
    const handler = require('../netlify/functions/admin-opportunities').handler;
    mockFetch(router([['GET', '/auth/v1/user', { status: 401, body: {} }]]));
    const denied = await handler(event({ method: 'GET', headers: { authorization: 'Bearer t' } }));
    assert.equal(denied.statusCode, 401);

    const calls = mockFetch(router([
        ['GET', '/auth/v1/user', { status: 200, body: { id: 'u1' } }],
        ['GET', '/rest/v1/profiles', { status: 200, body: [{ id: 'u1', role: 'admin', active: true }] }],
        ['PATCH', '/rest/v1/opportunities?id=eq.7&status=eq.pending', { status: 200, body: [{ id: 7 }] }],
    ]));
    const ok = await handler(event({ method: 'POST', headers: { authorization: 'Bearer t' }, body: { action: 'approve', id: 7 } }));
    assert.equal(ok.statusCode, 200);
    assert.equal(calls.at(-1).body.status, 'approved');
});
