/* inventory-parser.js
 *
 * Pure, framework-free logic that extracts Tesla inventory from the page's
 * embedded JSON (__NEXT_DATA__) or from captured fetch/XHR responses, and
 * classifies each car as in-stock vs to-be-ordered.
 *
 * It intentionally uses defensive, multi-signal field detection because the
 * exact Tesla schema is not guaranteed. The same file loads in a browser
 * content script (attaches to the global scope) and in Node (CommonJS
 * export) so the logic is unit-testable.
 */
(function (global) {
  'use strict';

  // ---------- tiny helpers ----------

  function lower(v) {
    if (v == null) return '';
    if (typeof v === 'object') {
      for (var k = 0; k < ['name', 'label', 'value', 'text', 'title'].length; k++) {
        var key = ['name', 'label', 'value', 'text', 'title'][k];
        if (v[key] != null) return String(v[key]).toLowerCase();
      }
      return '';
    }
    return String(v).toLowerCase();
  }

  function stringValue(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) {
      return v.map(function (x) { return stringValue(x); }).join(', ');
    }
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v === 'object') {
      for (var i = 0; i < ['name', 'label', 'value', 'text', 'title', 'displayName'].length; i++) {
        var k = ['name', 'label', 'value', 'text', 'title', 'displayName'][i];
        if (v[k] != null) return String(v[k]);
      }
      try { return JSON.stringify(v); } catch (e) { return ''; }
    }
    return String(v);
  }

  function pick(obj, keys) {
    if (!obj || typeof obj !== 'object') return undefined;
    // Exact key match first…
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k in obj && obj[k] != null && obj[k] !== '') return obj[k];
    }
    // …then case-insensitive: Tesla's API uses capitalized keys (Price, Model, VIN).
    var wanted = {};
    for (var j = 0; j < keys.length; j++) wanted[keys[j].toLowerCase()] = true;
    for (var key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && wanted[key.toLowerCase()]) {
        if (obj[key] != null && obj[key] !== '') return obj[key];
      }
    }
    return undefined;
  }

  // ---------- candidate field names (broad, defensive) ----------

  var PRICE_KEYS = ['price', 'inventoryPrice', 'purchasePrice', 'totalPrice', 'msrp', 'displayPrice', 'priceWithoutOptions', 'basePrice', 'priceWithOptions', 'salePrice'];
  // Deliberately NO generic 'name' here: Tesla option lists are arrays of
  // {name, price} items that would otherwise look like vehicle rows.
  var MODEL_KEYS = ['model', 'modelDisplayName', 'vehicleName', 'trimName', 'trim', 'badge'];
  var VIN_KEYS = ['vin', 'vinNo', 'vinNumber'];
  var TITLE_KEYS = ['titleStatus', 'titleSubtype'];
  var TRIM_KEYS = ['trimName', 'trim', 'drivetrain', 'badge'];
  var COLOR_KEYS = ['color', 'colorName', 'paint', 'exteriorColor', 'paintName'];
  var STOCK_KEYS = ['stockNumber', 'stock_number', 'stockId', 'hash'];
  var LOC_KEYS = ['location', 'locationName', 'store', 'storeName', 'dealerName', 'siteName', 'city'];
  var DELIVERY_KEYS = ['deliveryEstimate', 'deliveryEstimateShort', 'delivery', 'deliveryDate', 'estimatedDelivery', 'deliveryTime', 'deliveryWindow'];
  var URL_KEYS = ['url', 'link', 'href', 'orderUrl', 'shopUrl', 'purchaseUrl', 'vehicleUrl', 'detailUrl'];
  var STATUS_KEYS = ['stockStatus', 'stock_status', 'status', 'inventoryType', 'availability', 'type'];
  var TBO_FLAG_KEYS = ['toBeOrdered', 'to_be_ordered', 'isToBeOrdered'];

  // Minimum array score to count as a real inventory list. Scoring is driven
  // by the best item (see scoreArray), so this requires at least one item
  // with price + model-or-VIN — filters out nav menus and Tesla's option lists.
  var MIN_VEHICLE_SCORE = 5000;

  function isPriceLike(v) {
    if (typeof v === 'number' && isFinite(v) && v > 1000) return true;
    if (typeof v === 'string') {
      var n = parseFloat(v.replace(/[^0-9.]/g, ''));
      return isFinite(n) && n > 1000;
    }
    return false;
  }

  // How vehicle-like a single object is (0 = no, 10 = definitely a car row).
  function scoreItem(item) {
    if (!item || typeof item !== 'object') return 0;
    var hasPrice = isPriceLike(pick(item, PRICE_KEYS));
    var hasModel = !!stringValue(pick(item, MODEL_KEYS));
    var hasVin = !!stringValue(pick(item, VIN_KEYS));
    var hasTitle = !!pick(item, TITLE_KEYS);
    if (hasPrice && (hasVin || (hasModel && hasTitle))) return 10;
    if (hasPrice && (hasModel || hasVin)) return 5;
    if (hasTitle) return 4;
    if (hasPrice || hasModel || hasVin) return 1;
    return 0;
  }

  // Score how "vehicle-array-like" an array is. Scored by the BEST item, not
  // the count: Tesla's real payload nests long arrays of {name, price} option
  // items inside each car, which would outcount a 2-car list.
  function scoreArray(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return -1;
    var bestItem = -1;
    var sample = arr.slice(0, 25);
    for (var i = 0; i < sample.length; i++) {
      var s = scoreItem(sample[i]);
      if (s > bestItem) bestItem = s;
    }
    if (bestItem < 0) return 0;
    return bestItem * 1000 + Math.min(arr.length, 25);
  }

  // Recursively find the most vehicle-like array in a JSON tree.
  // If a container has sibling vehicle arrays (e.g. Tesla's { exact: [...],
  // approximate: [...], approximateOutside: [...] }), merge them so a small
  // `exact` array isn't dropped in favor of a larger `approximateOutside` array.
  function collectVehicleArrays(node, depth, out) {
    depth = depth || 0;
    if (node == null || depth > 14) return;

    if (Array.isArray(node)) {
      var s = scoreArray(node);
      if (s >= MIN_VEHICLE_SCORE) {
        out.push({ arr: node, score: s });
        return; // don't recurse into option arrays inside each vehicle
      }
    }

    if (node && typeof node === 'object' && !Array.isArray(node)) {
      var keys;
      try { keys = Object.keys(node); } catch (e) { return; }
      for (var i = 0; i < keys.length; i++) {
        try { collectVehicleArrays(node[keys[i]], depth + 1, out); } catch (e) {}
      }
    }
  }

  function findVehicleArray(node, depth) {
    var found = [];
    collectVehicleArrays(node, depth || 0, found);
    if (!found.length) return null;

    var maxTier = -1;
    for (var i = 0; i < found.length; i++) {
      var tier = Math.floor(found[i].score / 1000);
      if (tier > maxTier) maxTier = tier;
    }

    var topArrays = [];
    for (var j = 0; j < found.length; j++) {
      if (Math.floor(found[j].score / 1000) === maxTier) {
        topArrays.push(found[j].arr);
      }
    }
    if (topArrays.length === 1) return topArrays[0];

    var merged = [];
    var seenIds = {};
    for (var a = 0; a < topArrays.length; a++) {
      var arr = topArrays[a];
      for (var k = 0; k < arr.length; k++) {
        var item = arr[k];
        if (!item || typeof item !== 'object') continue;
        var id = stringValue(pick(item, VIN_KEYS)) || stringValue(pick(item, STOCK_KEYS));
        if (id) {
          if (seenIds[id]) continue;
          seenIds[id] = true;
        }
        merged.push(item);
      }
    }
    return merged.length ? merged : topArrays[0];
  }

  // Classify a single car. Returns { tier, immediate }.
  //   tier: 'in_stock' | 'in_stock_lead' | 'used' | 'in_transit' | 'tbo' | 'unknown'
  function classifyStock(raw) {
    // --- Tesla's real schema (verified against the live API, 2026-11-12) ---
    // Buy-now new cars: TitleStatus "NEW" + TitleSubtype ["BRANDNEW"],
    // InTransit false, Odometer 0, PreviouslyRegistered false.
    var tStatus = lower(pick(raw, ['titleStatus', 'title_status']));
    var tSubRaw = pick(raw, ['titleSubtype']);
    var tSub = Array.isArray(tSubRaw) ? tSubRaw.join(' ').toLowerCase() : lower(tSubRaw);

    if (tStatus || tSub) {
      var transit = !!(raw.InTransit != null ? raw.InTransit : raw.IsInTransit);
      if (/(tbo|to_?be_?ordered|preorder|pre-?order|built to order)/.test(tSub) && !/new/.test(tSub)) {
        return { tier: 'tbo', immediate: false, inTransit: transit };
      }
      if (/new/.test(tStatus) || /brandnew|new/.test(tSub)) {
        // Note: Tesla lists InTransit:true vehicles as buy-now "New Vehicle"
        // (or "Demo Vehicle") on the live inventory page with a purchasable VIN.
        return { tier: 'in_stock', immediate: true, inTransit: transit };
      }
      if (/(used|preowned|pre-owned|certified|demo)/.test(tStatus + ' ' + tSub) ||
          raw.PreviouslyRegistered === true || Number(pick(raw, ['odometer'])) > 0) {
        return { tier: 'used', immediate: true, inTransit: transit };
      }
      if (transit) return { tier: 'in_transit', immediate: false, inTransit: true };
      // Unrecognized title values — fall through to text heuristics below.
    }

    // --- generic/textual heuristics (other data shapes) ---
    var status = lower(pick(raw, STATUS_KEYS));
    var delivery = lower(pick(raw, DELIVERY_KEYS));
    var tboFlag = lower(pick(raw, TBO_FLAG_KEYS));

    var neg = /(tobordered|to_be_ordered|to be ordered|\btbo\b|preorder|pre-order|built to order|on order|estimated delivery)/;
    var pos = /(in[_ ]?stock|immediate|ready for immediate|ready now|available now|ready to deliver|ready for delivery)/;
    var hasStock = !!pick(raw, STOCK_KEYS);

    var posHit = pos.test(status) || pos.test(delivery);
    var negHit = neg.test(status) || neg.test(delivery);

    // A clear in-stock positive wins over a negative heuristic.
    if (tboFlag === 'true' || tboFlag === '1') {
      if (posHit) return { tier: 'in_stock', immediate: /(immediate|ready now|available now|ready for)/.test(status + ' ' + delivery) };
      return { tier: 'tbo', immediate: false };
    }

    if (negHit && !posHit) return { tier: 'tbo', immediate: false };

    if (posHit) {
      return { tier: 'in_stock', immediate: /(immediate|ready now|available now|ready for)/.test(status + ' ' + delivery) };
    }

    if (hasStock) return { tier: 'in_stock_lead', immediate: false };

    return { tier: 'unknown', immediate: false };
  }

  // Normalize paint names so the same color is ONE value everywhere.
  // Tesla's live data is inconsistent: "WHITE", "quicksilver", and
  // "QUICKSILVER PAINT" (option lists append " Paint") can all mean the
  // same car. Without normalization the panel shows "Quicksilver" and
  // "quicksilver paint" as two different colors.
  function normalizeColor(v) {
    if (v == null) return '';
    var s = String(v).trim();
    s = s.replace(/\s+paint$/i, '');          // strip trailing " Paint"
    s = s.replace(/\s+/g, ' ');
    if (!s) return '';
    // Title-case every word unconditionally (handles ALL_CAPS, lowercase,
    // hyphenated names like "Red Multi-Coat").
    return s.toLowerCase().replace(/(^|\s|-)[a-z]/g, function (c) { return c.toUpperCase(); });
  }

  // Normalize Tesla trim codes (e.g. "MY_PR_AWD", "MY_RWD", "MY_AWD") to
  // human-readable trim names ("Premium All-Wheel Drive", "Rear-Wheel Drive").
  function normalizeTrim(raw, trimVal) {
    var s = String(trimVal || '').trim();
    // If raw has OptionCodeData with group === 'TRIM' and s looks like a code, prefer OptionCodeData name
    if ((!s || /[_$]/.test(s)) && raw && Array.isArray(raw.OptionCodeData)) {
      for (var i = 0; i < raw.OptionCodeData.length; i++) {
        var oc = raw.OptionCodeData[i];
        if (oc && String(oc.group).toUpperCase() === 'TRIM' && oc.name && !/[_$]/.test(oc.name)) {
          return String(oc.name).trim();
        }
      }
    }
    if (!s) return '';
    var u = s.toUpperCase().replace(/[\s\-]+/g, '_');
    if (/(?:^|_)PR_AWD$/.test(u)) return 'Premium All-Wheel Drive';
    if (/(?:^|_)PR_RWD$/.test(u)) return 'Premium Rear-Wheel Drive';
    if (/(?:^|_)LR_?AWD$/.test(u)) return 'Long Range All-Wheel Drive';
    if (/(?:^|_)LR_?RWD$/.test(u)) return 'Long Range Rear-Wheel Drive';
    if (/(?:^|_)(?:PERF|PAWD|P_AWD)$/.test(u)) return 'Performance All-Wheel Drive';
    if (/(?:^|_)AWD$/.test(u)) return 'All-Wheel Drive';
    if (/(?:^|_)RWD$/.test(u)) return 'Rear-Wheel Drive';
    return s;
  }

  // Tesla's short model codes ("my", "m3", …) → display names.
  var MODEL_CODES = {
    'my': 'Model Y', 'm3': 'Model 3', '3': 'Model 3', 'ms': 'Model S',
    'mx': 'Model X', 'cy': 'Cybertruck', 'cybertruck': 'Cybertruck', 'semi': 'Semi'
  };

  function normalizeCar(raw) {
    var price = pick(raw, PRICE_KEYS);

    var model = stringValue(pick(raw, ['model', 'modelDisplayName', 'vehicleName']));
    var code = model.toLowerCase();
    if (MODEL_CODES[code]) model = MODEL_CODES[code];
    else if (!/(model|cyber|semi|tesla)/i.test(model)) model = ''; // junk/trim value — derive below

    var trim = normalizeTrim(raw, stringValue(pick(raw, TRIM_KEYS)));

    var color = normalizeColor(stringValue(pick(raw, COLOR_KEYS)));

    var vin = stringValue(pick(raw, VIN_KEYS));
    var stockNumber = stringValue(pick(raw, STOCK_KEYS)) || vin;
    var year = pick(raw, ['year', 'modelYear']);
    var location = stringValue(pick(raw, LOC_KEYS));
    var delivery = stringValue(pick(raw, DELIVERY_KEYS));

    var url = '';
    var urlRaw = pick(raw, URL_KEYS);
    if (urlRaw) {
      url = String(urlRaw);
      if (url && !/^https?:\/\//i.test(url)) {
        url = 'https://www.tesla.com' + (url.charAt(0) === '/' ? url : '/' + url);
      }
    }

    var priceNum = (typeof price === 'number' ? price : (parseFloat(String(price).replace(/[^0-9.]/g, '')) || 0));
    var cls = classifyStock(raw);
    var inStock = (cls.tier === 'in_stock' || cls.tier === 'in_stock_lead');

    // ---- spec fields for exact-spec watching (seats / miles / new-vs-demo) ----
    var SEAT_WORDS = { five: '5', seven: '7', six: '6', eight: '8', ten: '10', four: '4', two: '2' };
    var seats = '';
    var cabRaw = pick(raw, ['cabinConfig', 'cabin_config']);
    if (cabRaw) {
      var c0 = Array.isArray(cabRaw) ? cabRaw[0] : cabRaw;
      seats = SEAT_WORDS[String(c0).toLowerCase()] || '';
    }
    if (!seats && raw.OptionCodeData && raw.OptionCodeData.length) {
      for (var si = 0; si < raw.OptionCodeData.length; si++) {
        var oc = raw.OptionCodeData[si];
        if (oc && String(oc.group).toUpperCase() === 'REAR_SEATS') {
          var sm = String(oc.name || oc.description || '').match(/\b(two|four|five|six|seven|eight|ten)\b/i);
          if (sm) { seats = SEAT_WORDS[sm[1].toLowerCase()]; break; }
        }
      }
    }

    var miles = Number(pick(raw, ['odometer'])) || 0;

    var tStatusN = lower(pick(raw, ['titleStatus', 'title_status']));
    var tSubRawN = pick(raw, ['titleSubtype']);
    var tSubN = Array.isArray(tSubRawN) ? tSubRawN.join(' ').toLowerCase() : lower(tSubRawN);
    var type = '';
    if (raw.IsDemo === true || /demo/.test(tStatusN) || /demo/.test(tSubN)) type = 'demo';
    else if (/used/.test(tStatusN) || raw.PreviouslyRegistered === true) type = 'used';
    else if (/new/.test(tStatusN) || /new|brandnew/.test(tSubN)) type = 'new';

    // Direct purchase link: /<modelCode>/order/<VIN> (verified format from the live site).
    // Note: real Tesla VINs contain an underscore (e.g. 7SAY238_5e4c…).
    var orderModelCode = (MODEL_CODES[code] && code !== '3' && code !== 'cybertruck') ? code
      : (code === '3' ? 'm3' : (code === 'cybertruck' ? 'cy' : 'my'));
    var orderUrl = '';
    if (vin && /^[A-Z0-9_]{8,}$/i.test(vin)) {
      orderUrl = 'https://www.tesla.com/' + orderModelCode + '/order/' + vin
        + (type === 'new' ? '?titleStatus=new&redirect=no' : '?redirect=no') + '#overview';
    }

    return {
      model: model || (trim ? 'Tesla ' + trim : 'Tesla'),
      trim: trim,
      color: color,
      price: price,
      priceNum: priceNum,
      stockNumber: stockNumber,
      vin: vin,
      location: location,
      delivery: delivery,
      url: url,
      year: year,
      seats: seats,
      miles: miles,
      type: type,
      orderUrl: orderUrl,
      tier: cls.tier,
      immediate: cls.immediate,
      inStock: inStock,
      visibleByDefault: cls.tier !== 'tbo' && cls.tier !== 'in_transit'
    };
  }

  // Main entry: given any JSON blob (page __NEXT_DATA__ or a fetch/XHR body),
  // return a normalized, classified inventory summary or null if nothing
  // vehicle-like was found.
  function extractInventory(data, source) {
    if (!data || typeof data !== 'object') return null;

    var arr;
    try { arr = findVehicleArray(data); } catch (e) { arr = null; }
    if (!arr || !arr.length) return null;

    var vehicles = [];
    for (var i = 0; i < arr.length; i++) {
      var raw = arr[i];
      if (!raw || typeof raw !== 'object') continue;
      var car = normalizeCar(raw);
      if (car) vehicles.push(car);
    }
    if (!vehicles.length) return null;

    var inStock = vehicles.filter(function (c) { return c.inStock; });
    var visible = vehicles.filter(function (c) { return c.visibleByDefault; });

    return {
      vehicles: vehicles,
      inStock: inStock,
      visible: visible,
      total: vehicles.length,
      inStockCount: inStock.length,
      visibleCount: visible.length,
      source: source || 'unknown',
      detectedAt: Date.now()
    };
  }

  var api = {
    extractInventory: extractInventory,
    findVehicleArray: findVehicleArray,
    normalizeCar: normalizeCar,
    normalizeColor: normalizeColor,
    classifyStock: classifyStock,
    scoreArray: scoreArray,
    scoreItem: scoreItem
  };

  global.InventoryParser = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this));
