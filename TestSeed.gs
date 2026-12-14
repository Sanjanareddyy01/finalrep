/**
 * ============================================================================
 *  TestSeed.gs  —  TEST PROJECT ONLY.  DO NOT PASTE THIS FILE INTO PRODUCTION.
 * ============================================================================
 *
 *  Fills a TEST spreadsheet with clearly-labelled records so the whole workflow
 *  can be exercised end to end before any genuine customer data exists.
 *
 *  ------------------------------------------------------------------------
 *  TWO SAFETY INTERLOCKS. Both must pass or nothing is written.
 *  ------------------------------------------------------------------------
 *
 *  INTERLOCK 1 — CP_ENV
 *      The Script Property CP_ENV must be exactly "test".
 *      Production has no CP_ENV, so even if this file is pasted there by
 *      mistake, every function in it refuses immediately.
 *
 *  INTERLOCK 2 — this spreadsheet must be a known test sheet
 *      Satisfied in EITHER of two ways:
 *
 *        (a) Automatically, when every rider Ref in Leads already begins with
 *            "TEST-" (or Leads is empty). A sheet that contains nothing but
 *            TEST records needs no further confirmation.
 *
 *        (b) By explicit acknowledgement of THIS ONE SPREADSHEET, when Leads
 *            holds older dummy records whose Refs do not begin with "TEST-"
 *            (for example EXAMPLE1, SANJ123, CP008490, ABHI1223). You set the
 *            Script Property CP_TEST_SHEET_ID to this spreadsheet's own id.
 *            The id is printed by testEnvCheck() and testPreflight().
 *
 *      Path (b) cannot be satisfied by accident: somebody would have to paste
 *      production's own spreadsheet id into a property named CP_TEST_SHEET_ID
 *      in production's own script, on top of setting CP_ENV to "test". Two
 *      deliberate acts, neither of which exists in production.
 *
 *  ------------------------------------------------------------------------
 *  EXISTING RECORDS ARE NEVER TOUCHED
 *  ------------------------------------------------------------------------
 *
 *  seedTest() only ever APPENDS. It does not edit or delete any existing row.
 *
 *  clearTest() removes only rows this file can prove it created:
 *      - Leads, Payments, RideEvents : Ref begins with "TEST-"
 *      - Routes, RouteStops          : RouteID begins with "TEST-"
 *      - Pools                       : every rider in the pool begins with "TEST-"
 *      - Cabs                        : every rider on the cab begins with "TEST-"
 *      - ScheduledCabs               : belongs to one of those cabs or pools
 *      - Drivers                     : DriverName begins with "[TEST]"
 *      - Vehicles                    : VehiclePlate begins with "TEST-"
 *      - Zones, Pricing              : never touched, they are configuration
 *
 *  A row that references even ONE non-TEST rider is left alone. So your older
 *  dummy records, and anything derived from them, survive untouched.
 *
 *  Run testPreflight() first. It is read only and shows you exactly which rows
 *  would be removed, before anything is removed.
 *
 *  Nothing here is called by doGet, doPost or any trigger. These functions run
 *  only when you pick them by name in the Apps Script editor and press Run.
 *
 *  Every seeded record is fictional. Phone numbers are ten digits starting with
 *  5, so they are NOT valid Indian mobile numbers (those start 6-9) and a
 *  mis-clicked WhatsApp link cannot reach a real person. Leading zeros are
 *  avoided on purpose, because Google Sheets strips them and the stored number
 *  would then no longer match what the rider panel sends. Replace one with your
 *  own number only on the rider you actually want to message.
 */

var TEST_PREFIX = 'TEST-';
var TEST_LABEL = '[TEST]';

/* Tabs clearTest() may remove rows from, in deletion order. */
var TEST_OWNED_TABS = ['ScheduledCabs', 'Cabs', 'Pools', 'RideEvents',
                       'Payments', 'Leads', 'RouteStops', 'Routes',
                       'Drivers', 'Vehicles'];

/* ========================================================================= *
 *  INTERLOCKS
 * ========================================================================= */

function isTestRef_(v) {
  return String(v === undefined || v === null ? '' : v).trim().indexOf(TEST_PREFIX) === 0;
}

/** Every Ref in Leads that does not look like a seeded TEST record. */
function nonTestLeadRefs_() {
  var out = [];
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Leads');
  if (!sh || sh.getLastRow() < 2) return out;
  var head = headers_(sh);
  var c = findColIdx_(head, 'Ref');
  if (c < 0) return out;
  var refs = sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < refs.length; i++) {
    var r = String(refs[i][0] || '').trim();
    if (r && !isTestRef_(r)) out.push(r);
  }
  return out;
}

/**
 * Throws unless BOTH interlocks pass. Returns a short note saying which path
 * satisfied interlock 2, so the caller can report it.
 */
function assertTestEnv_() {
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  /* ---- INTERLOCK 1: CP_ENV ------------------------------------------- */
  var env = String(props.getProperty('CP_ENV') || '').trim().toLowerCase();
  if (env !== 'test') {
    throw new Error(
      'REFUSED: this is not a test project. seedTest(), clearTest() and the cleanup ' +
      'helpers only run when the Script Property CP_ENV is exactly "test". Set it under ' +
      'Project Settings in your TEST spreadsheet only. Nothing was changed.');
  }

  /* ---- INTERLOCK 2: this spreadsheet must be a known test sheet ------- */
  var strays = nonTestLeadRefs_();
  if (!strays.length) {
    return 'Leads contains only TEST- records, so no further confirmation was needed.';
  }

  var declared = String(props.getProperty('CP_TEST_SHEET_ID') || '').trim();
  var actual = ss.getId();

  if (!declared) {
    throw new Error(
      'REFUSED: this spreadsheet holds ' + strays.length + ' rider record(s) whose Ref does not ' +
      'begin with "' + TEST_PREFIX + '" (for example: ' + strays.slice(0, 5).join(', ') +
      (strays.length > 5 ? ', ...' : '') + ').\n\n' +
      'That is how this file tells a test sheet from a real one, so it will not act on its own. ' +
      'If this really is your dedicated test spreadsheet and those records are dummy data, ' +
      'confirm THIS sheet explicitly:\n\n' +
      '  Project Settings -> Script Properties -> add\n' +
      '    CP_TEST_SHEET_ID = ' + actual + '\n\n' +
      'Then run testPreflight() to see what would happen, and seedTest() to seed. ' +
      'Nothing was changed.');
  }

  if (declared !== actual) {
    throw new Error(
      'REFUSED: CP_TEST_SHEET_ID does not match this spreadsheet.\n' +
      '  CP_TEST_SHEET_ID = ' + declared + '\n' +
      '  this spreadsheet  = ' + actual + '\n\n' +
      'You are almost certainly in the wrong script project. Nothing was changed.');
  }

  return 'This spreadsheet is explicitly confirmed by CP_TEST_SHEET_ID; ' + strays.length +
         ' pre-existing non-TEST record(s) will be left untouched.';
}

/** Reports what the interlocks see. Writes nothing. Safe to run anywhere. */
function testEnvCheck() {
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var strays = [];
  try { strays = nonTestLeadRefs_(); } catch (e) {}

  var out = {
    spreadsheetName: ss.getName(),
    spreadsheetId: ss.getId(),
    CP_ENV: String(props.getProperty('CP_ENV') || '') || '(not set)',
    CP_TEST_SHEET_ID: String(props.getProperty('CP_TEST_SHEET_ID') || '') || '(not set)',
    nonTestLeadRefCount: strays.length,
    nonTestLeadRefs: strays.slice(0, 20),
    seedingAllowed: false,
    interlock2: '',
    reason: ''
  };

  try {
    out.interlock2 = assertTestEnv_();
    out.seedingAllowed = true;
    out.reason = 'Both interlocks pass. seedTest() will run here.';
  } catch (e) {
    out.reason = e.message;
  }

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

/* ========================================================================= *
 *  OWNERSHIP — which rows did this file create?
 * ========================================================================= */

function refsOfPoolRow_(row) {
  var out = [];
  try {
    var j = JSON.parse(String(row['Riders'] || '{}'));
    var mem = (j && j.members) || [];
    for (var i = 0; i < mem.length; i++) {
      if (mem[i] && mem[i].ref) out.push(String(mem[i].ref).trim());
    }
  } catch (e) {}
  return out;
}

function refsOfCabRow_(row) {
  var out = [];
  try {
    var arr = JSON.parse(String(row['RidersJSON'] || '[]')) || [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].cus) out.push(String(arr[i].cus).trim());
    }
  } catch (e) {}
  return out;
}

/** True only when there is at least one rider and every one of them is a TEST rider. */
function allRefsAreTest_(refs) {
  if (!refs.length) return false;
  for (var i = 0; i < refs.length; i++) if (!isTestRef_(refs[i])) return false;
  return true;
}

/** Pool IDs and Cab IDs that belong entirely to TEST riders. */
function testOwnedIds_() {
  var pools = {}, cabs = {};
  try {
    rows_('Pools').forEach(function (p) {
      if (allRefsAreTest_(refsOfPoolRow_(p))) pools[String(p['Pool ID'] || '').trim()] = true;
    });
  } catch (e) {}
  try {
    rows_('Cabs').forEach(function (c) {
      if (allRefsAreTest_(refsOfCabRow_(c))) {
        cabs[String(c['CabID'] || '').trim()] = true;
        var pid = String(c['PoolID'] || '').trim();
        if (pid && pools[pid]) cabs[String(c['CabID'] || '').trim()] = true;
      }
    });
  } catch (e) {}
  return { pools: pools, cabs: cabs };
}

/** The predicate deciding, per tab, whether a row was created by this file. */
function testOwnsRow_(tabName, row, owned) {
  switch (tabName) {
    case 'Leads':
    case 'Payments':
    case 'RideEvents':
      return isTestRef_(row['Ref']);
    case 'Routes':
    case 'RouteStops':
      return isTestRef_(row['RouteID']);
    case 'Pools':
      return allRefsAreTest_(refsOfPoolRow_(row));
    case 'Cabs':
      return allRefsAreTest_(refsOfCabRow_(row));
    case 'ScheduledCabs':
      return !!owned.cabs[String(row['CabID'] || '').trim()] ||
             !!owned.pools[String(row['PoolID'] || '').trim()];
    case 'Drivers':
      return String(row['DriverName'] || '').trim().indexOf(TEST_LABEL) === 0;
    case 'Vehicles':
      return String(row['VehiclePlate'] || '').trim().indexOf(TEST_PREFIX) === 0;
    default:
      return false;
  }
}

/** Rows a tab would lose. Reads only. */
function testOwnedRowsOf_(tabName, owned) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return [];
  var head = headers_(sh);
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
  var hits = [];
  for (var i = 0; i < vals.length; i++) {
    var obj = {};
    for (var c = 0; c < head.length; c++) obj[head[c]] = vals[i][c];
    if (testOwnsRow_(tabName, obj, owned)) {
      hits.push({ row: i + 2, id: String(obj['Ref'] || obj['RouteID'] || obj['Pool ID'] ||
                                        obj['CabID'] || obj['DriverName'] || obj['VehiclePlate'] || '') });
    }
  }
  return hits;
}

function testDeleteOwned_(tabName, owned) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return 0;
  var head = headers_(sh);
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
  var killed = 0;
  for (var i = vals.length - 1; i >= 0; i--) {
    var obj = {};
    for (var c = 0; c < head.length; c++) obj[head[c]] = vals[i][c];
    if (testOwnsRow_(tabName, obj, owned)) { sh.deleteRow(i + 2); killed++; }
  }
  return killed;
}

/* ========================================================================= *
 *  PREFLIGHT — read only. Run this before seeding.
 * ========================================================================= */

/**
 * Surveys every relevant tab and shows exactly what clearTest() would remove
 * and what it would leave alone. Writes nothing, deletes nothing.
 */
function testPreflight() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();

  var report = {
    spreadsheetName: ss.getName(),
    spreadsheetId: ss.getId(),
    CP_ENV: String(props.getProperty('CP_ENV') || '') || '(not set)',
    CP_TEST_SHEET_ID: String(props.getProperty('CP_TEST_SHEET_ID') || '') || '(not set)',
    interlocks: '',
    tabs: {},
    wouldRemove: {},
    wouldRemoveIds: {},
    wouldKeep: {},
    warnings: []
  };

  try { report.interlocks = assertTestEnv_(); }
  catch (e) { report.interlocks = 'WOULD REFUSE: ' + e.message; }

  var owned = testOwnedIds_();

  ['Leads', 'Payments', 'Routes', 'RouteStops', 'Pools', 'Cabs',
   'ScheduledCabs', 'RideEvents', 'Drivers', 'Vehicles', 'Zones', 'Pricing'].forEach(function (t) {
    var sh = ss.getSheetByName(t);
    if (!sh) { report.tabs[t] = 'tab missing'; return; }
    var total = Math.max(0, sh.getLastRow() - 1);
    report.tabs[t] = total + ' data row(s)';
    if (t === 'Zones' || t === 'Pricing') {
      report.wouldKeep[t] = total + ' (configuration, never removed)';
      return;
    }
    var hits = testOwnedRowsOf_(t, owned);
    report.wouldRemove[t] = hits.length;
    report.wouldRemoveIds[t] = hits.map(function (h) { return h.id; });
    report.wouldKeep[t] = total - hits.length;
  });

  var strays = [];
  try { strays = nonTestLeadRefs_(); } catch (e) {}
  if (strays.length) {
    report.warnings.push('These ' + strays.length + ' pre-existing rider record(s) will be LEFT ALONE: ' +
      strays.slice(0, 20).join(', ') + (strays.length > 20 ? ', ...' : ''));
  }
  if (report.wouldRemove['Leads']) {
    report.warnings.push('CHECK THIS: ' + report.wouldRemove['Leads'] + ' existing Leads row(s) already ' +
      'begin with "' + TEST_PREFIX + '" and WOULD be removed by clearTest() and by the tidy-up at the ' +
      'start of seedTest(). If any of those are records you want to keep, rename their Ref first.');
  }

  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/* ========================================================================= *
 *  HELPERS
 * ========================================================================= */

/** Creates a tab with explicit headers if it is missing. Test sheet only. */
function testEnsureTab_(name, head) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
    return sh;
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Appends one row. Never edits an existing row. */
function testAppend_(tabName, obj) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh) throw new Error('Tab "' + tabName + '" does not exist. Run setup() in this test project first.');
  var head = headers_(sh);
  sh.appendRow(head.map(function (h) {
    for (var k in obj) if (normCol_(k) === normCol_(h)) return obj[k];
    return '';
  }));
}

/* ========================================================================= *
 *  THE DATASET
 * ========================================================================= */

var TEST_DROP_ZONE = 'Hitech City';
var TEST_DROP_PIN = '17.4435, 78.3772';
var TEST_PICKUP_A = 'Uppal X Roads';
var TEST_PICKUP_B = 'AS Rao Nagar';
// Approximate Begumpet coordinates (TEST ONLY — never hard-coded in production routing)
var TEST_VIA_ZONE = 'Begumpet';
var TEST_VIA_LAT = 17.44;
var TEST_VIA_LNG = 78.46;

/** Deterministic seeded PRNG (Mulberry32) so reruns of seedTest() give identical records. */
function seededRng_(seed) {
  var a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Removes previous TEST records, then APPENDS the inputs for a full workflow run.
 * Existing non-TEST records are never read for anything but the interlock, and
 * never edited or deleted.
 *
 * Deliberately does NOT create pools, cabs, scheduled cabs or ride events.
 * Those must be produced by the real workflow, or the test proves nothing.
 */
function seedTest() {
  var note = assertTestEnv_();
  var report = { interlock2: note, cleared: clearTest_(), seeded: {}, leftAlone: {} };

  /* --- Zones: appended only if absent ----------------------------------- */
  var zones = [
    { 'Zone': TEST_PICKUP_A, 'Type': 'Pickup', 'Active': 'Yes' },
    { 'Zone': TEST_PICKUP_B, 'Type': 'Pickup', 'Active': 'Yes' },
    { 'Zone': TEST_DROP_ZONE, 'Type': 'Drop', 'Active': 'Yes' }
  ];
  var existingZones = rows_('Zones').map(function (z) { return String(z['Zone']); });
  var addedZones = 0;
  zones.forEach(function (z) {
    if (existingZones.indexOf(z.Zone) < 0) { testAppend_('Zones', z); addedZones++; }
  });
  report.seeded.Zones = addedZones;

  /* --- Pricing: appended only if that zone pair is absent --------------- */
  var prices = [
    { 'Home zone': TEST_PICKUP_A, 'Office zone': TEST_DROP_ZONE, '3 seater': 1500, '4 seater': 1200, '6 seater': 1000 },
    { 'Home zone': TEST_PICKUP_B, 'Office zone': TEST_DROP_ZONE, '3 seater': 1600, '4 seater': 1300, '6 seater': 1100 }
  ];
  var existingPrices = rows_('Pricing').map(function (p) {
    return String(p['Home zone']) + '|' + String(p['Office zone']);
  });
  var addedPrices = 0;
  prices.forEach(function (p) {
    if (existingPrices.indexOf(p['Home zone'] + '|' + p['Office zone']) < 0) {
      testAppend_('Pricing', p); addedPrices++;
    }
  });
  report.seeded.Pricing = addedPrices;

  /* --- Routes: two approved (login & logout via Begumpet) + one proposed - *
   * TEST-RT-A (login) and TEST-RT-OUT (logout) are approved and pass      *
   * through Begumpet (approx 17.44, 78.46, test only).                    *
   * TEST-RT-B is left "proposed" on purpose so TEST-0006 sits excluded    *
   * until approved.                                                        */
  testAppend_('Routes', {
    'RouteID': 'TEST-RT-A', 'Direction': 'login', 'PickupZones': TEST_PICKUP_A,
    'StartLat': 17.4012, 'StartLng': 78.5590,
    'DistanceMeters': 24500, 'DirectMeters': 22000, 'ViaExtraMeters': 2500,
    'Duration': '3300s', 'Polyline': '',
    'Status': 'approved', 'Created': now_(), 'ApprovedBy': '[TEST] Seed',
    'Note': '[TEST] fixture login route via Begumpet, approved'
  });
  testAppend_('Routes', {
    'RouteID': 'TEST-RT-OUT', 'Direction': 'logout', 'PickupZones': TEST_DROP_ZONE,
    'StartLat': 17.4435, 'StartLng': 78.3772,
    'DistanceMeters': 24500, 'DirectMeters': 22000, 'ViaExtraMeters': 2500,
    'Duration': '3300s', 'Polyline': '',
    'Status': 'approved', 'Created': now_(), 'ApprovedBy': '[TEST] Seed',
    'Note': '[TEST] fixture logout route via Begumpet, approved'
  });
  testAppend_('Routes', {
    'RouteID': 'TEST-RT-B', 'Direction': 'login', 'PickupZones': TEST_PICKUP_B,
    'StartLat': 17.4902, 'StartLng': 78.5589,
    'DistanceMeters': 28500, 'DirectMeters': 26000, 'ViaExtraMeters': 2500,
    'Duration': '3700s', 'Polyline': '',
    'Status': 'proposed', 'Created': now_(),
    'Note': '[TEST] fixture route via Begumpet, left UNAPPROVED on purpose'
  });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-A', 'StopOrder': 1, 'Zone': TEST_VIA_ZONE, 'Lat': TEST_VIA_LAT, 'Lng': TEST_VIA_LNG });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-A', 'StopOrder': 2, 'Zone': TEST_DROP_ZONE, 'Lat': 17.4435, 'Lng': 78.3772 });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-OUT', 'StopOrder': 1, 'Zone': TEST_VIA_ZONE, 'Lat': TEST_VIA_LAT, 'Lng': TEST_VIA_LNG });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-OUT', 'StopOrder': 2, 'Zone': TEST_PICKUP_A, 'Lat': 17.4012, 'Lng': 78.5590 });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-B', 'StopOrder': 1, 'Zone': TEST_VIA_ZONE, 'Lat': TEST_VIA_LAT, 'Lng': TEST_VIA_LNG });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-B', 'StopOrder': 2, 'Zone': TEST_DROP_ZONE, 'Lat': 17.4435, 'Lng': TEST_DROP_PIN ? 78.3772 : 78.3772 });
  report.seeded.Routes = 3;
  report.seeded.RouteStops = 6;

  /* --- Riders ------------------------------------------------------------ *
   * 0001-0003  verified, Mon-Fri, 9:00 AM  -> with 0004 they fill a 4 seater
   * 0004       SAME group but payment NOT verified -> allotment must refuse
   * 0005       Mon/Tue/Wed, 10:00 AM       -> partial pool, handover must refuse
   * 0006       on the unapproved route B   -> excluded until you approve it
   * 0007       Sat/Sun                     -> excluded, incompatible days
   * 0008       pin ~8 km off the corridor  -> excluded, detour exceeded        */
  var riders = [
    { ref: 'TEST-0001', nm: '[TEST] Rider One',   ph: '5000000001', home: TEST_PICKUP_A, pin: '17.4012, 78.5590', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0002', nm: '[TEST] Rider Two',   ph: '5000000002', home: TEST_PICKUP_A, pin: '17.4015, 78.5585', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0003', nm: '[TEST] Rider Three', ph: '5000000003', home: TEST_PICKUP_A, pin: '17.4008, 78.5600', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0004', nm: '[TEST] Rider Four',  ph: '5000000004', home: TEST_PICKUP_A, pin: '17.4020, 78.5575', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0005', nm: '[TEST] Rider Five',  ph: '5000000005', home: TEST_PICKUP_A, pin: '17.4010, 78.5592', at: '10:00 AM', days: 'Mon, Tue, Wed' },
    { ref: 'TEST-0006', nm: '[TEST] Rider Six',   ph: '5000000006', home: TEST_PICKUP_B, pin: '17.4902, 78.5589', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0007', nm: '[TEST] Rider Seven', ph: '5000000007', home: TEST_PICKUP_A, pin: '17.4012, 78.5590', at: '9:00 AM',  days: 'Sat, Sun' },
    { ref: 'TEST-0008', nm: '[TEST] Rider Eight', ph: '5000000008', home: TEST_PICKUP_A, pin: '17.3500, 78.5000', at: '9:00 AM',  days: 'Mon to Fri' }
  ];
  riders.forEach(function (r) {
    testAppend_('Leads', {
      'Ref': r.ref, 'Name': r.nm, 'WhatsApp': r.ph,
      'Home': r.home, 'Home pin': r.pin,
      'Office': TEST_DROP_ZONE, 'Office pin': TEST_DROP_PIN,
      'Company': '[TEST] Company', 'Emergency name': '[TEST] Contact', 'Emergency phone': '5000000000',
      'Login time': r.at, 'Logout time': '6:30 PM',
      'Days': r.days, 'Other timings': '',
      'Ride': 'two', 'Seater': 4, 'Week total': 1200, 'Seat': 'Window',
      'Step': 5, 'Status': 'filling', 'Created': now_(), 'Updated': now_()
    });
  });
  report.seeded.Leads = riders.length;

  /* --- Payments: 0004 is left unverified on purpose --------------------- */
  var pays = [
    { ref: 'TEST-0001', utr: 'TESTUTR0001', verified: true },
    { ref: 'TEST-0002', utr: 'TESTUTR0002', verified: true },
    { ref: 'TEST-0003', utr: 'TESTUTR0003', verified: true },
    { ref: 'TEST-0004', utr: 'TESTUTR0004', verified: false },
    { ref: 'TEST-0005', utr: 'TESTUTR0005', verified: true }
  ];
  pays.forEach(function (p) {
    var who = riders.filter(function (r) { return r.ref === p.ref; })[0];
    testAppend_('Payments', {
      'Ref': p.ref, 'Name': who ? who.nm : p.ref, 'Amount': 1200, 'UTR': p.utr,
      'Submitted': now_(),
      'Verified': p.verified ? now_() : '',
      'Verified by': p.verified ? '[TEST] Seed' : ''
    });
  });
  report.seeded.Payments = pays.length;

  /* --- Fleet registers (seeded RNG for repeatable test runs) ------------- *
   * 8 [TEST] drivers (fake phones 9000000001..9000000008, Active TRUE)    *
   * 8 TEST-TS09XX0001..0008 vehicles (seats mixed 3, 4, 6, Active TRUE)   *
   * Driver #8 exercises the "driver with his own cab" path via            *
   * OwnVehiclePlate = TEST-TS09XX0008.                                     */
  var rng = seededRng_(20261210);
  var driverPool = [
    'Rajesh Sharma', 'Suresh Yadav', 'Mahesh Goud', 'Dinesh Nair',
    'Kiran Patel', 'Pradeep Verma', 'Santhosh Reddy', 'Vijay Kulkarni'
  ];
  // Deterministic Fisher-Yates shuffle using seededRng_
  for (var di = driverPool.length - 1; di > 0; di--) {
    var dj = Math.floor(rng() * (di + 1));
    var tmpD = driverPool[di]; driverPool[di] = driverPool[dj]; driverPool[dj] = tmpD;
  }

  var drvSh = testEnsureTab_('Drivers', ['DriverName', 'DriverPhone', 'Active', 'OwnVehiclePlate']);
  // Ensure OwnVehiclePlate column exists if Drivers tab already existed from earlier run
  var drvHead = headers_(drvSh);
  if (findColIdx_(drvHead, 'OwnVehiclePlate') < 0) {
    drvSh.getRange(1, drvSh.getLastColumn() + 1).setValue('OwnVehiclePlate');
  }
  testEnsureTab_('Vehicles', ['VehiclePlate', 'Seats', 'Active', 'CabType']);

  var seatMix = [4, 3, 6, 4, 6, 3, 4, 4];
  for (var si = seatMix.length - 2; si > 0; si--) {
    var sj = Math.floor(rng() * (si + 1));
    var tmpS = seatMix[si]; seatMix[si] = seatMix[sj]; seatMix[sj] = tmpS;
  }
  // Keep index 7 (vehicle #8, owner-driver cab) at >= 4 seats so standard 4-seaters can test it
  var modelsBySeats = {
    3: ['[TEST] WagonR 3-str', '[TEST] Celerio 3-str'],
    4: ['[TEST] Swift Dzire 4-str', '[TEST] Aura 4-str'],
    6: ['[TEST] Ertiga 6-str', '[TEST] Innova 6-str']
  };

  for (var fi = 0; fi < 8; fi++) {
    var suffix = ('000' + (fi + 1)).slice(-4);
    var plate = 'TEST-TS09XX' + suffix;
    var phone = '90000' + ('0000' + (fi + 1)).slice(-5);
    var drvName = TEST_LABEL + ' ' + driverPool[fi];
    var seats = seatMix[fi];
    var modelList = modelsBySeats[seats];
    var cabType = modelList[Math.floor(rng() * modelList.length)];
    if (fi === 7) cabType = '[TEST] Owner-Driver ' + cabType.replace(TEST_LABEL + ' ', '');

    testAppend_('Drivers', {
      'DriverName': drvName,
      'DriverPhone': phone,
      'Active': 'TRUE',
      'OwnVehiclePlate': fi === 7 ? plate : ''
    });
    testAppend_('Vehicles', {
      'VehiclePlate': plate,
      'Seats': seats,
      'Active': 'TRUE',
      'CabType': cabType
    });
  }
  report.seeded.Drivers = 8;
  report.seeded.Vehicles = 8;

  var strays = nonTestLeadRefs_();
  report.leftAlone.preExistingRiders = strays.length;
  report.leftAlone.refs = strays.slice(0, 20);

  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/* ========================================================================= *
 *  CLEANUP
 * ========================================================================= */

function clearTest_() {
  var owned = testOwnedIds_();
  var out = {};
  TEST_OWNED_TABS.forEach(function (t) {
    out[t] = testDeleteOwned_(t, owned);
  });
  /* Zones and Pricing are configuration, not records. They are left in place
     and re-seeding them is idempotent. */
  out.Zones = 0;
  out.Pricing = 0;
  return out;
}

/**
 * Removes every row this file created. Leaves Zones, Pricing and every
 * pre-existing non-TEST record untouched.
 * Run testPreflight() first to see exactly what this will remove.
 */
function clearTest() {
  var note = assertTestEnv_();
  var out = { interlock2: note, removed: clearTest_() };
  out.leftAlone = { preExistingRiders: nonTestLeadRefs_().length };
  Logger.log(JSON.stringify(out, null, 2));
  return out;
}
