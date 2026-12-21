# Saved-filter catalog pilot

Run `node examples/blueprint-pilot/server.mjs` and open `http://127.0.0.1:4173`. `PORT` changes the port; `PILOT_FAIL=1` simulates an unavailable product API. There are no external services or dependencies. `/produtos` exposes only public products; `/saude` remains available. The default browser storage key is `playmaker-pilot-presets-v1`.

`npm run test:pilot` checks the HTTP routes and actual client script in a DOM harness: filter AND semantics, case folding without accent removal, prices, ordering, three-preset limit, Unicode name lengths, duplicate refusal, reload persistence, deletion, unavailable categories, corrupt/denied/quota storage and API retry. It does not exercise rendering, native focus behavior or browser storage implementations.

Browser review checklist (record viewport, steps, actual/expected, screenshot identities and unknowns):

1. At 390px and desktop widths, check overflow, labels, visible keyboard focus and live result/error announcements.
2. Search ` CADERNO ` in category `Papelaria`: two products, original order, R$25.90/R$19.90 formatted as Brazilian reais. Switch category to `Casa`: zero matches. Clear search: one caneca.
3. Save a trimmed name; reject a case-insensitive duplicate, empty name and 31 Unicode codepoints. Accept 30 codepoints. Save three entries and reject a fourth without overwriting anything.
4. Reload: presets survive, active filters reset. Apply and delete by keyboard. Presets contain query/category only, never product data.
5. Keep a preset for a category removed from `products.json`, restart the server and reload. Applying it keeps the unavailable category visible with zero matches; selecting `Todas` recovers.
6. Use an isolated browser profile to test corrupt storage and denied/quota writes. The warning must explain memory-only behavior and never promise reload persistence.
7. Start with `PILOT_FAIL=1`: save disabled, error and retry distinct from empty/no-match states. Restore API availability, retry and verify recovery. Loading also disables save. Use an empty product fixture to test catalog-empty separately.

For a specialist runtime packet include these three files with artifact IDs `app`, `catalog`, `products`. The snapshot uses `inputs/app.mjs`, `inputs/catalog.html`, `inputs/products.json`; launch `node inputs/app.mjs` with the local runtime URL on port 4173. Add a pinned task spec with stable acceptance IDs via `board contract`; see [handoff instructions](../../docs/blueprint-handoff.md). Use a distinct port per concurrent runtime and adjust the fixture/runtime configuration together.

Current evidence: HTTP and DOM-harness tests pass. Visual browser QA is pending: the browser access host was unavailable and a native-window attempt stopped on detected user interaction. No independent specialist trial or quality win is claimed.
