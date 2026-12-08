/* background.js — MV3 service worker:
 *   - desktop notifications for new in-stock cars
 *   - phone push via ntfy.sh (private topic, no account needed)
 *   - auto-refresh (user's seconds setting, 5–600s): a chrome.alarms alarm
 *     RELOADS each open tesla.com inventory tab — a full browser refresh is
 *     the user's preferred, most reliable mechanism, and the alarm fires
 *     even when the tab is backgrounded/frozen.
 *   - block recovery: when content.js reports tesla.com blocked the session
 *     (no inventory page after a load), clear ALL tesla.com cookies (the
 *     proven manual fix) and reload the tab. NO cooldown — every confirmed
 *     block gets a fresh cookie clear + reload.
 */
'use strict';

var REFRESH_ALARM = 'tsf-refresh';
var MIN_REFRESH_SEC = 5;                     // popup floor (Chrome clamps unpacked alarms to ~6s)
var MAX_REFRESH_SEC = 600;
var RECOVERY_CONFIRM_MS = 5 * 60 * 1000;     // window in which a fresh load can confirm success

function clampRefreshSec(sec) {
  var n = parseInt(sec, 10);
  if (!isFinite(n) || n < MIN_REFRESH_SEC) n = MIN_REFRESH_SEC;
  if (n > MAX_REFRESH_SEC) n = MAX_REFRESH_SEC;
  return n;
}

function randTopic() {
  var chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  var s = '';
  for (var i = 0; i < 10; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return 'tsf-' + s;
}

// (Re)creates the refresh alarm to match the user's seconds setting, or
// clears it when auto-refresh is off.
function ensureAlarm() {
  chrome.storage.local.get({ tsf_autoRefresh: true, tsf_refreshSec: 5 }, function (s) {
    if (s.tsf_autoRefresh === false) {
      chrome.alarms.clear(REFRESH_ALARM);
      return;
    }
    chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: clampRefreshSec(s.tsf_refreshSec) / 60 });
  });
}

chrome.runtime.onInstalled.addListener(function () {
  chrome.storage.local.get({
    tsf_alerts: true,
    tsf_watchlist: [],
    tsf_phone: null,
    tsf_autoRefresh: true,
    tsf_refreshSec: 5,
    tsf_zip: ''
  }, function (s) {
    var patch = {
      tsf_alerts: s.tsf_alerts !== false,
      tsf_watchlist: Array.isArray(s.tsf_watchlist) ? s.tsf_watchlist : [],
      tsf_autoRefresh: s.tsf_autoRefresh !== false
    };
    if (!s.tsf_phone || !s.tsf_phone.topic) {
      patch.tsf_phone = { enabled: true, topic: randTopic() };
    }
    if (!s.tsf_refreshSec) patch.tsf_refreshSec = 5;
    if (!s.tsf_zip) patch.tsf_zip = '78725';
    chrome.storage.local.set(patch);
  });
  ensureAlarm();
});

chrome.runtime.onStartup.addListener(ensureAlarm);

// Popup edits (refresh seconds / toggle) take effect without a restart.
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === 'local' && (changes.tsf_refreshSec || changes.tsf_autoRefresh)) ensureAlarm();
});

// ---- auto-refresh: direct in-page API poll (with reload fallback) ----
// Sends tsf_pollNow to each open inventory tab so the content script triggers
// a lightweight single-request API fetch inside the page's MAIN world (even
// when the tab is in the background). Falls back to chrome.tabs.reload only if
// the content script does not respond (e.g. tab is on an error/block page).
chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name !== REFRESH_ALARM) return;
  chrome.storage.local.get({ tsf_autoRefresh: true, tsf_recovery: null }, function (s) {
    if (s.tsf_autoRefresh === false) return;
    var rec = s.tsf_recovery;
    if (rec && rec.lastResult === 'pending' && (rec.streak || 0) >= 2) {
      var waitMs = recoveryBackoffMs(rec.streak);
      if (Date.now() - (rec.lastAttempt || 0) < waitMs) return;
    }
    chrome.tabs.query({ url: ['https://www.tesla.com/inventory/*'] }, function (tabs) {
      (tabs || []).forEach(function (t) {
        chrome.tabs.sendMessage(t.id, { type: 'tsf_pollNow' }, function (resp) {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            chrome.tabs.reload(t.id);
          }
        });
      });
    });
  });
});

// ---- block recovery: clear tesla.com cookies + reload (the proven fix) ----
// Prevents notification spam:
//   - Attempt #1 in a block incident pushes "TESLA BLOCKED - recovering"
//   - Attempt #2 retries silently
//   - Attempt #3 pushes ONE "STILL BLOCKED - backing off retries" alert
//   - Attempts #4+ retry with backoff and send ZERO notifications until recovered
//   - First healthy load resets the streak and pushes "RECOVERED"
var MAX_BLOCK_PUSH_STREAK = 3;

function recoveryBackoffMs(streak) {
  if (!streak || streak <= 1) return 15000; // 15s floor so one load can't double-trigger
  if (streak === 2) return 30000;          // 30s before 2nd retry
  if (streak === 3) return 60000;          // 60s before 3rd retry
  // 2m, 4m, capped at 5m for persistent IP/Akamai blocks
  return Math.min(300000, 60000 * Math.pow(2, Math.min(streak - 3, 4)));
}

function freshRecovery(now) {
  return { count: 0, streak: 0, start: now, lastAttempt: 0, lastResult: null };
}

function cookieRemovalUrl(c) {
  var host = String((c && c.domain) || 'www.tesla.com').replace(/^\./, '');
  var path = (c && c.path) || '/';
  return ((c && c.secure) ? 'https://' : 'http://') + host + path;
}

function clearTeslaCookies(done) {
  if (typeof chrome.cookies === 'undefined' || typeof chrome.cookies.getAll !== 'function' || typeof chrome.cookies.remove !== 'function') {
    done(new Error('chrome.cookies API unavailable'));
    return;
  }
  // Query all cookies and filter any domain ending in tesla.com (catches
  // .tesla.com, www.tesla.com, auth.tesla.com, and partitioned cookies).
  chrome.cookies.getAll({}, function (list) {
    if (chrome.runtime.lastError) {
      console.warn('[TSF] cookies.getAll failed: ' + chrome.runtime.lastError.message);
    }
    var cookies = (Array.isArray(list) ? list : []).filter(function (c) {
      return c && c.domain && /(^|\.)tesla\.com$/i.test(c.domain);
    });
    if (!cookies.length) {
      done(null, 0);
      return;
    }
    var remaining = cookies.length;
    var removed = 0;
    var finishOne = function () {
      remaining--;
      if (remaining <= 0) done(null, removed);
    };
    cookies.forEach(function (c) {
      try {
        var details = {
          url: cookieRemovalUrl(c),
          name: c.name
        };
        if (c.storeId) details.storeId = c.storeId;
        if (c.partitionKey) details.partitionKey = c.partitionKey;
        chrome.cookies.remove(details, function (res) {
          if (!chrome.runtime.lastError && res) removed++;
          finishOne();
        });
      } catch (e) {
        console.warn('[TSF] cookie.remove threw for ' + (c && c.name) + ': ' + (e && e.message));
        finishOne();
      }
    });
  });
}

function doRecovery(reason, isManualTest, onDone) {
  chrome.storage.local.get({ tsf_recovery: null }, function (s) {
    var rec = (s.tsf_recovery && typeof s.tsf_recovery.count === 'number')
      ? s.tsf_recovery : freshRecovery(Date.now());
    var now = Date.now();
    var streak = (rec.lastResult === 'pending' && typeof rec.streak === 'number') ? rec.streak : 0;

    // Enforce backoff across tab reloads (unless user clicked "Test block recovery" in popup).
    if (!isManualTest && rec.lastResult === 'pending' && rec.lastAttempt) {
      var minWait = recoveryBackoffMs(streak);
      if (now - rec.lastAttempt < minWait) {
        console.log('[TSF] block report ignored (in recovery backoff for ' +
          Math.ceil((minWait - (now - rec.lastAttempt)) / 1000) + 's; streak=' + streak + ')');
        if (onDone) onDone({ ok: false, throttled: true });
        return;
      }
    }

    rec.count++;
    rec.streak = isManualTest ? 1 : (streak + 1);
    rec.lastAttempt = now;
    rec.lastResult = 'pending';

    chrome.storage.local.set({ tsf_recovery: rec }, function () {
      console.log('[TSF] blocked (' + (reason || '?') + ') → clearing tesla.com cookies + storage (streak #' +
        rec.streak + ', total #' + rec.count + ')');

      // Tell open inventory tabs to clear localStorage + sessionStorage before reload
      chrome.tabs.query({ url: ['https://www.tesla.com/inventory/*'] }, function (tabs) {
        (tabs || []).forEach(function (t) {
          try { chrome.tabs.sendMessage(t.id, { type: 'tsf_clearStorage' }, function () {}); } catch (e) {}
        });

        clearTeslaCookies(function (err, removedCount) {
          if (err) {
            console.error('[TSF] ' + err.message + ' — reload the extension on chrome://extensions');
            rec.lastResult = 'failed';
            chrome.storage.local.set({ tsf_recovery: rec });
            if (rec.streak === 1 || isManualTest) {
              pushRecoveryStatus('clearFailed', rec.streak, err.message, 0);
            }
            if (onDone) onDone({ ok: false, error: err.message });
            return;
          }

          // Only push on attempt #1 (initial block) and attempt #3 (persistent block warning).
          if (isManualTest || rec.streak === 1) {
            pushRecoveryStatus('attempt', rec.streak, reason, removedCount);
          } else if (rec.streak === MAX_BLOCK_PUSH_STREAK) {
            pushRecoveryStatus('failed', rec.streak, reason, removedCount);
          }

          console.log('[TSF] cleared ' + removedCount + ' tesla.com cookie(s); reloading inventory tab(s)');
          (tabs || []).forEach(function (t) { chrome.tabs.reload(t.id); });
          if (onDone) onDone({ ok: true, removedCookies: removedCount });
        });
      });
    });
  });
}

// Content script reports the first successful refresh after a recovery attempt.
function confirmRecoveryOk() {
  chrome.storage.local.get({ tsf_recovery: null }, function (s) {
    var rec = s && s.tsf_recovery;
    if (!rec || rec.lastResult !== 'pending') return;
    var streak = rec.streak || 1;
    rec.lastResult = 'ok';
    rec.streak = 0;
    chrome.storage.local.set({ tsf_recovery: rec });
    console.log('[TSF] recovery confirmed after ' + streak + ' attempt(s): fresh session OK');
    pushRecoveryStatus('recovered', streak);
  });
}

// ---- formatting + alert dispatch ----

function fmtPrice(c) {
  if (typeof c.priceNum === 'number' && isFinite(c.priceNum)) {
    return '$' + c.priceNum.toLocaleString('en-US');
  }
  return (c.price != null && c.price !== '') ? String(c.price) : '';
}

function capFirst(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function specLine(c) {
  var spec = [];
  if (c.color) spec.push(capFirst(c.color));
  if (c.seats) spec.push(c.seats + ' seats');
  if (c.type === 'demo') spec.push('Demo ~' + (c.miles || 0) + ' mi');
  else if (c.type === 'new') spec.push('New vehicle');
  return spec.join(' · ');
}

function carTitle(c) {
  // Title carries model + config + price; body is the bare URL (see pushNtfy).
  // ASCII only: Title is an HTTP header — fetch throws on chars > 255 (em dash etc).
  var spec = specLine(c);
  var base = (c.model || 'Tesla') + (c.trim ? ' ' + c.trim : '') + ' - ' + fmtPrice(c);
  return spec ? base + ' · ' + spec : base;
}

function carLink(c, pageUrl) {
  // Exact vehicle order page; build from VIN if needed; inventory page as last resort.
  if (c && c.orderUrl) return c.orderUrl;
  if (c && c.vin && /^[A-Z0-9_]{8,}$/i.test(c.vin)) {
    return 'https://www.tesla.com/my/order/' + c.vin +
      (c.type === 'new' ? '?titleStatus=new&redirect=no' : '?redirect=no') + '#overview';
  }
  if (c && c.url && /\/order\//i.test(c.url)) return c.url;
  return pageUrl || (c && c.url) || '';
}

function pushNtfy(topic, title, body, priority, tag) {
  // ntfy app rule: tapping a notification opens the URL in the browser ONLY
  // when the body is a bare URL. Multi-line bodies get copied to clipboard.
  if (!topic || !body) return Promise.resolve(false);
  // Title is an HTTP header: Latin-1 only. fetch() throws on any char > 255
  // (e.g. em dash U+2014) and the whole push is lost — strip such chars.
  title = String(title || '').replace(/[^\x00-\xFF]/g, '-');
  var req;
  try {
    req = fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
      method: 'POST',
      body: String(body),
      headers: {
        'Title': title,
        'Tag': tag || 'car',
        'Priority': priority || 'max' // immediate delivery on Android even under battery savings
      }
    });
  } catch (e) {
    return Promise.resolve(false);
  }
  return req.then(function (res) { return res.ok; }, function () { return false; });
}

// Status push to the user's phone (block/recovery lifecycle).
function pushStatus(title, body, priority, tag) {
  chrome.storage.local.get({ tsf_phone: null }, function (s) {
    var phone = s.tsf_phone;
    if (!phone || phone.enabled === false || !phone.topic) {
      console.log('[TSF] status push skipped (no phone topic): ' + title);
      return;
    }
    pushNtfy(phone.topic, title, body, priority, tag);
  });
}

// Phone push for the block/recovery lifecycle (requirement: the user must be
// told when the site blocks, and whether recovery worked, without spamming).
function pushRecoveryStatus(kind, count, reason, removedCookies) {
  var r = reason || 'unknown';
  var cookieNote = (typeof removedCookies === 'number')
    ? ('Cleared ' + removedCookies + ' tesla.com cookie' + (removedCookies === 1 ? '' : 's') + ' + page storage & reloading.')
    : 'Cleared tesla.com cookies + page storage & reloading.';
  if (kind === 'attempt') {
    pushStatus('TESLA BLOCKED - recovering',
      'Blocked: ' + r + '. ' + cookieNote + ' Will notify you when recovered.',
      'max', 'warning');
  } else if (kind === 'failed') {
    pushStatus('STILL BLOCKED - backing off retries (attempt #' + count + ')',
      cookieNote + ' Still blocked after ' + count + ' attempts (' + r + '). Backing off reload rate and silencing further block alerts until recovered.',
      'default', 'error');
  } else if (kind === 'clearFailed') {
    pushStatus('RECOVERY FAILED - could not clear cookies (' + r + ')',
      'Reload the extension on chrome://extensions so the cookies permission takes effect.',
      'max', 'error');
  } else if (kind === 'recovered') {
    pushStatus('RECOVERED - tesla.com polling resumed',
      'Fresh session works again (after ' + count + ' attempt' + (count === 1 ? '' : 's') + '). Watching for in-stock cars.',
      'high', 'success');
  }
}

// ONE push per matching vehicle, each with its own order-page link.
function handleNewInStock(cars, pageUrl) {
  var list = (cars || []).slice(0, 5);
  if (!list.length) return;
  chrome.storage.local.get({ tsf_alerts: true, tsf_phone: null }, function (s) {
    if (s.tsf_alerts === false) return;
    var phone = s.tsf_phone;
    list.forEach(function (c) {
      var title = carTitle(c);
      var link = carLink(c, pageUrl);
      var spec = specLine(c);

      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icon48.png',
        title: title,
        message: [spec, link].filter(Boolean).join('\n'),
        priority: 2
      });

      if (phone && phone.enabled !== false && phone.topic) {
        pushNtfy(phone.topic, title, link);
      }
    });
  });
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === 'tsf_newInStock') {
    handleNewInStock(msg.cars, msg.pageUrl);
    sendResponse({ ok: true });
    return;
  }
  if (msg && msg.type === 'tsf_blocked') {
    doRecovery(msg.reason);
    sendResponse({ ok: true });
    return;
  }
  if (msg && msg.type === 'tsf_recoveryResult') {
    if (msg.ok) confirmRecoveryOk();
    sendResponse({ ok: true });
    return;
  }
  if (msg && msg.type === 'tsf_testRecovery') {
    doRecovery('manual test', true, function (res) {
      sendResponse(res || { ok: true });
    });
    return true; // respond async after cookie clear completes
  }
  if (msg && msg.type === 'tsf_testPush') {
    chrome.storage.local.get({ tsf_phone: null }, function (s) {
      var p = s.tsf_phone;
      if (p && p.enabled !== false && p.topic) {
        // Mirror the real alert format: title = full config, body = BARE order
        // URL so the ntfy app opens it in the browser on tap.
        pushNtfy(p.topic,
          'Model Y Premium All-Wheel Drive - $49,790 (sample) · White · 7 seats · New vehicle',
          'https://www.tesla.com/my/order/7SAY238_5e4c74024c3a934b77dfeec53346faa0?titleStatus=new&redirect=no#overview')
        .then(function (ok) {
          sendResponse({ ok: ok });
        });
      } else {
        sendResponse({ ok: false });
      }
    });
    return true; // respond async
  }
  if (msg && msg.type === 'tsf_ping') {
    sendResponse({ ok: true, from: 'tsf-background' });
    return;
  }
  return undefined;
});
