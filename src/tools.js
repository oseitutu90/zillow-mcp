import { z } from 'zod';
import { METRICS, loadDataset, matchRegions, lastIndex, pctChange, round, regionInfo } from './data.js';

const SOURCE = 'Zillow Research public data (https://www.zillow.com/research/data/)';

const json = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

const geographyArg = z.enum(['metro', 'state']).default('metro')
  .describe('metro = US metro areas (MSAs) plus the "United States" national row; state = US states');

async function pickRegion(metric, geography, query) {
  const ds = await loadDataset(metric, geography);
  const matches = matchRegions(ds.rows, query);
  if (!matches.length) {
    return { error: `No ${geography} region matching "${query}" in ${metric}. Try zillow_search_regions. ZIP codes, counties and cities are not covered; use the containing metro (e.g. "Miami" for Coral Gables).` };
  }
  return { ds, row: matches[0], alternatives: matches.slice(1, 6).map((r) => r.name) };
}

function series(ds, row, start, end, maxPoints) {
  let pts = ds.dates.map((d, i) => ({ date: d, value: round(row.values[i], 2) }))
    .filter((p) => p.value != null)
    .filter((p) => (!start || p.date.slice(0, 7) >= start) && (!end || p.date.slice(0, 7) <= end));
  const truncated = !start && pts.length > maxPoints;
  if (truncated) pts = pts.slice(-maxPoints);
  return { pts, truncated };
}

async function timeSeriesTool(metric, { region, geography = 'metro', start, end, max_points = 60 }) {
  const picked = await pickRegion(metric, geography, region);
  if (picked.error) return fail(picked.error);
  const { ds, row, alternatives } = picked;
  const { pts, truncated } = series(ds, row, start, end, max_points);
  const li = lastIndex(row.values);
  return json({
    ...regionInfo(row),
    metric: METRICS[metric].label,
    latest: li >= 0 ? { date: ds.dates[li], value: round(row.values[li], 2) } : null,
    change_pct: { '1y': pctChange(row.values, 12), '3y': pctChange(row.values, 36), '5y': pctChange(row.values, 60) },
    observations: pts,
    note: truncated ? `Showing the latest ${max_points} months; pass start (YYYY-MM) for older data.` : undefined,
    other_matches: alternatives.length ? alternatives : undefined,
    source: SOURCE,
  });
}

const monthArg = z.string().regex(/^\d{4}-\d{2}$/, 'YYYY-MM').optional();

export function registerTools(server) {
  server.registerTool('zillow_home_values', {
    title: 'Home value trend (ZHVI)',
    description: 'Zillow Home Value Index monthly time series for a US metro, state, or the nation ("United States"). Use for "how have home prices trended in X". Region is a case-insensitive substring of the region name ("Denver", "Austin, TX", "Texas" with geography=state). Returns latest value, 1y/3y/5y % change, and monthly observations.',
    inputSchema: {
      region: z.string().min(2).describe('Region name or part of it, e.g. "Denver" or "United States"'),
      geography: geographyArg,
      start: monthArg.describe('First month to include, YYYY-MM'),
      end: monthArg.describe('Last month to include, YYYY-MM'),
      max_points: z.number().int().min(1).max(400).default(60).describe('When start is omitted, return only this many latest months'),
    },
  }, (args) => timeSeriesTool('zhvi', args));

  server.registerTool('zillow_rent_prices', {
    title: 'Rent trend (ZORI)',
    description: 'Zillow Observed Rent Index monthly time series (typical market asking rent) for a US metro or the nation. Metro-level only. Returns latest value, 1y/3y/5y % change and monthly observations.',
    inputSchema: {
      region: z.string().min(2).describe('Metro name or part of it, e.g. "Seattle"'),
      start: monthArg.describe('First month to include, YYYY-MM'),
      end: monthArg.describe('Last month to include, YYYY-MM'),
      max_points: z.number().int().min(1).max(400).default(60),
    },
  }, (args) => timeSeriesTool('zori', { ...args, geography: 'metro' }));

  server.registerTool('zillow_market_snapshot', {
    title: 'Market snapshot',
    description: 'Latest value of every Zillow metric (home value, rent, inventory, new listings, sales count, median sale price) for one metro or state, with year-over-year change. One call for "tell me about the X housing market".',
    inputSchema: {
      region: z.string().min(2).describe('Metro or state name, e.g. "Phoenix"'),
      geography: geographyArg,
    },
  }, async ({ region, geography = 'metro' }) => {
    const metrics = {};
    let info = null;
    await Promise.all(Object.keys(METRICS).map(async (metric) => {
      if (!METRICS[metric].files[geography]) return;
      try {
        const picked = await pickRegion(metric, geography, region);
        if (picked.error) return;
        info ??= regionInfo(picked.row);
        const li = lastIndex(picked.row.values);
        metrics[metric] = {
          label: METRICS[metric].label,
          date: li >= 0 ? picked.ds.dates[li] : null,
          value: li >= 0 ? round(picked.row.values[li], 2) : null,
          yoy_change_pct: pctChange(picked.row.values, 12),
        };
      } catch (e) {
        metrics[metric] = { error: String(e.message || e) };
      }
    }));
    if (!info) return fail(`No ${geography} region matching "${region}". Try zillow_search_regions.`);
    return json({ ...info, metrics, source: SOURCE });
  });

  server.registerTool('zillow_top_markets', {
    title: 'Rank markets',
    description: 'Rank US metros (or states) by a Zillow metric. sort_by=value ranks by latest level (zhvi top = most expensive, bottom = cheapest). sort_by=growth ranks by % change over growth_window_months (top = fastest growing, bottom = biggest decliners). Use largest_n to restrict to the N biggest metros and avoid tiny-market noise.',
    inputSchema: {
      metric: z.enum(Object.keys(METRICS)).default('zhvi'),
      geography: geographyArg,
      sort_by: z.enum(['value', 'growth']).default('value'),
      direction: z.enum(['top', 'bottom']).default('top'),
      growth_window_months: z.number().int().min(1).max(240).default(12),
      largest_n: z.number().int().min(1).max(1000).optional().describe('Only consider the N largest regions by Zillow SizeRank (e.g. 50 for major metros)'),
      limit: z.number().int().min(1).max(100).default(20),
    },
  }, async ({ metric = 'zhvi', geography = 'metro', sort_by = 'value', direction = 'top', growth_window_months = 12, largest_n, limit = 20 }) => {
    let ds;
    try { ds = await loadDataset(metric, geography); } catch (e) { return fail(String(e.message || e)); }
    const ranked = ds.rows
      .filter((r) => r.type !== 'country')
      .filter((r) => largest_n == null || r.sizeRank <= largest_n)
      .map((r) => {
        const li = lastIndex(r.values);
        return {
          ...regionInfo(r),
          date: li >= 0 ? ds.dates[li] : null,
          value: li >= 0 ? round(r.values[li], 2) : null,
          growth_pct: pctChange(r.values, growth_window_months),
        };
      })
      .filter((r) => (sort_by === 'value' ? r.value : r.growth_pct) != null);
    const key = sort_by === 'value' ? 'value' : 'growth_pct';
    ranked.sort((a, b) => (direction === 'top' ? b[key] - a[key] : a[key] - b[key]));
    return json({
      metric: METRICS[metric].label,
      sort_by, direction, growth_window_months, largest_n: largest_n ?? null,
      results: ranked.slice(0, limit).map((r, i) => ({ rank: i + 1, ...r })),
      source: SOURCE,
    });
  });

  server.registerTool('zillow_search_regions', {
    title: 'Find region names',
    description: 'Find the exact region names Zillow uses (metros or states) matching a query. Use when a region lookup failed or was ambiguous.',
    inputSchema: {
      query: z.string().min(1),
      geography: geographyArg,
      limit: z.number().int().min(1).max(50).default(15),
    },
  }, async ({ query, geography = 'metro', limit = 15 }) => {
    const ds = await loadDataset('zhvi', geography);
    return json({ matches: matchRegions(ds.rows, query).slice(0, limit).map(regionInfo) });
  });
}
