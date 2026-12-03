# Legacy UI (old browsers / iPad Air 1)

Beszel's main dashboard is a React 19 app that needs ES modules, `fetch`, and
CSS custom properties. Safari on iOS 12.5.8 — the last iOS for the original
iPad Air — has none of those, so the modern app renders a blank page there.

The hub therefore also serves a second, reduced dashboard at:

```
http://<hub-host>:8090/legacy
```

It only covers the metrics dashboard (system list, per-system charts, container
stats). Sign-in is email + password only. Everything else — adding systems,
alerts, settings, OAuth, one-time passwords — stays in the modern UI.

## What it uses

No third-party libraries at all, so there is nothing to polyfill:

| Modern app | Legacy UI |
| --- | --- |
| React + TypeScript | plain ES5 JavaScript |
| Tailwind 4 (CSS custom properties) | hand-written CSS, no variables / grid / `gap` |
| Recharts (canvas/SVG) | hand-rolled inline SVG |
| `pocketbase` JS SDK | `XMLHttpRequest` against the same REST endpoints |
| Realtime API (SSE) | `EventSource` for the 1 m view, polling for the rest |

Everything except the 1 m view polls, because polling is simpler and the rollup
periods change slowly. The intervals come from `pollMs` on each entry of
`BZ.chartTimeData` in `internal/site/legacy/legacy-utils.js`, and the system
list polls at `LIST_POLL_MS`.

## The 1 minute view

The hub has no per-second rollups, so the modern UI builds its 1 m chart from
the `rt_metrics` realtime topic rather than from `system_stats`. The legacy UI
does the same thing over `EventSource`, which Safari has supported since Safari
6 — iOS 12 is fine, it is ES *modules*, `fetch` and CSS custom properties that
are missing.

`api.realtime()` in `legacy-api.js` speaks PocketBase's realtime protocol
directly:

1. open `GET /api/realtime` (the SSE stream)
2. wait for the `PB_CONNECT` event, which carries a `clientId`
3. `POST /api/realtime` with that `clientId`, the subscription topic, and the
   bearer token — the token is what lets the hub authorise the subscription,
   since `EventSource` cannot send headers itself
4. messages arrive as events named after the full subscription string

`EventSource` reconnects on its own and re-announces `PB_CONNECT`, so
re-subscribing on every `PB_CONNECT` is what survives a dropped connection.

The button is hidden when the system is down or its agent is older than 0.13,
matching the modern UI's `minVersion` gate.

## Automatic redirect

`internal/site/index.html` contains a small inline script that sends any browser
whose user agent reports iOS 12 or older straight to `/legacy`. If that ever
misfires, the login page also has a plain **Legacy UI** link, and the legacy
pages have a **Modern UI** link back.

## Keeping it ES5

`supplemental/scripts/check_legacy_js.py` parses every file in
`internal/site/legacy/` and fails if anything newer than ES5 appears:

```sh
make test-legacy-js
# or directly
python supplemental/scripts/check_legacy_js.py
```

The HTTP side is covered by `TestLegacyRoutes` in `internal/hub/`
(`make test`), which serves the embedded files through the real router and
asserts the content types and the 404s.

Rules of thumb when editing the legacy UI:

- `var`, never `let` / `const`; no arrow functions or template literals.
- No `Promise`, `async`/`await`, `Object.assign`, `Array.from`, `for..of`.
- No `fetch` — use `BZ.request` / `BZ.records` from `legacy-api.js`.
- No CSS custom properties, `gap`, `grid`, `svh`/`dvh`, or `position: sticky`.
- PocketBase date strings must be parsed with `BZ.parsePbDate`; iOS 12's `Date`
  constructor rejects the `2006-01-02 15:04:05.000Z` shape.
- Inline SVG needs explicit `width` / `height` attributes as well as a
  `viewBox`. Older Safari sizes a viewBox-only SVG from the replaced-element
  default rather than its aspect ratio, which squashes the chart.
- `BZ.parseSemVer` returns an array (`[major, minor, patch]`), not an object.

## Running it in development

`make dev-hub` serves `/legacy` from the embedded files, so changes to the
legacy UI need a rebuild. To iterate without rebuilding, edit the files and
restart the dev hub.
