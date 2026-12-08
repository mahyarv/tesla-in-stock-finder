/* content.js — Tesla In-Stock Finder (browser glue + UI + alerts)
 *
 * Loaded on https://www.tesla.com/inventory/* after inventory-parser.js.
 * Reads the page's inventory JSON (embedded __NEXT_DATA__ or captured
 * fetch/XHR bodies), falls back to scraping the visible car cards, filters
 * to buy-now cars, renders a drawer, and fires alerts when a watched
 * in-stock car is present.
 *
 * Refresh model (user preference): the background service worker RELOADS
 * the tab every N seconds (chrome.alarms → chrome.tabs.reload). A full
 * browser refresh is the most reliable way to get fresh data and works in
 * background tabs. On each page load this script re-reads the freshly
 * loaded data (with a few retries for late-arriving data), and reports a
 * block when the page itself is not a real inventory page.
 */
(function () {
  'use strict';

  var P = (typeof InventoryParser !== 'undefined') ? InventoryParser : null;
  if (!P) {
    console.error('[TeslaInStockFinder] inventory-parser.js did not load.');
    return;
  }

  var state = {
    inv: null,
    showTBO: false,     // show to-be-ordered cars
    watchOnly: false,   // limit list to watchlist matches
    sort: 'immediate',  // immediate | price
    liveEmpty: false,   // real inventory page, but zero vehicles right now
    watchlist: []       // watch entries (v2 spec objects or legacy strings)
  };

  // Per-car alert cooldown: a watched buy-now car alerts at most once per
  // hour. Replaces the old "ever seen" dedup, which permanently suppressed
  // alerts for cars already in stock during the very first run — so the
  // Ready-now cars the user is watching never alerted at all.
  // TEST MODE (zip 00000): the cooldown is disabled — every page load
  // re-alerts the watched in-stock cars, for quick testing.
  var ALERT_COOLDOWN_MS = 60 * 60 * 1000;
  var alerted = {};     // carKey -> last alert ts (persistent)
  var testMode = false; // tsf_zip === '00000' → no cooldown, alert every load
  var contextAlerted = {}; // carKey -> ts (in-memory; one alert per car per page load)
  function isTestZip(zipVal) {
    return String(zipVal || '').trim() === '00000' || /[?&]zip=00000\b/.test(location.search);
  }

  // ---------- tiny DOM helper ----------
  function el(tag, attrs) {
    var node = document.createElement(tag);
    attrs = attrs || {};
    for (var k in attrs) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else if (k === 'style') node.setAttribute('style', attrs[k]);
      else if (k.slice(0, 2) === 'on' && typeof attrs[k] === 'function') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null) node.setAttribute(k, attrs[k]);
    }
    function add(child) {
      if (child == null) return;
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
      } else if (child instanceof Node) {
        node.appendChild(child);
      } else if (Array.isArray(child)) {
        child.forEach(add);
      }
    }
    for (var i = 2; i < arguments.length; i++) add(arguments[i]);
    return node;
  }

  function fmtPrice(n) {
    if (typeof n === 'number' && isFinite(n)) {
      return '$' + n.toLocaleString('en-US');
    }
    return (n != null && n !== '') ? String(n) : '—';
  }

  function keyOf(car) {
    return [car.stockNumber || car.vin || '', car.model, car.priceNum || 0, car.location || ''].join('|');
  }

  // ---------- data sources ----------
  function readNextData() {
    try {
      if (window.__NEXT_DATA__) {
        return P.extractInventory(window.__NEXT_DATA__, 'next_data');
      }
      var nextScript = document.getElementById('__NEXT_DATA__');
      if (nextScript && nextScript.textContent) {
        return P.extractInventory(JSON.parse(nextScript.textContent), 'next_data');
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function readMainWorldInv() {
    try {
      document.dispatchEvent(new Event('tsf-request-scan'));
      var rawAttr = document.documentElement && document.documentElement.getAttribute('data-tsf-inv');
      if (rawAttr) {
        var parsed = JSON.parse(rawAttr);
        if (parsed && (parsed.total > 0 || parsed.source === 'api-poll')) return parsed;
      }
    } catch (e) { /* ignore */ }
    return (typeof window.__TSF_FETCH_INV === 'object' && window.__TSF_FETCH_INV) ? window.__TSF_FETCH_INV : null;
  }

  function getInv() {
    var a = readNextData();
    var b = readMainWorldInv();
    if (a && b) return (b.total >= a.total) ? b : a;
    return b || a;
  }

  function ingest(data, source) {
    var inv = P.extractInventory(data, source);
    if (inv && inv.total > 0) {
      window.__TSF_FETCH_INV = inv;
      refresh();
    }
  }

  // ---------- watchlist matching ----------
  function normKey(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // A car matches a v2 spec watch if every specified field is compatible
  // (unspecified fields are wildcards).
  function colorMatches(carColor, watchColor) {
    if (!watchColor) return true;
    var cc = normKey(carColor);
    var wc = normKey(watchColor);
    if (cc.indexOf(wc) !== -1) return true;
    if (wc === 'grey' || wc === 'gray') {
      return /(grey|gray|midnight silver|silver shadow|stealth)/.test(cc);
    }
    return false;
  }

  function normTrimKey(s) {
    var k = normKey(s);
    if (!k) return '';
    if (/(?:^| )pr awd$/.test(k)) return 'premium all wheel drive';
    if (/(?:^| )pr rwd$/.test(k)) return 'premium rear wheel drive';
    if (/(?:^| )lr ?awd$/.test(k)) return 'long range all wheel drive';
    if (/(?:^| )lr ?rwd$/.test(k)) return 'long range rear wheel drive';
    if (/(?:^| )(?:perf|pawd|p awd)$/.test(k)) return 'performance all wheel drive';
    if (/(?:^| )awd$/.test(k)) return 'all wheel drive';
    if (/(?:^| )rwd$/.test(k)) return 'rear wheel drive';
    return k;
  }

  function carMatchesWatch(car, w) {
    if (w.model && normKey(car.model).indexOf(normKey(w.model)) === -1) return false;
    if (w.trim) {
      var ct = normTrimKey(car.trim);
      var wt = normTrimKey(w.trim);
      if (ct.indexOf(wt) === -1) return false;
    }
    if (!colorMatches(car.color, w.color)) return false;
    if (w.seats && String(car.seats || '') !== String(w.seats)) return false;
    if (w.type === 'new' && car.type !== 'new') return false;
    if (w.type === 'demo' && car.type !== 'demo') return false;
    if (w.type === 'used' && car.type !== 'used' && car.type !== 'demo') return false;
    return true;
  }

  function carMatchesSingleRule(car, w) {
    if (!w) return false;
    if (typeof w === 'string') {
      var hay = normKey([car.model, car.trim, car.color, car.type, car.seats ? (car.seats + ' seats') : ''].join(' '));
      var tokens = normKey(w).split(' ').filter(Boolean);
      return tokens.length > 0 && tokens.every(function (tok) { return hay.indexOf(tok) !== -1; });
    }
    return carMatchesWatch(car, w);
  }

  // User requirement: alerts fire ONLY for watched configs.
  function matchesWatchlist(car) {
    if (!state.watchlist.length) return false;
    for (var i = 0; i < state.watchlist.length; i++) {
      if (carMatchesSingleRule(car, state.watchlist[i])) return true;
    }
    return false;
  }

  function sortCars(list) {
    var arr = list.slice();
    arr.sort(function (a, b) {
      if (state.sort === 'price') return (a.priceNum || 0) - (b.priceNum || 0);
      // immediate first (with watchlist matches on top), then in-stock, then rest, then price
      var ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      var ma = matchesWatchlist(a) ? 0 : 1;
      var mb = matchesWatchlist(b) ? 0 : 1;
      if (ma !== mb) return ma - mb;
      return (a.priceNum || 0) - (b.priceNum || 0);
    });
    return arr;
  }
  function rank(car) {
    if (car.immediate) return 0;
    if (car.inStock) return 1;
    if (car.tier === 'unknown') return 2;
    return 3; // tbo
  }

  // ---------- rendering ----------
  function tierBadge(car) {
    if (car.immediate && car.inStock) return el('span', { 'class': 'tsl-badge tsl-immediate', text: 'Ready now' });
    if (car.inStock) return el('span', { 'class': 'tsl-badge tsl-good', text: 'In stock' });
    if (car.tier === 'tbo') return el('span', { 'class': 'tsl-badge', text: 'To be ordered' });
    if (car.tier === 'in_transit') return el('span', { 'class': 'tsl-badge tsl-warn', text: 'In transit' });
    if (car.tier === 'used') return el('span', { 'class': 'tsl-badge tsl-good', text: 'CPO / used — buy now' });
    return el('span', { 'class': 'tsl-badge tsl-warn', text: 'Check status' });
  }

  // ☆ Watch = watch THIS car's exact spec, or highlight if already matched by
  // any watchlist filter (including wildcard rules added in the popup).
  function starButton(car) {
    var entry = watchEntryFor(car);
    var exactActive = state.watchlist.some(function (w) { return sameWatch(w, entry); });
    var ruleMatched = !exactActive && matchesWatchlist(car);
    var active = exactActive || ruleMatched;
    var label = exactActive ? '★ Watching spec' : (ruleMatched ? '★ Matches watch' : '☆ Watch this spec');
    return el('button', {
      'class': 'tsl-btn' + (active ? ' tsl-star-active' : ''),
      text: label,
      title: active
        ? 'Matched by your watchlist (' + watchLabel(entry) + '). Click to toggle exact-spec watch.'
        : 'Alert when a car matches: ' + watchLabel(entry),
      onclick: function () {
        var idx = -1;
        for (var i = 0; i < state.watchlist.length; i++) {
          if (sameWatch(state.watchlist[i], entry)) { idx = i; break; }
        }
        if (idx === -1) state.watchlist.push(entry);
        else state.watchlist.splice(idx, 1);
        try { chrome.storage.local.set({ tsf_watchlist: state.watchlist }); } catch (e) {}
        render();
      }
    });
  }

  function carCard(car) {
    // Prefer the exact vehicle order page; fall back to the inventory page.
    var openUrl = car.orderUrl || car.url || location.href;
    var isMatched = matchesWatchlist(car);
    return el('div', {
        'class': 'tsl-card' +
          (car.immediate ? ' tsl-immediate' : '') +
          (isMatched ? ' tsl-card-matched' : '')
      },
      el('div', { 'class': 'tsl-top' },
        el('div', {},
          el('div', { 'class': 'tsl-model', text: car.model || 'Tesla' }),
          car.trim ? el('div', { 'class': 'tsl-trim', text: car.trim }) : null
        ),
        el('div', { 'class': 'tsl-price', text: fmtPrice(car.priceNum || car.price) })
      ),
      el('div', { 'class': 'tsl-badges' },
        isMatched ? el('span', { 'class': 'tsl-badge tsl-match-badge', text: '★ Watch match' }) : null,
        tierBadge(car),
        car.color ? el('span', { 'class': 'tsl-badge', text: car.color }) : null,
        car.seats ? el('span', { 'class': 'tsl-badge', text: car.seats + ' seats' }) : null,
        car.type === 'demo' ? el('span', { 'class': 'tsl-badge tsl-warn', text: 'Demo · ' + (car.miles || 0) + ' mi' }) : null,
        car.type === 'new' ? el('span', { 'class': 'tsl-badge tsl-good', text: 'New' }) : null,
        car.location ? el('span', { 'class': 'tsl-badge', text: car.location }) : null
      ),
      el('div', { 'class': 'tsl-meta' },
        car.delivery ? el('span', {}, el('b', { text: 'Delivery: ' }), car.delivery) : null,
        car.year ? el('span', {}, el('b', { text: 'Year: ' }), String(car.year)) : null,
        (car.stockNumber || car.vin) ? el('span', {}, el('b', { text: 'ID: ' }), (car.stockNumber || car.vin)) : null
      ),
      el('div', { 'class': 'tsl-actions' },
        el('a', { 'class': 'tsl-btn tsl-primary', href: openUrl, target: '_blank', rel: 'noopener', text: 'Open / order' }),
        starButton(car)
      )
    );
  }

  function renderWatchSummary(hintEl, inv) {
    if (!hintEl) return;
    hintEl.textContent = '';
    if (!state.watchlist.length) {
      hintEl.className = 'tsl-wlhint';
      hintEl.textContent = '☆ Add a watch filter in the extension popup (or click ☆ Watch on a card) to enable phone alerts.';
      return;
    }

    var buyNowCars = (inv && Array.isArray(inv.vehicles))
      ? inv.vehicles.filter(alertable)
      : [];
    var totalMatched = buyNowCars.filter(matchesWatchlist).length;

    hintEl.className = 'tsl-wlhint ' + (totalMatched > 0 ? 'tsl-wlhint-match' : 'tsl-wlhint-nomatch');
    var summaryLine = el('div', {
      'class': 'tsl-wlsummary',
      text: inv
        ? (totalMatched > 0
            ? ('★ ' + totalMatched + ' in-stock car' + (totalMatched === 1 ? '' : 's') + ' match your watch filters!')
            : '0 in-stock cars match your watch filters right now.')
        : 'Checking inventory against your watch filters…'
    });
    hintEl.appendChild(summaryLine);

    var rulesWrap = el('div', { 'class': 'tsl-wlrules' });
    state.watchlist.forEach(function (w, idx) {
      var ruleMatches = buyNowCars.filter(function (c) { return carMatchesSingleRule(c, w); }).length;
      var row = el('div', { 'class': 'tsl-wlrule' },
        el('span', {
          'class': 'tsl-wlrule-count' + (ruleMatches > 0 ? ' tsl-wlrule-hit' : ''),
          text: ruleMatches + ' match' + (ruleMatches === 1 ? '' : 'es')
        }),
        el('span', { 'class': 'tsl-wlrule-text', text: watchLabel(w) }),
        el('button', {
          'class': 'tsl-wlrule-del',
          text: '×',
          title: 'Remove watch filter',
          onclick: function () {
            state.watchlist.splice(idx, 1);
            try { chrome.storage.local.set({ tsf_watchlist: state.watchlist }); } catch (e) {}
            render();
          }
        })
      );
      rulesWrap.appendChild(row);
    });
    hintEl.appendChild(rulesWrap);
  }

  function render() {
    var listEl = document.getElementById('tsf-list');
    var statusEl = document.getElementById('tsf-status');
    if (!listEl) return;

    var inv = state.inv;
    listEl.textContent = '';

    var hintEl = document.getElementById('tsf-wlhint');
    renderWatchSummary(hintEl, inv);

    if (!inv) {
      listEl.appendChild(el('div', { 'class': 'tsl-empty', id: 'tsf-empty' },
        el('div', { 'class': 'tsl-empty-icon', text: '🚗' }),
        el('div', { text: state.liveEmpty ? 'The live page currently lists no vehicles.' : 'No inventory data detected yet.' }),
        el('div', { text: state.liveEmpty ? 'Tesla is showing an empty inventory for this search — that is NOT a block.' : 'Load the page, or click "Refresh". Check DevTools console for details.' })
      ));
      if (statusEl) statusEl.textContent = state.liveEmpty ? 'Live page is empty right now (not blocked)' : 'Waiting for data…';
      return;
    }

    var visible = inv.vehicles.filter(function (c) {
      if (state.showTBO) return true;
      return c.visibleByDefault;
    });
    if (state.watchOnly) {
      visible = visible.filter(matchesWatchlist);
    }
    visible = sortCars(visible);

    if (!visible.length) {
      listEl.appendChild(el('div', { 'class': 'tsl-empty', id: 'tsf-empty' },
        el('div', { 'class': 'tsl-empty-icon', text: '🚗' }),
        el('div', { text: state.watchOnly ? 'No watchlist matches in stock right now.' : 'No in-stock cars match your filters.' })
      ));
    } else {
      visible.forEach(function (c) { listEl.appendChild(carCard(c)); });
    }

    // header count on the toggle button
    var countEl = document.querySelector('#tsf-toggle .tsl-count');
    if (countEl) countEl.textContent = inv.inStockCount + ' in stock';

    if (statusEl) {
      statusEl.textContent = inv.inStockCount + ' in stock · ' + inv.total + ' total · src ' + inv.source;
    }
  }

  // ---------- alerts ----------
  // "In stock" for alerting = ready to buy NOW: Ready-now new cars AND
  // CPO/used buy-now cars (both are immediate). TBO / in-transit never alert.
  function alertable(c) {
    return !!(c.inStock || c.immediate);
  }

  function diffAndAlert(vehicles) {
    var now = Date.now();
    var toAlert = (vehicles || []).filter(function (c) {
      if (!alertable(c)) return false;
      if (!matchesWatchlist(c)) return false; // alerts ONLY for watched configs
      if (contextAlerted[keyOf(c)]) return false; // never double-alert within one page load
      if (!testMode && now - (alerted[keyOf(c)] || 0) < ALERT_COOLDOWN_MS) return false;
      return true;
    });
    if (!toAlert.length) return;

    toAlert.forEach(function (c) {
      contextAlerted[keyOf(c)] = now;
      alerted[keyOf(c)] = now;
    });
    saveAlerted();
    console.log('[TeslaInStockFinder] alerting on ' + toAlert.length + ' watched in-stock car(s)' +
      (testMode ? ' [TEST MODE: zip 00000 — cooldown off, re-alerts every load]' : ''));
    showToast(toAlert);
    try {
      chrome.runtime.sendMessage({ type: 'tsf_newInStock', cars: toAlert, pageUrl: location.href });
    } catch (e) { /* background may be asleep; in-page toast already shown */ }
  }

  function saveAlerted() {
    // Persist across reloads so a watched car re-alerts at most once/hour.
    // Capped at 300 keys, oldest first, to keep storage small.
    var keys = Object.keys(alerted);
    if (keys.length > 300) {
      keys.sort(function (a, b) { return (alerted[a] || 0) - (alerted[b] || 0); });
      keys.slice(0, keys.length - 300).forEach(function (k) { delete alerted[k]; });
    }
    try { chrome.storage.local.set({ tsf_alerted: alerted }); } catch (e) {}
  }

  function showToast(cars) {
    var names = cars.slice(0, 3).map(function (c) {
      return (c.model || 'Tesla') + (c.trim ? ' ' + c.trim : '') + ' ' + fmtPrice(c.priceNum || c.price);
    }).join('  ·  ');
    var more = cars.length > 3 ? '  +' + (cars.length - 3) + ' more' : '';
    var t = document.getElementById('tsf-toast');
    if (!t) return;
    t.textContent = '';
    t.appendChild(el('b', { text: 'In stock now! ' }));
    t.appendChild(document.createTextNode(names + more));
    t.classList.add('tsl-show');
    clearTimeout(window.__tsfToastTimer);
    window.__tsfToastTimer = setTimeout(function () { t.classList.remove('tsl-show'); }, 8000);
  }

  // ---------- persistence (for the popup) ----------
  function saveSnapshot(inv) {
    try {
      chrome.storage.local.set({
        tsf_lastSeen: {
          count: inv ? inv.inStockCount : 0,
          total: inv ? inv.total : 0,
          ts: Date.now()
        }
      });
    } catch (e) { /* ignore */ }
  }

  // ---------- main refresh ----------
  var inRefresh = false;

  function refresh() {
    if (inRefresh) return;
    inRefresh = true;
    try {
      var apiInv = getInv();
      var domInv = scrapeDOM();
      // If both exist, copy any VIN / orderUrl from apiInv into matching domInv rows
      if (apiInv && domInv && Array.isArray(apiInv.vehicles) && Array.isArray(domInv.vehicles)) {
        domInv.vehicles.forEach(function (dc) {
          if (dc.orderUrl) return;
          for (var i = 0; i < apiInv.vehicles.length; i++) {
            var ac = apiInv.vehicles[i];
            if (ac && ac.orderUrl && ac.priceNum === dc.priceNum) {
              dc.orderUrl = ac.orderUrl;
              dc.vin = ac.vin || dc.vin;
              dc.stockNumber = ac.stockNumber || dc.stockNumber;
              break;
            }
          }
        });
      }
      var inv = apiInv;
      if (apiInv && apiInv.source === 'api-poll') {
        // Fresh API poll is authoritative (even when total === 0)
        inv = apiInv.total > 0 ? apiInv : null;
        if (!inv) state.liveEmpty = true;
      } else if (!inv || (domInv && domInv.inStockCount > inv.inStockCount)) {
        inv = domInv || apiInv;
      }
      state.inv = inv;
      if (!inv && (!apiInv || apiInv.source !== 'api-poll')) state.liveEmpty = looksLikeInventoryPage();
      render();
      noteLoad(inv || apiInv);
      if (inv) {
        diffAndAlert(inv.vehicles);
        saveSnapshot(inv);
        maybeConfirmRecovery();
      } else if (apiInv && apiInv.source === 'api-poll') {
        saveSnapshot(apiInv);
        maybeConfirmRecovery();
      }
    } finally {
      inRefresh = false;
    }
  }

  // Visible evidence that a poll or load happened and what it produced (the
  // drawer's bottom line).
  function noteLoad(inv) {
    var p = document.getElementById('tsf-pollinfo');
    if (!p) return;
    var t = new Date().toLocaleTimeString();
    if (inv && (inv.total > 0 || inv.source === 'api-poll')) {
      p.textContent = 'Last check ' + t + ' · ' + inv.inStockCount + ' in stock · ' + inv.total + ' total · src ' + inv.source;
      p.className = 'tsf-pollinfo tsl-poll-good';
    } else if (state.liveEmpty) {
      p.textContent = 'Last check ' + t + ' · 0 in stock (empty inventory)';
      p.className = 'tsf-pollinfo tsl-poll-good';
    } else {
      p.textContent = 'Last check ' + t + ' · no inventory found on this page';
      p.className = 'tsf-pollinfo tsl-poll-bad';
    }
  }

  // ---------- Direct in-page API poller with random jitter (±25%) ----------
  var pollTimer = null;
  var lastPollTs = Date.now();
  var currentRefreshSec = 5;
  var autoRefreshEnabled = true;

  function triggerApiPoll() {
    lastPollTs = Date.now();
    if (testMode) contextAlerted = {}; // test mode re-alerts on each poll
    document.dispatchEvent(new Event('tsf-api-poll'));
  }

  function scheduleNextPoll() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (!autoRefreshEnabled) return;
    var sec = Math.max(5, Math.min(600, parseInt(currentRefreshSec, 10) || 5));
    // ±25% random jitter to avoid robotic fixed-millisecond request intervals
    var jitterFactor = 0.75 + Math.random() * 0.5;
    var delayMs = Math.max(3500, Math.round(sec * 1000 * jitterFactor));
    pollTimer = setTimeout(function () {
      pollTimer = null;
      if (!autoRefreshEnabled) return;
      triggerApiPoll();
      scheduleNextPoll();
    }, delayMs);
  }

  document.addEventListener('tsf-poll-status-updated', function () {
    try {
      var raw = document.documentElement && document.documentElement.getAttribute('data-tsf-poll-status');
      if (!raw) return;
      var st = JSON.parse(raw);
      if (!st) return;
      if (st.blocked) {
        reportBlocked('API poll HTTP ' + (st.status || 403));
      } else if (st.fallbackReload) {
        console.log('[TeslaInStockFinder] API poll fallback (' + (st.reason || st.status || '?') + ') → reloading tab');
        location.reload();
      } else if (st.ok) {
        maybeConfirmRecovery();
      }
    } catch (e) {}
  });

  function clearPageStorage() {
    try { window.localStorage.clear(); } catch (e) {}
    try { window.sessionStorage.clear(); } catch (e) {}
    try { document.dispatchEvent(new Event('tsf-clear-page-storage')); } catch (e) {}
  }

  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (msg && msg.type === 'tsf_clearStorage') {
        clearPageStorage();
        sendResponse({ ok: true });
        return;
      }
      if (msg && msg.type === 'tsf_pollNow') {
        // Driven by background chrome.alarms so backgrounded tabs still poll
        // even when Chrome throttles in-page setTimeout.
        var minGapMs = Math.max(3000, currentRefreshSec * 650);
        if (Date.now() - lastPollTs >= minGapMs) {
          var bgJitter = Math.floor(Math.random() * 1500);
          setTimeout(function () {
            triggerApiPoll();
            scheduleNextPoll();
          }, bgJitter);
        }
        sendResponse({ ok: true });
        return;
      }
    });
  } catch (e) {}

  // The drawer's bottom line gets clipped when tesla.com's page context
  // (zoom / scaled layout) makes `height: 100vh` render TALLER than the
  // visible window. Measure the actual rendered bottom; if it overflows,
  // take the overflow out of the panel height (scale-aware).
  function fitPanel() {
    var panel = document.getElementById('tsf-panel');
    if (!panel) return;
    var rect = panel.getBoundingClientRect();
    if (rect.bottom <= window.innerHeight) return; // fits — leave it
    var cssH = parseFloat(getComputedStyle(panel).height) || rect.height;
    var scale = rect.height / cssH; // zoom/scale of the panel's layout context
    panel.style.height = Math.max(320, Math.floor(window.innerHeight / scale)) + 'px';
  }

  // ---------- block reporting + recovery confirm ----------
  var blockedReportedAt = 0;

  function setStatusText(t) {
    var s = document.getElementById('tsf-status');
    if (s) s.textContent = t;
  }

  // A real tesla.com inventory page (even an EMPTY one) has __NEXT_DATA__
  // or the empty-state line "Don't see the Tesla you're looking for?".
  // A challenge/edge page has neither.
  function looksLikeInventoryPage() {
    try {
      if (window.__NEXT_DATA__) return true;
      var t = (document.body && document.body.textContent) || '';
      return /don'?t see the (tesla|car) you'?re looking for/i.test(t) ||
        /inventory/i.test(document.title || '');
    } catch (e) { return false; }
  }

  // Report a block to the background (it clears tesla.com cookies + reloads).
  // 60s throttle so one page load can't report repeatedly.
  function reportBlocked(reason) {
    var now = Date.now();
    if (now - blockedReportedAt < 60000) return;
    blockedReportedAt = now;
    clearPageStorage();
    setStatusText('⚠ tesla.com blocked this session (' + reason + ') — clearing cookies + storage & reloading…');
    console.warn('[TeslaInStockFinder] blocked (' + reason + '); requesting cookie + storage clear + reload');
    try {
      chrome.runtime.sendMessage({ type: 'tsf_blocked', reason: reason, pageUrl: location.href });
    } catch (e) { /* background may be asleep */ }
  }

  // First successful load after a recovery attempt → tell the background
  // (it pushes "RECOVERED" to the phone).
  function maybeConfirmRecovery() {
    try {
      chrome.storage.local.get({ tsf_recovery: null }, function (s) {
        var rec = s && s.tsf_recovery;
        if (rec && rec.lastResult === 'pending') {
          chrome.runtime.sendMessage({ type: 'tsf_recoveryResult', ok: true });
        }
      });
    } catch (e) { /* background may be asleep */ }
  }

  // ---------- fetch / XHR interceptors (fallback if interceptor.js missed) ----------
  function installFetchInterceptor() {
    var orig = window.fetch;
    if (typeof orig !== 'function') return;
    window.fetch = function (input, init) {
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      var promise = orig.apply(this, arguments);
      promise.then(function (resp) {
        try {
          var clone = resp.clone();
          clone.json().then(function (data) {
            ingest(data, 'fetch:' + (url || '?'));
          }).catch(function () {});
        } catch (e) { /* ignore */ }
      }).catch(function () {});
      return promise;
    };
  }

  function installXhrInterceptor() {
    var open = XMLHttpRequest.prototype.open;
    var send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__tsfUrl = url;
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var self = this;
      this.addEventListener('load', function () {
        try {
          if (self.responseType === 'json') {
            if (self.response) ingest(self.response, 'xhr:' + (self.__tsfUrl || '?'));
          } else if (self.responseType === '' || self.responseType === 'text') {
            var data = JSON.parse(self.responseText);
            ingest(data, 'xhr:' + (self.__tsfUrl || '?'));
          }
        } catch (e) { /* not JSON or not inventory */ }
      });
      return send.apply(this, arguments);
    };
  }

  // ---------- DOM fallback: scrape the visible car cards ----------
  // Used when no fetch/XHR body was captured (e.g. the data is
  // server-rendered into the HTML). The cards always render, so this is
  // the last-resort source of truth for the drawer.
  var DOM_MODEL_CODES = { my: 'Model Y', m3: 'Model 3', '3': 'Model 3', ms: 'Model S', mx: 'Model X', cy: 'Cybertruck' };

  function modelFromUrl() {
    var m = location.pathname.match(/\/inventory\/(?:new|cpo)\/([a-z0-9-]+)/i);
    if (!m) return '';
    return DOM_MODEL_CODES[m[1].toLowerCase()] || '';
  }

  function classifyCardText(t) {
    var s = t.toLowerCase();
    if (/(to be ordered|estimated delivery|on order|preorder|pre-order)/.test(s)) return { tier: 'tbo', immediate: false, visible: false };
    if (/(new vehicle|in stock|ready for immediate|ready now)/.test(s)) return { tier: 'in_stock', immediate: true, visible: true };
    if (/(demo vehicle|certified pre[- ]?owned|pre[- ]?owned|used)/.test(s)) return { tier: 'used', immediate: true, visible: true };
    if (/(in transit|arriving soon|shipped)/.test(s)) return { tier: 'in_transit', immediate: false, visible: false };
    return { tier: 'unknown', immediate: false, visible: true };
  }

  function scrapeDOM() {
    if (!document.body) return null;
    var model = modelFromUrl();
    var statusRe = /(new vehicle|demo vehicle|to be ordered|certified pre[- ]?owned|pre[- ]?owned|estimated delivery)/i;

    var divs = document.body.getElementsByTagName('div');
    var matches = [];
    for (var i = 0; i < divs.length; i++) {
      var d = divs[i];
      var t = d.textContent || '';
      if (t.length < 20 || t.length > 2500) continue;
      if (!statusRe.test(t)) continue;
      if (!/\$\d{1,3}(,\d{3})+/.test(t)) continue;
      matches.push(d);
    }
    // Keep only the smallest container per card (drop wrappers that contain
    // another match).
    var cards = matches.filter(function (a) {
      for (var j = 0; j < matches.length; j++) {
        if (matches[j] !== a && a.contains(matches[j])) return false;
      }
      return true;
    });
    if (!cards.length) return null;

    var cars = [];
    cards.slice(0, 80).forEach(function (card, idx) {
      var t = card.textContent || '';
      // Largest $-amount in the card is the car price (skips "Reduced by $X"
      // and avoids swallowing trailing superscript footnote digits like "$57,4902").
      var price = 0, m2, re = /\$([0-9]{1,3}(?:,[0-9]{3})+)/g;
      while ((m2 = re.exec(t))) {
        var v = parseInt(m2[1].replace(/,/g, ''), 10);
        if (v > price) price = v;
      }
      var trim = '';
      var tm = t.match(/premium all-wheel drive|premium rear-wheel drive|long range all-wheel drive|long range rear-wheel drive|performance all-wheel drive|all-wheel drive|rear-wheel drive|long range|performance/i);
      if (tm) trim = tm[0];
      var cls = classifyCardText(t);
      var year = '';
      var ym = t.match(/(20\d{2})\s+(?:demo|new)/i);
      if (ym) year = ym[1];

      // Spec extraction for exact-spec watching (seats / new-vs-demo / miles).
      var seats = '';
      var smt = t.match(/(\d+)\s+seats/i);
      if (smt) seats = smt[1];
      var type = /demo vehicle/i.test(t) ? 'demo' : (/new vehicle/i.test(t) ? 'new' : '');
      var miles = 0;
      if (type === 'demo') {
        var mmi = t.match(/([\d,]+)\s+mi\b/i);
        if (mmi) miles = parseInt(mmi[1].replace(/,/g, ''), 10) || 0;
      }
      // Best-effort color from option chips (XHR path is authoritative).
      var PAINT_NAMES = ['pearl white', 'solid white', 'quicksilver', 'midnight silver', 'solid black', 'red multi-coat', 'silver shadow', 'deep blue', 'white', 'black'];
      var color = '';
      var tl = t.toLowerCase();
      for (var pki = 0; pki < PAINT_NAMES.length; pki++) {
        if (tl.indexOf(PAINT_NAMES[pki]) !== -1) { color = PAINT_NAMES[pki]; break; }
      }
      // Real vehicle link: check anchor hrefs OR data-tsf-vin stamped by the
      // main-world React Fiber scanner on the card element.
      var link = (card.closest && card.closest('a[href]')) || card.querySelector('a[href*="order"]') || card.querySelector('a[href]');
      var linkHref = (link && link.href) || '';
      var vinMatch = linkHref.match(/\/order\/([A-Z0-9_]{8,})/i);
      var vinNode = (!vinMatch && card.getAttribute && card.getAttribute('data-tsf-vin')) ? card
        : ((!vinMatch && card.querySelector && card.querySelector('[data-tsf-vin]')) || (!vinMatch && card.closest && card.closest('[data-tsf-vin]')));
      var domVin = vinMatch ? vinMatch[1] : ((vinNode && vinNode.getAttribute('data-tsf-vin')) || '');
      var urlCodeMatch = location.pathname.match(/\/inventory\/(?:new|cpo|used)\/([a-z0-9]+)/i);
      var urlModelCode = urlCodeMatch ? urlCodeMatch[1].toLowerCase() : 'my';
      var builtOrderUrl = domVin
        ? ('https://www.tesla.com/' + urlModelCode + '/order/' + domVin +
           (type === 'new' ? '?titleStatus=new&redirect=no' : '?redirect=no') + '#overview')
        : '';
      var finalOrderUrl = (linkHref && /\/order\//i.test(linkHref)) ? linkHref : builtOrderUrl;

      cars.push({
        model: model || (trim ? 'Tesla ' + trim : 'Tesla'),
        trim: trim,
        color: color,
        price: price,
        priceNum: price,
        // Prefer VIN from order link / React fiber; fall back to spec key.
        stockNumber: domVin || ('dom-' + price + '-' + (trim || '').toLowerCase().replace(/[^a-z0-9]/g, '') + '-' + (color || '').replace(/\s+/g, '') + '-' + year + '-' + type + '-' + miles),
        vin: domVin,
        location: '',
        delivery: '',
        url: finalOrderUrl || linkHref || location.href,
        orderUrl: finalOrderUrl,
        year: year,
        seats: seats,
        miles: miles,
        type: type,
        tier: cls.tier,
        immediate: cls.immediate,
        inStock: cls.tier === 'in_stock',
        visibleByDefault: cls.visible
      });
    });

    var inStock = cars.filter(function (c) { return c.inStock; });
    var visible = cars.filter(function (c) { return c.visibleByDefault; });
    return {
      vehicles: cars,
      inStock: inStock,
      visible: visible,
      total: cars.length,
      inStockCount: inStock.length,
      visibleCount: visible.length,
      source: 'dom',
      detectedAt: Date.now()
    };
  }

  // ---------- watchlist (exact-spec entries) ----------
  function watchEntryFor(car) {
    return {
      v: 2,
      model: normKey(car.model),
      trim: normKey(car.trim),
      color: normKey(car.color),
      seats: String(car.seats || ''),
      type: car.type || '',
      miles: car.miles || 0
    };
  }

  function sameWatch(a, b) {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    return a.v === 2 && b.v === 2 &&
      a.model === b.model && a.trim === b.trim && a.color === b.color &&
      String(a.seats) === String(b.seats) && a.type === b.type;
  }

  function watchLabel(w) {
    if (typeof w === 'string') return w;
    var parts = [];
    parts.push(w.model || 'any model');
    parts.push(w.trim || 'any trim');
    if (w.type === 'demo') parts.push('demo only');
    else if (w.type === 'new') parts.push('new only');
    else if (w.type) parts.push(w.type);
    else parts.push('new or demo');
    parts.push(w.color || 'any color');
    parts.push(w.seats ? (w.seats + ' seats') : 'any seats');
    return parts.join(' · ');
  }

  // ---------- UI bootstrap ----------
  function buildUI() {
    // toggle (floating) button
    var toggle = el('button', { id: 'tsf-toggle' },
      el('span', { text: 'In-stock' }),
      el('span', { 'class': 'tsl-count', text: '…' })
    );

    // panel
    var list = el('div', { id: 'tsf-list' });
    var toolbar = el('div', { 'class': 'tsl-toolbar' });
    var status = el('div', { id: 'tsf-status', text: 'Waiting for data…' });
    var pollinfo = el('div', { 'class': 'tsf-pollinfo', id: 'tsf-pollinfo', text: 'Auto-refresh: browser reload every N seconds…' });

    var sortSel = el('select', {},
      el('option', { value: 'immediate', text: 'Ready-now first' }),
      el('option', { value: 'price', text: 'Price low → high' })
    );
    sortSel.value = state.sort;
    sortSel.addEventListener('change', function () { state.sort = sortSel.value; render(); });

    var tboChk = el('input', { type: 'checkbox' });
    tboChk.checked = state.showTBO;
    tboChk.addEventListener('change', function () { state.showTBO = tboChk.checked; render(); });

    var watchChk = el('input', { type: 'checkbox' });
    watchChk.checked = state.watchOnly;
    watchChk.addEventListener('change', function () { state.watchOnly = watchChk.checked; render(); });

    toolbar.appendChild(el('label', { text: 'Sort' }));
    toolbar.appendChild(sortSel);
    toolbar.appendChild(el('label', {}, tboChk, document.createTextNode(' Show to-be-ordered')));
    toolbar.appendChild(el('label', {}, watchChk, document.createTextNode(' Watchlist only')));
    toolbar.appendChild(el('div', {
      'class': 'tsl-wlhint',
      id: 'tsf-wlhint',
      text: '☆ Watch a car (exact spec: trim · color · seats · new/demo) to enable phone alerts.'
    }));
    toolbar.appendChild(el('button', {
      'class': 'tsl-btn',
      text: '⟳ Refresh',
      onclick: function () {
        console.log('[TeslaInStockFinder] manual Refresh → direct API poll');
        triggerApiPoll();
        scheduleNextPoll();
      }
    }));

    var panel = el('div', { id: 'tsf-panel', 'class': 'tsl-open' },
      el('div', { 'class': 'tsl-head' },
        el('div', {},
          el('h1', { text: 'In-stock now' }),
          el('div', { 'class': 'tsl-sub', text: 'Ready-to-buy Teslas near your search' })
        ),
        el('button', { id: 'tsf-close', text: '×', onclick: function () { panel.classList.remove('tsl-open'); } })
      ),
      toolbar,
      list,
      status,
      pollinfo
    );

    var toast = el('div', { id: 'tsf-toast' });

    document.body.appendChild(panel);

    fitPanel();
    window.addEventListener('resize', fitPanel);
    document.body.appendChild(toggle);
    document.body.appendChild(toast);

    toggle.addEventListener('click', function () {
      panel.classList.toggle('tsl-open');
    });
  }

  // ---------- init ----------
  function init() {
    try {
      chrome.storage.local.get({ tsf_watchlist: [], tsf_alerted: {}, tsf_zip: '78725', tsf_autoRefresh: true, tsf_refreshSec: 5 }, function (s) {
        if (s && Array.isArray(s.tsf_watchlist)) state.watchlist = s.tsf_watchlist;
        if (s && s.tsf_alerted && typeof s.tsf_alerted === 'object') alerted = s.tsf_alerted;
        autoRefreshEnabled = !s || s.tsf_autoRefresh !== false;
        currentRefreshSec = (s && s.tsf_refreshSec) || 5;
        testMode = isTestZip(s && s.tsf_zip);
        if (testMode) console.log('[TeslaInStockFinder] TEST MODE (zip 00000): alert cooldown disabled — every poll re-alerts watched cars');
        buildUI();
        document.addEventListener('tsf-inv-updated', refresh);
        refresh();
        scheduleNextPoll();
        // Data may load a beat after idle — retry a few times (one-shot).
        [1000, 3000, 6000, 12000].forEach(function (ms) { setTimeout(refresh, ms); });
        // Block check: if after all retries the page has NO inventory and
        // does not look like a real Tesla inventory page (no __NEXT_DATA__,
        // no empty-state text), it's probably a challenge/blocked page →
        // ask the background to clear cookies + reload (the proven fix).
        setTimeout(function () {
          if (state.inv) { maybeConfirmRecovery(); return; }
          if (looksLikeInventoryPage()) { maybeConfirmRecovery(); return; } // real page, just empty
          if (document.readyState !== 'complete') return; // still loading
          reportBlocked('no inventory page after retries (challenge/blocked?)');
        }, 13500);
        // While the tab is open, keep re-reading (the alarm-driven reload is
        // the real refresh; this just picks up late-arriving data).
        setInterval(function () { if (state.inv) refresh(); }, 25000);
        try {
          chrome.storage.onChanged.addListener(function (changes, area) {
            if (area !== 'local') return;
            if (changes.tsf_watchlist && Array.isArray(changes.tsf_watchlist.newValue)) {
              state.watchlist = changes.tsf_watchlist.newValue;
              contextAlerted = {}; // allow newly added filter to alert immediately on current page
              render();
              if (state.inv) diffAndAlert(state.inv.vehicles);
            }
            if (changes.tsf_zip) {
              testMode = isTestZip(changes.tsf_zip.newValue);
              if (testMode && state.inv) {
                contextAlerted = {};
                diffAndAlert(state.inv.vehicles);
              }
            }
            if (changes.tsf_autoRefresh || changes.tsf_refreshSec) {
              if (changes.tsf_autoRefresh) autoRefreshEnabled = changes.tsf_autoRefresh.newValue !== false;
              if (changes.tsf_refreshSec) currentRefreshSec = changes.tsf_refreshSec.newValue || 5;
              scheduleNextPoll();
            }
          });
        } catch (e) { /* storage unavailable */ }
      });
    } catch (e) {
      buildUI();
      refresh();
    }
    console.log('[TeslaInStockFinder] active on', location.href);
  }

  if (!window.__TSF_HOOKED) {
    // Fallback: the document_start interceptor (interceptor.js) did not run.
    installFetchInterceptor();
    installXhrInterceptor();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
