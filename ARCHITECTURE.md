# Architecture — Tesla In-Stock Finder

This document explains how **Tesla In-Stock Finder** works under the hood: its Manifest V3 execution model, cross-world data capture, polling and anti-bot recovery mechanisms, matching/alert pipeline, and storage schema.

---

## 1. Why a Chrome Extension?

`tesla.com/inventory/*` sits behind Akamai bot protection that returns **403 Forbidden** to standalone HTTP clients. Running inside a real browser tab solves this cleanly:

1. The user's browser loads `tesla.com/inventory/*` with genuine browser fingerprints and Akamai `_abck` session cookies.
2. The extension intercepts the inventory JSON the page already receives and replays lightweight in-tab API polls using that live browser session.
3. No backend server is required—all parsing, filtering, state persistence, and notification dispatch happen locally in Chrome.

---

## 2. High-Level Architecture

The extension operates across **four isolated execution contexts** coordinated through DOM events, `chrome.runtime` messaging, and `chrome.storage.local`:

```mermaid
flowchart LR
    subgraph Tab["Browser Tab (tesla.com/inventory/*)"]
        MAIN["MAIN World\ninterceptor.js + inventory-parser.js\n(document_start)"]
        ISO["ISOLATED World\ncontent.js + inventory-parser.js + panel.css\n(document_idle)"]
        MAIN -- "data-tsf-inv / data-tsf-poll-status\nCustomEvents" --> ISO
        ISO -- "tsf-api-poll / tsf-request-scan\ntsf-clear-page-storage" --> MAIN
    end

    subgraph Ext["Extension Context"]
        SW["MV3 Service Worker\nbackground.js"]
        POP["Toolbar Popup\npopup.html + popup.js"]
        STORE[("chrome.storage.local")]
    end

    TESLA["tesla.com Inventory API"]
    NTFY["ntfy.sh (Push Relay)"]
    PHONE["iOS / Android ntfy App"]

    MAIN <-->|"Same-session XHR / fetch"| TESLA
    ISO <-->|"chrome.runtime messages"| SW
    POP <-->|"tsf_testPush / tsf_testRecovery"| SW
    ISO <--> STORE
    SW <--> STORE
    POP <--> STORE
    SW -->|"POST https://ntfy.sh/<topic>"| NTFY
    NTFY -->|"Priority: max push"| PHONE
```

---

## 3. Component Deep Dive

### 3.1 `manifest.json` (Manifest V3)

- **Permissions:**
  - `storage` — Persist settings, watchlist, cooldown timestamps, and block recovery state.
  - `notifications` — Native desktop notifications on Windows/macOS/Linux.
  - `tabs` — Query open `tesla.com/inventory/*` tabs for polling, reloading, and `Open inventory`.
  - `alarms` — Reliable background wakeups (`tsf-refresh`) when Chrome throttles in-page timers in backgrounded tabs.
  - `cookies` — Clear `*.tesla.com` cookies (including partitioned cookies) during automated bot-block recovery.
- **Host permissions:** `https://www.tesla.com/*` and `https://ntfy.sh/*`.
- **Dual-world content scripts** (scoped strictly to `https://www.tesla.com/inventory/*`):
  1. `world: "MAIN"` at `document_start`: `inventory-parser.js` + `interceptor.js` (installs network hooks before Tesla's page scripts run).
  2. `world: "ISOLATED"` at `document_idle`: `inventory-parser.js` + `content.js` + `panel.css` (has access to `chrome.*` APIs and renders the on-page drawer).

---

### 3.2 `inventory-parser.js` (Isomorphic Parser & Classifier)

Pure, dependency-free UMD module loaded both in Chrome (attached to `global.InventoryParser`) and in Node (`module.exports`) for unit testing.

#### Recursive Vehicle Array Discovery (`findVehicleArray` / `collectVehicleArrays`)
Tesla's inventory payloads nest large arrays of `{ code, group, name, price }` option objects inside each car (`OptionCodeData`, `OptionCodePricing`). Naive array-length heuristics mistakenly pick option lists over a 2-car inventory array.

- **Best-item scoring:** `scoreItem(item)` rates each object `0–10` (`10` = numeric price > $1,000 + VIN or model+title; `5` = price + model/VIN; `4` = title; `1` = partial). `scoreArray(arr)` scores `bestItem * 1000 + min(arr.length, 25)` and requires `>= 5000` (`MIN_VEHICLE_SCORE`).
- **No option recursion:** Once an array qualifies as a vehicle list, traversal stops at that node so nested option arrays are never scored.
- **Sibling merging:** Tesla often splits inventory into sibling arrays (`results.exact`, `results.approximate`, `results.approximateOutside`). All arrays tied at the highest score tier are merged and deduplicated by `VIN` or `stockNumber`.
- **Case-insensitive `pick()`:** Handles capitalized API keys (`Price`, `Model`, `VIN`, `PAINT`, `CABIN_CONFIG`) as well as camelCase/snake_case variants.

#### Stock Classification (`classifyStock`)
1. **Structured Tesla schema (primary):**
   - `TitleSubtype` containing `TO_BE_ORDERED` / `TBO` / `PREORDER` (without `new`) → `tier: 'tbo'`, `immediate: false`.
   - `TitleStatus` / `TitleSubtype` containing `NEW` / `BRANDNEW` → `tier: 'in_stock'`, `immediate: true` (including `InTransit: true`, because Tesla lists buy-now new vehicles in transit with purchasable VINs).
   - `USED` / `PREOWNED` / `CERTIFIED` / `DEMO`, `PreviouslyRegistered === true`, or `Odometer > 0` → `tier: 'used'`, `immediate: true`.
   - Otherwise if `InTransit` → `tier: 'in_transit'`, `immediate: false`.
2. **Textual heuristic fallback:** Matches delivery/status strings (`"ready for immediate"`, `"to be ordered"`, etc.) for non-standard data shapes.

#### Spec Normalization (`normalizeCar`)
- **Paint (`normalizeColor`):** Strips trailing `" Paint"` and title-cases unconditionally so `"WHITE"`, `"quicksilver"`, and `"QUICKSILVER PAINT"` normalize identically.
- **Trim (`normalizeTrim`):** Maps internal codes (`MY_PR_AWD`, `MY_PR_RWD`, `LRAWD`, `PAWD`, `MY_AWD`, `MY_RWD`) to human-readable names, preferring `OptionCodeData` entries with `group === 'TRIM'`.
- **Seats & Condition:** Extracts seat count from `CABIN_CONFIG` (`FIVE` → `'5'`, `SEVEN` → `'7'`) or `OptionCodeData` (`REAR_SEATS`), mileage from `Odometer`, and `type` (`'new' | 'demo' | 'used'`).
- **Direct Order URL:** Builds `https://www.tesla.com/<modelCode>/order/<VIN>?titleStatus=new&redirect=no#overview` (note: live Tesla VINs contain underscores like `7SAY238_5e4c...`, so validation allows `[A-Z0-9_]{8,}`).

---

### 3.3 `interceptor.js` (`MAIN` World, `document_start`)

1. **Fetch & XHR Interception:** Wraps `window.fetch` and `XMLHttpRequest.prototype.{open, setRequestHeader, send}` before page code runs. Any JSON response that parses as authoritative inventory (at least one vehicle with a VIN and known tier) is published to `document.documentElement[data-tsf-inv]` and signals `content.js` via a `tsf-inv-updated` event.
2. **Request Signature Capture (`window.__TSF_INV_REQ`):** Records the inventory endpoint's URL, HTTP method, body, and captured XHR request headers so polling can replay the exact request shape.
3. **React Fiber VIN Stamper (`scanMainWorld`):** If inventory was server-rendered without an intercepted XHR, walks React internal keys (`__reactProps$*`, `__reactFiber$*`, up to 10 `return` frames) on rendered card nodes to locate Tesla VINs (`^(?:7S[A-Z0-9]|5YJ)[A-Z0-9_]{8,}$`) and stamps `data-tsf-vin` onto DOM elements so `content.js`'s DOM-scrape fallback can still construct direct vehicle order links.
4. **In-Page Direct API Poller (`pollInventoryApi`):**
   - Triggered by the `tsf-api-poll` DOM event from `content.js`.
   - Replays `window.__TSF_INV_REQ` using `XMLHttpRequest` (`withCredentials = true`, replaying captured headers, tagged with `__tsfInternalPoll = true` to avoid recursion).
   - **Preventive Session Refresh:** After a randomized **22–28 API polls**, requests a clean full-page reload (`fallbackReload: true, reason: 'preventive_session_refresh'`) so Akamai's `_abck` sensor token refreshes before aging into a `403`.
   - Reports HTTP `403` / `429` immediately as `blocked: true` via `data-tsf-poll-status` + `tsf-poll-status-updated`.

---

### 3.4 `content.js` & `panel.css` (`ISOLATED` World, `document_idle`)

#### Multi-Source Data Resolution (`refresh()`)
Combines API data (`__NEXT_DATA__` and `data-tsf-inv`) with a last-resort DOM scraper (`scrapeDOM()`):
- Fresh `api-poll` payloads are treated as authoritative (even when `total === 0`, updating the UI to empty-market state without triggering a block).
- When both API and DOM rows exist, `refresh()` enriches DOM rows lacking `orderUrl` by matching `priceNum` against API vehicles.

#### Dual-Timer Background-Safe Polling
Chrome throttles in-page `setTimeout` timers in backgrounded or minimized tabs. To keep polling fast in active tabs **and** reliable in background tabs:
1. **In-page timer (`scheduleNextPoll`):** Schedules `tsf-api-poll` with **±25% random jitter** (`0.75 + Math.random() * 0.5`, floored at `3.5s`) around `tsf_refreshSec` (default `5s`, range `5–600s`).
2. **Service-worker alarm (`tsf_pollNow`):** `background.js` runs a `chrome.alarms` timer (`tsf-refresh`) that messages every open `tesla.com/inventory/*` tab. `content.js` deduplicates against `lastPollTs` (`minGapMs = max(3000, currentRefreshSec * 650)`) and adds `0–1500ms` jitter before firing `triggerApiPoll()`. If the tab's content script fails to respond (e.g., error/challenge page), `background.js` falls back to `chrome.tabs.reload(tab.id)`.

#### Watchlist Matching & Alert Cooldown
- **Watchlist-only alerting:** Alerts fire **only** for buy-now vehicles (`inStock || immediate`) matching at least one rule in `tsf_watchlist`. Empty watchlist = no alerts.
- **Rule schema (`v2`):** `{ v: 2, model, trim, color, seats, type, miles }` — empty string fields act as wildcards. Trim aliases (`pr awd`, `lr awd`, `perf`, etc.) and grey/silver color synonyms are normalized before comparison. Legacy plain-text string rules remain supported via token matching.
- **Deduplication & Cooldown:**
  - `contextAlerted` (in-memory): guarantees at most one alert per car per page load/poll.
  - `tsf_alerted` (persisted, capped at 300 oldest-evicted entries): enforces a **1-hour cooldown** (`ALERT_COOLDOWN_MS = 3600000`) per vehicle key (`stockNumber|model|priceNum|location`).
  - **Test Mode (`zip=00000`):** Disables the 1-hour cooldown and resets `contextAlerted` before each poll so users can test end-to-end delivery immediately.

#### On-Page Drawer UI
Injected into `document.body` using `#tsf-*` element IDs and `.tsl-*` CSS classes:
- `fitPanel()` detects page zoom/scale overflow so the footer status and last-check line remain visible.
- Displays active watch rules with live match counts, sort selector (`Ready-now first` / `Price low → high`), `Show to-be-ordered` and `Watchlist only` toggles, manual `⟳ Refresh`, per-card `Open / order` and `☆ Watch this spec`, and an 8-second in-page alert toast (`#tsf-toast`).

---

### 3.5 `background.js` (MV3 Service Worker)

#### Push Notifications (`handleNewInStock` & `pushNtfy`)
When `content.js` sends `tsf_newInStock`, the service worker processes up to 5 vehicles per batch and fires one desktop notification + one `ntfy.sh` push per matching car.

Key `ntfy` mobile-app invariants enforced in `pushNtfy`:
1. **Bare URL body:** The `ntfy` iOS/Android app opens a link directly in the browser on tap **only when the notification body is a bare URL** (multi-line bodies are copied to the clipboard instead). Therefore, all vehicle metadata goes in the `Title` header and the body contains only the direct Tesla order URL.
2. **Latin-1 `Title` header sanitization:** Because `Title` is sent as an HTTP header, `fetch()` throws a `TypeError` on any character code `> 255` (such as an em dash `—`). `pushNtfy` strips non-Latin-1 characters (`replace(/[^\x00-\xFF]/g, '-')`) as a safety guard.
3. **`Priority: max`:** Ensures immediate wake delivery on Android devices even under battery optimization.

#### Bot-Block Detection & Recovery Lifecycle
```mermaid
stateDiagram-v2
    [*] --> Healthy
    Healthy --> Blocked : API poll 403/429 OR\n13.5s load check fails\n(not looksLikeInventoryPage)
    Blocked --> Clearing : Clear localStorage + sessionStorage\n+ remove all *.tesla.com cookies
    Clearing --> Reloading : chrome.tabs.reload()\nPush alert on streak #1 & #3 only
    Reloading --> Healthy : First successful load/poll\n(confirmRecoveryOk -> push RECOVERED)
    Reloading --> Backoff : Still blocked\n(15s -> 30s -> 60s -> 2m -> 4m -> 5m cap)
    Backoff --> Clearing : Backoff window elapsed
```

- **Empty inventory is not a block:** `looksLikeInventoryPage()` checks for `window.__NEXT_DATA__`, the empty-state text (`"Don't see the Tesla you're looking for?"`), or `"inventory"` in `document.title`. A legitimate zero-car search sets `state.liveEmpty = true` and does not trigger recovery.
- **Cookie cleanup (`clearTeslaCookies`):** Enumerates all cookies via `chrome.cookies.getAll({})`, filters domains matching `/(^|\.)tesla\.com$/i`, and removes each preserving `storeId` and `partitionKey`.
- **Anti-spam push notifications:**
  - Streak `#1`: pushes `TESLA BLOCKED - recovering` (`Priority: max`, `Tag: warning`).
  - Streak `#2`: retries silently after 30s backoff.
  - Streak `#3`: pushes one `STILL BLOCKED - backing off retries` (`Priority: default`, `Tag: error`).
  - Streak `#4+`: retries with exponential backoff up to 5 minutes with zero notifications.
  - First healthy response: resets `streak = 0`, sets `lastResult = 'ok'`, and pushes `RECOVERED - tesla.com polling resumed`.

---

### 3.6 `popup.html` & `popup.js`

Toolbar control panel synced bidirectionally with `chrome.storage.local`:
- Toggles `tsf_alerts` and `tsf_autoRefresh`; clamps `tsf_refreshSec` to `5–600s` (default `5s`).
- Displays the auto-generated `tsf-<10 chars>` ntfy topic with **Copy**, **Save topic** (normalized lowercase, whitespace stripped), and **Send test push**.
- Provides a dropdown **Watchlist filters** builder (`Model`, `Condition`, `Trim`, `Exterior Color`, `Seats`) writing `v2` watch objects.
- Builds the **Open inventory** URL from `tsf_zip` (default `78725`) and maps watched trims to Tesla's `TRIM=` URL parameter (`MY_PR_AWD`, `MY_PR_RWD`, `MY_AWD`, `MY_RWD`, `LRAWD`, `LRRWD`, `PAWD`).

---

## 4. Persistent Storage Schema (`chrome.storage.local`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `tsf_alerts` | `boolean` | `true` | Master toggle for desktop & phone alerts. |
| `tsf_autoRefresh` | `boolean` | `true` | Master toggle for automatic polling. |
| `tsf_refreshSec` | `number` | `5` | Target polling interval in seconds (`5–600`). |
| `tsf_zip` | `string` | `'78725'` | User's 5-digit ZIP code (`'00000'` enables Test Mode). |
| `tsf_phone` | `{ enabled: boolean, topic: string }` | Random `tsf-...` | Private `ntfy.sh` topic for phone push notifications. |
| `tsf_watchlist` | `Array<WatchV2 \| string>` | `[]` | Active watch filters; alerts fire only when a car matches. |
| `tsf_alerted` | `Record<string, number>` | `{}` | Map of `carKey -> lastAlertTimestampMs` for 1-hour cooldown (max 300 entries). |
| `tsf_lastSeen` | `{ count: number, total: number, ts: number }` | `null` | Latest inventory summary displayed in the popup. |
| `tsf_recovery` | `{ count, streak, start, lastAttempt, lastResult }` | `null` | Tracks bot-block recovery attempts, backoff, and confirmation. |

---

## 5. Messaging & Event Contracts

### `chrome.runtime` Messages
| Message `type` | Direction | Purpose |
| --- | --- | --- |
| `tsf_newInStock` | `content.js → background.js` | Dispatch desktop + ntfy alerts for matched buy-now vehicles. |
| `tsf_blocked` | `content.js → background.js` | Trigger cookie/storage clear + tab reload with backoff. |
| `tsf_recoveryResult` | `content.js → background.js` | Confirm healthy load after recovery (`ok: true`) and send `RECOVERED` push. |
| `tsf_pollNow` | `background.js → content.js` | Alarm-driven poll trigger for backgrounded tabs (falls back to tab reload if unhandled). |
| `tsf_clearStorage` | `background.js → content.js` | Clear `localStorage` and `sessionStorage` in both worlds before reloading. |
| `tsf_testPush` | `popup.js → background.js` | Send a sample vehicle push to the user's configured `ntfy` topic. |
| `tsf_testRecovery` | `popup.js → background.js` | Manually exercise cookie clearing, reload, and recovery push lifecycle. |
| `tsf_ping` | Any `→ background.js` | Service-worker health check. |

### `MAIN ↔ ISOLATED` DOM CustomEvents
| Event Name | Direction | Data Channel |
| --- | --- | --- |
| `tsf-inv-updated` | `MAIN → ISOLATED` | `document.documentElement[data-tsf-inv]` (serialized inventory JSON) |
| `tsf-poll-status-updated` | `MAIN → ISOLATED` | `document.documentElement[data-tsf-poll-status]` (`{ ts, ok, blocked, fallbackReload, status, reason }`) |
| `tsf-request-scan` | `ISOLATED → MAIN` | Triggers synchronous `publishInv` + React Fiber VIN scan (never re-dispatches `tsf-inv-updated`) |
| `tsf-api-poll` | `ISOLATED → MAIN` | Triggers `pollInventoryApi()` using captured `window.__TSF_INV_REQ` |
| `tsf-clear-page-storage` | `ISOLATED → MAIN` | Clears `localStorage` and `sessionStorage` in the page's MAIN world |

---

## 6. Testing & Developer Tooling

- **Parser Unit Tests (17 assertions, zero external dependencies):**
  ```bash
  node test/inventory-parser.test.js
  ```
  Covers `__NEXT_DATA__` extraction, flat arrays, non-inventory false-positive rejection, real Tesla API payloads with nested `OptionCodeData`, `TBO` / `CPO` / `InTransit` / `Demo` state classification, paint normalization, sibling `exact` + `approximateOutside` array merging, and trim code normalization.
- **Syntax Check:**
  ```bash
  node --check background.js content.js popup.js interceptor.js inventory-parser.js
  ```
- **Utilities:**
  - `tools/make-icons.js` — Zero-dependency PNG icon generator (`icon16.png`, `icon48.png`, `icon128.png`) using Node's built-in `zlib`.
  - `tools/diag-ntfy-push.mjs` — Standalone diagnostic script to verify `ntfy.sh` header/body behavior (`node tools/diag-ntfy-push.mjs <ntfy-topic>`).
