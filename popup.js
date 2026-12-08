/* popup.js — toolbar popup: alerts toggle, watchlist, quick actions. */
'use strict';

var ALERTS_KEY = 'tsf_alerts';
var WL_KEY = 'tsf_watchlist';
var LAST_KEY = 'tsf_lastSeen';

function $(id) { return document.getElementById(id); }

document.addEventListener('DOMContentLoaded', function () {
  chrome.storage.local.get({
    [ALERTS_KEY]: true,
    [WL_KEY]: [],
    [LAST_KEY]: null,
    tsf_autoRefresh: true,
    tsf_refreshSec: 5,
    tsf_phone: null
  }, function (s) {
    // Alerts toggle
    $('alerts').checked = s[ALERTS_KEY] !== false;
    $('alerts').addEventListener('change', function () {
      chrome.storage.local.set({ [ALERTS_KEY]: $('alerts').checked });
    });

    // Auto-refresh toggle + editable period in seconds (5–600; the background
    // alarm does a full browser refresh of the inventory tab)
    $('autoRefresh').checked = s.tsf_autoRefresh !== false;
    $('autoRefresh').addEventListener('change', function () {
      chrome.storage.local.set({ tsf_autoRefresh: $('autoRefresh').checked });
    });
    $('refreshSec').value = s.tsf_refreshSec || 5;
    var saveRefreshSec = function () {
      var v = parseInt($('refreshSec').value, 10);
      if (!isFinite(v) || v < 5) v = 5;
      if (v > 600) v = 600;
      $('refreshSec').value = v;
      chrome.storage.local.set({ tsf_refreshSec: v });
    };
    $('refreshSec').addEventListener('change', saveRefreshSec);
    $('refreshSec').addEventListener('blur', saveRefreshSec);
    $('refreshSec').addEventListener('keydown', function (e) { if (e.key === 'Enter') saveRefreshSec(); });

    // Phone (ntfy) topic + actions — topic is user-editable so it can never
    // silently drift out of sync with the phone/Mac subscriptions.
    var topic = (s.tsf_phone && s.tsf_phone.topic) || '';
    $('topic').value = topic;
    $('copyTopic').addEventListener('click', function () {
      var v = $('topic').value.trim();
      if (navigator.clipboard && v) navigator.clipboard.writeText(v);
    });
    $('saveTopic').addEventListener('click', function () {
      var v = $('topic').value.trim().toLowerCase().replace(/\s+/g, '');
      if (!v) return;
      $('topic').value = v;
      chrome.storage.local.set({ tsf_phone: { enabled: true, topic: v } });
      $('saveTopic').textContent = 'Saved ✓';
      setTimeout(function () { $('saveTopic').textContent = 'Save topic'; }, 1500);
    });
    $('testPush').addEventListener('click', function () {
      chrome.runtime.sendMessage({ type: 'tsf_testPush' }, function (r) {
        var t;
        if (chrome.runtime.lastError || !r) t = 'BG dead — reload ext';
        else if (r.ok) t = 'Sent ✓';
        else t = 'SEND FAILED';
        $('testPush').textContent = t;
        setTimeout(function () { $('testPush').textContent = 'Send test push'; }, 3000);
      });
    });

    // Exercise the real block-recovery path end-to-end (push + cookie clear
    // + reload + "recovered" push). Costs a tesla.com re-login if signed in.
    $('testRecovery').addEventListener('click', function () {
      chrome.runtime.sendMessage({ type: 'tsf_testRecovery' }, function (r) {
        var t;
        if (chrome.runtime.lastError || !r) t = 'BG dead — reload ext';
        else if (r.ok) t = 'Cleared ' + (r.removedCookies || 0) + ' cookies + reloaded ✓';
        else t = 'Recovery error: ' + (r.error || 'failed');
        $('testRecovery').textContent = t;
        setTimeout(function () {
          $('testRecovery').textContent = 'Test block recovery (clears tesla.com cookies + reloads tab)';
        }, 4000);
      });
    });

    // Last seen snapshot
    var last = s[LAST_KEY];
    if (last && last.ts) {
      var d = new Date(last.ts);
      $('lastSeen').textContent = last.count + ' in stock · ' + last.total + ' total · ' + d.toLocaleTimeString();
    } else {
      $('lastSeen').textContent = 'No data yet — open the inventory page.';
    }

    renderWL(s[WL_KEY] || []);

    $('wlAddBtn').addEventListener('click', addWatch);

    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area === 'local' && changes[WL_KEY]) {
        renderWL(changes[WL_KEY].newValue || []);
      }
    });

    // Configurable zip (default 78725 = Austin, TX; 00000 = all new inventory for testing)
    chrome.storage.local.get({ tsf_zip: '78725' }, function (z) {
      $('zip').value = z.tsf_zip || '78725';
    });
    var saveZip = function () {
      var v = String($('zip').value || '').replace(/[^\d]/g, '');
      if (!v) v = '78725';
      $('zip').value = v;
      chrome.storage.local.set({ tsf_zip: v });
      return v;
    };
    $('zip').addEventListener('change', saveZip);
    $('zip').addEventListener('blur', saveZip);
    $('zip').addEventListener('keydown', function (e) { if (e.key === 'Enter') saveZip(); });

    $('openInv').addEventListener('click', function () {
      var inputZip = saveZip();
      chrome.storage.local.get({ tsf_zip: '78725', [WL_KEY]: [] }, function (z) {
        var zip = inputZip || z.tsf_zip || '78725';
        var trimParam = buildTrimQueryParam(z[WL_KEY] || [], $('wlTrim') ? $('wlTrim').value : '');
        var url = 'https://www.tesla.com/inventory/new/my?arrangeby=plh&zip=' + encodeURIComponent(zip) +
          (trimParam ? '&TRIM=' + trimParam : '');
        chrome.tabs.create({ url: url });
      });
    });

    $('reload').addEventListener('click', function () {
      chrome.tabs.query({ url: 'https://www.tesla.com/inventory/*' }, function (tabs) {
        if (tabs && tabs[0]) chrome.tabs.reload(tabs[0].id);
      });
    });
  });
});

var TRIM_TO_CODE = {
  'premium all wheel drive': 'MY_PR_AWD',
  'my pr awd': 'MY_PR_AWD',
  'premium rear wheel drive': 'MY_PR_RWD',
  'my pr rwd': 'MY_PR_RWD',
  'all wheel drive': 'MY_AWD',
  'my awd': 'MY_AWD',
  'rear wheel drive': 'MY_RWD',
  'my rwd': 'MY_RWD',
  'long range all wheel drive': 'LRAWD',
  'long range rear wheel drive': 'LRRWD',
  'performance': 'PAWD'
};

function buildTrimQueryParam(watchlist, fallbackTrim) {
  var codes = [];
  (watchlist || []).forEach(function (w) {
    var t = (w && typeof w === 'object' && w.trim) ? String(w.trim).toLowerCase().trim() : '';
    var code = TRIM_TO_CODE[t];
    if (code && codes.indexOf(code) === -1) codes.push(code);
  });
  if (!codes.length && fallbackTrim) {
    var fb = TRIM_TO_CODE[String(fallbackTrim).toLowerCase().trim()];
    if (fb) codes.push(fb);
  }
  return codes.join(',');
}

function sameWatch(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return a.v === 2 && b.v === 2 &&
    (a.model || '') === (b.model || '') &&
    (a.trim || '') === (b.trim || '') &&
    (a.color || '') === (b.color || '') &&
    String(a.seats || '') === String(b.seats || '') &&
    (a.type || '') === (b.type || '');
}

// Render a watch entry (v2 spec object or legacy string) as readable text.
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

function renderWL(list) {
  var ul = $('wl');
  ul.textContent = '';
  $('wlEmpty').style.display = list.length ? 'none' : 'block';

  list.forEach(function (entry, idx) {
    var li = document.createElement('li');
    var span = document.createElement('span');
    span.textContent = watchLabel(entry);
    var btn = document.createElement('button');
    btn.textContent = '×';
    btn.title = 'Remove';
    btn.addEventListener('click', function () {
      var next = list.slice();
      next.splice(idx, 1);
      chrome.storage.local.set({ [WL_KEY]: next });
      renderWL(next);
    });
    li.appendChild(span);
    li.appendChild(btn);
    ul.appendChild(li);
  });
}

function addWatch() {
  var entry = {
    v: 2,
    model: $('wlModel').value,
    trim: $('wlTrim').value,
    color: $('wlColor').value,
    seats: $('wlSeats').value,
    type: $('wlType').value,
    miles: 0
  };
  chrome.storage.local.get({ [WL_KEY]: [] }, function (s) {
    var list = Array.isArray(s[WL_KEY]) ? s[WL_KEY] : [];
    var exists = list.some(function (w) { return sameWatch(w, entry); });
    if (!exists) list.push(entry);
    chrome.storage.local.set({ [WL_KEY]: list });
    renderWL(list);
  });
}
