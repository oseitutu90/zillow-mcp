# zillow-mcp

Self-hosted MCP server for [Zillow Research public data](https://www.zillow.com/research/data/):
home values (ZHVI), rents (ZORI), inventory, new listings, sales count and median sale price
for US metros, states and the nation. Reads Zillow's public CSVs directly (cached 12h in memory);
no API key, no third-party gateway, no rate cap.

It does **not** serve individual for-sale listings: Zillow has no public listings API and its terms forbid scraping.

## Tools

| Tool | What it does |
|------|--------------|
| `zillow_home_values` | ZHVI monthly series for a metro/state/US, with 1y/3y/5y % change |
| `zillow_rent_prices` | ZORI monthly rent series for a metro/US |
| `zillow_market_snapshot` | Latest value + YoY for every metric in one region |
| `zillow_top_markets` | Rank regions by level or growth (`largest_n` filters out tiny metros) |
| `zillow_search_regions` | Find the exact region names Zillow uses |

Regions are case-insensitive substrings: `"denver"`, `"Austin, TX"`, `"United States"`, `"Texas"` (with `geography: "state"`).
ZIP codes, counties and cities are not covered: use the containing metro.

## Use it

On the tailnet (deployed on the oseitutu cluster):

```bash
claude mcp add --transport http --scope user zillow http://zillow-mcp/mcp
```

Locally over stdio, no cluster:

```bash
npm ci
claude mcp add --scope user zillow-local -- node "$PWD/src/server.js" --stdio
```

## Develop

```bash
npm test          # offline tests (Zillow is stubbed)
npm start         # HTTP on :8080, POST /mcp, GET /healthz
```

## Deploy

Same flow as `dame`: push to `main` → GitHub Actions tests, builds `ghcr.io/oseitutu90/zillow-mcp:<sha>`,
writes the tag into `k8s/base/deployment.yaml` → ArgoCD app `zillow-mcp` syncs `k8s/overlays/dev`.
The Service is exposed on the tailnet as `zillow-mcp` by the Tailscale operator.
Never add an `images:` block to the overlay.
