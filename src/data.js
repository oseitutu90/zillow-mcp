// Loads and caches Zillow Research public CSVs (https://www.zillow.com/research/data/).
// Each CSV is wide: RegionID,SizeRank,RegionName,RegionType,StateName,<YYYY-MM-DD>...
// Zillow publishes monthly, so a 12h in-memory cache is plenty.

const BASE = process.env.ZILLOW_CSV_BASE || 'https://files.zillowstatic.com/research/public_csvs';
const TTL_MS = Number(process.env.ZILLOW_CACHE_TTL_MS || 12 * 60 * 60 * 1000);

export const METRICS = {
  zhvi: {
    label: 'Zillow Home Value Index (typical home value, smoothed, seasonally adjusted, USD)',
    files: {
      metro: 'zhvi/Metro_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv',
      state: 'zhvi/State_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv',
    },
  },
  zori: {
    label: 'Zillow Observed Rent Index (typical market rent, smoothed, USD/month)',
    files: { metro: 'zori/Metro_zori_uc_sfrcondomfr_sm_month.csv' },
  },
  inventory: {
    label: 'For-sale inventory (count of active listings, smoothed)',
    files: {
      metro: 'invt_fs/Metro_invt_fs_uc_sfrcondo_sm_month.csv',
      state: 'invt_fs/State_invt_fs_uc_sfrcondo_sm_month.csv',
    },
  },
  new_listings: {
    label: 'New listings per month (smoothed)',
    files: {
      metro: 'new_listings/Metro_new_listings_uc_sfrcondo_sm_month.csv',
      state: 'new_listings/State_new_listings_uc_sfrcondo_sm_month.csv',
    },
  },
  sales_count: {
    label: 'Sales count (nowcast)',
    files: { metro: 'sales_count_now/Metro_sales_count_now_uc_sfrcondo_month.csv' },
  },
  median_sale_price: {
    label: 'Median sale price (USD)',
    files: {
      metro: 'median_sale_price/Metro_median_sale_price_uc_sfrcondo_month.csv',
      state: 'median_sale_price/State_median_sale_price_uc_sfrcondo_month.csv',
    },
  },
};

/** RFC4180-ish line splitter: handles quoted fields with commas and "" escapes. */
export function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/** Parse a Zillow wide CSV into { dates: string[], rows: Region[] }. */
export function parseZillowCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const header = splitCsvLine(lines[0]);
  const firstDate = header.findIndex((h) => /^\d{4}-\d{2}-\d{2}$/.test(h));
  if (firstDate < 0) throw new Error('CSV has no date columns');
  const idx = (name) => header.indexOf(name);
  const iId = idx('RegionID'), iRank = idx('SizeRank'), iName = idx('RegionName'),
    iType = idx('RegionType'), iState = idx('StateName');
  const dates = header.slice(firstDate);
  const rows = lines.slice(1).map((line) => {
    const f = splitCsvLine(line);
    return {
      id: f[iId],
      sizeRank: Number(f[iRank]),
      name: f[iName],
      type: f[iType],
      state: iState >= 0 ? f[iState] || null : null,
      values: f.slice(firstDate).map((v) => (v === '' ? null : Number(v))),
    };
  });
  return { dates, rows };
}

const cache = new Map(); // key -> { at, promise }

export async function loadDataset(metric, geography = 'metro', fetchImpl = fetch) {
  const m = METRICS[metric];
  if (!m) throw new Error(`Unknown metric "${metric}". Valid: ${Object.keys(METRICS).join(', ')}`);
  const file = m.files[geography];
  if (!file) {
    throw new Error(`Metric "${metric}" is not published at ${geography} level. Available: ${Object.keys(m.files).join(', ')}`);
  }
  const key = `${metric}:${geography}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = (async () => {
    const res = await fetchImpl(`${BASE}/${file}`);
    if (!res.ok) throw new Error(`Zillow CSV fetch failed (${res.status}) for ${file}`);
    return parseZillowCsv(await res.text());
  })();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key)); // don't cache failures
  return promise;
}

export function clearCache() { cache.clear(); }

/** Find regions whose name contains query (case-insensitive). Best match first. */
export function matchRegions(rows, query) {
  const q = query.trim().toLowerCase();
  const score = (r) => {
    const n = r.name.toLowerCase();
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.split(/[,\s-]+/).includes(q)) return 2;
    return 3;
  };
  return rows
    .filter((r) => r.name.toLowerCase().includes(q))
    .sort((a, b) => score(a) - score(b) || a.sizeRank - b.sizeRank);
}

/** Index of the last non-null value at or before `upto`. */
export function lastIndex(values, upto = values.length - 1) {
  for (let i = upto; i >= 0; i--) if (values[i] != null) return i;
  return -1;
}

export function pctChange(values, months) {
  const end = lastIndex(values);
  if (end < 0 || end - months < 0) return null;
  const a = values[end - months], b = values[end];
  if (a == null || b == null || a === 0) return null;
  return round(((b - a) / a) * 100, 2);
}

export function round(n, d = 0) {
  if (n == null || Number.isNaN(n)) return null;
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

export function regionInfo(r) {
  return { region: r.name, region_type: r.type, state: r.state, size_rank: r.sizeRank, region_id: r.id };
}
