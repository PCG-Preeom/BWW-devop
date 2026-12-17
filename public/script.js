// Location data is loaded from the static data file after local access unlock.
let MP = [];
let BWW_PA = [];
let BWW_NJ = [];
let DUNKIN = [];
let ALL = [];
let ALL_MP = [];
let ALL_BWW = [];
let ALL_DUNKIN = [];
let ALL_DESTINATIONS = [];

const REMEMBERED_USERNAME_KEY = 'pcgRememberedUsername';
const INACTIVITY_LIMIT_MS = 5 * 60 * 1000;
let appInitialized = false;
let currentSession = null;
let inactivityTimer = null;

function getSession() {
    return currentSession;
}

function setSession(session) {
    currentSession = session || null;
}

function resetInactivityTimer() {
    clearTimeout(inactivityTimer);
    if (!appInitialized) return;
    inactivityTimer = setTimeout(lockApp, INACTIVITY_LIMIT_MS);
}

function lockApp(reason) {
    if (!appInitialized) return;
    appInitialized = false;
    clearTimeout(inactivityTimer);
    setSession(null);
    closeAdminPanel();
    const adminToggle = document.getElementById('adminToggle');
    if (adminToggle) adminToggle.hidden = true;

    document.body.classList.add('auth-locked');
    const input = document.getElementById('accessToken');
    const message = document.getElementById('accessMessage');
    if (input) input.value = '';
    if (message) message.textContent = reason || '';

    // Undo the green "unlocked" look left over from the last successful
    // login — otherwise the form looks broken/frozen even though it's
    // just sitting on a normal, ready-to-use login screen.
    document.querySelectorAll('#accessForm button[type="submit"], #passwordChangeForm button[type="submit"]').forEach((btn) => {
        btn.disabled = false;
        btn.classList.remove('is-unlocked', 'is-denied');
        btn.querySelector('i')?.classList.replace('fa-lock-open', 'fa-lock');
    });

    // If a password-change was in progress, drop back to the normal login form.
    const pwForm = document.getElementById('passwordChangeForm');
    if (pwForm && !pwForm.hidden) {
        pwForm.hidden = true;
        document.getElementById('newPassword1').value = '';
        document.getElementById('newPassword2').value = '';
        const pwMessage = document.getElementById('passwordChangeMessage');
        if (pwMessage) pwMessage.textContent = '';
    }
    const form = document.getElementById('accessForm');
    if (form) form.hidden = false;

    document.getElementById('accessUsername')?.focus();
}

['mousemove', 'keydown', 'mousedown', 'scroll', 'touchstart'].forEach((type) => {
    document.addEventListener(type, resetInactivityTimer, { passive: true });
});

const BRAND_FILTERS = {
    MP: true,
    BWW: true,
    Dunkin: true
};
let locationSearchType = 'MP';

function normalizeLocationData(data) {
    const normalizeGroup = (items = []) => items
        .map(item => ({ ...item, lat: Number(item.lat), lng: Number(item.lng) }))
        .filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lng));

    MP = normalizeGroup(data.mp);
    BWW_PA = normalizeGroup(data.bwwPa);
    BWW_NJ = normalizeGroup(data.bwwNj);
    DUNKIN = normalizeGroup(data.dunkin);

    ALL = [
        ...MP.map(x => ({ ...x, type: 'MP', color: '#1e3a8a' })),
        ...BWW_PA.map(x => ({ ...x, type: 'BWW PA', color: '#dc2626' })),
        ...BWW_NJ.map(x => ({ ...x, type: 'BWW NJ', color: '#c2410c' })),
        ...DUNKIN.map(x => ({
            ...x,
            name: `${x.combo ? 'Dunkin / Baskin-Robbins' : 'Dunkin'} #${x.id}${x.propertyName ? ` (${x.propertyName})` : ''}`,
            type: x.combo ? 'Dunkin / Baskin-Robbins' : 'Dunkin',
            color: x.combo ? '#db2777' : '#f97316'
        }))
    ];

    ALL_MP = ALL.filter(p => p.type === 'MP');
    ALL_BWW = ALL.filter(p => p.type.startsWith('BWW'));
    ALL_DUNKIN = ALL.filter(p => p.type.startsWith('Dunkin'));
    ALL_DESTINATIONS = ALL.filter(p => p.type !== 'MP');
}

async function loadLocationData() {
    const res = await authFetch('/.netlify/functions/locations');
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        console.error(`Location fetch failed (${res.status}):`, body);
        throw new Error('Unable to load location data.');
    }
    normalizeLocationData(await res.json());
    return true;
}

function unlockMap() {
    if (appInitialized) return;
    appInitialized = true;

    const submitBtn = document.querySelector('#accessForm:not([hidden]) button[type="submit"], #passwordChangeForm:not([hidden]) button[type="submit"]')
        || document.querySelector('#accessForm button[type="submit"]');
    const rect = submitBtn
        ? submitBtn.getBoundingClientRect()
        : { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 0, height: 0 };
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);

    // Spawn particles only — no ripple overlay during unlock
    const colors = ['#d4af37', '#FFD700', '#f8d675', '#e7c765', '#ffffff'];
    for (let i = 0; i < 18; i++) {
        const p = document.createElement('div');
        p.className = 'theme-particle';
        const angle = (i / 18) * Math.PI * 2;
        const dist = 60 + Math.random() * 100;
        p.style.left = (cx - 3) + 'px';
        p.style.top  = (cy - 3) + 'px';
        p.style.setProperty('--px', Math.cos(angle) * dist + 'px');
        p.style.setProperty('--py', Math.sin(angle) * dist + 'px');
        p.style.background = colors[i % colors.length];
        const size = (4 + Math.random() * 6) + 'px';
        p.style.width  = size;
        p.style.height = size;
        p.style.animationDelay = (Math.random() * 0.1) + 's';
        document.body.appendChild(p);
        setTimeout(() => p.remove(), 800);
    }

    document.body.classList.add('access-exiting');

    setTimeout(() => {
        document.body.classList.remove('auth-locked', 'access-exiting');
        initializeApp();
        setTimeout(() => map.invalidateSize(), 250);
        resetInactivityTimer();
    }, 500);
}

function logAccessAttempt(success) {
    fetch('/api/access-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            success,
            path: window.location.pathname,
            userAgent: navigator.userAgent
        })
    }).catch(() => {
        // Logging only works when the map is served through server.js.
    });
}

// Shows the in-page "set a new password" panel and resolves once the
// password has been changed and the session is ready to unlock.
function setupPasswordChangeForm() {
    const form = document.getElementById('passwordChangeForm');
    const pass1 = document.getElementById('newPassword1');
    const pass2 = document.getElementById('newPassword2');
    const message = document.getElementById('passwordChangeMessage');
    const submitBtn = form?.querySelector('button[type="submit"]');

    form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const next = pass1?.value || '';
        const confirmValue = pass2?.value || '';
        if (next.length < 8) {
            if (message) message.textContent = 'Password must be at least 8 characters.';
            return;
        }
        if (next !== confirmValue) {
            if (message) message.textContent = 'Passwords do not match.';
            return;
        }

        if (submitBtn) submitBtn.disabled = true;
        if (message) message.textContent = '';

        const session = getSession();
        const res = await fetch('/.netlify/functions/change-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
            body: JSON.stringify({ new_password: next }),
        }).catch(() => null);

        if (res?.ok) {
            setSession({ ...session, must_change_password: false });
            await playUnlockAnimation(submitBtn);
            form.hidden = true;
            if (pass1) pass1.value = '';
            if (pass2) pass2.value = '';
            unlockMap();
            return;
        }
        if (submitBtn) submitBtn.disabled = false;
        if (message) message.textContent = 'Could not set that password, try again.';
    });
}

async function authFetch(path, options = {}) {
    const doFetch = () => fetch(path, {
        ...options,
        headers: { ...(options.headers || {}), Authorization: `Bearer ${getSession()?.access_token}` },
    });
    let res = await doFetch();
    if (res.status === 401 && getSession()?.refresh_token) {
        const r = await fetch('/.netlify/functions/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: getSession().refresh_token }),
        }).catch(() => null);
        if (r?.ok) {
            setSession({ ...getSession(), ...(await r.json()) });
            res = await doFetch();
        }
    }
    return res;
}

function renderAdminUserRow(user) {
    const tr = document.createElement('tr');

    const usernameTd = document.createElement('td');
    usernameTd.textContent = user.username;
    tr.append(usernameTd);

    const roleTd = document.createElement('td');
    roleTd.textContent = user.role;
    tr.append(roleTd);

    const statusTd = document.createElement('td');
    statusTd.textContent = user.active ? 'Active' : 'Disabled';
    statusTd.className = user.active ? 'admin-status-active' : 'admin-status-disabled';
    tr.append(statusTd);

    const actionsTd = document.createElement('td');
    const isSelf = user.username === getSession()?.username;

    const toggleBtn = document.createElement('button');
    toggleBtn.textContent = user.active ? 'Disable' : 'Enable';
    toggleBtn.disabled = isSelf && user.active;
    toggleBtn.addEventListener('click', () => setUserActive(user.id, !user.active));
    actionsTd.append(toggleBtn);

    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'Reset password';
    resetBtn.addEventListener('click', () => resetUserPassword(user.id));
    actionsTd.append(resetBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.textContent = 'Delete';
    deleteBtn.className = 'danger';
    deleteBtn.disabled = isSelf;
    deleteBtn.addEventListener('click', () => deleteUserAccount(user.id, user.username));
    actionsTd.append(deleteBtn);

    tr.append(actionsTd);
    return tr;
}

// Users table: fetched once per load, then filtered/sorted entirely client-side.
let adminUsersData = [];
let adminUsersSort = { key: 'username', dir: 1 };

async function loadAdminUsers() {
    const body = document.getElementById('adminUsersBody');
    if (!body) return;
    body.textContent = '';

    const res = await authFetch('/.netlify/functions/admin-users').catch(() => null);
    if (!res?.ok) return;
    ({ users: adminUsersData } = await res.json());
    renderAdminUsers();
}

function updateSortIcons(prefix, sort, keys) {
    keys.forEach((key) => {
        const icon = document.getElementById(`sortIcon-${prefix}-${key}`);
        if (!icon) return;
        const th = icon.closest('th');
        const active = key === sort.key;
        th?.classList.toggle('is-active', active);
        icon.className = active ? `fas fa-sort-${sort.dir === 1 ? 'up' : 'down'}` : 'fas fa-sort';
    });
}

function sortAdminUsers(key) {
    adminUsersSort = { key, dir: adminUsersSort.key === key ? -adminUsersSort.dir : 1 };
    renderAdminUsers();
}

function renderAdminUsers() {
    const body = document.getElementById('adminUsersBody');
    if (!body) return;

    const query = (document.getElementById('adminUsersFilter')?.value || '').trim().toLowerCase();
    const rows = adminUsersData
        .filter((u) => !query || u.username.toLowerCase().includes(query) || u.role.toLowerCase().includes(query))
        .sort((a, b) => {
            const { key, dir } = adminUsersSort;
            const va = key === 'active' ? Number(a.active) : String(a[key]).toLowerCase();
            const vb = key === 'active' ? Number(b.active) : String(b[key]).toLowerCase();
            return va < vb ? -dir : va > vb ? dir : 0;
        });

    updateSortIcons('users', adminUsersSort, ['username', 'role', 'active']);
    body.textContent = '';
    if (!rows.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.textContent = adminUsersData.length ? 'No users match your search.' : 'No users yet.';
        tr.append(td);
        body.append(tr);
        return;
    }
    rows.forEach((user) => body.append(renderAdminUserRow(user)));
}

async function setUserActive(id, active) {
    const res = await authFetch('/.netlify/functions/admin-users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, active }),
    }).catch(() => null);
    await toastAdminResult(res, active ? 'User enabled.' : 'User disabled.', 'Could not update the user.');
    loadAdminUsers();
}

async function resetUserPassword(id) {
    const next = window.prompt('New temporary password (min 8 characters):');
    if (!next) return;
    if (next.length < 8) {
        window.alert('Password must be at least 8 characters.');
        return;
    }
    const res = await authFetch('/.netlify/functions/admin-users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, temp_password: next }),
    }).catch(() => null);
    await toastAdminResult(res, 'Temporary password set.', 'Could not reset the password.');
    loadAdminUsers();
}

async function deleteUserAccount(id, username) {
    if (!window.confirm(`Delete user "${username}"? This cannot be undone.`)) return;
    const res = await authFetch(`/.netlify/functions/admin-users?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    await toastAdminResult(res, 'User deleted.', 'Could not delete the user.');
    loadAdminUsers();
}

const LOCATION_FIELD_DEFS = {
    mp: [
        { name: 'external_id', label: 'ID', type: 'text' },
        { name: 'lat', label: 'Latitude', type: 'number' },
        { name: 'lng', label: 'Longitude', type: 'number' },
        { name: 'radius_miles', label: 'Radius (mi)', type: 'number' },
        { name: 'district', label: 'District (optional)', type: 'text' },
    ],
    bww_pa: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'address', label: 'Address', type: 'text' },
        { name: 'lat', label: 'Latitude', type: 'number' },
        { name: 'lng', label: 'Longitude', type: 'number' },
        { name: 'district', label: 'District (optional)', type: 'text' },
    ],
    bww_nj: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'address', label: 'Address', type: 'text' },
        { name: 'lat', label: 'Latitude', type: 'number' },
        { name: 'lng', label: 'Longitude', type: 'number' },
        { name: 'district', label: 'District (optional)', type: 'text' },
    ],
    dunkin: [
        { name: 'external_id', label: 'ID', type: 'text' },
        { name: 'address', label: 'Address', type: 'text' },
        { name: 'region', label: 'Region', type: 'text' },
        { name: 'lat', label: 'Latitude', type: 'number' },
        { name: 'lng', label: 'Longitude', type: 'number' },
        { name: 'property_name', label: 'Property name (optional)', type: 'text' },
        { name: 'district', label: 'District (optional)', type: 'text' },
        { name: 'combo', label: 'Combo (Dunkin/Baskin-Robbins)', type: 'checkbox' },
    ],
};

function locationRowLabel(loc) {
    if (loc.type === 'mp') return `MP ${loc.external_id}`;
    if (loc.type === 'dunkin') return `Dunkin #${loc.external_id}${loc.property_name ? ` (${loc.property_name})` : ''}`;
    return loc.name || loc.address || `#${loc.id}`;
}

function renderLocationFields(type, values = {}) {
    const container = document.getElementById('adminLocFields');
    container.textContent = '';
    (LOCATION_FIELD_DEFS[type] || []).forEach((f) => {
        if (f.type === 'checkbox') {
            const label = document.createElement('label');
            label.className = 'admin-loc-checkbox';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.name = f.name;
            input.checked = Boolean(values[f.name]);
            label.append(input, document.createTextNode(f.label));
            container.append(label);
        } else {
            const input = document.createElement('input');
            input.type = f.type;
            input.name = f.name;
            input.placeholder = f.label;
            if (f.type === 'number') input.step = 'any';
            if (values[f.name] !== undefined && values[f.name] !== null) input.value = values[f.name];
            container.append(input);
        }
    });
}

function collectLocationFields(type) {
    const out = {};
    (LOCATION_FIELD_DEFS[type] || []).forEach((f) => {
        const el = document.querySelector(`#adminLocFields [name="${f.name}"]`);
        if (!el) return;
        out[f.name] = f.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
}

function renderAdminLocationRow(loc) {
    const tr = document.createElement('tr');

    const labelTd = document.createElement('td');
    labelTd.textContent = locationRowLabel(loc);
    tr.append(labelTd);

    const statusTd = document.createElement('td');
    statusTd.textContent = loc.active ? 'Active' : 'Inactive';
    statusTd.className = loc.active ? 'admin-status-active' : 'admin-status-disabled';
    tr.append(statusTd);

    const actionsTd = document.createElement('td');

    const editBtn = document.createElement('button');
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => startLocationEdit(loc));
    actionsTd.append(editBtn);

    const toggleBtn = document.createElement('button');
    toggleBtn.textContent = loc.active ? 'Deactivate' : 'Activate';
    toggleBtn.addEventListener('click', () => toggleLocationActive(loc.id, !loc.active));
    actionsTd.append(toggleBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.textContent = 'Delete';
    deleteBtn.className = 'danger';
    deleteBtn.addEventListener('click', () => deleteLocationRow(loc.id, locationRowLabel(loc)));
    actionsTd.append(deleteBtn);

    tr.append(actionsTd);
    return tr;
}

// Locations table: fetched once per type per load, then filtered/sorted client-side.
let adminLocData = [];
let adminLocSort = { key: 'label', dir: 1 };

async function loadAdminLocations() {
    const body = document.getElementById('adminLocBody');
    if (!body) return;
    body.textContent = '';
    const type = document.getElementById('adminLocType').value;
    const res = await authFetch(`/.netlify/functions/admin-locations?type=${encodeURIComponent(type)}`).catch(() => null);
    if (!res?.ok) return;
    ({ locations: adminLocData } = await res.json());
    renderAdminLocations();
}

function sortAdminLocations(key) {
    adminLocSort = { key, dir: adminLocSort.key === key ? -adminLocSort.dir : 1 };
    renderAdminLocations();
}

function renderAdminLocations() {
    const body = document.getElementById('adminLocBody');
    if (!body) return;

    const query = (document.getElementById('adminLocFilter')?.value || '').trim().toLowerCase();
    const withLabel = adminLocData.map((loc) => ({ loc, label: locationRowLabel(loc) }));
    const rows = withLabel
        .filter(({ loc, label }) => !query
            || label.toLowerCase().includes(query)
            || (loc.address || '').toLowerCase().includes(query))
        .sort((a, b) => {
            const { key, dir } = adminLocSort;
            const va = key === 'active' ? Number(a.loc.active) : a.label.toLowerCase();
            const vb = key === 'active' ? Number(b.loc.active) : b.label.toLowerCase();
            return va < vb ? -dir : va > vb ? dir : 0;
        });

    updateSortIcons('loc', adminLocSort, ['label', 'active']);
    body.textContent = '';
    if (!rows.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 3;
        td.textContent = adminLocData.length ? 'No locations match your search.' : 'No locations of this type yet.';
        tr.append(td);
        body.append(tr);
        return;
    }
    rows.forEach(({ loc }) => body.append(renderAdminLocationRow(loc)));
}

function startLocationEdit(loc) {
    const typeSelect = document.getElementById('adminLocType');
    typeSelect.value = loc.type;
    typeSelect.disabled = true;
    renderLocationFields(loc.type, loc);
    document.getElementById('adminLocEditId').value = loc.id;
    document.getElementById('adminLocSubmitBtn').textContent = 'Save changes';
    document.getElementById('adminLocCancelBtn').hidden = false;
    document.getElementById('adminLocFormMessage').textContent = '';
}

function cancelLocationEdit() {
    const typeSelect = document.getElementById('adminLocType');
    typeSelect.disabled = false;
    document.getElementById('adminLocEditId').value = '';
    document.getElementById('adminLocSubmitBtn').textContent = 'Add location';
    document.getElementById('adminLocCancelBtn').hidden = true;
    renderLocationFields(typeSelect.value);
    document.getElementById('adminLocFormMessage').textContent = '';
}

async function toggleLocationActive(id, active) {
    const res = await authFetch('/.netlify/functions/admin-locations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, active }),
    }).catch(() => null);
    await toastAdminResult(res, active ? 'Location activated.' : 'Location deactivated.', 'Could not update the location.');
    loadAdminLocations();
    refreshMapData();
}

async function deleteLocationRow(id, label) {
    if (!window.confirm(`Delete "${label}"? This cannot be undone.`)) return;
    const res = await authFetch(`/.netlify/functions/admin-locations?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    await toastAdminResult(res, 'Location deleted.', 'Could not delete the location.');
    loadAdminLocations();
    refreshMapData();
}

function switchAdminTab(tabId) {
    document.querySelectorAll('.admin-tab-panel').forEach((el) => { el.hidden = el.id !== tabId; });
    document.querySelectorAll('.admin-tab').forEach((btn) => { btn.classList.toggle('active', btn.dataset.tab === tabId); });
    if (tabId === 'adminUsersTab') loadAdminUsers();
    else if (tabId === 'adminScanTab') loadBwwScan();
    else if (tabId === 'adminOppTab') loadOpportunities();
    else loadAdminLocations();
}

// ---------- New BWW stores (weekly scan review) ----------
function setScanBadge(count) {
    const badge = document.getElementById('adminScanBadge');
    if (!badge) return;
    badge.textContent = String(count);
    badge.hidden = !count;
}

async function refreshScanBadge() {
    const res = await authFetch('/.netlify/functions/admin-bww-scan').catch(() => null);
    if (!res?.ok) return;
    const { pending } = await res.json();
    setScanBadge(pending.length);
}

async function loadBwwScan() {
    const body = document.getElementById('adminScanBody');
    const status = document.getElementById('adminScanStatus');
    if (!body || !status) return;
    body.textContent = '';
    const res = await authFetch('/.netlify/functions/admin-bww-scan').catch(() => null);
    if (!res?.ok) {
        status.textContent = 'Could not load the scan. Has supabase-bww-scan.sql been run?';
        return;
    }
    const { pending, lastRun, baselineCount = 0 } = await res.json();
    updateScanButtons(pending, baselineCount);
    status.textContent = lastRun
        ? `Last scan ${new Date(lastRun.ran_at).toLocaleString()}: ${lastRun.total} stores listed, ${lastRun.new_count} new.`
        : 'No scan has run yet. Click Scan now to record the current list as a baseline.';
    setScanBadge(pending.length);

    if (!pending.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 3;
        td.textContent = 'No new stores waiting for review.';
        tr.append(td);
        body.append(tr);
        return;
    }
    pending.forEach((row) => body.append(renderScanRow(row)));
}

function renderScanRow(row) {
    const tr = document.createElement('tr');

    const storeTd = document.createElement('td');
    const title = document.createElement('b');
    title.textContent = `${row.city}, ${row.state.toUpperCase()}`;
    storeTd.append(title, document.createElement('br'), document.createTextNode(`${row.address} (store ${row.store_id}) `));
    if (row.source_url) {
        const link = document.createElement('a');
        link.href = row.source_url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'BWW page';
        storeTd.append(link);
    }
    tr.append(storeTd);

    const coordsTd = document.createElement('td');
    const latInput = document.createElement('input');
    const lngInput = document.createElement('input');
    [[latInput, 'Latitude', row.lat], [lngInput, 'Longitude', row.lng]].forEach(([input, label, value]) => {
        input.type = 'number';
        input.step = 'any';
        input.placeholder = label;
        input.setAttribute('aria-label', label);
        input.value = value ?? '';
        input.className = 'admin-scan-coord';
    });
    coordsTd.append(latInput, lngInput);
    tr.append(coordsTd);

    const actionsTd = document.createElement('td');
    const approveBtn = document.createElement('button');
    approveBtn.textContent = 'Approve';
    approveBtn.addEventListener('click', () => reviewScanRow(row, 'approve', { lat: latInput.value, lng: lngInput.value }));
    const rejectBtn = document.createElement('button');
    rejectBtn.textContent = 'Reject';
    rejectBtn.className = 'danger';
    rejectBtn.addEventListener('click', () => reviewScanRow(row, 'reject', {}));
    actionsTd.append(approveBtn, rejectBtn);
    tr.append(actionsTd);
    return tr;
}

async function postScanAction(payload) {
    const res = await authFetch('/.netlify/functions/admin-bww-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    return { ok: !!res?.ok, data };
}

async function reviewScanRow(row, action, extra) {
    const status = document.getElementById('adminScanStatus');
    if (action === 'reject' && !window.confirm(`Reject ${row.city}, ${row.state.toUpperCase()}? It will not be suggested again.`)) return;
    const { ok, data } = await postScanAction({ action, id: row.id, ...extra });
    if (!ok) {
        status.textContent = data.message || 'That did not work. Please try again.';
        return;
    }
    showToast(action === 'approve' ? `${row.city}, ${row.state.toUpperCase()} added to the map.` : 'Store rejected.', 'success');
    if (action === 'approve') refreshMapData();
    loadBwwScan();
}

let scanGeocoding = false;

function updateScanButtons(pending, baselineCount) {
    const withCoords = pending.filter((r) => r.lat != null && r.lng != null).length;
    const missing = pending.length - withCoords;
    const setButton = (id, visible, label) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.hidden = !visible;
        if (label) btn.textContent = label;
    };
    setButton('adminImportBtn', baselineCount > 0, `Import existing stores (${baselineCount})`);
    setButton('adminGeoBtn', missing > 0 || scanGeocoding, scanGeocoding ? 'Stop' : `Find coordinates (${missing})`);
    setButton('adminApproveAllBtn', withCoords > 0, `Approve all with coordinates (${withCoords})`);
}

async function importBwwBaseline() {
    const status = document.getElementById('adminScanStatus');
    status.textContent = 'Importing...';
    const { ok, data } = await postScanAction({ action: 'import_baseline' });
    if (!ok) {
        status.textContent = data.message || 'The import failed. Please try again.';
        return;
    }
    await loadBwwScan();
    status.textContent = `Imported ${data.imported} store${data.imported === 1 ? '' : 's'} into the list`
        + (data.skipped ? `; ${data.skipped} already on your map ${data.skipped === 1 ? 'was' : 'were'} skipped` : '')
        + '. Next: Find coordinates.';
}

async function lookupScanCoordinates(row) {
    const street = row.address.replace(/,?\s*(suite|ste|unit|#).*$/i, '').trim();
    const params = new URLSearchParams({
        format: 'json', limit: '1', countrycodes: 'us', street, city: row.city, state: row.state.toUpperCase(),
    });
    try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { Accept: 'application/json' } });
        if (!res.ok) return null;
        const hits = await res.json();
        if (!hits[0]) return null;
        return { lat: Number(hits[0].lat), lng: Number(hits[0].lon) };
    } catch {
        return null;
    }
}

// Looks up each pending store's address from the browser, about one per second (the free geocoder's limit).
async function findScanCoordinates() {
    if (scanGeocoding) {
        scanGeocoding = false; // the button reads "Stop" while a run is going
        return;
    }
    const status = document.getElementById('adminScanStatus');
    const button = document.getElementById('adminGeoBtn');
    const res = await authFetch('/.netlify/functions/admin-bww-scan').catch(() => null);
    if (!res?.ok) {
        status.textContent = 'Could not load the list. Please try again.';
        return;
    }
    const rows = (await res.json()).pending.filter((r) => r.lat == null || r.lng == null);
    if (!rows.length) return;

    scanGeocoding = true;
    button.textContent = 'Stop';
    let done = 0;
    let found = 0;
    for (const row of rows) {
        if (!scanGeocoding) break;
        status.textContent = `Finding coordinates: ${done + 1} of ${rows.length} (click Stop to pause)...`;
        const coords = await lookupScanCoordinates(row);
        if (coords) {
            const saved = await postScanAction({ action: 'set_coords', id: row.id, ...coords });
            if (saved.ok) found += 1;
        }
        done += 1;
        await new Promise((resolve) => setTimeout(resolve, 1100));
    }
    scanGeocoding = false;
    await loadBwwScan();
    status.textContent = `Found coordinates for ${found} of ${done} store${done === 1 ? '' : 's'}.`
        + (found < done ? ' Type the rest in by hand, or reject them.' : ' Next: Approve all with coordinates.');
}

async function approveAllScan() {
    const status = document.getElementById('adminScanStatus');
    if (!window.confirm('Add every store that has coordinates to the map now?')) return;
    status.textContent = 'Adding stores...';
    const { ok, data } = await postScanAction({ action: 'approve_all' });
    if (!ok) {
        status.textContent = data.message || 'That did not work. Please try again.';
        return;
    }
    await loadBwwScan();
    refreshMapData();
    status.textContent = `Added ${data.approved} store${data.approved === 1 ? '' : 's'} to the map`
        + (data.duplicates ? `; ${data.duplicates} already on the map ${data.duplicates === 1 ? 'was' : 'were'} skipped` : '')
        + '.';
}

async function runBwwScan() {
    const button = document.getElementById('adminScanBtn');
    const status = document.getElementById('adminScanStatus');
    button.disabled = true;
    status.textContent = 'Scanning BWW store list... this can take up to 30 seconds.';
    const { ok, data } = await postScanAction({ action: 'scan' });
    button.disabled = false;
    if (!ok) {
        status.textContent = data.message || 'The scan failed. Please try again later.';
        return;
    }
    await loadBwwScan();
    const r = data.result;
    status.textContent = r.baseline
        ? `Baseline saved: ${r.total} stores recorded. New stores will show up here from now on.`
        : `Scan finished: ${r.newCount} new store${r.newCount === 1 ? '' : 's'} found (${r.total} listed).`;
}

// ---------- Nearby opportunities (daily closings scan review) ----------
const OPP_ICONS = { bank: 'fas fa-building-columns', closure: 'fas fa-industry', listing: 'fas fa-tag' };
const OPP_KIND_LABELS = { bank: 'Bank closing', closure: 'Business closure', listing: 'For sale / lease' };

function setOpportunityBadge(count) {
    const badge = document.getElementById('adminOppBadge');
    if (!badge) return;
    badge.textContent = String(count);
    badge.hidden = !count;
}

async function refreshOpportunityBadge() {
    const res = await authFetch('/.netlify/functions/admin-opportunities').catch(() => null);
    if (!res?.ok) return;
    const { pending } = await res.json();
    setOpportunityBadge(pending.length);
}

async function postOpportunityAction(payload) {
    const res = await authFetch('/.netlify/functions/admin-opportunities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    return { ok: !!res?.ok, data };
}

async function loadOpportunities() {
    const body = document.getElementById('adminOppBody');
    const status = document.getElementById('adminOppStatus');
    if (!body || !status) return;
    body.textContent = '';
    const res = await authFetch('/.netlify/functions/admin-opportunities').catch(() => null);
    if (!res?.ok) {
        status.textContent = 'Could not load opportunities. Has supabase-opportunities.sql been run?';
        return;
    }
    const { pending, lastRun } = await res.json();
    status.textContent = lastRun
        ? `Last scan ${new Date(lastRun.ran_at).toLocaleString()}: ${lastRun.checked} events checked, ${lastRun.new_matches} new nearby.`
            + (lastRun.note ? ` Problems: ${lastRun.note}` : '')
        : 'No scan has run yet. Click Scan now.';
    setOpportunityBadge(pending.length);

    if (!pending.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 3;
        td.textContent = 'Nothing new near our sites.';
        tr.append(td);
        body.append(tr);
        return;
    }
    pending.forEach((row) => body.append(renderOpportunityRow(row)));
}

function renderOpportunityRow(row) {
    const tr = document.createElement('tr');

    const whatTd = document.createElement('td');
    const icon = document.createElement('i');
    icon.className = OPP_ICONS[row.kind] || 'fas fa-circle';
    const title = document.createElement('b');
    title.textContent = ` ${row.title}`;
    const meta = [OPP_KIND_LABELS[row.kind], row.event_date ? `effective ${row.event_date}` : null, row.details].filter(Boolean).join(' · ');
    whatTd.append(icon, title, document.createElement('br'), document.createTextNode(row.address || ''), document.createElement('br'));
    const small = document.createElement('small');
    small.textContent = `${meta} `;
    whatTd.append(small);
    if (row.url) {
        const link = document.createElement('a');
        link.href = row.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Source';
        whatTd.append(link);
    }
    tr.append(whatTd);

    const nearTd = document.createElement('td');
    nearTd.textContent = `${row.distance_mi} mi from ${row.location_label}`
        + ` (radius ${row.radius_mi} mi)${row.district ? ` · ${row.district}` : ''}`;
    if (row.lat != null && row.lng != null) {
        const view = document.createElement('button');
        view.textContent = 'View';
        view.addEventListener('click', () => {
            closeAdminPanel();
            map.setView([row.lat, row.lng], 15);
        });
        nearTd.append(document.createElement('br'), view);
    }
    tr.append(nearTd);

    const actionsTd = document.createElement('td');
    const approveBtn = document.createElement('button');
    approveBtn.textContent = 'Add to map';
    approveBtn.addEventListener('click', () => reviewOpportunity(row, 'approve'));
    const dismissBtn = document.createElement('button');
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.className = 'danger';
    dismissBtn.addEventListener('click', () => reviewOpportunity(row, 'dismiss'));
    actionsTd.append(approveBtn, dismissBtn);
    tr.append(actionsTd);
    return tr;
}

async function reviewOpportunity(row, action) {
    const status = document.getElementById('adminOppStatus');
    const { ok, data } = await postOpportunityAction({ action, id: row.id });
    if (!ok) {
        status.textContent = data.message || 'That did not work. Please try again.';
        return;
    }
    showToast(action === 'approve' ? `${row.title} added to the map.` : 'Dismissed.', 'success');
    if (action === 'approve') loadOpportunityLayer();
    loadOpportunities();
}

async function runOpportunityScanNow() {
    const button = document.getElementById('adminOppScanBtn');
    const status = document.getElementById('adminOppStatus');
    button.disabled = true;
    status.textContent = 'Checking bank closings, WARN notices and listings... this can take a few seconds.';
    const { ok, data } = await postOpportunityAction({ action: 'scan' });
    button.disabled = false;
    if (!ok) {
        status.textContent = data.message || 'The scan failed. Please try again later.';
        return;
    }
    await loadOpportunities();
    const r = data.result;
    status.textContent = `Scan finished: ${r.newEvents} new event${r.newEvents === 1 ? '' : 's'}, ${r.newMatches} near our sites.`
        + (r.errors?.length ? ` Problems: ${r.errors.join(' | ')}` : '');
}

// Approved opportunities as a map layer.
const opportunityLayer = L.layerGroup();

function opportunityIcon(kind) {
    return L.divIcon({
        className: '',
        html: `<span class="map-icon-marker map-icon-marker--opp map-icon-marker--opp-${kind}" aria-hidden="true"><i class="${OPP_ICONS[kind] || 'fas fa-circle'}"></i></span>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
        popupAnchor: [0, -15]
    });
}

async function loadOpportunityLayer() {
    const res = await authFetch('/.netlify/functions/opportunities').catch(() => null);
    if (!res?.ok) return;
    const { opportunities = [] } = await res.json();
    opportunityLayer.clearLayers();
    opportunities.forEach((o) => {
        const lines = [
            `<b>${escapeHtml(o.title)}</b>`,
            escapeHtml(o.address || ''),
            escapeHtml([OPP_KIND_LABELS[o.kind], o.event_date ? `effective ${o.event_date}` : null].filter(Boolean).join(' · ')),
            escapeHtml(`${o.distance_mi} mi from ${o.location_label}${o.district ? ` · ${o.district}` : ''}`),
        ];
        if (o.url) lines.push(`<a href="${escapeHtml(o.url)}" target="_blank" rel="noopener noreferrer">Source</a>`);
        L.marker([o.lat, o.lng], { icon: opportunityIcon(o.kind) }).bindPopup(lines.filter(Boolean).join('<br>')).addTo(opportunityLayer);
    });
    if (!map.hasLayer(opportunityLayer)) opportunityLayer.addTo(map);
}

function openAdminPanel() {
    if (getSession()?.role !== 'admin') return;
    document.getElementById('adminOverlay').hidden = false;
    cancelLocationEdit();
    switchAdminTab('adminUsersTab');
    refreshScanBadge();
    refreshOpportunityBadge();
}

function closeAdminPanel() {
    const overlay = document.getElementById('adminOverlay');
    if (overlay) overlay.hidden = true;
}

// Clicking the dimmed backdrop (not the panel itself) closes the admin modal,
// so you don't have to scroll back to the top to reach the X button.
document.getElementById('adminOverlay')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeAdminPanel();
});

function setupAdminLocationsPanel() {
    const typeSelect = document.getElementById('adminLocType');
    const form = document.getElementById('adminLocForm');
    const message = document.getElementById('adminLocFormMessage');
    if (!typeSelect || !form) return;

    renderLocationFields(typeSelect.value);

    typeSelect.addEventListener('change', () => {
        renderLocationFields(typeSelect.value);
        loadAdminLocations();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const type = typeSelect.value;
        const fields = collectLocationFields(type);
        const editId = document.getElementById('adminLocEditId').value;
        if (message) message.textContent = '';

        const res = editId
            ? await authFetch('/.netlify/functions/admin-locations', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: Number(editId), ...fields }),
            }).catch(() => null)
            : await authFetch('/.netlify/functions/admin-locations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type, ...fields }),
            }).catch(() => null);

        if (res?.ok) {
            showToast(editId ? 'Location updated.' : 'Location added.', 'success');
            cancelLocationEdit();
            loadAdminLocations();
            refreshMapData();
            return;
        }

        const data = await res?.json().catch(() => null);
        if (message) message.textContent = data?.message || 'Could not save location.';
    });
}

function setupAdminPanel() {
    const form = document.getElementById('adminCreateForm');
    const message = document.getElementById('adminFormMessage');

    form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const username = document.getElementById('adminNewUsername').value.trim();
        const temp_password = document.getElementById('adminNewPassword').value;
        const role = document.getElementById('adminNewRole').value;
        if (message) message.textContent = '';

        const res = await authFetch('/.netlify/functions/admin-users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, temp_password, role }),
        }).catch(() => null);

        if (res?.ok) {
            form.reset();
            document.getElementById('adminNewRole').value = 'user';
            showToast(`User "${username}" created.`, 'success');
            loadAdminUsers();
            return;
        }

        const data = await res?.json().catch(() => null);
        if (message) message.textContent = data?.message || 'Could not create user.';
    });

    setupAdminLocationsPanel();
}

// Swaps the lock icon for an open-lock icon with a pop/glow, and waits for it to play out.
function playUnlockAnimation(button) {
    if (!button) return Promise.resolve();
    button.querySelector('i')?.classList.replace('fa-lock', 'fa-lock-open');
    button.classList.add('is-unlocked');
    return new Promise((resolve) => setTimeout(resolve, 450));
}

function setupAccessPrompt() {
    const form = document.getElementById('accessForm');
    const usernameInput = document.getElementById('accessUsername');
    const input = document.getElementById('accessToken');
    const message = document.getElementById('accessMessage');
    const rememberCheckbox = document.getElementById('rememberUsername');
    const submitBtn = form?.querySelector('button[type="submit"]');

    const remembered = localStorage.getItem(REMEMBERED_USERNAME_KEY);
    if (remembered && usernameInput) {
        usernameInput.value = remembered;
        if (rememberCheckbox) rememberCheckbox.checked = true;
    }

    (remembered ? input : usernameInput)?.focus();
    form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const username = (usernameInput?.value || '').trim();
        const password = input?.value || '';
        if (!username || !password) return;

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.classList.remove('is-unlocked', 'is-denied');
            submitBtn.querySelector('i')?.classList.replace('fa-lock-open', 'fa-lock');
        }
        if (message) message.textContent = '';

        let success = false;
        let requiresPasswordChange = false;
        try {
            const res = await fetch('/.netlify/functions/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            });
            const data = await res.json();
            if (res.ok) {
                success = true;
                setSession(data);
                requiresPasswordChange = !!data.must_change_password;
                const adminToggle = document.getElementById('adminToggle');
                if (adminToggle) adminToggle.hidden = getSession()?.role !== 'admin';
            }
        } catch {
            success = false;
        }

        logAccessAttempt(success);

        if (success) {
            if (rememberCheckbox?.checked) localStorage.setItem(REMEMBERED_USERNAME_KEY, username);
            else localStorage.removeItem(REMEMBERED_USERNAME_KEY);

            if (requiresPasswordChange) {
                if (submitBtn) submitBtn.disabled = false;
                form.hidden = true;
                const pwForm = document.getElementById('passwordChangeForm');
                if (pwForm) pwForm.hidden = false;
                document.getElementById('newPassword1')?.focus();
                return;
            }

            await playUnlockAnimation(submitBtn);
            unlockMap();
            return;
        }

        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.classList.add('is-denied');
            setTimeout(() => submitBtn.classList.remove('is-denied'), 400);
        }
        const panel = document.getElementById('accessForm');
        if (panel) {
            panel.classList.remove('access-error-pulse');
            void panel.offsetWidth;
            panel.classList.add('access-error-pulse');
            setTimeout(() => panel.classList.remove('access-error-pulse'), 600);
        }
        if (message) message.textContent = 'Invalid username or password.';
        input?.select();
    });

    const toggleBtn = document.getElementById('togglePasswordBtn');
    toggleBtn?.addEventListener('click', () => {
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        toggleBtn.setAttribute('aria-pressed', String(!showing));
        toggleBtn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
        const icon = toggleBtn.querySelector('i');
        if (icon) icon.className = showing ? 'fas fa-eye' : 'fas fa-eye-slash';
        input.focus();
    });
}

function brandOf(p) {
    if (p.type === 'MP') return 'MP';
    if (p.type.startsWith('BWW')) return 'BWW';
    if (p.type.startsWith('Dunkin')) return 'Dunkin';
    return 'Other';
}

function isVisibleLocation(p) {
    return BRAND_FILTERS[brandOf(p)] !== false;
}

// MP and BWW locations can anchor the Territory Tools radius circle; Dunkin cannot.
function isTerritoryCenter(p) {
    const brand = brandOf(p);
    return brand === 'MP' || brand === 'BWW';
}

function visibleLocations() {
    return ALL.filter(isVisibleLocation);
}

function locationSearchLabel(p) {
    const name = p.name || p.id || 'Unnamed location';
    if (p.type === 'MP') return `MP - ${p.id}`;
    if (p.type.startsWith('Dunkin') && name.startsWith('Dunkin')) return name;
    return `${p.type} - ${name}`;
}
if (!window.L) {
    const mapElement = document.getElementById('map');
    const filterSummary = document.getElementById('filterSummary');
    const message = 'Leaflet did not load. Check your internet connection or allow the Leaflet CDN scripts.';
    if (mapElement) {
        mapElement.innerHTML = `<div class="map-error">${message}</div>`;
    }
    if (filterSummary) {
        filterSummary.textContent = message;
    }
    throw new Error(message);
}

// Initialize the map centered on the area
const map = L.map('map', {
    wheelDebounceTime: 35,
    wheelPxPerZoomLevel: 90,
    zoomAnimation: true,
    markerZoomAnimation: true,
    fadeAnimation: true,
    zoomSnap: 0.5,
    zoomDelta: 0.5
}).setView([40.25, -75.05], 8);

const THEME_KEY = 'pcgMapTheme';
const COUNTY_GEOJSON_URL = 'https://raw.githubusercontent.com/plotly/datasets/master/geojson-counties-fips.json';

// Add map tiles
const lightTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors'
});
const darkTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    className: 'dark-tiles',
    attribution: '&copy; OpenStreetMap contributors'
});
const satelliteTiles = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics'
});
const terrainTiles = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | Map style: &copy; OpenTopoMap (CC-BY-SA)'
});
// 'standard' follows the light/dark toggle as before; 'satellite'/'terrain' override it until switched back.
let mapStyle = 'standard';
let activeTiles = lightTiles.addTo(map);

function setMapStyle(style) {
    mapStyle = style;
    if (activeTiles) map.removeLayer(activeTiles);
    if (style === 'satellite') activeTiles = satelliteTiles;
    else if (style === 'terrain') activeTiles = terrainTiles;
    else activeTiles = document.body.classList.contains('dark-mode') ? darkTiles : lightTiles;
    activeTiles.addTo(map);
}
map.createPane('countyPane');
map.getPane('countyPane').style.zIndex = 330;

// Groups nearby MP/BWW/Dunkin markers into a count badge at low zoom; un-clusters automatically
// once you zoom past disableClusteringAtZoom (individual-location zoom level used elsewhere, e.g. centerLocation).
const markerClusterGroup = L.markerClusterGroup({
    maxClusterRadius: 50,
    disableClusteringAtZoom: 15,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false
}).addTo(map);

// Array to hold markers
const markers = [];
const pinnedAddressMarkers = [];
const pinnedAddressCircles = [];
let pinnedAddresses = [];
const PINNED_ADDRESSES_KEY = 'bwwMapPinnedAddresses';
let paCountyLayer = null;
const countyLayerById = new Map();
let mapCountySummaryEl = null;
let selectedCountyId = '';
let mapIsAnimating = false;

map.on('zoomstart movestart', () => {
    mapIsAnimating = true;
});

map.on('zoomend moveend', () => {
    setTimeout(() => {
        mapIsAnimating = false;
    }, 80);
});

function countyHasLocations(feature) {
    const counts = feature?.properties?.pcgCounts;
    return counts && (counts.MP > 0 || counts.BWW > 0 || counts.Dunkin > 0);
}

function countyStyle(feature) {
    const dark = document.body.classList.contains('dark-mode');
    const highlighted = countyHasLocations(feature);
    return {
        color: dark ? '#d0a337' : '#a97b22',
        weight: highlighted ? 2 : 0.8,
        opacity: highlighted ? (dark ? 0.92 : 0.82) : 0.28,
        fillColor: dark ? '#d0a337' : '#fbbf24',
        fillOpacity: highlighted ? (dark ? 0.16 : 0.18) : 0.02,
        pane: 'countyPane'
    };
}

function countyHoverStyle() {
    const dark = document.body.classList.contains('dark-mode');
    return {
        color: dark ? '#f8d675' : '#7c4f12',
        weight: 2.4,
        fillOpacity: dark ? 0.18 : 0.2
    };
}

function pointInRing(point, ring) {
    const x = point.lng;
    const y = point.lat;
    let inside = false;

    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0];
        const yi = ring[i][1];
        const xj = ring[j][0];
        const yj = ring[j][1];
        const intersects = ((yi > y) !== (yj > y)) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        if (intersects) inside = !inside;
    }

    return inside;
}

function pointInPolygonCoordinates(point, polygon) {
    if (!pointInRing(point, polygon[0])) return false;
    return !polygon.slice(1).some(hole => pointInRing(point, hole));
}

function pointInFeature(point, feature) {
    const geometry = feature?.geometry;
    if (!geometry) return false;
    if (geometry.type === 'Polygon') {
        return pointInPolygonCoordinates(point, geometry.coordinates);
    }
    if (geometry.type === 'MultiPolygon') {
        return geometry.coordinates.some(polygon => pointInPolygonCoordinates(point, polygon));
    }
    return false;
}

function countyCounts(feature) {
    const counts = { MP: 0, BWW: 0, Dunkin: 0 };
    ALL.forEach(point => {
        if (!pointInFeature(point, feature)) return;
        const brand = brandOf(point);
        if (counts[brand] !== undefined) {
            counts[brand] += 1;
        }
    });
    return counts;
}

function countyName(feature) {
    const name = feature?.properties?.NAME || 'Pennsylvania county';
    return name.endsWith('County') || name === 'Philadelphia' ? name : `${name} County`;
}

function countyState(feature) {
    const fips = String(feature?.id || '');
    if (fips.startsWith('42')) return 'Pennsylvania';
    if (fips.startsWith('34')) return 'New Jersey';
    return 'County';
}

function updateCountySummary(feature = null) {
    const out = document.getElementById('countySummary');
    const detail = document.getElementById('countyDetailList');

    if (!feature) {
        const selectedLayer = selectedCountyId ? countyLayerById.get(selectedCountyId) : null;
        if (selectedLayer?.feature) {
            feature = selectedLayer.feature;
        } else {
            if (out) {
                out.textContent = 'Select a county to view details.';
            }
            if (detail) {
                detail.classList.remove('is-open');
                detail.innerHTML = '';
            }
            return;
        }
    }

    if (!feature) {
        if (out) {
            out.textContent = 'Select a county to view details.';
        }
        if (detail) {
            detail.classList.remove('is-open');
            detail.innerHTML = '';
        }
        return;
    }

    const counts = feature.properties.pcgCounts;
    const pinCount = pinnedItemsForCounty(feature).length;
    const text = `${countyName(feature)} includes ${counts.MP} MP, ${counts.BWW} BWW, ${counts.Dunkin} Dunkin, and ${pinCount} pinned addresses.`;
    if (out) {
        out.textContent = text;
    }
    if (detail) {
        detail.innerHTML = countyDetailHtml(feature);
        detail.classList.add('is-open');
    }
    if (mapCountySummaryEl) {
        mapCountySummaryEl.innerHTML = `
            <b>${escapeHtml(countyName(feature))}</b>
            <span>${escapeHtml(countyState(feature))}</span>
            <small>${counts.MP} MP · ${counts.BWW} BWW · ${counts.Dunkin} Dunkin</small>
        `;
        mapCountySummaryEl.classList.add('is-active');
    }
}

function setupCountySummaryControl() {
    const control = L.control({ position: 'topright' });
    control.onAdd = () => {
        mapCountySummaryEl = L.DomUtil.create('div', 'map-county-summary');
        L.DomEvent.disableClickPropagation(mapCountySummaryEl);
        return mapCountySummaryEl;
    };
    control.addTo(map);
}

function locationNamesForCounty(feature, brand) {
    return ALL
        .filter(p => brandOf(p) === brand && pointInFeature(p, feature))
        .map(p => p.name || p.id);
}

function locationItemsForCounty(feature, brand) {
    return ALL
        .map((location, index) => ({ location, index }))
        .filter(({ location }) => brandOf(location) === brand && pointInFeature(location, feature));
}

function pinnedItemsForCounty(feature) {
    return pinnedAddresses
        .map((pin, index) => ({ pin, index }))
        .filter(({ pin }) => pointInFeature(pin, feature));
}

function countyDescription(feature) {
    const parts = [];
    const mp = locationNamesForCounty(feature, 'MP');
    const bww = locationNamesForCounty(feature, 'BWW');
    const dunkin = locationNamesForCounty(feature, 'Dunkin');

    if (mp.length) parts.push(`MP: ${mp.join(', ')}`);
    if (bww.length) parts.push(`BWW: ${bww.join(', ')}`);
    if (dunkin.length) parts.push(`Dunkin: ${dunkin.join(', ')}`);

    return parts.join(' | ');
}

function renderCountyList(features) {
    const select = document.getElementById('countySelect');
    if (!select) return;

    if (!features.length) {
        select.innerHTML = '<option value="">No counties found</option>';
        return;
    }

    const sorted = [...features].sort((a, b) => countyName(a).localeCompare(countyName(b)));
    select.innerHTML = '<option value="">Select a county...</option>' + sorted.map(feature => {
        return `<option value="${escapeHtml(feature.id)}">${escapeHtml(countyName(feature))}</option>`;
    }).join('');
}

function countyDetailHtml(feature) {
    const counts = feature.properties.pcgCounts;
    const pins = pinnedItemsForCounty(feature);
    const buildSection = (label, iconCls, brand) => {
        const items = locationItemsForCounty(feature, brand);
        if (!items.length) return '';
        return `
            <div class="county-detail-section">
                <div class="county-detail-heading"><i class="${iconCls}"></i>${escapeHtml(label)}</div>
                ${items.map(({ location, index }) => `
                    <button class="county-detail-item county-location-jump" type="button" onclick="jumpToCountyLocation(${index})">
                        <span>${escapeHtml(location.name || location.id)}</span>
                        <i class="fas fa-location-crosshairs"></i>
                    </button>
                `).join('')}
            </div>
        `;
    };
    const buildPinnedSection = () => {
        if (!pins.length) return '';
        return `
            <div class="county-detail-section">
                <div class="county-detail-heading"><i class="fas fa-map-pin"></i>Pinned Addresses</div>
                ${pins.map(({ pin, index }) => `
                    <button class="county-detail-item county-location-jump" type="button" onclick="jumpToPinnedLocation(${index})">
                        <span>${escapeHtml(pin.note || pin.address)}</span>
                        <i class="fas fa-location-crosshairs"></i>
                    </button>
                `).join('')}
            </div>
        `;
    };

    return `
        <div class="county-detail-head">
            <span class="county-list-state">${escapeHtml(countyState(feature))}</span>
            <span class="county-list-title">${escapeHtml(countyName(feature))}</span>
            <span class="county-count-strip">
                <span>${counts.MP} MP</span>
                <span>${counts.BWW} BWW</span>
                <span>${counts.Dunkin} Dunkin</span>
                <span>${pins.length} Pins</span>
            </span>
        </div>
        ${buildSection('MP', 'fas fa-building', 'MP')}
        ${buildSection('Buffalo Wild Wings', 'fas fa-utensils', 'BWW')}
        ${buildSection('Dunkin', 'fas fa-mug-hot', 'Dunkin')}
        ${buildPinnedSection()}
    `;
}

function focusCounty(countyId) {
    if (!countyId) {
        selectedCountyId = '';
        updateCountySummary();
        return;
    }

    const layer = countyLayerById.get(String(countyId));
    const feature = layer?.feature;
    if (!layer || !feature) return;

    selectedCountyId = String(countyId);
    const select = document.getElementById('countySelect');
    if (select) {
        select.value = String(countyId);
    }
    updateCountySummary(feature);
    closeCountyDetail();
    map.fitBounds(layer.getBounds(), { padding: [48, 48] });
}

function jumpToCountyLocation(index) {
    const location = ALL[index];
    if (!location) return;

    const locationSearch = document.getElementById('locationSearch');
    if (locationSearch) {
        locationSearch.value = String(index);
    }

    if (isTerritoryCenter(location)) {
        const radiusCenter = document.getElementById('radiusCenter');
        if (radiusCenter) {
            radiusCenter.value = String(index);
        }
        updateRadiusMilesInput();
        updateMPSummary();
    }

    centerLocation(index, true);
    pulseLocationMarker(index);
}

function jumpToPinnedLocation(index) {
    const pin = pinnedAddresses[index];
    const marker = pinnedAddressMarkers[index];
    if (!pin) return;

    map.setView([pin.lat, pin.lng], 16, { animate: true });
    setTimeout(() => {
        marker?.openPopup();
        map.panTo([pin.lat, pin.lng], { animate: true });
    }, 260);

    const markerElement = marker?.getElement();
    if (markerElement) {
        markerElement.classList.remove('location-marker-pulse');
        void markerElement.offsetWidth;
        markerElement.classList.add('location-marker-pulse');
        setTimeout(() => markerElement.classList.remove('location-marker-pulse'), 1200);
    }
}

function refreshSelectedCountySummary() {
    const selectedLayer = selectedCountyId ? countyLayerById.get(selectedCountyId) : null;
    if (selectedLayer?.feature) {
        updateCountySummary(selectedLayer.feature);
    }
}

function openCountyDetail(feature, bounds) {
    const panel    = document.getElementById('countyDetailPanel');
    const titleEl  = document.getElementById('cdpTitle');
    const badgeEl  = document.getElementById('cdpBadge');
    const bodyEl   = document.getElementById('cdpBody');
    if (!panel) return;

    const inCounty = ALL.filter(p => pointInFeature(p, feature));
    const mp     = inCounty.filter(p => p.type === 'MP');
    const bww    = inCounty.filter(p => p.type.startsWith('BWW'));
    const dunkin = inCounty.filter(p => p.type.startsWith('Dunkin'));

    const stateFull = countyState(feature);
    badgeEl.textContent = stateFull;
    titleEl.textContent = countyName(feature);

    const buildSection = (label, iconCls, items) => {
        if (!items.length) return '';
        const rows = items.map(p => `<div class="cdp-item">${escapeHtml(p.name || p.id)}</div>`).join('');
        return `<div class="cdp-section"><div class="cdp-section-label"><i class="${iconCls}"></i> ${escapeHtml(label)}</div>${rows}</div>`;
    };

    bodyEl.innerHTML =
        buildSection('MP', 'fas fa-building', mp) +
        buildSection('Buffalo Wild Wings', 'fas fa-utensils', bww) +
        buildSection('Dunkin\'', 'fas fa-mug-hot', dunkin);

    panel.classList.add('is-open');

    if (bounds) {
        map.fitBounds(bounds, { padding: [48, 48] });
    }
}

function closeCountyDetail() {
    document.getElementById('countyDetailPanel')?.classList.remove('is-open');
}

map.on('click', closeCountyDetail);

async function loadCountyHighlights() {
    try {
        const response = await fetch(COUNTY_GEOJSON_URL, { cache: 'force-cache' });
        if (!response.ok) throw new Error('county fetch failed');
        const geojson = await response.json();
        const highlightedStates = new Set(['34', '42']);
        const countyFeatures = {
            type: 'FeatureCollection',
            features: geojson.features
                .filter(feature => highlightedStates.has(String(feature.id || '').slice(0, 2)))
                .map(feature => ({
                    ...feature,
                    properties: {
                        ...feature.properties,
                        pcgCounts: countyCounts(feature)
                    }
                }))
                .filter(feature => {
                    const c = feature.properties.pcgCounts;
                    return c.MP + c.BWW + c.Dunkin > 0;
                })
        };

        if (paCountyLayer) {
            map.removeLayer(paCountyLayer);
        }
        countyLayerById.clear();
        renderCountyList(countyFeatures.features);
        updateCountySummary();

        paCountyLayer = L.geoJSON(countyFeatures, {
            pane: 'countyPane',
            interactive: true,
            bubblingMouseEvents: false,
            style: countyStyle,
            onEachFeature: (feature, layer) => {
                countyLayerById.set(String(feature.id), layer);
                layer.on({
                    mouseover: () => {
                        if (mapIsAnimating) return;
                        layer.setStyle(countyHoverStyle());
                        updateCountySummary(feature);
                    },
                    mouseout: () => {
                        if (mapIsAnimating) return;
                        paCountyLayer?.resetStyle(layer);
                        updateCountySummary();
                    },
                    click: (event) => {
                        // While a map-sketch tool is active, let the click through to it
                        // instead of selecting the county underneath.
                        if (measureMode || sketchPinMode) {
                            handleMapSketchClick(event);
                            return;
                        }
                        L.DomEvent.stopPropagation(event);
                        selectedCountyId = String(feature.id);
                        const select = document.getElementById('countySelect');
                        if (select) {
                            select.value = selectedCountyId;
                        }
                        updateCountySummary(feature);
                        closeCountyDetail();
                    }
                });
            }
        }).addTo(map);
    } catch (e) {
        const filterSummary = document.getElementById('filterSummary');
        const countySummary = document.getElementById('countySummary');
        if (filterSummary) {
            filterSummary.textContent = `${filterSummary.textContent} County boundaries could not load.`;
        }
        if (countySummary) {
            countySummary.textContent = 'County details could not load.';
        }
    }
}

// Function to create a custom icon for markers
function icon(p) {
    let iconClass = 'fas fa-utensils';
    let markerClass = 'map-icon-marker--bww-pa';

    if (p.type === 'MP') {
        iconClass = 'fas fa-building';
        markerClass = 'map-icon-marker--mp';
    } else if (p.type.startsWith('Dunkin')) {
        iconClass = p.combo ? 'fas fa-cake-candles' : 'fas fa-mug-hot';
        markerClass = p.combo ? 'map-icon-marker--combo' : 'map-icon-marker--dunkin';
    } else if (p.name && p.name.includes('GO')) {
        iconClass = 'fas fa-star';
        markerClass = 'map-icon-marker--bww-go';
    } else if (p.type === 'BWW NJ') {
        markerClass = 'map-icon-marker--bww-nj';
    }

    return L.divIcon({
        className: '',
        html: `<span class="map-icon-marker ${markerClass}" aria-hidden="true"><i class="${iconClass}"></i></span>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16],
        popupAnchor: [0, -16]
    });
}

function pinnedAddressIcon() {
    return L.divIcon({
        className: '',
        html: '<span class="map-pin-marker" aria-hidden="true"><i class="fas fa-map-pin"></i></span>',
        iconSize: [32, 32],
        iconAnchor: [16, 31],
        popupAnchor: [0, -28]
    });
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[char]));
}

function formatMiles(miles) {
    const value = Number.isFinite(miles) ? miles : 0;
    return `${value} ${value === 1 ? 'mile' : 'miles'}`;
}

// Brief confirmation toast for admin actions (success/error/info). Auto-dismisses.
const TOAST_ICONS = { success: 'fa-circle-check', error: 'fa-circle-exclamation', info: 'fa-circle-info' };
function showToast(message, type = 'success', duration = 4000) {
    const stack = document.getElementById('toastStack');
    if (!stack) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', 'status');

    const icon = document.createElement('i');
    icon.className = `fas ${TOAST_ICONS[type] || TOAST_ICONS.info}`;
    icon.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = message;

    toast.append(icon, text);
    stack.appendChild(toast);

    const remove = () => {
        toast.classList.add('is-leaving');
        setTimeout(() => toast.remove(), 250);
    };
    setTimeout(remove, duration);
    toast.addEventListener('click', remove);
}

// Toasts the outcome of an admin fetch() call; returns true on success.
async function toastAdminResult(res, successMessage, fallbackErrorMessage) {
    if (res?.ok) {
        showToast(successMessage, 'success');
        return true;
    }
    const body = await res?.json().catch(() => null);
    showToast(body?.message || fallbackErrorMessage, 'error');
    return false;
}

async function copyToClipboard(text, successMessage) {
    try {
        await navigator.clipboard.writeText(text);
        showToast(successMessage, 'success');
    } catch {
        window.prompt('Copy this:', text);
    }
}

// Builds a URL that reproduces the current (or a given) view: center/zoom, brand filters,
// and the currently-drawn radius circle if any. Opening the link redraws all of it.
function buildShareUrl(viewOverride) {
    const center = viewOverride ? { lat: viewOverride.lat, lng: viewOverride.lng } : map.getCenter();
    const zoom = viewOverride?.zoom ?? map.getZoom();
    const params = new URLSearchParams();
    params.set('lat', center.lat.toFixed(5));
    params.set('lng', center.lng.toFixed(5));
    params.set('zoom', zoom);
    params.set('mp', BRAND_FILTERS.MP ? '1' : '0');
    params.set('bww', BRAND_FILTERS.BWW ? '1' : '0');
    params.set('dunkin', BRAND_FILTERS.Dunkin ? '1' : '0');

    if (!viewOverride && radiusCircle) {
        const c = radiusCircle.getLatLng();
        params.set('rlat', c.lat.toFixed(5));
        params.set('rlng', c.lng.toFixed(5));
        params.set('rmiles', (radiusCircle.getRadius() / 1609.344).toFixed(2));
        const rp = getSelectedRadiusCenter();
        if (rp) params.set('rname', rp.name || rp.id);
    }

    const url = new URL(window.location.href);
    url.search = params.toString();
    return url.toString();
}

function copyShareLink(viewOverride) {
    copyToClipboard(buildShareUrl(viewOverride), 'Share link copied to clipboard.');
}

// Applies lat/lng/zoom/filters/radius from the URL (from a link made by copyShareLink), if present.
function applySharedViewFromUrl() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('lat') || !params.has('lng')) return;

    const lat = parseFloat(params.get('lat'));
    const lng = parseFloat(params.get('lng'));
    const zoom = parseFloat(params.get('zoom'));
    if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(zoom)) {
        map.setView([lat, lng], zoom);
    }

    if (params.has('mp')) { const el = document.getElementById('filterMP'); if (el) el.checked = params.get('mp') === '1'; }
    if (params.has('bww')) { const el = document.getElementById('filterBWW'); if (el) el.checked = params.get('bww') === '1'; }
    if (params.has('dunkin')) { const el = document.getElementById('filterDunkin'); if (el) el.checked = params.get('dunkin') === '1'; }
    applyLocationFilters();

    const rlat = parseFloat(params.get('rlat'));
    const rlng = parseFloat(params.get('rlng'));
    const rmiles = parseFloat(params.get('rmiles'));
    if (Number.isFinite(rlat) && Number.isFinite(rlng) && Number.isFinite(rmiles)) {
        const shared = L.circle([rlat, rlng], {
            radius: rmiles * 1609.344,
            color: '#7c3aed',
            fillColor: '#a78bfa',
            fillOpacity: 0.12,
            weight: 2,
            dashArray: '4 6'
        }).addTo(map);
        const label = params.get('rname') || 'Shared radius';
        shared.bindPopup(`<b>${escapeHtml(label)}</b><br>Shared radius: ${rmiles} miles`).openPopup();
    }
}

// Function removed - no longer needed with new icon system

// Function to generate popup content for a location
// Built as real DOM nodes (not an HTML string) so location names/addresses never need to be
// trusted as markup, and so the action buttons can carry real event handlers, not inline JS.
function buildPopupContent(p) {
    const wrap = document.createElement('div');
    wrap.className = 'pcg-popup';

    const head = document.createElement('div');
    head.className = 'pcg-popup-head';
    const headIcon = document.createElement('i');
    headIcon.className = `fas ${p.type === 'MP' ? 'fa-building' : p.type.startsWith('BWW') ? 'fa-utensils' : 'fa-mug-hot'}`;
    headIcon.setAttribute('aria-hidden', 'true');
    const title = document.createElement('b');
    title.textContent = p.name || p.id;
    head.append(headIcon, title);

    const typeLine = document.createElement('div');
    typeLine.className = 'pcg-popup-type';
    typeLine.textContent = p.type;

    const row = (iconClass, text) => {
        const r = document.createElement('div');
        r.className = 'pcg-popup-row';
        const i = document.createElement('i');
        i.className = `fas ${iconClass}`;
        i.setAttribute('aria-hidden', 'true');
        r.append(i, document.createTextNode(text));
        return r;
    };

    wrap.append(head, typeLine);
    if (p.type === 'MP' && Number.isFinite(p.radiusMiles)) {
        wrap.append(row('fa-circle-notch', `${p.radiusMiles} ${p.radiusMiles === 1 ? 'mile' : 'miles'} radius`));
    }
    if (p.region) wrap.append(row('fa-map', p.region));
    if (p.address) wrap.append(row('fa-location-dot', p.address));
    wrap.append(row('fa-crosshairs', `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`));

    const actions = document.createElement('div');
    actions.className = 'pcg-popup-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.innerHTML = '<i class="fas fa-copy" aria-hidden="true"></i> Copy address';
    copyBtn.addEventListener('click', () => copyToClipboard(p.address || `${p.lat}, ${p.lng}`, 'Address copied to clipboard.'));

    const shareBtn = document.createElement('button');
    shareBtn.type = 'button';
    shareBtn.innerHTML = '<i class="fas fa-link" aria-hidden="true"></i> Share';
    shareBtn.addEventListener('click', () => copyShareLink({ lat: p.lat, lng: p.lng, zoom: 16 }));

    actions.append(copyBtn, shareBtn);
    wrap.append(actions);
    return wrap;
}

// Function to add markers to the map
function addMarkers() {
    // Remove existing markers
    markerClusterGroup.clearLayers();
    markers.length = 0;

    // Add new markers (added to the cluster group in one batch below, not to the map directly)
    const newMarkers = [];
    ALL.forEach((p, i) => {
        if (!isVisibleLocation(p)) return;

        const m = L.marker([p.lat, p.lng], { icon: icon(p) }).bindPopup(buildPopupContent(p), {
            autoPan: false,
            keepInView: false,
            className: 'pcg-popup-wrap'
        });
        m.bindTooltip(p.name || p.id, { direction: 'top', offset: [0, -14], className: 'map-marker-tooltip' });
        // When marker is clicked, select it for radius and route appropriately
        m.on('click', () => {
            const locationSearch = document.getElementById('locationSearch');
            if (locationSearch) {
                locationSearch.value = i;
            }

            if (isTerritoryCenter(p)) {
                document.getElementById('radiusCenter').value = i;
                updateRadiusMilesInput();
                updateMPSummary();
            }
            if (p.type === 'MP') {
                document.getElementById('from').value = i;
            } else {
                document.getElementById('to').value = i;
            }
        });
        markers[i] = m;
        newMarkers.push(m);
    });
    markerClusterGroup.addLayers(newMarkers);

    // Fit map to bounds of all markers
    const visible = visibleLocations();
    if (visible.length > 0) {
        map.fitBounds(L.latLngBounds(visible.map(p => [p.lat, p.lng])), { padding: [30, 30] });
    }
}

// Function to populate select dropdowns with locations
function fillSelects() {
    const fromSelect = document.getElementById('from');
    const toSelect = document.getElementById('to');
    const radiusSelect = document.getElementById('radiusCenter');

    fromSelect.innerHTML = '';
    ALL_MP.filter(isVisibleLocation).forEach((p) => {
        const option = document.createElement('option');
        const globalIndex = ALL.indexOf(p);
        option.value = globalIndex;
        option.textContent = `${p.type} - ${p.id}`;
        fromSelect.appendChild(option);
    });

    toSelect.innerHTML = '';
    ALL_DESTINATIONS.filter(isVisibleLocation).forEach(p => {
        const option = document.createElement('option');
        const globalIndex = ALL.indexOf(p);
        option.value = globalIndex;
        option.textContent = locationSearchLabel(p);
        toSelect.appendChild(option);
    });

    const addressTarget = document.getElementById('addressTarget');
    addressTarget.innerHTML = '';
    ALL.filter(isVisibleLocation).forEach((p) => {
        const option = document.createElement('option');
        option.value = ALL.indexOf(p);
        option.textContent = locationSearchLabel(p);
        addressTarget.appendChild(option);
    });

    radiusSelect.innerHTML = '';
    const mpGroup = document.createElement('optgroup');
    mpGroup.label = 'MP';
    ALL_MP.filter(isVisibleLocation).forEach(p => {
        const option = document.createElement('option');
        option.value = ALL.indexOf(p);
        option.textContent = `${p.type} - ${p.id} (${p.radiusMiles} mi radius)`;
        mpGroup.appendChild(option);
    });
    if (mpGroup.children.length) radiusSelect.appendChild(mpGroup);

    const bwwGroup = document.createElement('optgroup');
    bwwGroup.label = 'BWW';
    ALL_BWW.filter(isVisibleLocation).forEach(p => {
        const option = document.createElement('option');
        option.value = ALL.indexOf(p);
        option.textContent = locationSearchLabel(p);
        bwwGroup.appendChild(option);
    });
    if (bwwGroup.children.length) radiusSelect.appendChild(bwwGroup);

    fillLocationSearchSelect();

    updateRadiusMilesInput();
    updateMPSummary();

    // Default end point to first visible destination
    const visibleDestinations = ALL_DESTINATIONS.filter(isVisibleLocation);
    if (visibleDestinations.length > 0) {
        document.getElementById('to').value = ALL.indexOf(visibleDestinations[0]);
    }

    // Update pin counts display
    document.getElementById('counts').innerHTML = `${MP.length} MP pins<br>${BWW_PA.length} PA BWW pins<br>${BWW_NJ.length} NJ BWW pins<br>${DUNKIN.length} Dunkin pins`;
    updateFilterSummary();
}

function fillLocationSearchSelect() {
    const locationSearch = document.getElementById('locationSearch');
    const summary = document.getElementById('locationSearchSummary');
    const button = document.querySelector('button[onclick="jumpToLocation()"]');
    if (!locationSearch) return;

    const previousValue = locationSearch.value;
    const query = (document.getElementById('locationSearchQuery')?.value || '').trim().toLowerCase();
    const matches = ALL
        .filter(isVisibleLocation)
        .filter(p => brandOf(p) === locationSearchType)
        .filter(p => !query || [p.name, p.id, p.address].filter(Boolean).join(' ').toLowerCase().includes(query));

    locationSearch.innerHTML = '';
    matches.forEach((p) => {
        const option = document.createElement('option');
        option.value = ALL.indexOf(p);
        option.textContent = locationSearchLabel(p);
        locationSearch.appendChild(option);
    });

    if (matches.some(p => String(ALL.indexOf(p)) === previousValue)) {
        locationSearch.value = previousValue;
    }

    if (summary) {
        const suffix = query ? ` for "${query}"` : '';
        summary.textContent = matches.length
            ? `${matches.length} matching ${locationSearchType}${suffix}.`
            : `No matching ${locationSearchType}${suffix}. Check the visible location filters above.`;
    }

    if (button) {
        button.disabled = matches.length === 0;
    }
}

function applySearchLocationFilter() {
    locationSearchType = document.querySelector('input[name="locationSearchType"]:checked')?.value || 'MP';
    fillLocationSearchSelect();
}

function updateFilterSummary() {
    const out = document.getElementById('filterSummary');
    if (!out) return;

    const visible = visibleLocations();
    const counts = {
        MP: visible.filter(p => brandOf(p) === 'MP').length,
        BWW: visible.filter(p => brandOf(p) === 'BWW').length,
        Dunkin: visible.filter(p => brandOf(p) === 'Dunkin').length
    };

    out.textContent = `${visible.length} visible: ${counts.MP} MP, ${counts.BWW} BWW, ${counts.Dunkin} Dunkin.`;
}

function applyLocationFilters() {
    BRAND_FILTERS.MP = document.getElementById('filterMP')?.checked ?? true;
    BRAND_FILTERS.BWW = document.getElementById('filterBWW')?.checked ?? true;
    BRAND_FILTERS.Dunkin = document.getElementById('filterDunkin')?.checked ?? true;

    addMarkers();
    drawAllMPRadii();
    drawAllBWWRadii();
    const currentCenter = getSelectedRadiusCenter();
    if (currentCenter && !isVisibleLocation(currentCenter)) {
        clearRadius();
    }
    fillSelects();
    updateMPSummary();
}

// Variables for radius circles and route line
const mpRadiusCircles = [];
const bwwRadiusCircles = [];
const DEFAULT_BWW_RADIUS_MILES = 5;
let radiusCircle = null, routeLine = null;
let radiusDragHandle = null;

// Temporary radius the user drew around the selected MP (null = show the saved radius only).
let customRadiusMiles = null;
// ALL-index of the location whose baseline circle is currently replaced by the drawn radiusCircle.
let activeRadiusCenterIndex = null;
const MIN_CUSTOM_RADIUS = 0.1;
const MAX_CUSTOM_RADIUS = 50;

function getSelectedRadiusCenter() {
    return ALL[+document.getElementById('radiusCenter').value];
}

function getSelectedRadiusMiles() {
    return parseFloat(document.getElementById('radiusMiles').value);
}

function updateRadiusMilesInput() {
    const radiusMilesInput = document.getElementById('radiusMiles');
    const p = getSelectedRadiusCenter();

    removeRadiusCircle();
    customRadiusMiles = null;
    activeRadiusCenterIndex = null;
    setRadiusMessage('');
    radiusMilesInput.readOnly = false;

    if (p && p.type === 'MP' && Number.isFinite(p.radiusMiles)) {
        radiusMilesInput.value = p.radiusMiles;
        radiusMilesInput.title = `${p.id} has a saved radius of ${p.radiusMiles} miles. Type a different radius and press Draw to update it.`;
    } else if (p) {
        radiusMilesInput.value = DEFAULT_BWW_RADIUS_MILES;
        radiusMilesInput.title = 'BWW locations default to a 5 mile radius. Type any radius from 0.1 to 50 miles and press Draw to update it.';
    } else {
        radiusMilesInput.title = '';
    }

    // Restores whichever location's baseline circle was hidden by a previous custom draw.
    drawAllMPRadii();
    drawAllBWWRadii();
}

function setRadiusMessage(text) {
    const message = document.getElementById('radiusMessage');
    if (message) message.textContent = text;
}

function getNearest(items, point) {
    return items
        .map(item => ({ ...item, distance: haversine(point, item) }))
        .sort((a, b) => a.distance - b.distance)[0];
}

function formatNearest(label, item) {
    return item
        ? `<b>Closest ${label}:</b> ${item.name || item.id} (${item.distance.toFixed(2)} mi)<br>`
        : `<b>Closest ${label}:</b> no visible ${label} locations<br>`;
}

function updateMPSummary() {
    const out = document.getElementById('mpSummary');
    const center = getSelectedRadiusCenter();
    if (!out) return;
    if (!center || !isTerritoryCenter(center)) {
        out.textContent = 'Select an MP or BWW to see territory details.';
        return;
    }

    const isMP = center.type === 'MP';
    const radius = isMP ? (customRadiusMiles ?? center.radiusMiles) : getSelectedRadiusMiles();
    const radiusLine = !isMP
        ? `<b>Radius:</b> ${formatMiles(radius)}`
        : customRadiusMiles === null
            ? `<b>Radius:</b> ${formatMiles(center.radiusMiles)}`
            : `<b>Custom radius:</b> ${formatMiles(customRadiusMiles)} (saved: ${formatMiles(center.radiusMiles)})`;

    // Every other visible location, grouped by brand (excluding the center's own brand).
    const others = ALL.filter(p => p !== center && isVisibleLocation(p));
    const otherBrands = ['MP', 'BWW', 'Dunkin'].filter(b => b !== brandOf(center));
    const rows = otherBrands.map(brand => {
        const list = others.filter(p => brandOf(p) === brand);
        const inRadius = Number.isFinite(radius) ? list.filter(p => haversine(center, p) <= radius) : [];
        return `<b>${brand} inside radius:</b> ${inRadius.length}<br>${formatNearest(brand, getNearest(list, center))}`;
    }).join('');

    out.innerHTML = `
        <b>${center.name || center.id}</b><br>
        ${radiusLine}<br>
        ${rows}
    `;
}

// The marker's DOM element may not exist for a moment while the cluster group is still
// un-clustering after a zoom (e.g. right after centerLocation); retry a few animation frames.
function pulseLocationMarker(index, attempt = 0) {
    const marker = markers[index];
    if (!marker) return;

    const markerElement = marker.getElement();
    if (!markerElement) {
        if (attempt < 15) requestAnimationFrame(() => pulseLocationMarker(index, attempt + 1));
        return;
    }

    markerElement.classList.remove('location-marker-pulse');
    void markerElement.offsetWidth;
    markerElement.classList.add('location-marker-pulse');
    setTimeout(() => markerElement.classList.remove('location-marker-pulse'), 1200);
}

// Waits for the cluster group to un-cluster this marker (it's only a direct map layer once
// visible on its own) before opening its popup, instead of opening a popup that can't show yet.
function openMarkerPopupWhenReady(index, attempt = 0) {
    const marker = markers[index];
    if (!marker) return;
    if (map.hasLayer(marker) || attempt >= 20) {
        marker.openPopup();
        return;
    }
    requestAnimationFrame(() => openMarkerPopupWhenReady(index, attempt + 1));
}

function centerLocation(index, openPopup = false) {
    const p = ALL[index];
    if (!p) return;

    map.setView([p.lat, p.lng], 16, { animate: true });

    if (openPopup) {
        setTimeout(() => {
            openMarkerPopupWhenReady(index);
            map.panTo([p.lat, p.lng], { animate: true });
        }, 260);
    }
}

function previewSelectedLocation() {
    const index = +document.getElementById('locationSearch').value;
    if (!ALL[index]) return;
    centerLocation(index);
    pulseLocationMarker(index);
}

function jumpToLocation() {
    const index = +document.getElementById('locationSearch').value;
    const p = ALL[index];
    if (!p) return;

    centerLocation(index, true);
    pulseLocationMarker(index);

    if (isTerritoryCenter(p)) {
        document.getElementById('radiusCenter').value = index;
        updateRadiusMilesInput();
        updateMPSummary();
    }
}

function togglePresentationView() {
    document.body.classList.toggle('presentation-mode');
    const enabled = document.body.classList.contains('presentation-mode');
    const button = document.getElementById('presentationToggle');
    if (button) {
        button.innerHTML = enabled
            ? '<i class="fas fa-compress"></i>'
            : '<i class="fas fa-expand"></i>';
        button.title = enabled ? 'Exit Presentation' : 'Presentation View';
    }
    if (!enabled) stopTour();
    setTimeout(() => map.invalidateSize(), 250);
}

// Auto-tour: steps through whatever is currently listed in Location Tools' "Matching locations"
// (so the type radio + text search already filters what the tour visits).
let tourTimer = null;
let tourIndex = -1;
let tourPlaying = false;
const TOUR_STEP_MS = 4500;

function getTourLocations() {
    const select = document.getElementById('locationSearch');
    if (!select) return [];
    return [...select.options].map((o) => +o.value).filter((i) => ALL[i]);
}

function updateTourStatus(total) {
    const status = document.getElementById('tourStatus');
    if (status) status.textContent = total ? `${tourIndex + 1} / ${total}` : '';
}

function tourGoTo(step) {
    const list = getTourLocations();
    if (!list.length) {
        updateTourStatus(0);
        return;
    }
    tourIndex = ((tourIndex + step) % list.length + list.length) % list.length;
    const index = list[tourIndex];
    centerLocation(index, true);
    pulseLocationMarker(index);
    updateTourStatus(list.length);
}

function tourNext() { tourGoTo(1); }
function tourPrev() { tourGoTo(-1); }

function toggleTourPlay() {
    const btn = document.getElementById('tourPlayBtn');
    tourPlaying = !tourPlaying;
    if (tourPlaying) {
        if (btn) btn.innerHTML = '<i class="fas fa-pause"></i>';
        tourNext();
        tourTimer = setInterval(tourNext, TOUR_STEP_MS);
    } else {
        if (btn) btn.innerHTML = '<i class="fas fa-play"></i>';
        clearInterval(tourTimer);
        tourTimer = null;
    }
}

function stopTour() {
    tourPlaying = false;
    clearInterval(tourTimer);
    tourTimer = null;
    tourIndex = -1;
    const btn = document.getElementById('tourPlayBtn');
    if (btn) btn.innerHTML = '<i class="fas fa-play"></i>';
    updateTourStatus(0);
}

function spawnThemeFX(cx, cy, newDark) {
    const colors = ['#d4af37', '#FFD700', '#f8d675', '#e7c765', '#ffffff'];
    for (let i = 0; i < 18; i++) {
        const p = document.createElement('div');
        p.className = 'theme-particle';
        const angle = (i / 18) * Math.PI * 2;
        const dist = 60 + Math.random() * 100;
        p.style.left = (cx - 3) + 'px';
        p.style.top  = (cy - 3) + 'px';
        p.style.setProperty('--px', Math.cos(angle) * dist + 'px');
        p.style.setProperty('--py', Math.sin(angle) * dist + 'px');
        p.style.background = colors[i % colors.length];
        const size = (4 + Math.random() * 6) + 'px';
        p.style.width  = size;
        p.style.height = size;
        p.style.animationDelay = (Math.random() * 0.1) + 's';
        document.body.appendChild(p);
        setTimeout(() => p.remove(), 800);
    }

    const overlay = document.createElement('div');
    overlay.className = 'theme-ripple';
    overlay.style.background = newDark ? '#0f0f0f' : '#f0ede8';
    overlay.style.setProperty('--rx', cx + 'px');
    overlay.style.setProperty('--ry', cy + 'px');
    document.body.appendChild(overlay);
    return overlay;
}

function setDarkMode(enabled, persist = true, origin = null) {
    if (persist && origin) {
        const rect = origin.getBoundingClientRect();
        const cx = Math.round(rect.left + rect.width / 2);
        const cy = Math.round(rect.top + rect.height / 2);
        const overlay = spawnThemeFX(cx, cy, enabled);
        setTimeout(() => {
            document.body.classList.toggle('dark-mode', enabled);
            applyDarkModeState(enabled, persist);
            setTimeout(() => overlay.remove(), 400);
        }, 320);
    } else {
        document.body.classList.toggle('dark-mode', enabled);
        applyDarkModeState(enabled, persist);
    }
}

function applyDarkModeState(enabled, persist) {
    if (activeTiles) {
        map.removeLayer(activeTiles);
    }
    // Satellite/terrain stay put across a theme toggle; only the standard road map swaps.
    if (mapStyle === 'standard') {
        activeTiles = enabled ? darkTiles : lightTiles;
    }
    activeTiles.addTo(map);
    if (paCountyLayer) {
        paCountyLayer.setStyle(countyStyle);
    }

    const icon = enabled ? '<i class="fas fa-sun"></i>' : '<i class="fas fa-moon"></i>';
    const title = enabled ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    ['themeToggle', 'accessThemeToggle'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) { btn.innerHTML = icon; btn.title = title; }
    });

    if (persist) {
        localStorage.setItem(THEME_KEY, enabled ? 'dark' : 'light');
    }
}

function toggleDarkMode() {
    const button = document.getElementById('themeToggle') || document.getElementById('accessThemeToggle');
    setDarkMode(!document.body.classList.contains('dark-mode'), true, button);
}

function drawAllMPRadii() {
    mpRadiusCircles.forEach(circle => map.removeLayer(circle));
    mpRadiusCircles.length = 0;

    if (!BRAND_FILTERS.MP) return;

    ALL_MP.forEach(p => {
        if (!Number.isFinite(p.radiusMiles)) return;
        if (p === ALL[activeRadiusCenterIndex]) return; // replaced by the Territory Tools circle below

        const circle = L.circle([p.lat, p.lng], {
            radius: p.radiusMiles * 1609.344,
            color: '#1e3a8a',
            fillColor: '#60a5fa',
            fillOpacity: 0.08,
            weight: 1.5
        }).addTo(map);

        circle.bindPopup(`<b>${p.id}</b><br>Fixed territory radius: ${p.radiusMiles} miles`);
        mpRadiusCircles.push(circle);
    });
}

// Every BWW gets the same default radius circle on the map, always on, so it's visible right
// after login without opening Territory Tools. Drawing a different radius in Territory Tools
// for a specific BWW replaces its circle here rather than adding a second one on top.
function drawAllBWWRadii() {
    bwwRadiusCircles.forEach(circle => map.removeLayer(circle));
    bwwRadiusCircles.length = 0;

    if (!BRAND_FILTERS.BWW) return;

    ALL_BWW.forEach(p => {
        if (p === ALL[activeRadiusCenterIndex]) return; // replaced by the Territory Tools circle below

        const circle = L.circle([p.lat, p.lng], {
            radius: DEFAULT_BWW_RADIUS_MILES * 1609.344,
            color: '#b91c1c',
            fillColor: '#f87171',
            fillOpacity: 0.06,
            weight: 1.5
        }).addTo(map);

        circle.bindPopup(`<b>${p.name}</b><br>Default territory radius: ${DEFAULT_BWW_RADIUS_MILES} miles<br>Pick it in Territory Tools to change it.`);
        bwwRadiusCircles.push(circle);
    });
}

// Function to draw radius circle around selected center
function drawRadius() {
    const p = getSelectedRadiusCenter();
    const miles = getSelectedRadiusMiles();
    if (!p) return;

    if (!Number.isFinite(miles) || miles < MIN_CUSTOM_RADIUS || miles > MAX_CUSTOM_RADIUS) {
        setRadiusMessage(`Enter a radius between ${MIN_CUSTOM_RADIUS} and ${MAX_CUSTOM_RADIUS} miles.`);
        return;
    }
    setRadiusMessage('');
    removeRadiusCircle();

    const isMP = p.type === 'MP' && Number.isFinite(p.radiusMiles);
    customRadiusMiles = isMP && miles !== p.radiusMiles ? miles : null;
    // Redrawing the baselines with this index set hides p's own default/saved circle below,
    // so this one replaces it instead of sitting on top of it.
    activeRadiusCenterIndex = ALL.indexOf(p);

    const style = isMP
        ? { color: '#1e3a8a', fillColor: '#60a5fa', fillOpacity: 0.08 }
        : { color: '#b91c1c', fillColor: '#f87171', fillOpacity: 0.06 };
    radiusCircle = L.circle([p.lat, p.lng], { radius: miles * 1609.344, weight: 1.5, ...style }).addTo(map);
    radiusCircle.bindPopup(
        isMP && customRadiusMiles !== null
            ? `<b>${p.id}</b><br>Territory radius: ${miles} miles (saved: ${p.radiusMiles} miles)`
            : `<b>${p.name || p.id}</b><br>Territory radius: ${miles} miles`
    );
    map.fitBounds(radiusCircle.getBounds());
    addRadiusDragHandle(p, miles);

    drawAllMPRadii();
    drawAllBWWRadii();
    updateMPSummary();
}

// A small draggable handle on the circle's edge; dragging it resizes the circle live,
// updates the Radius miles box, and keeps the handle glued to the (clamped) edge.
function addRadiusDragHandle(p, initialMiles) {
    const start = destinationPoint(p.lat, p.lng, 90, initialMiles);
    radiusDragHandle = L.marker([start.lat, start.lng], {
        icon: L.divIcon({
            className: '',
            html: '<span class="radius-drag-handle" aria-hidden="true"></span>',
            iconSize: [18, 18],
            iconAnchor: [9, 9]
        }),
        draggable: true,
        autoPan: true,
        title: 'Drag to resize the radius',
        zIndexOffset: 1000
    }).addTo(map);

    radiusDragHandle.on('drag', (e) => {
        const raw = e.target.getLatLng();
        const dist = haversine(p, raw);
        const clamped = Math.min(MAX_CUSTOM_RADIUS, Math.max(MIN_CUSTOM_RADIUS, dist));
        if (Math.abs(clamped - dist) > 1e-9) {
            const bearing = bearingBetween(p, raw);
            const snapped = destinationPoint(p.lat, p.lng, bearing, clamped);
            e.target.setLatLng([snapped.lat, snapped.lng]);
        }

        // Round once and reuse everywhere, so the circle, the box and the summary never
        // disagree over a floating-point fraction from the trig round-trip above.
        const rounded = Math.round(clamped * 100) / 100;
        radiusCircle.setRadius(rounded * 1609.344);
        const milesInput = document.getElementById('radiusMiles');
        if (milesInput) milesInput.value = rounded;

        const isMPNow = p.type === 'MP' && Number.isFinite(p.radiusMiles);
        customRadiusMiles = isMPNow && rounded !== p.radiusMiles ? rounded : null;
        updateMPSummary();
    });
}

function removeRadiusCircle() {
    if (radiusCircle) {
        map.removeLayer(radiusCircle);
        radiusCircle = null;
    }
    if (radiusDragHandle) {
        map.removeLayer(radiusDragHandle);
        radiusDragHandle = null;
    }
}

// Function to clear the radius circle (and restore the location's default/saved circle)
function clearRadius() {
    removeRadiusCircle();
    customRadiusMiles = null;
    activeRadiusCenterIndex = null;
    setRadiusMessage('');

    const p = getSelectedRadiusCenter();
    if (p && p.type === 'MP' && Number.isFinite(p.radiusMiles)) {
        document.getElementById('radiusMiles').value = p.radiusMiles;
    } else if (p) {
        document.getElementById('radiusMiles').value = DEFAULT_BWW_RADIUS_MILES;
    }
    drawAllMPRadii();
    drawAllBWWRadii();
    updateMPSummary();
}

// Function to clear the route line and reset result text
function clearRoute() {
    if (routeLine) {
        map.removeLayer(routeLine);
        routeLine = null;
    }
    document.getElementById('routeResult').textContent = 'No route calculated yet.';
    const addressOut = document.getElementById('addressRouteResult');
    if (addressOut) {
        addressOut.textContent = 'No address route calculated yet.';
    }
}

// Function to calculate straight-line distance using Haversine formula
function haversine(a, b) {
    const R = 3958.8; // Earth's radius in miles
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLon = (b.lng - a.lng) * Math.PI / 180;
    const lat1 = a.lat * Math.PI / 180;
    const lat2 = b.lat * Math.PI / 180;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
}

// Point a given distance (miles) and bearing (degrees, 0 = north) from a lat/lng.
function destinationPoint(lat, lng, bearingDeg, miles) {
    const R = 3958.8; // Earth's radius in miles
    const d = miles / R;
    const brng = bearingDeg * Math.PI / 180;
    const lat1 = lat * Math.PI / 180;
    const lng1 = lng * Math.PI / 180;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng));
    const lng2 = lng1 + Math.atan2(
        Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
    );
    return { lat: lat2 * 180 / Math.PI, lng: (((lng2 * 180 / Math.PI) + 540) % 360) - 180 };
}

// Compass bearing (degrees, 0 = north) from point a to point b.
function bearingBetween(a, b) {
    const lat1 = a.lat * Math.PI / 180;
    const lat2 = b.lat * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// Function to geocode a single user address using Nominatim
async function geocodeAddress(address) {
    const q = encodeURIComponent(address);
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${q}&countrycodes=US&viewbox=-80.8,42.7,-73.6,38.5`;
    const r = await fetch(url, { headers: { 'Accept': 'application/json' } });
    const d = await r.json();
    if (d && d[0]) {
        return { lat: parseFloat(d[0].lat), lng: parseFloat(d[0].lon) };
    }
    return null;
}

function savePinnedAddresses() {
    localStorage.setItem(PINNED_ADDRESSES_KEY, JSON.stringify(pinnedAddresses));
}

function loadPinnedAddresses() {
    try {
        pinnedAddresses = JSON.parse(localStorage.getItem(PINNED_ADDRESSES_KEY)) || [];
    } catch (e) {
        pinnedAddresses = [];
    }
    pinnedAddresses = pinnedAddresses.map(pin => ({
        ...pin,
        note: pin.note || '',
        radiusMiles: Number.isFinite(pin.radiusMiles) ? pin.radiusMiles : 0
    }));
    renderPinnedAddresses();
}

function renderPinnedAddresses() {
    pinnedAddressMarkers.forEach(marker => map.removeLayer(marker));
    pinnedAddressMarkers.length = 0;
    pinnedAddressCircles.forEach(circle => map.removeLayer(circle));
    pinnedAddressCircles.length = 0;

    const list = document.getElementById('pinnedAddressesList');
    if (!list) return;

    if (pinnedAddresses.length === 0) {
        list.textContent = 'No pinned addresses yet.';
    } else {
        list.innerHTML = pinnedAddresses.map(pin => `
            <div class="pinned-address-item">
                <div class="pinned-address-text">
                    ${pin.note ? `<b>${escapeHtml(pin.note)}</b><br>` : ''}
                    ${escapeHtml(pin.address)}<br>
                    ${formatMiles(pin.radiusMiles)} radius
                </div>
                <button class="pinned-address-remove" onclick="removePinnedAddress('${pin.id}')">Remove</button>
            </div>
        `).join('');
    }

    pinnedAddresses.forEach(pin => {
        if (Number.isFinite(pin.radiusMiles) && pin.radiusMiles > 0) {
            const circle = L.circle([pin.lat, pin.lng], {
                radius: pin.radiusMiles * 1609.344,
                color: '#16a34a',
                fillColor: '#86efac',
                fillOpacity: 0.1,
                weight: 1.5
            }).addTo(map);
            pinnedAddressCircles.push(circle);
        }

        const marker = L.marker([pin.lat, pin.lng], { icon: pinnedAddressIcon() }).addTo(map);
        marker.bindPopup(`
            <b>Pinned address</b><br>
            ${pin.note ? `${escapeHtml(pin.note)}<br>` : ''}
            ${escapeHtml(pin.address)}<br>
            ${formatMiles(pin.radiusMiles)} radius<br>
            ${pin.lat.toFixed(6)}, ${pin.lng.toFixed(6)}<br>
            <button class="popup-remove-pin" onclick="removePinnedAddress('${pin.id}')">Remove pin</button>
        `);
        pinnedAddressMarkers.push(marker);
    });

    refreshSelectedCountySummary();
}

async function pinAddress() {
    const addressInput = document.getElementById('pinnedAddress');
    const noteInput = document.getElementById('pinnedAddressNote');
    const radiusInput = document.getElementById('pinnedAddressRadius');
    const out = document.getElementById('pinResult');
    const address = addressInput.value.trim();
    const note = noteInput.value.trim();
    const radiusMiles = parseFloat(radiusInput.value);

    if (!address) {
        out.textContent = 'Please enter an address to pin in the Pin address section.';
        return;
    }

    if (!Number.isFinite(radiusMiles) || radiusMiles < 0) {
        out.textContent = 'Please enter a valid radius of 0 miles or more.';
        return;
    }

    out.textContent = 'Geocoding address for pin...';
    const point = await geocodeAddress(address);
    if (!point) {
        out.textContent = 'Address not found. Please try a different address.';
        return;
    }

    const pin = {
        id: `pin-${Date.now()}-${Math.round(Math.random() * 100000)}`,
        address,
        note,
        radiusMiles,
        lat: point.lat,
        lng: point.lng
    };

    pinnedAddresses.push(pin);
    savePinnedAddresses();
    renderPinnedAddresses();
    map.setView([pin.lat, pin.lng], Math.max(map.getZoom(), 14));
    pinnedAddressMarkers[pinnedAddressMarkers.length - 1]?.openPopup();
    addressInput.value = '';
    noteInput.value = '';
    out.innerHTML = `<b>Pinned:</b> ${escapeHtml(address)}<br><b>Radius:</b> ${formatMiles(radiusMiles)}`;
}

function removePinnedAddress(id) {
    pinnedAddresses = pinnedAddresses.filter(pin => pin.id !== id);
    savePinnedAddresses();
    renderPinnedAddresses();
}

async function findNearestLocations() {
    const address = document.getElementById('closestAddress').value.trim();
    const out = document.getElementById('closestMPResult');

    if (!address) {
        out.textContent = 'Please enter an address to check.';
        return;
    }

    out.textContent = 'Geocoding address...';
    const point = await geocodeAddress(address);
    if (!point) {
        out.textContent = 'Address not found. Please try a different address.';
        return;
    }

    const closestMP = getNearest(ALL_MP.filter(isVisibleLocation), point);
    const closestBWW = getNearest(ALL_BWW.filter(isVisibleLocation), point);
    const closestDunkin = getNearest(ALL_DUNKIN.filter(isVisibleLocation), point);
    const insideRadius = closestMP ? closestMP.distance <= closestMP.radiusMiles : false;

    out.innerHTML = `
        ${formatNearest('MP', closestMP)}
        ${formatNearest('BWW', closestBWW)}
        ${formatNearest('Dunkin', closestDunkin)}
        <b>Inside closest MP radius:</b> ${insideRadius ? 'Yes' : 'No'}<br>
        <span class="result-muted">${closestMP ? `${closestMP.id} radius is ${formatMiles(closestMP.radiusMiles)}.` : 'Turn on MP locations to check territory radius.'}</span>
    `;
}

// Route from a typed address to a selected location
async function routeAddress() {
    clearRoute();
    const address = document.getElementById('startAddress').value.trim();
    const target = ALL[+document.getElementById('addressTarget').value];
    const out = document.getElementById('addressRouteResult');

    if (!address) {
        out.textContent = 'Please enter a start address.';
        return;
    }

    if (!target) {
        out.textContent = 'Please select a destination.';
        return;
    }

    out.textContent = 'Geocoding address...';
    const start = await geocodeAddress(address);
    if (!start) {
        out.textContent = 'Address not found. Please try a different address.';
        return;
    }

    const straight = haversine(start, target);
    out.innerHTML = 'Routing...';

    try {
        const url = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${target.lng},${target.lat}?overview=full&geometries=geojson`;
        const r = await fetch(url);
        if (!r.ok) throw new Error('route failed');
        const data = await r.json();
        const rt = data.routes[0];
        const mi = rt.distance / 1609.344;
        const min = rt.duration / 60;

        routeLine = L.geoJSON(rt.geometry, { style: { color: '#111827', weight: 4 } }).addTo(map);
        map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });

        out.innerHTML = `<b>Driving:</b> ${mi.toFixed(1)} miles · ${Math.round(min)} minutes<br><b>Straight-line:</b> ${straight.toFixed(1)} miles`;
    } catch (e) {
        routeLine = L.polyline([[start.lat, start.lng], [target.lat, target.lng]], {
            color: '#111827',
            dashArray: '6,6',
            weight: 3
        }).addTo(map);
        map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });
        out.innerHTML = `Routing service unavailable.<br><b>Straight-line distance:</b> ${straight.toFixed(1)} miles`;
    }
}

// Function to calculate driving route using OSRM
async function routeDrive() {
    clearRoute();
    const a = ALL[+document.getElementById('from').value];
    const b = ALL[+document.getElementById('to').value];
    const out = document.getElementById('routeResult');
    if (!a || !b) {
        out.textContent = 'Please select a start and end location.';
        return;
    }

    const straight = haversine(a, b);
    out.innerHTML = 'Calculating...';

    try {
        // Fetch route from OSRM API
        const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
        const r = await fetch(url);
        if (!r.ok) throw new Error('route failed');
        const data = await r.json();
        const rt = data.routes[0];
        const mi = rt.distance / 1609.344; // Convert meters to miles
        const min = rt.duration / 60; // Convert seconds to minutes

        // Add route line to map
        routeLine = L.geoJSON(rt.geometry, { style: { color: '#111827', weight: 4 } }).addTo(map);
        map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });

        // Display results
        out.innerHTML = `<b>Driving:</b> ${mi.toFixed(1)} miles · ${Math.round(min)} minutes<br><b>Straight-line:</b> ${straight.toFixed(1)} miles`;
    } catch (e) {
        // Fallback to straight line if routing fails
        routeLine = L.polyline([[a.lat, a.lng], [b.lat, b.lng]], {
            color: '#111827',
            dashArray: '6,6',
            weight: 3
        }).addTo(map);
        map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });
        out.innerHTML = `Routing service unavailable.<br><b>Straight-line distance:</b> ${straight.toFixed(1)} miles`;
    }
}

// Function to geocode a single address using Nominatim
async function geocodeOne(p) {
    const q = encodeURIComponent(p.address);
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${q}&countrycodes=US`;
    const r = await fetch(url, { headers: { 'Accept': 'application/json' } });
    const d = await r.json();
    if (d && d[0]) {
        p.lat = parseFloat(d[0].lat);
        p.lng = parseFloat(d[0].lon);
        return true;
    }
    return false;
}

// Function to geocode all BWW locations and update markers
async function geocodeBWW() {
    const status = document.getElementById('geoStatus');
    let ok = 0;
    const total = BWW_PA.length + BWW_NJ.length;
    for (const p of [...BWW_PA, ...BWW_NJ]) {
        status.textContent = `Geocoding ${ok + 1} of ${total}...`;
        try {
            if (await geocodeOne(p)) ok++;
        } catch (e) {}
        // Rate limit to avoid hitting API limits
        await new Promise(res => setTimeout(res, 1100));
    }
    status.textContent = `Updated ${ok} of ${total} BWW coordinates.`;
    // Refresh markers and selects with new coordinates
    addMarkers();
    fillSelects();
}

function setMapLoading(isLoading) {
    const overlay = document.getElementById('mapLoading');
    if (overlay) overlay.hidden = !isLoading;
}

async function initializeApp() {
    setDarkMode(localStorage.getItem(THEME_KEY) !== 'light', false);
    setMapLoading(true);

    try {
        const loaded = await loadLocationData();
        if (!loaded) return;
    } catch (e) {
        console.error('Failed to load location data:', e);
        lockApp('Your session expired. Please log in again.');
        return;
    } finally {
        setMapLoading(false);
    }

    addMarkers();
    fillSelects();
    await loadCountyHighlights();
    drawAllMPRadii();
    drawAllBWWRadii();
    loadPinnedAddresses();
    loadOpportunityLayer();
    applySharedViewFromUrl();
}

async function refreshMapData() {
    try {
        await loadLocationData();
        addMarkers();
        fillSelects();
        drawAllMPRadii();
        drawAllBWWRadii();
        loadOpportunityLayer();
    } catch {
        // Session likely expired; the next authenticated action will re-lock the app.
    }
}

setupAccessPrompt();
setupPasswordChangeForm();
setupAdminPanel();

document.getElementById('radiusCenter').addEventListener('change', updateRadiusMilesInput);
document.getElementById('radiusCenter').addEventListener('change', updateMPSummary);
document.getElementById('radiusCenter').addEventListener('change', () => {
    const selectedIndex = +document.getElementById('radiusCenter').value;
    const p = ALL[selectedIndex];
    if (!p) return;

    centerLocation(selectedIndex, true);
});

// Autocomplete for address inputs, biased toward PA/NJ while staying inside the US.
const addressSearchParams = new URLSearchParams({
    format: 'json',
    addressdetails: '1',
    limit: '6',
    countrycodes: 'US',
    viewbox: '-80.8,42.7,-73.6,38.5'
});

function setupAddressAutocomplete(inputId, suggestionsId) {
    const input = document.getElementById(inputId);
    const suggestions = document.getElementById(suggestionsId);
    let debounceTimer;

    if (!input || !suggestions) return;

    input.addEventListener('input', function() {
        clearTimeout(debounceTimer);
        const query = this.value.trim();
        if (query.length < 3) {
            suggestions.style.display = 'none';
            return;
        }
        debounceTimer = setTimeout(async () => {
            try {
                const params = new URLSearchParams(addressSearchParams);
                params.set('q', query);
                const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
                if (!response.ok) throw new Error('address search failed');
                const results = await response.json();

                suggestions.innerHTML = '';
                if (results && results.length > 0) {
                    results.slice(0, 6).forEach((result) => {
                        const div = document.createElement('div');
                        div.textContent = result.display_name;
                        div.addEventListener('click', () => {
                            input.value = result.display_name;
                            suggestions.style.display = 'none';
                        });
                        suggestions.appendChild(div);
                    });
                    suggestions.style.display = 'block';
                } else {
                    suggestions.style.display = 'none';
                }
            } catch (e) {
                suggestions.style.display = 'none';
            }
        }, 250);
    });

    input.addEventListener('blur', () => {
        setTimeout(() => {
            suggestions.style.display = 'none';
        }, 150);
    });

    input.addEventListener('focus', function() {
        if (this.value.trim().length >= 3 && suggestions.children.length > 0) {
            suggestions.style.display = 'block';
        }
    });
}

setupAddressAutocomplete('startAddress', 'addressSuggestions');
setupAddressAutocomplete('closestAddress', 'closestAddressSuggestions');
setupAddressAutocomplete('pinnedAddress', 'pinnedAddressSuggestions');

// ---------- Map Sketch: free-form measuring and temporary labeled pins (not saved) ----------
let measureMode = false;
let sketchPinMode = false;
let measurePoints = [];
let measureLine = null;
const measureMarkers = [];
const sketchPins = [];

function updateSketchButtonStates() {
    document.getElementById('measureBtn')?.classList.toggle('active', measureMode);
    document.getElementById('sketchPinBtn')?.classList.toggle('active', sketchPinMode);
    const container = map.getContainer();
    if (container) container.style.cursor = (measureMode || sketchPinMode) ? 'crosshair' : '';
}

function toggleMeasureMode() {
    measureMode = !measureMode;
    sketchPinMode = false;
    if (measureMode) {
        measurePoints = [];
        const result = document.getElementById('measureResult');
        if (result) result.textContent = 'Click a starting point on the map.';
    }
    updateSketchButtonStates();
}

function toggleSketchPinMode() {
    sketchPinMode = !sketchPinMode;
    measureMode = false;
    if (sketchPinMode) {
        const result = document.getElementById('measureResult');
        if (result) result.textContent = 'Click the map to drop a labeled pin.';
    }
    updateSketchButtonStates();
}

function sketchPinIcon() {
    return L.divIcon({
        className: '',
        html: '<span class="map-sketch-pin" aria-hidden="true"><i class="fas fa-thumbtack"></i></span>',
        iconSize: [26, 26],
        iconAnchor: [13, 26],
        popupAnchor: [0, -24]
    });
}

function clearSketches() {
    measurePoints = [];
    if (measureLine) { map.removeLayer(measureLine); measureLine = null; }
    measureMarkers.forEach((m) => map.removeLayer(m));
    measureMarkers.length = 0;
    sketchPins.forEach((m) => map.removeLayer(m));
    sketchPins.length = 0;
    const result = document.getElementById('measureResult');
    if (result) result.textContent = 'Pick a tool above, then click the map.';
}

function handleMapSketchClick(e) {
    if (measureMode) {
        measurePoints.push(e.latlng);
        const dot = L.circleMarker(e.latlng, { radius: 5, color: '#7c3aed', fillColor: '#a78bfa', fillOpacity: 0.9, weight: 2 }).addTo(map);
        measureMarkers.push(dot);
        const result = document.getElementById('measureResult');
        if (measurePoints.length === 2) {
            if (measureLine) map.removeLayer(measureLine);
            measureLine = L.polyline(measurePoints, { color: '#7c3aed', weight: 2, dashArray: '6 6' }).addTo(map);
            const miles = haversine(
                { lat: measurePoints[0].lat, lng: measurePoints[0].lng },
                { lat: measurePoints[1].lat, lng: measurePoints[1].lng }
            );
            if (result) result.textContent = `Distance: ${miles.toFixed(2)} miles (${Math.round(miles * 5280)} ft).`;
            measurePoints = [];
        } else if (result) {
            result.textContent = 'Click a second point to measure.';
        }
        return;
    }
    if (sketchPinMode) {
        const label = window.prompt('Label for this sketch pin (optional):', '');
        if (label === null) return; // cancelled
        const pin = L.marker(e.latlng, { icon: sketchPinIcon() }).addTo(map);
        if (label) pin.bindPopup(`<b>${escapeHtml(label)}</b>`).openPopup();
        sketchPins.push(pin);
    }
}

map.on('click', handleMapSketchClick);
