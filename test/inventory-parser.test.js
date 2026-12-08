/* test/inventory-parser.test.js
 * Node test for the shared inventory parser. Run:  node test/inventory-parser.test.js
 * No external deps — uses the built-in assert module.
 */
'use strict';

const assert = require('assert');
const P = require('../inventory-parser.js');

let passed = 0;
function ok(name, fn) {
  fn();
  passed++;
  console.log('  \u2713 ' + name);
}

// --- Sample 1: full __NEXT_DATA__-shaped object with mixed stock statuses ---
const nextData = {
  props: {
    pageProps: {
      inventory: {
        vehicles: [
          {
            vin: '7SAYGDEE9MF123456',
            stockNumber: '78701-A1001',
            model: 'Model Y',
            trim: 'Long Range',
            color: 'Midnight Silver',
            price: 51990,
            deliveryEstimate: 'Ready for immediate delivery',
            deliveryEstimateShort: 'In stock',
            stockStatus: 'inStock',
            location: 'Austin, TX',
            url: '/inventory/new/us/7SAYGDEE9MF123456'
          },
          {
            vin: '7SAYGDEE8MF654321',
            stockNumber: '78701-A1002',
            model: 'Model 3',
            trim: 'Performance',
            color: 'Red Multi-Coat',
            msrp: 52990,
            deliveryEstimate: 'In stock with lead time',
            stockStatus: 'inStockWithLeadTime',
            location: 'Austin, TX',
            url: '/inventory/new/us/7SAYGDEE8MF654321'
          },
          {
            model: 'Model Y',
            trim: 'Long Range',
            color: 'Pearl White',
            price: 50990,
            deliveryEstimate: 'To be ordered',
            stockStatus: 'toBeOrdered',
            toBeOrdered: true,
            location: 'Online'
          }
        ]
      }
    }
  }
};

const inv1 = P.extractInventory(nextData, 'next_data');

ok('detects a vehicle array inside __NEXT_DATA__', function () {
  assert.ok(inv1, 'extractInventory returned null');
  assert.strictEqual(inv1.total, 3, 'expected 3 vehicles, got ' + inv1.total);
});

ok('classifies 2 in-stock, excludes the to-be-ordered car', function () {
  assert.strictEqual(inv1.inStockCount, 2, 'inStockCount = ' + inv1.inStockCount);
  assert.strictEqual(inv1.visibleCount, 2, 'visibleCount = ' + inv1.visibleCount);
});

ok('sorts the immediate-delivery car first', function () {
  const top = inv1.inStock[0];
  assert.ok(top.immediate, 'top car should be flagged immediate');
  assert.strictEqual(top.model, 'Model Y');
});

ok('normalizes price from either price or msrp', function () {
  const prices = inv1.inStock.map(function (c) { return c.priceNum; });
  assert.ok(prices.indexOf(51990) !== -1, 'missing 51990');
  assert.ok(prices.indexOf(52990) !== -1, 'missing 52990');
});

ok('builds an absolute tesla.com url from a relative one', function () {
  const withUrl = inv1.inStock.filter(function (c) { return c.url; })[0];
  assert.ok(/^https:\/\/www\.tesla\.com\//.test(withUrl.url), 'url not absolute: ' + withUrl.url);
});

// --- Sample 2: a flat array (as a captured fetch body might be) ---
const flat = [
  { model: 'Model 3', trim: 'RWD', price: 38990, deliveryEstimate: 'Ready for immediate delivery', stockNumber: 'X1' },
  { model: 'Model S', trim: 'Plaid', price: 89990, deliveryEstimate: '4-6 weeks', stockStatus: 'toBeOrdered' }
];
const inv2 = P.extractInventory(flat, 'fetch');

ok('handles a top-level flat array body', function () {
  assert.ok(inv2, 'flat array not detected');
  assert.strictEqual(inv2.total, 2);
  assert.strictEqual(inv2.inStockCount, 1, 'inStockCount = ' + inv2.inStockCount);
});

// --- Sample 3: nothing vehicle-like -> null (no false positives) ---
ok('returns null for non-inventory JSON', function () {
  const nav = { props: { pageProps: { nav: [{ label: 'Home', href: '/' }, { label: 'Shop', href: '/shop' }] } } };
  assert.strictEqual(P.extractInventory(nav, 'x'), null);
});

ok('returns null for empty/null input', function () {
  assert.strictEqual(P.extractInventory(null, 'x'), null);
  assert.strictEqual(P.extractInventory({}, 'x'), null);
});

// --- Sample 4: REAL Tesla API data (captured live 2026-11-12, trimmed to
// the fields that matter — capitalized keys, nested option arrays included) ---
const teslaReal = [
  {
    InTransit: false, IsInTransit: false, IsFactoryGated: true, IsDemo: false,
    PreviouslyRegistered: false, Odometer: 0, RegistrationCount: 0,
    Model: 'my', TrimCode: '$MTY77', TrimName: 'All-Wheel Drive',
    Price: 42990, InventoryPrice: 42990, PurchasePrice: 42990, TotalPrice: 42990,
    VIN: '7SAY230_26e51b4df3542d678243edcce85d8f20',
    Hash: '230_26e51b4df3542d678243edcce85d8f20',
    TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'],
    PAINT: ['WHITE'], WHEELS: ['EIGHTEEN'], CABIN_CONFIG: ['FIVE'],
    Year: 2027, CountryCode: 'US', CurrencyCode: 'USD',
    OptionCodeData: [
      { code: '$MTY77', group: 'TRIM', name: 'All-Wheel Drive', price: 7990 },
      { code: '$MDLY', group: 'MODEL', name: 'Model Y', price: 34000 },
      { code: '$PPSW', group: 'PAINT', name: 'Pearl White Multi-Coat', price: 1000 }
    ],
    OptionCodePricing: [
      { code: '$MDLY', group: 'MODEL', price: 34000 },
      { code: '$MTY77', group: 'TRIM', price: 7990 },
      { code: '$PPSW', group: 'PAINT', price: 1000 }
    ],
    OptionCodeSpecs: {
      C_SPECS: { code: 'C_SPECS', name: 'Specs', options: [
        { code: 'SPECS_RANGE', name: '294 mi', description: 'Range (EPA est.)' }
      ] },
      C_OPTS: { code: 'C_OPTS', name: 'Options', options: [
        { code: '$PPSW', name: 'Pearl White Paint', description: 'Pearl White' },
        { code: '$TW01', name: 'Tow Hitch', description: 'Tow Hitch' }
      ] }
    }
  },
  {
    InTransit: false, IsInTransit: false, IsFactoryGated: true, IsDemo: false,
    PreviouslyRegistered: false, Odometer: 0,
    Model: 'my', TrimName: 'All-Wheel Drive',
    Price: 43990, InventoryPrice: 43990, PurchasePrice: 43990,
    VIN: '7SAY242_c4f76aa44c47686b66b6b198a0c66fb2',
    Hash: '242_c4f76aa44c47686b66b6b198a0c66fb2',
    TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'],
    PAINT: ['WHITE'], Year: 2027
  }
];

const inv4 = P.extractInventory(teslaReal, 'xhr');

ok('detects the real Tesla vehicle array (not its nested option arrays)', function () {
  assert.ok(inv4, 'real Tesla payload not detected');
  assert.strictEqual(inv4.total, 2, 'expected 2 vehicles, got ' + inv4.total);
});

ok('classifies both real cars as in-stock and immediate', function () {
  assert.strictEqual(inv4.inStockCount, 2, 'inStockCount = ' + inv4.inStockCount);
  inv4.vehicles.forEach(function (c) {
    assert.strictEqual(c.tier, 'in_stock', c.model + ' tier = ' + c.tier);
    assert.ok(c.immediate, c.model + ' should be immediate');
  });
});

ok('maps Tesla model code "my" to "Model Y" and reads trim/price', function () {
  inv4.vehicles.forEach(function (c) {
    assert.strictEqual(c.model, 'Model Y');
    assert.strictEqual(c.trim, 'All-Wheel Drive');
  });
  const prices = inv4.vehicles.map(function (c) { return c.priceNum; });
  assert.ok(prices.indexOf(42990) !== -1, 'missing $42,990');
  assert.ok(prices.indexOf(43990) !== -1, 'missing $43,990');
});

ok('extracts VIN, Hash id, color, year from capitalized Tesla keys', function () {
  const [a, b] = inv4.vehicles;
  assert.strictEqual(a.vin, '7SAY230_26e51b4df3542d678243edcce85d8f20');
  assert.strictEqual(a.stockNumber, '230_26e51b4df3542d678243edcce85d8f20');
  assert.strictEqual(a.color, 'White');
  assert.strictEqual(a.year, 2027);
  assert.strictEqual(b.vin, '7SAY242_c4f76aa44c47686b66b6b198a0c66fb2');
});

ok('extracts spec fields: seats, miles, new-vs-demo, and the exact order link', function () {
  const a = inv4.vehicles[0];
  assert.strictEqual(a.seats, '5'); // CABIN_CONFIG: ['FIVE']
  assert.strictEqual(a.miles, 0);
  assert.strictEqual(a.type, 'new');
  assert.strictEqual(
    a.orderUrl,
    'https://www.tesla.com/my/order/7SAY230_26e51b4df3542d678243edcce85d8f20?titleStatus=new&redirect=no#overview'
  );
});

// --- Sample 5: Tesla in other states (TBO, CPO, in-transit) ---
const teslaMixed = [
  teslaReal[0],
  { // to-be-ordered: not built yet, no VIN
    Model: 'my', TrimName: 'Long Range', Price: 53990,
    TitleStatus: 'NEW', TitleSubtype: ['TO_BE_ORDERED'],
    InTransit: false, PreviouslyRegistered: false, Odometer: 0
  },
  { // certified pre-owned: registered before, has miles
    Model: 'my', TrimName: 'Long Range', Price: 41990,
    TitleStatus: 'USED', TitleSubtype: [],
    PreviouslyRegistered: true, Odometer: 12480,
    VIN: '7SAYGDEE7MF987654', Hash: 'c9876'
  },
  { // new but still in transit to the store
    Model: 'my', TrimName: 'Long Range', Price: 45990,
    TitleStatus: 'NEW', TitleSubtype: [],
    InTransit: true
  },
  { // demo: new build, driven, reduced — buy now
    Model: 'my', TrimName: 'Premium All-Wheel Drive', Price: 49790,
    TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'],
    IsDemo: true, Odometer: 2412,
    VIN: '7SAY238_5e4c74024c3a934b77dfeec53346faa0',
    Hash: '238_5e4c74024c3a934b77dfeec53346faa0'
  }
];

const inv5 = P.extractInventory(teslaMixed, 'xhr');

ok('handles TBO / CPO / in-transit / demo Tesla states', function () {
  assert.ok(inv5, 'mixed Tesla payload not detected');
  assert.strictEqual(inv5.total, 5);
  assert.strictEqual(inv5.inStockCount, 3, 'inStockCount = ' + inv5.inStockCount); // ready + in-transit new + demo
  const [ready, tbo, cpo, transit, demo] = inv5.vehicles;
  assert.strictEqual(tbo.tier, 'tbo');
  assert.ok(!tbo.inStock && !tbo.visibleByDefault);
  assert.strictEqual(cpo.tier, 'used');
  assert.ok(!cpo.inStock && cpo.visibleByDefault && cpo.immediate);
  assert.strictEqual(cpo.type, 'used');
  assert.strictEqual(cpo.miles, 12480);
  // New vehicles with InTransit:true are still buy-now "New Vehicle" on tesla.com
  assert.strictEqual(transit.tier, 'in_stock');
  assert.ok(transit.inStock && transit.visibleByDefault && transit.immediate);
  assert.strictEqual(demo.tier, 'in_stock');
  assert.ok(demo.inStock && demo.immediate, 'demo is buy-now');
  assert.strictEqual(demo.type, 'demo');
  assert.strictEqual(demo.miles, 2412);
  assert.ok(demo.orderUrl.indexOf('https://www.tesla.com/my/order/7SAY238_5e4c') === 0, 'demo order link: ' + demo.orderUrl);
  assert.strictEqual(inv5.visibleCount, 4);
});

// --- Sample 6: paint-name normalization — the same color must be ONE value
// Tesla's live fields disagree: PAINT arrays say "QUICKSILVER" / "WHITE",
// option lists say "Quicksilver Paint" / "Pearl White Paint", DOM chips say
// lowercase. All must normalize identically.
const paintCases = [
  { Model: 'my', Price: 50000, VIN: '7SAY238_p1', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'], PAINT: ['QUICKSILVER PAINT'] },
  { Model: 'my', Price: 50000, VIN: '7SAY238_p2', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'], paint: 'quicksilver paint' },
  { Model: 'my', Price: 50000, VIN: '7SAY238_p3', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'], color: 'Quicksilver' },
  { Model: 'my', Price: 50000, VIN: '7SAY238_p4', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'], PAINT: ['WHITE'] },
  { Model: 'my', Price: 50000, VIN: '7SAY238_p5', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'], colorName: 'Red Multi-Coat' }
];
const inv6 = P.extractInventory(paintCases, 'xhr');

ok('normalizes "quicksilver paint" / "QUICKSILVER PAINT" / "Quicksilver" to one color', function () {
  assert.ok(inv6, 'paint payload not detected');
  const colors = inv6.vehicles.map(function (c) { return c.color; });
  for (var i = 0; i < 3; i++) {
    assert.strictEqual(colors[i], 'Quicksilver', 'car ' + i + ' color = ' + JSON.stringify(colors[i]));
  }
  // Control cars keep their own (correctly normalized) colors.
  assert.strictEqual(colors[3], 'White');
  assert.strictEqual(colors[4], 'Red Multi-Coat');
});

// --- Sample 7: sibling arrays ({ exact: [1 car], approximateOutside: [2 cars] })
// Must merge both arrays so the single exact match is not dropped in favor of
// the longer approximateOutside array, and every car gets its specific orderUrl.
const splitPayload = {
  results: {
    exact: [teslaReal[0]],
    approximateOutside: [teslaReal[1], teslaMixed[4]]
  }
};
const inv7 = P.extractInventory(splitPayload, 'xhr');

ok('merges sibling exact + approximateOutside vehicle arrays and builds orderUrls', function () {
  assert.ok(inv7, 'split payload not detected');
  assert.strictEqual(inv7.total, 3, 'expected all 3 cars from exact + approximateOutside, got ' + inv7.total);
  inv7.vehicles.forEach(function (c) {
    assert.ok(/^https:\/\/www\.tesla\.com\/my\/order\/7SAY/.test(c.orderUrl), 'missing specific orderUrl: ' + c.orderUrl);
  });
});

// --- Sample 8: Tesla trim codes (e.g. "MY_PR_AWD", "MY_RWD") normalize to readable trim names ---
const trimCodePayload = [
  { Model: 'my', Trim: 'MY_PR_AWD', Price: 53490, VIN: '7SAY238_t1', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'] },
  { Model: 'my', Trim: 'MY_RWD', Price: 44990, VIN: '7SAY238_t2', TitleStatus: 'NEW', TitleSubtype: ['BRANDNEW'] }
];
const inv8 = P.extractInventory(trimCodePayload, 'xhr');

ok('normalizes Tesla trim codes ("MY_PR_AWD", "MY_RWD") to human-readable trim names', function () {
  assert.ok(inv8, 'trimCodePayload not detected');
  assert.strictEqual(inv8.vehicles[0].trim, 'Premium All-Wheel Drive');
  assert.strictEqual(inv8.vehicles[1].trim, 'Rear-Wheel Drive');
});

console.log('\nAll ' + passed + ' assertions passed.');
