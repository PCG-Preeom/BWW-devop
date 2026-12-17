const { HttpError, json, parseBody, wrap } = require('../lib/http');
const { requireAdmin } = require('../lib/auth');
const { rest } = require('../lib/supabase');
const { runOpportunityScan } = require('../lib/opportunities');

const COLUMNS = 'id,source,kind,title,address,lat,lng,event_date,url,details,location_label,location_type,district,distance_mi,radius_mi,status,first_seen';
// Small budgets keep a button-triggered scan under Netlify's 10 second limit; the daily run does the rest.
const ADMIN_SCAN_GEOCODE_LIMIT = 2;
const ADMIN_SCAN_CENSUS_LIMIT = 12;

async function overview() {
    const pending = await rest(`/opportunities?status=eq.pending&select=${COLUMNS}&order=distance_mi.asc`);
    if (!pending.ok) {
        throw new Error(`Pending list failed (status ${pending.status}). Did you run supabase-opportunities.sql?`);
    }
    const runs = await rest('/opportunity_scan_runs?select=ran_at,checked,new_events,new_matches,note&order=ran_at.desc&limit=1');
    const lastRun = runs.ok && Array.isArray(runs.data) && runs.data[0] ? runs.data[0] : null;
    return json(200, { pending: pending.data, lastRun });
}

async function review(body, status) {
    const n = Number(body.id);
    if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'bad_id', 'Invalid id.');
    const r = await rest(`/opportunities?id=eq.${n}&status=eq.pending`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { status, reviewed_at: new Date().toISOString() },
    });
    if (!r.ok) throw new Error(`Updating the opportunity failed (status ${r.status}).`);
    if (!Array.isArray(r.data) || !r.data[0]) throw new HttpError(409, 'not_pending', 'That item was already reviewed.');
    return json(200, { ok: true });
}

exports.handler = wrap(async (event) => {
    await requireAdmin(event);

    if (event.httpMethod === 'GET') return overview();
    if (event.httpMethod !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');

    const body = parseBody(event);
    switch (body.action) {
        case 'scan': {
            try {
                return json(200, { result: await runOpportunityScan({ maxGeocode: ADMIN_SCAN_GEOCODE_LIMIT, censusBudget: ADMIN_SCAN_CENSUS_LIMIT }) });
            } catch (err) {
                console.error(err);
                throw new HttpError(502, 'scan_failed', err.message);
            }
        }
        case 'approve': return review(body, 'approved');
        case 'dismiss': return review(body, 'dismissed');
        default: throw new HttpError(400, 'bad_action', 'Unknown action.');
    }
});
