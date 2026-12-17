// Nearby Opportunities: finds closings and listings near our MP, BWW and Dunkin sites.
// Sources (all free, no API keys):
//   - FDIC BankFind history API: bank branch closings in PA and NJ (change code 721), with coordinates.
//   - PA Department of Labor WARN notices: business closures in PA (addresses are geocoded).
// Every event is stored once in the `opportunities` table; events inside a site's radius
// are marked `pending` for admin review, the rest `out_of_range`.
const crypto = require('crypto');
const { rest } = require('./supabase');
const { geocode } = require('./bwwscan');

const FDIC_URL = 'https://api.fdic.gov/banks/history';
const PA_WARN_URL = 'https://www.pa.gov/agencies/dli/programs-services/workforce-development-home/warn-requirements/warn-notices';
const USER_AGENT = 'PCGMap-OpportunityScan/1.0 (daily nearby-closings check for an internal map)';

const FDIC_LOOKBACK_DAYS = 120;   // how far back to read branch closings each run (duplicates are skipped)
const WARN_MAX_AGE_DAYS = 60;     // ignore WARN closures that took effect longer ago than this

// Alert radius per site type. MP sites use their own radius_miles from the locations table.
// BWW matches the map's default 5 mile BWW territory circle. Override with env vars if needed.
function radiusFor(location) {
    if (location.type === 'mp') return Number(location.radius_miles) || 1;
    if (location.type === 'bww_pa' || location.type === 'bww_nj') return Number(process.env.OPP_BWW_RADIUS_MILES) || 5;
    if (location.type === 'dunkin') return Number(process.env.OPP_DUNKIN_RADIUS_MILES) || 1;
    return 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function miles(a, b) {
    const R = 3958.8;
    const rad = (d) => (d * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
}

function locationLabel(loc) {
    if (loc.type === 'mp') return loc.external_id && /^MP\b/i.test(loc.external_id) ? loc.external_id : `MP ${loc.external_id}`;
    if (loc.type === 'dunkin') return `Dunkin #${loc.external_id}${loc.property_name ? ` (${loc.property_name})` : ''}`;
    return loc.name || `Location ${loc.id}`;
}

// Finds the closest site whose radius contains the point. Also reports the nearest site overall,
// so out-of-range events still show how far away they are.
function matchPoint(point, locations) {
    let inside = null;
    let nearest = null;
    for (const loc of locations) {
        if (loc.lat == null || loc.lng == null) continue;
        const d = miles(point, { lat: loc.lat, lng: loc.lng });
        const r = radiusFor(loc);
        if (!nearest || d < nearest.distance) nearest = { loc, distance: d, radius: r };
        if (d <= r && (!inside || d < inside.distance)) inside = { loc, distance: d, radius: r };
    }
    const pick = inside || nearest;
    if (!pick) return { inRange: false };
    return {
        inRange: Boolean(inside),
        location_id: pick.loc.id,
        location_label: locationLabel(pick.loc),
        location_type: pick.loc.type,
        district: pick.loc.district || null,
        distance_mi: Math.round(pick.distance * 100) / 100,
        radius_mi: pick.radius,
    };
}

const titleCase = (s) => String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
const isoDay = (d) => d.toISOString().slice(0, 10);

// ---------- FDIC bank branch closings ----------
function fdicQueryUrl(now = new Date()) {
    const since = isoDay(new Date(now.getTime() - FDIC_LOOKBACK_DAYS * 86400000));
    const params = new URLSearchParams({
        filters: `CHANGECODE:721 AND (OFF_PSTALP:PA OR OFF_PSTALP:NJ) AND EFFDATE:["${since}" TO *]`,
        fields: 'ID,CERT,INSTNAME,OFF_NAME,OFF_PADDR,OFF_PCITY,OFF_PSTALP,OFF_PZIP5,OFF_LATITUDE,OFF_LONGITUDE,EFFDATE,OFF_SERVTYPE_DESC',
        sort_by: 'EFFDATE',
        sort_order: 'DESC',
        limit: '1000',
        format: 'json',
    });
    return `${FDIC_URL}?${params}`;
}

function parseFdic(payload) {
    const rows = Array.isArray(payload && payload.data) ? payload.data : [];
    return rows
        .map((r) => (r && r.data) || r)
        .filter((d) => d && d.ID)
        .map((d) => {
            const lat = Number(d.OFF_LATITUDE);
            const lng = Number(d.OFF_LONGITUDE);
            const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;
            const branch = d.OFF_NAME ? ` – ${titleCase(d.OFF_NAME)}` : '';
            return {
                source: 'fdic',
                source_key: `fdic:${d.ID}`,
                kind: 'bank',
                title: `${d.INSTNAME || 'Bank'}${branch} closing`,
                address: [titleCase(d.OFF_PADDR), titleCase(d.OFF_PCITY), [d.OFF_PSTALP, d.OFF_PZIP5].filter(Boolean).join(' ')]
                    .filter(Boolean).join(', '),
                lat: hasCoords ? lat : null,
                lng: hasCoords ? lng : null,
                event_date: d.EFFDATE ? String(d.EFFDATE).slice(0, 10) : null,
                url: d.CERT ? `https://banks.data.fdic.gov/bankfind-suite/bankfind/details/${d.CERT}` : null,
                details: d.OFF_SERVTYPE_DESC ? titleCase(d.OFF_SERVTYPE_DESC) : null,
            };
        });
}

async function fetchFdicClosings(now = new Date()) {
    const res = await fetch(fdicQueryUrl(now), { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`FDIC request failed (status ${res.status})`);
    return parseFdic(JSON.parse(await res.text()));
}

// ---------- Pennsylvania WARN notices ----------
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ENTITIES = { amp: '&', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: '-', mdash: '-' };

function htmlToLines(html) {
    return String(html)
        .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h[1-6]|li|tr|td|section|article)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        .replace(/&([a-z]+);/gi, (m, name) => (ENTITIES[name.toLowerCase()] !== undefined ? ENTITIES[name.toLowerCase()] : m))
        .split('\n')
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

const FIELD_RE = {
    county: /^COUNTY\s*:\s*(.*)$/i,
    affected: /^#\s*AFFECTED\s*:\s*(.*)$/i,
    effective: /^(?:LAYOFF\s+)?EFFECTIVE\s+DATE\s*:\s*(.*)$/i,
    type: /^CLOS(?:URE|ING)\s+OR\s+LAYOFF\s*:\s*(.*)$/i,
};
const ZIP_LINE_RE = /\b(?:PA|Pennsylvania)\.?,?\s*\d{5}\b/i;

function parseUsDate(text) {
    const m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(text || '');
    if (!m) return null;
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, Number(m[1]) - 1, Number(m[2])));
    return Number.isNaN(d.getTime()) ? null : isoDay(d);
}

// Splits the lines between a company name and its COUNTY: field into individual street addresses.
function extractAddresses(lines) {
    const out = [];
    let buffer = [];
    for (const line of lines) {
        buffer.push(line);
        if (ZIP_LINE_RE.test(line)) {
            let start = 0;
            for (let i = buffer.length - 1; i >= 0; i -= 1) {
                if (/^\d/.test(buffer[i])) { start = i; break; }
            }
            out.push(buffer.slice(start).join(', ').replace(/\s*\([^)]*\)\s*$/, '').replace(/,\s*,/g, ','));
            buffer = [];
        }
    }
    return out;
}

function splitAddress(address) {
    const m = /^(.*?),\s*([^,]+?),?\s+(?:PA|Pennsylvania)\.?,?\s*(\d{5})/i.exec(address);
    if (!m) return null;
    return { street: m[1].trim(), city: m[2].trim(), zip: m[3] };
}

function parseWarnHtml(html) {
    const lines = htmlToLines(html);
    const entries = [];
    let year = null;
    let month = null;
    let current = null;

    const flush = () => {
        if (current && current.type) entries.push(current);
        current = null;
    };

    for (const line of lines) {
        if (/^20\d{2}$/.test(line)) { flush(); year = Number(line); month = null; continue; }
        if (MONTHS.includes(line.toLowerCase())) { flush(); month = line; continue; }

        const field = Object.keys(FIELD_RE).find((k) => FIELD_RE[k].test(line));
        if (field) {
            if (!current) continue;
            current[field] = line.match(FIELD_RE[field])[1].trim();
            current.hasFields = true;
            continue;
        }
        if (!current || current.hasFields) {
            flush();
            current = { company: line.replace(/^\*+|\*+$/g, '').trim(), addressLines: [], year, month };
        } else {
            current.addressLines.push(line);
        }
    }
    flush();
    return entries;
}

function warnEvents(entries, now = new Date()) {
    const cutoff = isoDay(new Date(now.getTime() - WARN_MAX_AGE_DAYS * 86400000));
    const events = [];
    for (const e of entries) {
        if (!/clos/i.test(e.type || '')) continue; // closures only; layoffs leave the building occupied
        const effective = parseUsDate(e.effective);
        if (effective && effective < cutoff) continue;
        if (!effective && e.year && e.year < now.getUTCFullYear() - 1) continue;
        for (const address of extractAddresses(e.addressLines)) {
            const hash = crypto.createHash('sha1').update(`${e.company}|${address}|${e.effective || ''}`).digest('hex').slice(0, 16);
            events.push({
                source: 'warn_pa',
                source_key: `warn_pa:${hash}`,
                kind: 'closure',
                title: `${e.company} closing`,
                address,
                lat: null,
                lng: null,
                event_date: effective,
                url: PA_WARN_URL,
                details: [e.affected ? `${e.affected} workers affected` : null, e.county ? `${titleCase(e.county)} County` : null]
                    .filter(Boolean).join(' · ') || null,
            });
        }
    }
    return events;
}

async function fetchPaWarn(now = new Date()) {
    const res = await fetch(PA_WARN_URL, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } });
    if (!res.ok) throw new Error(`PA WARN page failed (status ${res.status})`);
    const entries = parseWarnHtml(await res.text());
    if (!entries.length) throw new Error('PA WARN page had no recognizable notices (the page layout may have changed)');
    return warnEvents(entries, now);
}

async function geocodeEvent(event) {
    const parts = splitAddress(event.address || '');
    if (!parts) return null;
    return geocode(parts.street, parts.city, 'pa');
}

// ---------- Email alert (optional) ----------
// Sends one email listing new nearby opportunities. Needs RESEND_API_KEY and ALERT_EMAIL_TO
// (comma-separated) in the Netlify environment; does nothing if they are not set.
async function sendAlert(matches) {
    const key = process.env.RESEND_API_KEY;
    const to = (process.env.ALERT_EMAIL_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!key || !to.length || !matches.length) return false;
    const icon = { bank: '🏦', closure: '🏭', listing: '🏷️' };
    const lines = matches.map((m) => `${icon[m.kind] || '•'} ${m.title} — ${m.address || 'address n/a'}\n`
        + `   ${m.distance_mi} mi from ${m.location_label}${m.district ? ` (${m.district})` : ''}`
        + `${m.event_date ? `, effective ${m.event_date}` : ''}${m.url ? `\n   ${m.url}` : ''}`);
    const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            from: process.env.ALERT_EMAIL_FROM || 'PCG Map <onboarding@resend.dev>',
            to,
            subject: `PCG Map: ${matches.length} new opportunit${matches.length === 1 ? 'y' : 'ies'} near our sites`,
            text: `${lines.join('\n\n')}\n\nReview them in PCG Map > Admin > Nearby opportunities.`,
        }),
    });
    return res.ok;
}

// ---------- Scan ----------
async function loadLocations() {
    const r = await rest('/locations?active=eq.true&select=id,type,external_id,name,property_name,district,lat,lng,radius_miles&limit=5000');
    if (!r.ok) throw new Error(`Could not read locations (status ${r.status}). Did you run supabase-opportunities.sql?`);
    return Array.isArray(r.data) ? r.data : [];
}

function rowFor(event, locations) {
    if (event.lat == null || event.lng == null) return { ...event, status: 'no_coords' };
    const m = matchPoint({ lat: event.lat, lng: event.lng }, locations);
    const { inRange, ...match } = m;
    return { ...event, ...match, status: inRange ? 'pending' : 'out_of_range' };
}

async function recordRun(fields) {
    await rest('/opportunity_scan_runs', { method: 'POST', body: fields });
}

const SOURCES = { fdic: fetchFdicClosings, warn_pa: fetchPaWarn };

async function runOpportunityScan({ maxGeocode = 15, sleepMs = 1100, notify = false, now = new Date(), sources = Object.keys(SOURCES) } = {}) {
    const locations = await loadLocations();
    const existingRes = await rest('/opportunities?select=id,source_key,status,address&limit=50000');
    if (!existingRes.ok) throw new Error(`Could not read opportunities (status ${existingRes.status}). Did you run supabase-opportunities.sql?`);
    const existing = existingRes.data || [];
    const seen = new Set(existing.map((r) => r.source_key));

    const errors = [];
    let events = [];
    for (const name of sources) {
        try {
            events = events.concat(await SOURCES[name](now));
        } catch (err) {
            errors.push(`${name}: ${err.message}`);
        }
    }

    const fresh = [];
    const keys = new Set();
    for (const e of events) {
        if (seen.has(e.source_key) || keys.has(e.source_key)) continue;
        keys.add(e.source_key);
        fresh.push(e);
    }

    let budget = maxGeocode;
    let geocoded = 0;
    const rows = [];
    for (const e of fresh) {
        if ((e.lat == null || e.lng == null) && budget > 0) {
            const coords = await geocodeEvent(e);
            budget -= 1;
            if (sleepMs) await sleep(sleepMs);
            if (coords) { Object.assign(e, coords); geocoded += 1; }
        }
        rows.push(rowFor(e, locations));
    }
    if (rows.length) {
        const ins = await rest('/opportunities', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: rows });
        if (!ins.ok) throw new Error(`Saving opportunities failed (status ${ins.status}).`);
    }

    // Retry geocoding for earlier events that still have no coordinates.
    const retried = [];
    for (const r of existing.filter((x) => x.status === 'no_coords' && x.address)) {
        if (budget <= 0) break;
        const coords = await geocodeEvent(r);
        budget -= 1;
        if (sleepMs) await sleep(sleepMs);
        if (!coords) continue;
        const { source_key: _k, id: _i, ...patch } = rowFor({ ...r, ...coords }, locations);
        const p = await rest(`/opportunities?id=eq.${r.id}`, { method: 'PATCH', body: { lat: coords.lat, lng: coords.lng, ...pick(patch) } });
        if (p.ok) { geocoded += 1; if (patch.status === 'pending') retried.push({ ...r, ...patch }); }
    }

    const matches = rows.filter((r) => r.status === 'pending').concat(retried);
    let emailed = false;
    if (notify && matches.length) {
        try { emailed = await sendAlert(matches); } catch (err) { errors.push(`email: ${err.message}`); }
    }

    await recordRun({ checked: events.length, new_events: fresh.length, new_matches: matches.length, note: errors.length ? errors.join(' | ') : null });
    return { checked: events.length, newEvents: fresh.length, newMatches: matches.length, geocoded, emailed, errors };
}

// Only the match columns, for PATCHing a row after a late geocode.
function pick(p) {
    const keysToKeep = ['location_id', 'location_label', 'location_type', 'district', 'distance_mi', 'radius_mi', 'status'];
    return Object.fromEntries(keysToKeep.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
}

module.exports = {
    FDIC_URL, PA_WARN_URL, radiusFor, miles, locationLabel, matchPoint,
    fdicQueryUrl, parseFdic, fetchFdicClosings,
    htmlToLines, parseWarnHtml, extractAddresses, splitAddress, parseUsDate, warnEvents, fetchPaWarn,
    sendAlert, runOpportunityScan,
};
