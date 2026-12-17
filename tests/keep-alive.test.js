const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setEnv, mockFetch, router } = require('./helpers');
const { handler } = require('../netlify/functions/keep-alive');

test.beforeEach(setEnv);

test('keep-alive runs a tiny database query and reports success', async () => {
    const calls = mockFetch(router([['GET', '/rest/v1/locations', { status: 200, body: [{ id: 1 }] }]]));
    const res = await handler();
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/rest\/v1\/locations\?select=id&limit=1$/);
});

test('keep-alive returns 500 (and does not throw) when Supabase is unreachable', async () => {
    globalThis.fetch = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
    const res = await handler();
    assert.equal(res.statusCode, 500);
});

test('keep-alive returns 500 when Supabase answers with an error', async () => {
    mockFetch(router([['GET', '/rest/v1/locations', { status: 503, body: 'paused' }]]));
    const res = await handler();
    assert.equal(res.statusCode, 500);
});

test('netlify.toml schedules keep-alive daily', () => {
    const toml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');
    assert.match(toml, /\[functions\."keep-alive"\]\s*[\r\n]+\s*schedule\s*=\s*"@daily"/);
});
