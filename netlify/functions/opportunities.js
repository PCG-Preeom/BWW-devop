// Approved opportunities for the map layer (any logged-in user).
const { json, wrap } = require('../lib/http');
const { requireSession } = require('../lib/auth');
const { rest } = require('../lib/supabase');

const COLUMNS = 'id,kind,title,address,lat,lng,event_date,url,details,location_label,district,distance_mi';

exports.handler = wrap(async (event) => {
    await requireSession(event);
    const r = await rest(`/opportunities?status=eq.approved&lat=not.is.null&lng=not.is.null&select=${COLUMNS}&order=first_seen.desc&limit=500`);
    // Before supabase-opportunities.sql is run the table does not exist; show an empty layer instead of failing.
    if (!r.ok) return json(200, { opportunities: [] });
    return json(200, { opportunities: r.data || [] });
});
