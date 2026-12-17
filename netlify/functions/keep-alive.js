// Runs daily (see the schedule in netlify.toml). Scheduled functions have no public URL.
// Free Supabase projects pause after about a week with no database activity, which
// locked everyone out once; the weekly BWW scan alone was too close to that limit.
// One tiny read a day keeps the project awake.
const { rest } = require('../lib/supabase');

exports.handler = async () => {
    try {
        const res = await rest('/locations?select=id&limit=1');
        if (!res.ok) throw new Error(`Supabase answered ${res.status}`);
        console.log('Supabase keep-alive ok');
        return { statusCode: 200, body: JSON.stringify({ ok: true }) };
    } catch (err) {
        console.error('Supabase keep-alive failed:', err.message);
        return { statusCode: 500, body: JSON.stringify({ error: 'keep_alive_failed' }) };
    }
};
