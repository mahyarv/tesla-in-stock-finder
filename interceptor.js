/* interceptor.js — runs at document_start in world: MAIN, BEFORE Tesla's page
 * code fires its inventory XHR/fetch. Hooks window.fetch and XMLHttpRequest,
 * parses JSON responses, inspects React Fiber props on rendered cards when
 * needed, and publishes the extracted inventory to document.documentElement
 * (data-tsf-inv) so content.js (in the ISOLATED world) gets every vehicle's
 * real VIN and direct orderUrl.
 */
(function () {
  'use strict';
  if (window.__TSF_HOOKED) return;
  window.__TSF_HOOKED = true;

  var P = (typeof InventoryParser !== 'undefined') ? InventoryParser : null;
  if (!P) {
    console.error('[TeslaInStockFinder] inventory-parser.js did not load; interception disabled.');
    return;
  }

  var lastPublishedJson = '';

  function isAuthoritativeInv(inv) {
    if (!inv || !inv.total || !Array.isArray(inv.vehicles)) return false;
    return inv.vehicles.some(function (c) {
      return !!(c && c.vin && c.tier && c.tier !== 'unknown');
    });
  }

  function publishInv(inv, notify) {
    if (!isAuthoritativeInv(inv)) return false;
    window.__TSF_FETCH_INV = inv;
    window.__TSF_LAST_GOOD = Date.now();
    try {
      var json = JSON.stringify(inv);
      if (json !== lastPublishedJson) {
        lastPublishedJson = json;
        if (document.documentElement) {
          document.documentElement.setAttribute('data-tsf-inv', json);
        }
        if (notify) {
          document.dispatchEvent(new Event('tsf-inv-updated'));
        }
      }
    } catch (e) {}
    return true;
  }

  function ingest(data, source, notify) {
    if (!data || typeof data !== 'object') return false;
    var inv = null;
    try { inv = P.extractInventory(data, source); } catch (e) { inv = null; }
    if (inv && isAuthoritativeInv(inv)) {
      publishInv(inv, notify !== false);
      console.log('[TSF-POLL] interceptor: page served live inventory from ' + source +
        ' — ' + inv.total + ' vehicles (' + inv.inStockCount + ' in stock)');
      return true;
    }
    return false;
  }

  // ---- React Fiber VIN Stamper (MAIN world → DOM attributes) ----
  // Walks React Fiber props/state on DOM elements to find Tesla VINs
  // (e.g. 7SAY238_5e4c...) and stamps data-tsf-vin onto the DOM nodes so
  // scrapeDOM() in content.js can build the exact vehicle order URL.
  var TESLA_VIN_RE = /^(?:7S[A-Z0-9]|5YJ)[A-Z0-9_]{8,}$/i;

  function findVinString(obj, depth, seen) {
    if (!obj || typeof obj !== 'object' || depth > 5) return '';
    if (seen.indexOf(obj) !== -1) return '';
    seen.push(obj);

    var direct = obj.VIN || obj.vin || obj.vinNumber;
    if (typeof direct === 'string' && /^[A-Z0-9_]{8,}$/i.test(direct)) return direct;

    var keys;
    try { keys = Object.keys(obj); } catch (e) { return ''; }
    for (var i = 0; i < Math.min(keys.length, 35); i++) {
      var k = keys[i];
      if (k === 'children' || k === 'return' || k === 'sibling' || k === 'stateNode' ||
          k === 'alternate' || k === '_owner' || k === '_store') continue;
      var val;
      try { val = obj[k]; } catch (e) { continue; }
      if (typeof val === 'string' && TESLA_VIN_RE.test(val)) {
        return val;
      }
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        var subVin = findVinString(val, depth + 1, seen);
        if (subVin) return subVin;
      }
    }
    return '';
  }

  function scanMainWorld() {
    try {
      if (!window.__TSF_FETCH_INV && window.__NEXT_DATA__) ingest(window.__NEXT_DATA__, 'next_data', false);
    } catch (e) {}

    if (!document.body) return;
    var nodes = document.body.querySelectorAll('article, [class*="card"], [class*="result"], section, div');
    var maxNodes = Math.min(nodes.length, 800);

    for (var i = 0; i < maxNodes; i++) {
      var node = nodes[i];
      if (node.getAttribute('data-tsf-vin')) continue;
      var keys;
      try { keys = Object.keys(node); } catch (e) { continue; }
      var fiberKey = null;
      var propsKey = null;
      for (var k = 0; k < keys.length; k++) {
        if (keys[k].indexOf('__reactFiber$') === 0 || keys[k].indexOf('__reactInternalInstance$') === 0) {
          fiberKey = keys[k];
        } else if (keys[k].indexOf('__reactProps$') === 0) {
          propsKey = keys[k];
        }
      }
      var seen = [];
      if (propsKey && node[propsKey]) {
        var pVin = findVinString(node[propsKey], 0, seen);
        if (pVin) {
          try { node.setAttribute('data-tsf-vin', pVin); } catch (e) {}
          continue;
        }
      }
      if (fiberKey && node[fiberKey]) {
        var cur = node[fiberKey];
        for (var up = 0; cur && up < 10; up++, cur = cur.return) {
          var mp = cur.memoizedProps;
          if (mp && typeof mp === 'object') {
            var fVin = findVinString(mp, 0, seen);
            if (fVin) {
              try { node.setAttribute('data-tsf-vin', fVin); } catch (e) {}
              break;
            }
          }
        }
      }
    }
  }

  // Synchronous scan requested by content.js — NEVER dispatches tsf-inv-updated
  // (avoids synchronous event recursion).
  document.addEventListener('tsf-request-scan', function () {
    if (window.__TSF_FETCH_INV) publishInv(window.__TSF_FETCH_INV, false);
    scanMainWorld();
  });

  function isInventoryApiUrl(url, data) {
    if (url && /inventory[-_\/](?:api|results)|api\/v\d+\/inventory/i.test(url)) return true;
    if (data && typeof data === 'object' && ('total_matches_found' in data || Array.isArray(data.results) || Array.isArray(data.exact))) {
      return true;
    }
    return false;
  }

  function publishEmptyPoll() {
    var emptyInv = {
      vehicles: [],
      inStock: [],
      visible: [],
      total: 0,
      inStockCount: 0,
      visibleCount: 0,
      source: 'api-poll',
      detectedAt: Date.now()
    };
    window.__TSF_FETCH_INV = emptyInv;
    window.__TSF_LAST_GOOD = Date.now();
    try {
      var json = JSON.stringify(emptyInv);
      lastPublishedJson = json;
      if (document.documentElement) {
        document.documentElement.setAttribute('data-tsf-inv', json);
      }
      document.dispatchEvent(new Event('tsf-inv-updated'));
    } catch (e) {}
  }

  function publishPollStatus(st) {
    try {
      if (document.documentElement) {
        document.documentElement.setAttribute('data-tsf-poll-status', JSON.stringify(st));
      }
      document.dispatchEvent(new Event('tsf-poll-status-updated'));
    } catch (e) {}
  }

  // ---- In-page direct API poll (runs in MAIN world using page session) ----
  // Replays the captured request using XMLHttpRequest + the exact headers
  // Tesla's page code set, and does a preventive full-page session refresh
  // after ~22–28 polls so Akamai's _abck sensor token is refreshed before
  // it ages out into a 403.
  var pollInFlight = false;
  var apiPollCount = 0;
  var maxPollsBeforeSessionRefresh = 22 + Math.floor(Math.random() * 7);

  function handlePollJson(reqUrl, data) {
    var inv = null;
    try { inv = P.extractInventory(data, 'api-poll'); } catch (e) { inv = null; }
    if (inv && isAuthoritativeInv(inv)) {
      publishInv(inv, true);
      publishPollStatus({ ts: Date.now(), ok: true, count: inv.inStockCount, total: inv.total, pollNum: apiPollCount });
    } else if (isInventoryApiUrl(reqUrl, data)) {
      publishEmptyPoll();
      publishPollStatus({ ts: Date.now(), ok: true, count: 0, total: 0, pollNum: apiPollCount });
    } else {
      publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, reason: 'unexpected_json' });
    }
  }

  function pollInventoryApi() {
    if (pollInFlight) return;
    var req = window.__TSF_INV_REQ;
    if (!req || !req.url || (req.body != null && typeof req.body !== 'string')) {
      publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, reason: 'no_captured_req' });
      return;
    }
    apiPollCount++;
    if (apiPollCount >= maxPollsBeforeSessionRefresh) {
      publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, reason: 'preventive_session_refresh' });
      return;
    }
    pollInFlight = true;

    try {
      var xhr = new XMLHttpRequest();
      xhr.__tsfInternalPoll = true;
      origOpen.call(xhr, req.method || 'GET', req.url, true);
      xhr.withCredentials = true;
      var hdrs = req.headers || {};
      var hasAccept = false;
      for (var hk in hdrs) {
        if (Object.prototype.hasOwnProperty.call(hdrs, hk) && hdrs[hk] != null) {
          if (hk.toLowerCase() === 'accept') hasAccept = true;
          try { origSetHeader.call(xhr, hk, hdrs[hk]); } catch (e) {}
        }
      }
      if (!hasAccept) {
        try { origSetHeader.call(xhr, 'Accept', 'application/json, text/plain, */*'); } catch (e) {}
      }
      xhr.addEventListener('load', function () {
        pollInFlight = false;
        if (xhr.status === 403 || xhr.status === 429) {
          publishPollStatus({ ts: Date.now(), ok: false, blocked: true, status: xhr.status });
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, status: xhr.status });
          return;
        }
        try {
          var data = JSON.parse(xhr.responseText);
          handlePollJson(req.url, data);
        } catch (e) {
          publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, reason: 'non_json_body' });
        }
      });
      xhr.addEventListener('error', function () {
        pollInFlight = false;
        publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, reason: 'xhr_network_error' });
      });
      origSend.call(xhr, req.body != null ? req.body : null);
    } catch (e) {
      pollInFlight = false;
      publishPollStatus({ ts: Date.now(), ok: false, fallbackReload: true, reason: 'xhr_throw' });
    }
  }

  document.addEventListener('tsf-api-poll', pollInventoryApi);

  document.addEventListener('tsf-clear-page-storage', function () {
    try { window.localStorage.clear(); } catch (e) {}
    try { window.sessionStorage.clear(); } catch (e) {}
  });

  // ---- fetch ----
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function () {
      var input = arguments[0];
      var init = (arguments[1] && typeof arguments[1] === 'object') ? arguments[1] : {};
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      var method = String(init.method || 'GET').toUpperCase();
      var body = (init.body != null) ? init.body : null;
      var promise = origFetch.apply(this, arguments);
      promise.then(function (resp) {
        try {
          resp.clone().json().then(function (data) {
            var ok = ingest(data, 'fetch:' + (url || '?'));
            if (ok || isInventoryApiUrl(url, data)) {
              window.__TSF_INV_REQ = { url: url, method: method, body: body, headers: {}, via: 'fetch' };
            }
          }).catch(function () {});
        } catch (e) { /* non-JSON response */ }
      }).catch(function () {});
      return promise;
    };
  }

  // ---- XMLHttpRequest ----
  var origOpen = XMLHttpRequest.prototype.open;
  var origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__tsfMethod = method;
    this.__tsfUrl = url;
    this.__tsfHeaders = {};
    return origOpen.apply(this, arguments);
  };
  if (typeof origSetHeader === 'function') {
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (this.__tsfHeaders && name) {
        this.__tsfHeaders[String(name)] = String(value);
      }
      return origSetHeader.apply(this, arguments);
    };
  }
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    var self = this;
    if (self.__tsfInternalPoll) {
      return origSend.apply(this, arguments);
    }
    var body = (arguments.length && arguments[0] != null) ? arguments[0] : null;
    this.addEventListener('load', function () {
      var ok = false;
      var data = null;
      try {
        if (self.responseType === 'json') {
          data = self.response;
        } else if ((self.responseType === '' || self.responseType === 'text') && self.responseText) {
          data = JSON.parse(self.responseText);
        }
        if (data) ok = ingest(data, 'xhr');
      } catch (e) { /* not JSON or not inventory */ }
      if (ok || isInventoryApiUrl(self.__tsfUrl || '', data)) {
        window.__TSF_INV_REQ = {
          url: self.__tsfUrl || '',
          method: String(self.__tsfMethod || 'GET').toUpperCase(),
          body: body,
          headers: self.__tsfHeaders || {},
          via: 'xhr'
        };
      }
    });
    return origSend.apply(this, arguments);
  };

  console.log('[TeslaInStockFinder] interceptors installed (document_start)');
})();
