// Nearby Opportunities: finds closings and listings near our MP, BWW and Dunkin sites.
// Sources (all free, no API keys):
//   - FDIC BankFind history API: bank branch closings in PA and NJ (change code 721), with coordinates.
//   - PA Department of Labor WARN notices: business closures in PA (addresses are geocoded).
// Every event is stored once in the `opportunities` table; events inside a site's radius
// are marked `pending` for admin review, the rest `out_of_range`.
const crypto = require('crypto');
const { rest } = require('./supabase');
const { geocode, inServiceArea } = require('./bwwscan');
const { fetchListings } = require('./listings');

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

// ---------- Geocoding ----------
// Street addresses go to the US Census geocoder first (free, no key, no one-per-second limit,
// so several run in parallel). Whatever it cannot place falls back to OpenStreetMap Nominatim
// (one per second): street-level when there is a street, otherwise the city centre, which is
// flagged as approximate.
const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

async function censusGeocode(address) {
    const params = new URLSearchParams({ address, benchmark: 'Public_AR_Current', format: 'json' });
    try {
        const res = await fetch(`${CENSUS_URL}?${params}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
        if (!res.ok) return null;
        const d = JSON.parse(await res.text());
        const m = d && d.result && Array.isArray(d.result.addressMatches) ? d.result.addressMatches[0] : null;
        if (!m || !m.coordinates) return null;
        const lat = Number(m.coordinates.y);
        const lng = Number(m.coordinates.x);
        return Number.isFinite(lat) && Number.isFinite(lng) && inServiceArea(lat, lng) ? { lat, lng } : null;
    } catch {
        return null;
    }
}

// "..., City, PA 19103" or "City, PA" -> { street, city, state }
function addressParts(address) {
    const m = /^(?:(.*?),\s*)?([^,]+?),\s*(PA|NJ|Pennsylvania|New Jersey)\.?(?:,?\s*\d{5}(?:-\d{4})?)?\s*$/i.exec(String(address || '').trim());
    if (!m) return null;
    const st = m[3].length === 2 ? m[3].toLowerCase() : (/^new/i.test(m[3]) ? 'nj' : 'pa');
    return { street: m[1] ? m[1].trim() : null, city: m[2].trim(), state: st };
}

async function cityGeocode(city, state) {
    const params = new URLSearchParams({ format: 'json', limit: '1', countrycodes: 'us', city, state: state.toUpperCase() });
    try {
        const res = await fetch(`${NOMINATIM_URL}?${params}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
        if (!res.ok) return null;
        const rows = JSON.parse(await res.text());
        if (!Array.isArray(rows) || !rows[0]) return null;
        const lat = Number(rows[0].lat);
        const lng = Number(rows[0].lon);
        return Number.isFinite(lat) && Number.isFinite(lng) && inServiceArea(lat, lng) ? { lat, lng } : null;
    } catch {
        return null;
    }
}

async function slowGeocode(event) {
    const parts = addressParts(event.address);
    if (!parts) return null;
    if (parts.street && /^\d/.test(parts.street)) {
        const hit = await geocode(parts.street, parts.city, parts.state);
        if (hit) return hit;
    }
    const hit = await cityGeocode(parts.city, parts.state);
    return hit ? { ...hit, approx: true } : null;
}

// Fills lat/lng on the given events in place. Returns how many were placed.
async function geocodeMissing(list, { censusBudget = 40, slowBudget = 10, sleepMs = 1100, concurrency = 6 } = {}) {
    let placed = 0;
    const needs = list.filter((e) => e.lat == null || e.lng == null);

    const streetLevel = needs.filter((e) => /^\s*\d/.test(e.address || '')).slice(0, censusBudget);
    for (let i = 0; i < streetLevel.length; i += concurrency) {
        const batch = streetLevel.slice(i, i + concurrency);
        const hits = await Promise.all(batch.map((e) => censusGeocode(e.address)));
        hits.forEach((hit, j) => { if (hit) { Object.assign(batch[j], hit); placed += 1; } });
    }

    let budget = slowBudget;
    for (const e of needs) {
        if (budget <= 0) break;
        if (e.lat != null && e.lng != null) continue;
        const hit = await slowGeocode(e);
        budget -= 1;
        if (sleepMs) await sleep(sleepMs);
        if (!hit) continue;
        e.lat = hit.lat;
        e.lng = hit.lng;
        if (hit.approx) e.details = [e.details, 'approx. location (city only)'].filter(Boolean).join(' · ');
        placed += 1;
    }
    return placed;
}

// ---------- Email alert (optional) ----------
// Sends one branded email listing new nearby opportunities. Needs RESEND_API_KEY and ALERT_EMAIL_TO
// (comma-separated) in the Netlify environment; does nothing if they are not set.
const KIND_STYLE = {
    bank: { icon: '🏦', label: 'Bank branch closing', color: '#0f766e' },
    closure: { icon: '🏭', label: 'Business closure', color: '#7c3aed' },
    listing: { icon: '🏷️', label: 'For sale / lease', color: '#c2410c' },
};

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function prettyDate(iso) {
    if (!iso) return null;
    const d = new Date(`${iso}T12:00:00Z`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function alertSubject(matches) {
    const n = matches.length;
    const first = matches[0];
    const near = first.district || first.location_label;
    return n === 1
        ? `PCG Map: ${(KIND_STYLE[first.kind] || {}).label || 'Opportunity'} ${first.distance_mi} mi from ${near}`
        : `PCG Map: ${n} new opportunities near our sites`;
}

function alertText(matches, siteUrl) {
    const lines = matches.map((m) => `${(KIND_STYLE[m.kind] || {}).icon || '•'} ${m.title} — ${m.address || 'address n/a'}\n`
        + `   ${m.distance_mi} mi from ${m.location_label}${m.district ? ` (${m.district})` : ''}`
        + `${m.event_date ? `, effective ${prettyDate(m.event_date)}` : ''}${m.url ? `\n   ${m.url}` : ''}`);
    return `${lines.join('\n\n')}\n\nReview them in PCG Map > Admin > Nearby opportunities: ${siteUrl}`;
}

function alertHtml(matches, siteUrl, now = new Date()) {
    const sorted = [...matches].sort((a, b) => (a.distance_mi || 0) - (b.distance_mi || 0));
    const cards = sorted.map((m) => {
        const k = KIND_STYLE[m.kind] || { icon: '•', label: 'Opportunity', color: '#475569' };
        const mapsUrl = m.lat != null && m.lng != null
            ? `https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lng}`
            : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(m.address || '')}`;
        const meta = [m.event_date ? `Effective ${prettyDate(m.event_date)}` : null, m.details].filter(Boolean).map(esc).join(' &nbsp;·&nbsp; ');
        return `
        <tr><td style="padding:0 0 14px 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e5e7eb;border-left:4px solid ${k.color};border-radius:8px;">
            <tr><td style="padding:16px 18px;font-family:Arial,Helvetica,sans-serif;">
              <div style="font-size:11px;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;color:${k.color};">${k.icon} ${esc(k.label)}</div>
              <div style="font-size:17px;font-weight:bold;color:#111827;margin:6px 0 4px;">${esc(m.title)}</div>
              <div style="font-size:14px;color:#374151;">${esc(m.address || 'Address not listed')}</div>
              ${meta ? `<div style="font-size:13px;color:#6b7280;margin-top:4px;">${meta}</div>` : ''}
              <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:12px;"><tr>
                <td style="background:#fef3c7;border-radius:999px;padding:6px 12px;font-size:13px;font-weight:bold;color:#92400e;font-family:Arial,Helvetica,sans-serif;">
                  📍 ${esc(m.distance_mi)} mi from ${esc(m.location_label)}${m.district ? ` · ${esc(m.district)}` : ''}
                </td>
                ${m.radius_mi ? `<td style="padding-left:8px;font-size:12px;color:#6b7280;font-family:Arial,Helvetica,sans-serif;">inside its ${esc(m.radius_mi)} mi radius</td>` : ''}
              </tr></table>
              <div style="margin-top:12px;font-size:13px;font-family:Arial,Helvetica,sans-serif;">
                <a href="${esc(mapsUrl)}" style="color:#b45309;text-decoration:none;font-weight:bold;">Open in Google Maps →</a>
                ${m.url ? `&nbsp;&nbsp;&nbsp;<a href="${esc(m.url)}" style="color:#b45309;text-decoration:none;font-weight:bold;">Source →</a>` : ''}
              </div>
            </td></tr>
          </table>
        </td></tr>`;
    }).join('');

    const dateLine = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
    const count = matches.length;
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PCG Map alert</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;">
    <tr><td align="center" style="padding:24px 12px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr><td style="background:#0b0d10;border-radius:10px 10px 0 0;padding:22px 24px;font-family:Georgia,'Times New Roman',serif;">
          <div style="color:#d4a72c;font-size:20px;letter-spacing:.12em;font-weight:bold;">PEOPLE CAPITAL GROUP</div>
          <div style="color:#9ca3af;font-size:12px;letter-spacing:.08em;margin-top:4px;font-family:Arial,Helvetica,sans-serif;">PCG MAP · NEARBY OPPORTUNITIES</div>
        </td></tr>
        <tr><td style="background:#f9fafb;padding:22px 24px 8px;font-family:Arial,Helvetica,sans-serif;">
          <div style="font-size:20px;font-weight:bold;color:#111827;">${count} new ${count === 1 ? 'opportunity' : 'opportunities'} near our sites</div>
          <div style="font-size:13px;color:#6b7280;margin-top:4px;">${esc(dateLine)} · closest first</div>
        </td></tr>
        <tr><td style="background:#f9fafb;padding:12px 24px 4px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${cards}</table>
        </td></tr>
        <tr><td align="center" style="background:#f9fafb;padding:6px 24px 26px;">
          <a href="${esc(siteUrl)}" style="display:inline-block;background:#d4a72c;color:#111827;font-family:Arial,Helvetica,sans-serif;font-weight:bold;font-size:14px;text-decoration:none;padding:12px 22px;border-radius:6px;">Review in PCG Map</a>
          <div style="font-size:12px;color:#6b7280;margin-top:10px;font-family:Arial,Helvetica,sans-serif;">Admin → Nearby opportunities → Add to map or Dismiss</div>
        </td></tr>
        <tr><td style="background:#0b0d10;border-radius:0 0 10px 10px;padding:14px 24px;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#9ca3af;">
          Sources: FDIC BankFind (bank branch closings), PA Department of Labor WARN notices, and LoopNet, Crexi and BizBuySell listings. Sent automatically by the daily PCG Map scan.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// Two ways to send, checked in this order:
//   1. Google Workspace / Gmail: GMAIL_USER (the sending address) + GMAIL_APP_PASSWORD (a 16-character app password).
//   2. Resend: RESEND_API_KEY (+ ALERT_EMAIL_FROM on a verified domain).
// Recipients always come from ALERT_EMAIL_TO (comma-separated). With neither set, no email is sent.
async function sendAlert(matches, now = new Date(), { createTransport } = {}) {
    const to = (process.env.ALERT_EMAIL_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!to.length || !matches.length) return false;
    const siteUrl = process.env.URL || 'https://bww-devop.netlify.app'; // Netlify sets URL to the site's main address
    const message = {
        subject: alertSubject(matches),
        html: alertHtml(matches, siteUrl, now),
        text: alertText(matches, siteUrl),
    };

    const gmailUser = process.env.GMAIL_USER;
    const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, ''); // Google shows it with spaces
    if (gmailUser && gmailPass) {
        const make = createTransport || require('nodemailer').createTransport;
        const transport = make({
            host: 'smtp.gmail.com',
            port: 465,
            secure: true,
            auth: { user: gmailUser, pass: gmailPass },
        });
        await transport.sendMail({ from: `PCG Map <${gmailUser}>`, to: to.join(', '), ...message });
        return true;
    }

    const key = process.env.RESEND_API_KEY;
    if (!key) return false;
    const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.ALERT_EMAIL_FROM || 'PCG Map <onboarding@resend.dev>', to, ...message }),
    });
    return res.ok;
}

// ---------- Scan ----------
async function loadLocations() {
    const r = await rest('/locations?active=eq.true&select=id,type,external_id,name,property_name,district,lat,lng,radius_miles&limit=5000');
    if (!r.ok) throw new Error(`Could not read locations (status ${r.status}). Did you run supabase-opportunities.sql?`);
    return Array.isArray(r.data) ? r.data : [];
}

// Supabase (PostgREST) rejects a bulk insert unless every row has exactly the same keys,
// so every row is built from this fixed column list, with null for anything missing.
const ROW_COLUMNS = [
    'source', 'source_key', 'kind', 'title', 'address', 'lat', 'lng', 'event_date', 'url', 'details',
    'location_id', 'location_label', 'location_type', 'district', 'distance_mi', 'radius_mi', 'status',
];

function normalizeRow(row) {
    return Object.fromEntries(ROW_COLUMNS.map((c) => [c, row[c] === undefined ? null : row[c]]));
}

function rowFor(event, locations) {
    if (event.lat == null || event.lng == null) return normalizeRow({ ...event, status: 'no_coords' });
    const m = matchPoint({ lat: event.lat, lng: event.lng }, locations);
    const { inRange, ...match } = m;
    return normalizeRow({ ...event, ...match, status: inRange ? 'pending' : 'out_of_range' });
}

async function recordRun(fields) {
    await rest('/opportunity_scan_runs', { method: 'POST', body: fields });
}

const SOURCES = {
    fdic: (now) => fetchFdicClosings(now),
    warn_pa: (now) => fetchPaWarn(now),
    listings: (now, errors) => fetchListings({ errors }),
};

async function runOpportunityScan({
    maxGeocode = 10, censusBudget = 40, sleepMs = 1100, notify = false, now = new Date(), sources = Object.keys(SOURCES),
} = {}) {
    const locations = await loadLocations();
    const existingRes = await rest('/opportunities?select=id,source,source_key,kind,title,status,address,details,url,event_date&limit=50000');
    if (!existingRes.ok) throw new Error(`Could not read opportunities (status ${existingRes.status}). Did you run supabase-opportunities.sql?`);
    const existing = existingRes.data || [];
    const seen = new Set(existing.map((r) => r.source_key));

    const errors = [];
    let events = [];
    for (const name of sources) {
        try {
            events = events.concat(await SOURCES[name](now, errors));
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

    // New events first; whatever budget is left goes to older events still missing coordinates.
    const retryList = existing.filter((x) => x.status === 'no_coords' && x.address).map((x) => ({ ...x, lat: null, lng: null }));
    const newNeeding = fresh.filter((e) => e.lat == null || e.lng == null).length;
    let geocoded = await geocodeMissing(fresh, { censusBudget, slowBudget: maxGeocode, sleepMs });
    const leftCensus = Math.max(0, censusBudget - newNeeding);
    const leftSlow = Math.max(0, maxGeocode - newNeeding);
    if (retryList.length && (leftCensus || leftSlow)) {
        geocoded += await geocodeMissing(retryList, { censusBudget: leftCensus, slowBudget: leftSlow, sleepMs });
    }

    const rows = fresh.map((e) => rowFor(e, locations));
    if (rows.length) {
        const ins = await rest('/opportunities?on_conflict=source_key', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: rows });
        if (!ins.ok) {
            const detail = ins.data && typeof ins.data === 'object' ? ins.data.message || ins.data.code : ins.data;
            throw new Error(`Saving opportunities failed (status ${ins.status}${detail ? `: ${detail}` : ''}).`);
        }
    }

    const retried = [];
    for (const r of retryList.filter((x) => x.lat != null && x.lng != null)) {
        const full = rowFor(r, locations);
        const p = await rest(`/opportunities?id=eq.${r.id}`, {
            method: 'PATCH',
            body: { lat: r.lat, lng: r.lng, details: r.details || null, ...pick(full) },
        });
        if (p.ok && full.status === 'pending') retried.push(full);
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
    addressParts, censusGeocode, geocodeMissing,
    alertSubject, alertHtml, alertText, sendAlert, runOpportunityScan,
};
