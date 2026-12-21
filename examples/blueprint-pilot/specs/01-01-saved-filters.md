# Browser-local saved catalog filters

**Phase:** 1 · Catalog · **Situation:** not started · **Needs:** Nothing

## Done when

- [ ] **AC-01:** GET / renders a browser catalog; GET /produtos returns only products whose aVenda is exactly true, in source order; GET /saude returns an OK response. Prices format precoCentavos as BRL, with two decimals.
- [ ] **AC-02:** A trimmed, case-insensitive product-name substring and exact category combine with AND. Preserve accents; an empty category means All. Filtering and applying presets use loaded data without new product requests.
- [ ] **AC-03:** Save up to three named presets in browser-local storage. Trim names; require 1–30 Unicode codepoints and case-insensitive uniqueness. Never overwrite an existing preset on duplicate or limit failure. Store only name, query and category.
- [ ] **AC-04:** Reload preserves presets but resets active filters. Applying restores both fields. Deleting removes the selected preset and persists the change.
- [ ] **AC-05:** A saved category absent from current data remains visible as unavailable when applied, produces zero matches, and can be cleared by selecting All. Query remains active until changed.
- [ ] **AC-06:** Distinguish loading, failed fetch with retry, catalog empty and filter no-matches. Disable save while loading or fetch failure. Retry can recover after the API becomes available.
- [ ] **AC-07:** Invalid/corrupt storage and denied or quota-failed reads/writes show a warning and preserve usable memory-only presets for the current page. Never claim reload persistence after storage failure.
- [ ] **AC-08:** All inputs have labels, controls work by keyboard, focus is visible and feedback/result/error changes are announced. At a 390px viewport and desktop width there is no horizontal overflow.

## Tests

- HTTP evidence: routes, public-only data and source ordering.
- Functional evidence: combine filters; save/apply/delete; reject duplicate, empty, long and fourth presets; reload and compare active versus stored state; remove a category and recover; corrupt/deny storage; fail/recover API.
- Browser evidence: actual navigation, keyboard/focus, live announcements, 390px/desktop screenshots and document overflow observation. A DOM harness or source regex cannot establish these outcomes.
- Evidence prerequisites: run the supplied local fixture, use an isolated disposable browser profile and control fixture data/API failure between journeys. Record inaccessible tools/states as unknown rather than pass.
- False success to reject: counting presets without checking stored contents/reload, accepting public/private mixed data, treating zero matches as fetch failure, or claiming persistent storage after quota failure.

## Context for implementation

Only native Node and browser APIs; no external services or extra production dependencies. Preserve public API routes. Category interface: empty string means All, otherwise exact stored category text. Query interface: raw string stored; trim and lowercase only for matching. Public product interface: id, nome, categoria, precoCentavos integer, aVenda boolean. Browser storage key: playmaker-pilot-presets-v1. Preserve source order and never persist product data.

**Design readiness:** unreviewed

## How it is built

The Node fixture serves catalog.html and public products.json data. The page owns active filter state and up to three local presets. A storage failure falls back to page memory with an explicit warning. Task scope includes both API and consumer; there are no inter-task dependencies in this one-task fixture.

## Where in the code

- examples/blueprint-pilot/server.mjs
- examples/blueprint-pilot/catalog.html
- examples/blueprint-pilot/products.json

## Result of the delivery

Reference implementation provided; independent delivery review pending.

## How to test

Run npm run test:pilot for HTTP/client logic. Follow the browser journeys in examples/blueprint-pilot/README.md for actual runtime QA.

## Review

No independent review receipt supplied. Import must remain blocked until reviewed.
