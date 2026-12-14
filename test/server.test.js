import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpServer } from '../src/server.js';
import { clearCache } from '../src/data.js';

// Stub Zillow: every CSV request returns the same tiny dataset.
// 13 monthly columns so a 12-month change exists; value goes linearly from first to last.
const months = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2024, i + 1, 0)).toISOString().slice(0, 10));
const row = (meta, a, b) => [...meta, ...months.map((_, i) => a + ((b - a) * i) / 12)].join(',');
const CSV = [
  ['RegionID,SizeRank,RegionName,RegionType,StateName', ...months].join(','),
  row(['102001', '0', 'United States', 'country', ''], 100, 110),
  row(['394530', '20', '"Denver, CO"', 'msa', 'CO'], 300, 330),
  row(['394000', '30', '"Austin, TX"', 'msa', 'TX'], 400, 360),
].join('\n');

const realFetch = globalThis.fetch;
let srv, base;

before(async () => {
  globalThis.fetch = async (url, opts) =>
    String(url).includes('zillowstatic') ? new Response(CSV) : realFetch(url, opts);
  clearCache();
  srv = createHttpServer().listen(0);
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { globalThis.fetch = realFetch; srv.close(); });

async function rpc(method, params) {
  const res = await realFetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  assert.equal(res.status, 200);
  return (await res.json()).result;
}

test('healthz', async () => {
  const res = await realFetch(`${base}/healthz`);
  assert.equal(res.status, 200);
});

test('tools/list exposes the five tools', async () => {
  const { tools } = await rpc('tools/list', {});
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'zillow_home_values', 'zillow_market_snapshot', 'zillow_rent_prices', 'zillow_search_regions', 'zillow_top_markets',
  ]);
});

test('zillow_home_values returns series and yoy change', async () => {
  const r = await rpc('tools/call', { name: 'zillow_home_values', arguments: { region: 'denver' } });
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.region, 'Denver, CO');
  assert.equal(body.change_pct['1y'], 10);
  assert.equal(body.observations.length, 13);
});

test('zillow_top_markets growth bottom finds the decliner, skips the nation', async () => {
  const r = await rpc('tools/call', { name: 'zillow_top_markets', arguments: { sort_by: 'growth', direction: 'bottom', limit: 5 } });
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.results[0].region, 'Austin, TX');
  assert.ok(body.results.every((x) => x.region !== 'United States'));
});

test('unknown region is a tool error, not a crash', async () => {
  const r = await rpc('tools/call', { name: 'zillow_home_values', arguments: { region: 'Atlantis' } });
  assert.equal(r.isError, true);
});
