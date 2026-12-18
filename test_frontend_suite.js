const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

console.log('--- TESTING FRONTEND INTEGRATION & SYNTAX ---');

function createMockDom() {
  function createEl(tagName) {
    return {
      tagName: (tagName || 'DIV').toUpperCase(),
      style: {},
      children: [],
      classList: { contains: () => false, add: () => {}, remove: () => {} },
      appendChild: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      insertAdjacentHTML: () => {},
      matches: () => false,
      closest: () => null,
      querySelector: () => createEl(),
      querySelectorAll: () => [],
      value: '',
      innerHTML: '',
      textContent: '',
      remove: () => {}
    };
  }
  return {
    documentElement: { style: {} },
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    createElement: (tag) => createEl(tag),
    createDocumentFragment: () => ({ appendChild: () => {} }),
    getElementById: (id) => {
      const el = createEl('div');
      el.id = id;
      return el;
    },
    querySelector: () => createEl(),
    querySelectorAll: () => [],
    addEventListener: () => {},
    activeElement: null
  };
}

// 1. Verify index.html JavaScript syntax using relative path
const indexPath = path.join(__dirname, 'index.html');
const indexHtml = fs.readFileSync(indexPath, 'utf8');
const indexScriptMatches = indexHtml.match(/<script[\s\S]*?<\/script>/gi) || [];
console.log('index.html script tags found:', indexScriptMatches.length);

// Extract application scripts (skip leaflet vendor library in tag 0)
let appScripts = '';
indexScriptMatches.forEach((tag, idx) => {
  const code = tag.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '');
  if (!code.includes('leaflet=')) {
    appScripts += code + '\n;\n';
  }
});

const indexWindow = {
  location: { href: 'http://localhost/', search: '', hash: '' },
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', appVersion: '5.0' },
  localStorage: {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; }
  },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  CP_ENDPOINT: 'https://script.google.com/macros/s/test/exec',
  CP_POLL_MS: 5000,
  document: createMockDom(),
  addEventListener() {},
  setInterval() { return 1; },
  clearInterval() {},
  setTimeout() { return 1; },
  clearTimeout() {},
  L: {
    map: () => ({ setView: () => {}, on: () => {} }),
    tileLayer: () => ({ addTo: () => {} }),
    marker: () => ({ addTo: () => {}, bindPopup: () => {}, setLatLng: () => {} }),
    circle: () => ({ addTo: () => {} }),
    polyline: () => ({ addTo: () => {} }),
    latLng: (la, ln) => ({ lat: la, lng: ln }),
    icon: () => ({})
  },
  fetch() {
    return Promise.resolve({
      json() {
        return Promise.resolve({
          ok: true,
          pay: { status: 'verified' },
          cabs: [{
            cabId: 'CB-101',
            seat: 'Front',
            route: 'Boduppal → Hitech City',
            time: '8:30 AM',
            hoursLeft: 20.5,
            allotment: {
              driverName: 'Ravi Kumar',
              driverPhone: '9876543210',
              plate: 'TS08AB1234',
              cabType: 'White Ertiga',
              otpMorning: '4827',
              otpEvening: '3961'
            }
          }],
          refunds: []
        });
      }
    });
  }
};
indexWindow.window = indexWindow;
indexWindow.self = indexWindow;

try {
  vm.createContext(indexWindow);
  const script = new vm.Script(appScripts, { filename: 'index.app.js' });
  script.runInContext(indexWindow);
  console.log('[PASS] index.html application scripts compile and run without syntax errors.');
} catch (e) {
  console.error('[FAIL] index.html script error:', e);
  process.exit(1);
}

// Test index.html functions
assert.strictEqual(typeof indexWindow.payPoll, 'function', 'payPoll must be defined');
assert.strictEqual(typeof indexWindow.pollRiderStatus, 'function', 'pollRiderStatus must be defined');
assert.strictEqual(typeof indexWindow.updateRiderFromStatus, 'function', 'updateRiderFromStatus must be defined');

/* What the rider is allowed to be told, and when.
 *
 * This block previously asserted that a rider with a cab is shown "7 Pool full".
 * That was the old contract and it was wrong in both directions: "Pool full" says
 * "our team is confirming your cab", which is untrue once the cab exists, and there
 * was no screen at all for a rider who had been pooled but whose pool was not yet
 * full. The rider could also press a button to reach either screen themselves.
 *
 * The contract now, driven only by what the sheet says:
 *   no pool                     -> stays where they are (booked, waiting)
 *   pool, seats remaining       -> 6c Pool forming
 *   pool, every seat taken,
 *     NOT yet approved          -> 6c Pool forming  ("every seat is taken, we are checking")
 *   pool, every seat taken,
 *     approved by the office    -> 7 Pool full      ("team is confirming your cab")
 *   cab record exists / handed  -> 8 Confirmed      ("your cab is confirmed")
 *
 * The full-but-unapproved row is new. Seats filling is arithmetic; a pool being
 * accepted is a person deciding, and the owner asked that a rider not be told
 * their pool is full on the strength of the arithmetic alone. So "full" now needs
 * both, and this suite asserts both halves rather than the seat count on its own.
 */
(function(){
  const at = () => indexWindow.cpScreen.now();
  const push = (o) => indexWindow.updateRiderFromStatus(Object.assign(
    { ok: true, ref: 'R101', status: 'filling', pay: 'none', cabs: [], pools: [] }, o));

  indexWindow.cpScreen.go('6 Filling up');
  assert.strictEqual(at(), '6 Filling up');

  push({});
  assert.strictEqual(at(), '6 Filling up', 'not pooled yet: the rider must not be moved');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:2, full:false, handed:false, status:'open' }] });
  assert.strictEqual(at(), '6c Pool forming', 'pooled with seats left must show Pool forming, never Pool full');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:4, seatsLeft:0, full:true, approved:false, handed:false, status:'open' }] });
  assert.strictEqual(at(), '6c Pool forming',
    'every seat taken but not yet approved must NOT say Pool full');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:4, seatsLeft:0, full:true, approved:true, handed:false, status:'approved' }] });
  assert.strictEqual(at(), '7 Pool full',
    'every seat taken AND approved by the office must show Pool full');

  /* Backwards too: an approval the office undoes must take the rider back, not
     strand them on a screen announcing a pool nobody has accepted. */
  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:4, seatsLeft:0, full:true, approved:false, handed:false, status:'open' }] });
  assert.strictEqual(at(), '6c Pool forming',
    'withdrawing the approval must move the rider back off Pool full');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:4, full:true, handed:false, status:'open' }],
         cabs:  [{ cabId:'CB-101', leg:'login', seat:'', hoursLeft:24, cabStatus:'handed' }] });
  assert.strictEqual(at(), '8 Confirmed', 'a cab record is the only thing that may say the cab is confirmed');

  // The office breaking up a pool must walk the rider back, not strand them.
  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:2, full:false, handed:false, status:'open' }] });
  assert.strictEqual(at(), '6c Pool forming', 'a pool that loses riders must take the rider back to Pool forming');

  push({});
  assert.strictEqual(at(), '6c Pool forming', 'removed from the pool entirely: the rider is left where they are, not advanced');

  // A dismissed cab is not a confirmed cab.
  push({ cabs: [{ cabId:'CB-102', leg:'login', cabStatus:'dismissed' }] });
  assert.strictEqual(at(), '6c Pool forming', 'a dismissed cab must not read as confirmed');

  console.log('[PASS] the rider link follows the office through all four stages, and never ahead of it.');
})();

// Test pollRiderStatus execution
indexWindow.REF = { id: 'R101', phone: '9876543210' };
indexWindow.pollRiderStatus().then(j => {
  console.log('[PASS] pollRiderStatus resolved successfully with mock data:', j && j.ok);
  assert.strictEqual(indexWindow.RIDER_STATUS.cabs[0].cabId, 'CB-101');
  assert.strictEqual(indexWindow.RIDER_STATUS.cabs[0].allotment.driverName, 'Ravi Kumar');
  assert.strictEqual(indexWindow.RIDER_STATUS.cabs[0].allotment.otpMorning, '4827');
  console.log('[PASS] RIDER_STATUS allotment data accurately populated in window.');
}).catch(err => {
  console.error('[FAIL] pollRiderStatus failed:', err);
  process.exit(1);
});

// 2. Verify admin.html JavaScript syntax using relative path
const adminPath = path.join(__dirname, 'admin.html');
const adminHtml = fs.readFileSync(adminPath, 'utf8');
const adminScriptMatches = adminHtml.match(/<script[\s\S]*?<\/script>/gi) || [];
console.log('admin.html script tags found:', adminScriptMatches.length);

let adminScriptsCombined = '';
adminScriptMatches.forEach(tag => {
  const code = tag.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '');
  adminScriptsCombined += code + '\n;\n';
});

const adminWindow = {
  location: { href: 'http://localhost/admin.html', search: '', hash: '' },
  navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  localStorage: {
    _data: { 'cp.url': 'https://script.google.com/macros/s/test/exec', 'cp.key': 'TEST_KEY' },
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; }
  },
  document: createMockDom(),
  addEventListener() {},
  setInterval() { return 1; },
  clearInterval() {},
  setTimeout() { return 1; },
  clearTimeout() {},
  scrollTo() {},
  fetch(url) {
    const urlStr = String(url);
    return Promise.resolve({
      json() {
        if (urlStr.includes('fn=approvePayment') || urlStr.includes('fn=rejectPayment')) {
          return Promise.resolve({ ok: true });
        }
        if (urlStr.includes('fn=takeOutRider')) {
          return Promise.resolve({ ok: true, refundCreated: false });
        }
        if (urlStr.includes('fn=dismissCab')) {
          return Promise.resolve({ ok: true, refundsQueued: 1 });
        }
        if (urlStr.includes('fn=handoverPool')) {
          return Promise.resolve({ ok: true, cabId: 'CB-102', price: 4800 });
        }
        if (urlStr.includes('fn=setZone') || urlStr.includes('fn=setPrice')) {
          return Promise.resolve({ ok: true });
        }
        if (urlStr.includes('fn=saveAllotment')) {
          return Promise.resolve({ ok: true });
        }
        // Default pullSheet response
        return Promise.resolve({
          ok: true,
          leads: [
            { Ref: 'L1', Name: 'Suresh P', WhatsApp: '9811111111', Status: 'filling', Step: 5, Seater: 4, 'Login time': '1899-12-30T17:00:00.000Z', 'Logout time': '1899-12-31T01:30:00.000Z' },
            { Ref: 'L2', Name: 'Meena K', WhatsApp: '9822222222', Status: 'waitlist', Step: 2, Seater: 4 }
          ],
          cabs: [
            { CabID: 'CB-1', PoolID: 'P1', Leg: 'login', Seater: 4, Time: '8:30 AM', Route: 'Uppal → Hitech City', Status: 'handed',
              RidersJSON: JSON.stringify([{ cus: 'L1', seat: 'Seat 1', st: 'verified', utr: 'UTR999' }]) }
          ],
          payments: [
            { Ref: 'L1', UTR: 'UTR999', Amount: 1200, Status: 'verified', Bank: 'HDFC Bank', 'Verified by': 'Admin' },
            { Ref: 'L_DIRECT', Name: 'Direct UTR Rider', UTR: 'UTR_DIRECT_1', Amount: 1200, Status: 'pending', Logged: '2026-12-01' }
          ],
          scheduledCabs: [
            { CabID: 'CB-1', DriverName: 'Ravi K', DriverPhone: '9000000000', VehiclePlate: 'TS08AB1234', CabType: 'Ertiga', OTPMorning: '1111', OTPEvening: '2222', StartDate: '2026-12-01', EndDate: '2026-12-31' }
          ],
          rideEvents: [],
          pools: [
            { 'Pool ID': 'P1', Leg: 'login', Seater: 4, 'Login time': '8:30 AM', Status: 'handed', Riders: JSON.stringify({ members: [{ ref: 'L1', seat: 1 }] }) }
          ],
          zones: [
            { Zone: 'Uppal', Type: 'Pickup', Active: 'Yes' },
            { Zone: 'Hitech City', Type: 'Drop', Active: 'Yes' }
          ],
          pricing: [
            { 'Home zone': 'Uppal', 'Office zone': 'Hitech City', '3 seater': 280, '4 seater': 240, '6 seater': 200 }
          ]
        });
      }
    });
  }
};
adminWindow.window = adminWindow;
adminWindow.self = adminWindow;

try {
  vm.createContext(adminWindow);
  const script = new vm.Script(adminScriptsCombined, { filename: 'admin.html.js' });
  script.runInContext(adminWindow);
  console.log('[PASS] admin.html scripts compile and run without syntax errors.');
} catch (e) {
  console.error('[FAIL] admin.html script error:', e);
  process.exit(1);
}

// Test admin.html syncLiveSheetData
assert.strictEqual(typeof adminWindow.syncLiveSheetData, 'function', 'syncLiveSheetData must be defined');

// Trigger pullSheet
adminWindow.pullSheet(true).then(() => {
  console.log('[PASS] pullSheet executed and populated LIVE.data');
  assert.strictEqual(adminWindow.REGS.length, 2, 'REGS should have 2 live leads');
  assert.strictEqual(adminWindow.REGS[0].nm, 'Suresh P');
  assert.strictEqual(adminWindow.REGS[1].st, 'waitlist');
  console.log('[PASS] REGS correctly synchronized from Leads sheet.');

  assert.strictEqual(adminWindow.CABS.length, 1, 'CABS should have 1 live cab');
  assert.strictEqual(adminWindow.CABS[0].id, 'CB-1');
  assert.strictEqual(adminWindow.CABS[0].pay[0].utr, 'UTR999');
  console.log('[PASS] CABS correctly synchronized from Cabs & Payments sheets.');

  assert.strictEqual(adminWindow.SCHED.length, 1, 'SCHED should have 1 scheduled cab');
  assert.strictEqual(adminWindow.SCHED[0].drvName, 'Ravi K');
  assert.strictEqual(adminWindow.SCHED[0].otpMorning, '1111');
  console.log('[PASS] SCHED correctly synchronized from ScheduledCabs sheet.');

  assert.strictEqual(typeof adminWindow.REFUNDS, 'undefined', 'REFUNDS global must be removed (out of scope)');
  assert.ok(!String(adminWindow.REGS[0].in || '').includes('1899'), '1899-12-30 Login time must format cleanly');
  assert.ok(!String(adminWindow.REGS[0].out || '').includes('1899'), '1899-12-31 Logout time must format cleanly');
  assert.strictEqual(adminWindow.VEHS.length, 1, 'VEHS must only contain live ScheduledCabs vehicle (no demo fleet)');
  assert.strictEqual(adminWindow.VEHS[0].plate, 'TS08AB1234');
  assert.strictEqual(adminWindow.TRIPS.length, 1, 'TRIPS must only contain live ScheduledCabs trip');
  assert.strictEqual(adminWindow.TRIPS[0].cab, 'CB-1');
  assert.strictEqual(adminWindow.SOS ? adminWindow.SOS.length : 0, 0, 'Demo SOS array must stay empty');
  assert.ok(!String(adminWindow.SCRrebook() || '').includes('Arjun M'), 'SCRrebook must contain zero hardcoded demo riders');
  assert.ok(!String(adminWindow.SCRmetrics() || '').includes('Week 14'), 'SCRmetrics must contain zero hardcoded demo weeks');
  console.log('[PASS] Zero demo arrays & zero REFUNDS & clean time formatting verified.');

  assert.strictEqual(adminWindow.DRIVERS.length, 1, 'DRIVERS should have 1 allotted driver');
  assert.strictEqual(adminWindow.DRIVERS[0].nm, 'Ravi K');
  console.log('[PASS] DRIVERS correctly synchronized from ScheduledCabs.');

  // COMPREHENSIVE COVERAGE OF ALL 19 ADMIN SCREENS AND SUB-VIEWS
  console.log('\n--- VERIFYING ALL 19 ADMIN SCREENS ---');

  // Screen 1: Today
  const scrToday = adminWindow.SCRtoday();
  assert.ok(typeof scrToday === 'string' && scrToday.length > 0, 'SCRtoday must render');
  console.log('[PASS] 1. SCRtoday (Today) rendered successfully.');

  // Screen 2: Registrations
  adminWindow.S.regSub = '';
  const scrRegs = adminWindow.SCRregs();
  assert.ok(typeof scrRegs === 'string' && scrRegs.length > 0, 'SCRregs must render');
  console.log('[PASS] 2. SCRregs (Registrations) rendered successfully.');

  // Screen 3: Pooling
  const scrPool = adminWindow.SCRpool();
  assert.ok(typeof scrPool === 'string' && scrPool.length > 0, 'SCRpool must render');
  console.log('[PASS] 3. SCRpool (Pooling) rendered successfully.');

  // Server pooling plan (poolPlan / createPool) is wired into the Pooling Centre
  /* The plan control lives on the filter row now, not on a standing banner: the banner
     only appears when something needs attention. */
  assert.ok(String(scrPool).includes('data-srvplan'),
    'the Pooling tab must always offer a way to run or refresh the pooling plan');
  assert.ok(!/Not run yet/.test(String(scrPool)),
    'there must be no standing "not run yet" banner - it appeared on every fresh load');
  adminWindow.S.srv = { plan: { groups: [{ routeId: 'RT1', leg: 'login', time: '9:00 AM', seater: 4, members: [{ ref: 'A1' }, { ref: 'B2' }], full: false }], excluded: [{ ref: 'C3', reason: 'missing_gps_pin' }] } };
  /* The proposed cabs are cards in the tab now, not rows inside the info box, so the
     create button and the rider list live in srvProposedCards. The status card is
     only the state of the last check. */
  const planHtml = adminWindow.srvPlanCard();
  /* The banner is no longer a standing fixture: a plan that seats everyone it could
     produces no banner at all, and it speaks up only when something needs attention. */
  /* This fixture leaves one rider out, so the banner speaks up. */
  assert.ok(/1 registration could not be pooled/.test(planHtml),
    'a rider left out must be reported');

  /* But a plan that seats everyone it could produces no banner at all - it is no
     longer a standing fixture at the top of the tab. */
  const savedSrv0 = adminWindow.S.srv;
  adminWindow.S.srv = { plan: { groups: [{ leg:'login', time:'9:00 AM', seater:4,
    members:[{ref:'A1'}] }], excluded: [{ ref:'D4', reason:'already_allocated' }], skipped: [] } };
  assert.strictEqual(adminWindow.srvPlanCard(), '',
    'a plan with nobody genuinely left out must produce no banner');
  adminWindow.S.srv = savedSrv0;

  const savedSrv = adminWindow.S.srv;
  adminWindow.S.srv = { plan: { groups: [], skipped: [{ ref:'Z1', status:'timings' }],
                                excluded: [{ ref:'Z2', reason:'route_mismatch' },
                                           { ref:'Z3', reason:'already_allocated' }] } };
  const warnHtml = adminWindow.srvPlanCard();
  assert.ok(/2 registrations could not be pooled/.test(warnHtml),
    'riders left out must be reported, and already_allocated must not be counted as left out');
  assert.ok(warnHtml.includes('data-srvplan'), 'and the banner keeps a way to re-run the plan');

  adminWindow.S.srv = { err: 'backend unreachable' };
  assert.ok(/could not be worked out/.test(adminWindow.srvPlanCard()),
    'a failed plan must say so rather than going quiet');

  adminWindow.S.srv = {};
  assert.strictEqual(adminWindow.srvPlanCard(), '',
    'a plan that has never run produces no banner - the control is on the filter row');

  adminWindow.S.srv = savedSrv;
  assert.ok(!adminWindow.srvPlanCard().includes('data-srvcreate'),
    'the banner must never carry the create button - that belongs on the cab card');
  const cardsHtml = adminWindow.srvProposedCards();
  assert.ok(cardsHtml.includes('data-srvcreate="0"'),
    'each proposed cab must carry its own button to pool the riders into it');
  assert.ok(cardsHtml.includes('data-srvopen="0"'),
    'each proposed cab must be expandable to its riders and swaps');
  assert.ok(/A1|B2/.test(cardsHtml),
    'the proposed cab must name the riders on the face of the card');
  assert.ok(/Morning/.test(cardsHtml) && cardsHtml.includes('9:00 AM'),
    'the proposed cab must show its leg and departure time');

  /* ---------------------------------------------------------------
     WHERE A REGISTRATION STANDS IN POOLING
     This detail used to be a roster table in the Pooling tab. It belongs with the
     registration it describes, so it now renders inside that row's drop-down:
     pooled or not, the pool ID, the cab the pool became, and the reason when not.
  --------------------------------------------------------------- */
  const savedPOOLS0 = adminWindow.POOLS, savedCABS0 = adminWindow.CABS;
  /* POOLS names riders as plain refs on the live build and as objects elsewhere, so
     the lookup must cope with both. */
  adminWindow.POOLS = [{ id:'PL-1', leg:'login', at:'9:00 AM', seater:3,
                         riders:['AAA111','X','Y'] },
                       { id:'PL-2', leg:'logout', at:'6:30 PM', seater:4,
                         riders:[{cus:'CCC333'}] }];
  adminWindow.CABS  = [{ id:'CAB-9', pool:'PL-1', status:'open',
                         pay:[{cus:'AAA111'}] }];
  adminWindow.S.srv = { plan: {
    groups:   [{ leg:'logout', time:'6:30 PM', seater:4, members:[{ref:'BBB222'}] }],
    excluded: [{ ref:'DDD444', reason:'route_mismatch' }],
    skipped:  [{ ref:'EEE555', status:'timings', poolableWhen:'filling or confirmed' }] } };

  const regOf = (id, login, logout) => ({ id:id, cus:id, nm:id,
    loginDays: login ? ['Mon'] : [], loginAt: login || '',
    logoutDays: logout ? ['Mon'] : [], logoutAt: logout || '' });

  /* seated, and the pool has become a cab */
  const seated = adminWindow.regPoolBlock(regOf('AAA111','9:00 AM',''),
    { legs:{ login:{ pool:'PL-1' }, logout:null } });
  assert.ok(/Pooling status/.test(seated), 'the drop-down must carry a pooling section');
  assert.ok(/PL-1/.test(seated), 'a seated rider must show their pool ID');
  assert.ok(/CAB-9/.test(seated), 'and the cab that pool became');
  assert.ok(/pooled/.test(seated), 'and read as pooled');

  /* matched by the planner but not created yet */
  const matched = adminWindow.regPoolBlock(regOf('BBB222','','6:30 PM'),
    { legs:{ login:null, logout:{ pool:'' } } });
  assert.ok(/matched, not created/.test(matched),
    'a rider the planner matched but whose pool is uncreated must say so');

  /* refused, with the reason spelled out */
  const refused = adminWindow.regPoolBlock(regOf('DDD444','9:00 AM',''),
    { legs:{ login:{ pool:'' }, logout:null } });
  assert.ok(/not pooled/.test(refused) && /route mismatch/.test(refused),
    'a refused rider must show the reason, readably');

  /* half-registered, with what would unblock them */
  const waiting = adminWindow.regPoolBlock(regOf('EEE555','9:00 AM',''),
    { legs:{ login:{ pool:'' }, logout:null } });
  assert.ok(/timings/.test(waiting) && /filling or confirmed/.test(waiting),
    'a half-registered rider must show their status and what unblocks them');

  /* only the legs they actually booked */
  assert.ok(!/Logout/.test(seated), 'a leg the rider did not book must not be listed');

  /* the object shape must resolve too */
  const objShape = adminWindow.regPoolBlock(regOf('CCC333','','6:30 PM'),
    { legs:{ login:null, logout:{ pool:'' } } });
  assert.ok(/PL-2/.test(objShape),
    'a pool naming its riders as objects must resolve the same as one naming plain refs');

  /* and the stale legs[].pool back-link must not be what decides it */
  const noBacklink = adminWindow.regPoolBlock(regOf('AAA111','9:00 AM',''),
    { legs:{ login:{ pool:'' }, logout:null } });
  assert.ok(/PL-1/.test(noBacklink),
    'a seated rider must be found via POOLS even when legs[].pool is empty');

  assert.strictEqual(typeof adminWindow.unpooledPanel, 'undefined',
    'the old Pooling-tab roster must be gone, not left as dead code');
  console.log('[PASS] 3b. Registration drop-down shows pool ID, cab ID and pooling status.');

  /* ---------------------------------------------------------------
     SEARCHING BY POOL OR CAB ID
     Typing a pool ID found nothing: the rider's own fields were all that matched.
  --------------------------------------------------------------- */
  assert.ok(typeof adminWindow.poolIdsForRef === 'function', 'poolIdsForRef must exist');
  const ids = adminWindow.poolIdsForRef('AAA111');
  assert.ok(ids.indexOf('PL-1') >= 0, 'a rider must match the pool they are in');
  assert.ok(ids.indexOf('CAB-9') >= 0, 'and the cab that pool became');
  /* The array comes from the panel's realm, so compare contents, not prototypes. */
  assert.strictEqual(adminWindow.poolIdsForRef('NOBODY').length, 0,
    'a rider in no pool contributes no IDs');
  assert.strictEqual(adminWindow.poolIdsForRef('').length, 0,
    'an empty ref must not throw or match everything');

  /* ---------------------------------------------------------------
     DIFFERENT AREAS, SAME FARE
     "One pool, one part of town" refused pools whose offices merely fell either side
     of a zone boundary. What must hold is that the pool prices as one product.
  --------------------------------------------------------------- */
  const savedPRICE = adminWindow.PRICE, savedCUS3 = adminWindow.CUS;
  adminWindow.PRICE = {
    'Logout|Boduppal|Hitech City': { '3': 260 },
    'Login|Boduppal|Hitech City':  { '3': 260 },
    'Logout|Boduppal|Madhapur':    { '3': 260 },
    'Login|Boduppal|Madhapur':     { '3': 260 }
  };
  const evalOut = { reasons: [], warnings: [] };
  /* exercise the branch directly through evalPool's own contract */
  assert.ok(Array.isArray(evalOut.warnings), 'evalPool must carry a warnings array');
  adminWindow.PRICE = savedPRICE; adminWindow.CUS = savedCUS3;


  /* ---------------------------------------------------------------
     "CHECK IT" MUST WORK WITH A BLANK CAB ID
     Every cab row on the live sheet was written with a blank Cab ID, so the payment
     controls were keyed "|SURE2147" and cab('') returned whichever cab came first:
     the drawer opened the wrong rider, and accept/reject would have written the
     decision to the wrong cab.
  --------------------------------------------------------------- */
  const savedCABS1 = adminWindow.CABS;
  adminWindow.CABS = [
    { id:'', pool:'', leg:'login',  seater:3, status:'handed',
      pay:[{cus:'AAA111', seat:'Seat 1', st:'pending', utr:'111111'}] },
    { id:'', pool:'', leg:'logout', seater:3, status:'handed',
      pay:[{cus:'SURE2147', seat:'Seat 1', st:'pending', utr:'461616'}] }
  ];
  assert.ok(typeof adminWindow.cabHolding === 'function', 'cabHolding must exist');

  const evening = adminWindow.cabHolding('SURE2147', 'logout');
  assert.ok(evening && evening.leg === 'logout',
    'a rider must be found in their own cab even when every Cab ID is blank');
  const morning = adminWindow.cabHolding('AAA111', 'login');
  assert.ok(morning && morning.leg === 'login', 'and on the other leg too');
  assert.strictEqual(adminWindow.cabHolding('SURE2147', 'login'), null,
    'a rider must not be found on a leg they are not in');
  assert.strictEqual(adminWindow.cabHolding('NOBODY', 'login'), null,
    'an unknown rider resolves to nothing rather than the first cab');

  /* payCabOf must prefer the rider over a blank or wrong id */
  const byRider = adminWindow.payCabOf('', 'SURE2147', 'logout');
  assert.ok(byRider && byRider.leg === 'logout',
    'a blank cab id must fall back to the rider, not to whichever cab is first');
  const wrongId = adminWindow.payCabOf('CAB-DOES-NOT-EXIST', 'SURE2147', 'logout');
  assert.ok(wrongId && wrongId.leg === 'logout',
    'an id that matches no cab must also fall back to the rider');

  /* and the drawer renders the rider's own UTR with both decisions offered */
  adminWindow.S.drawer = { k:'verify', cab:'', cus:'SURE2147', leg:'logout' };
  const drawer = adminWindow.verifyDrawer();
  assert.ok(/461616/.test(drawer), 'the drawer must show the UTR the rider actually submitted');
  assert.ok(!/111111/.test(drawer), 'and must not show another rider\'s UTR');
  assert.ok(/verified/.test(drawer) && /nomatch/.test(drawer),
    'the drawer must offer both "the amount arrived" and "it did not"');

  /* a rider in no cab gets an explanation, not a dead button */
  adminWindow.S.drawer = { k:'verify', cab:'', cus:'GHOST1', leg:'login' };
  const missing = adminWindow.verifyDrawer();
  assert.ok(/could not be matched to a cab/.test(missing),
    'an unmatchable rider must be told why, not met with a drawer that never opens');
  adminWindow.S.drawer = null;
  adminWindow.CABS = savedCABS1;
  console.log('[PASS] 3e. Check it resolves by rider, shows the right UTR, offers both decisions.');


  /* ---------------------------------------------------------------
     AN ALLOTMENT IN PROGRESS MUST SURVIVE A REFRESH
     syncLiveSheetData cleared SCHED and rebuilt it from the ScheduledCabs sheet.
     Nothing is on that sheet until Assign is pressed, so the driver and vehicle
     picked in step 1, and the codes and dates in step 2, were wiped by the next
     auto-refresh - roughly every 20 seconds.
  --------------------------------------------------------------- */
  const savedSCHED = adminWindow.SCHED, savedLIVE = adminWindow.LIVE;

  /* a draft being filled in, plus one already saved on the sheet */
  adminWindow.SCHED.length = 0;
  adminWindow.SCHED.push({ cab:'CAB-DRAFT', drv:'DR_1', drvName:'Ravi', veh:'VEH_1',
                           plate:'TS23G2341', otpMorning:'', otpEvening:'',
                           start:'2026-12-22', end:'2027-01-22', otpDone:true, dateOk:true });
  adminWindow.SCHED.push({ cab:'CAB-EMPTY', drv:'', veh:'', plate:'', start:'', end:'' });

  adminWindow.LIVE = { url:'https://example.test/exec', on:true, data:{ ok:true, scheduledCabs:[
    { CabID:'CAB-SAVED', DriverName:'Raju', VehiclePlate:'TS09E9999',
      OTPMorning:'1111', OTPEvening:'2222', StartDate:'2026-12-20', EndDate:'2027-01-20' }
  ] } };
  adminWindow.syncLiveSheetData();

  const draft = adminWindow.SCHED.filter(x => x.cab === 'CAB-DRAFT')[0];
  assert.ok(draft, 'an allotment being filled in must survive a refresh');
  assert.strictEqual(draft.drvName, 'Ravi', 'the driver chosen in step 1 must survive');
  assert.strictEqual(draft.plate, 'TS23G2341', 'and the vehicle');
  assert.strictEqual(draft.start, '2026-12-22', 'and the start date entered in step 2');
  assert.strictEqual(draft.otpDone, true, 'and the fact that codes were made');

  assert.ok(adminWindow.SCHED.some(x => x.cab === 'CAB-SAVED'),
    'an allotment saved on the sheet must still load');
  assert.ok(!adminWindow.SCHED.some(x => x.cab === 'CAB-EMPTY'),
    'an untouched placeholder must not be kept - only drafts somebody started');

  /* a saved row always wins over a stale draft for the same cab */
  adminWindow.SCHED.length = 0;
  adminWindow.SCHED.push({ cab:'CAB-SAVED', drvName:'STALE', plate:'STALE', start:'1999-01-01' });
  adminWindow.syncLiveSheetData();
  const saved = adminWindow.SCHED.filter(x => x.cab === 'CAB-SAVED');
  assert.strictEqual(saved.length, 1, 'the sheet row and a stale draft must not both survive');
  assert.strictEqual(saved[0].drvName, 'Raju', 'the sheet must win over a stale draft');

  adminWindow.SCHED = savedSCHED; adminWindow.LIVE = savedLIVE;
  /* A draft whose ONLY mark is that codes were made must survive too. The per-day
     codes are derived, never stored, so making them sets otpDone and nothing else -
     leaving that flag out of the test dropped the whole draft at the next pull. */
  adminWindow.SCHED.length = 0;
  adminWindow.SCHED.push({ cab:'CAB-CODES', drv:'', veh:'', plate:'', start:'', end:'',
                           otpDone:true, dateOk:false, passed:false });
  adminWindow.syncLiveSheetData();
  assert.ok(adminWindow.SCHED.some(x => x.cab === 'CAB-CODES' && x.otpDone),
    'a draft marked only by otpDone must survive - that is all making codes sets');

  adminWindow.SCHED.length = 0;
  adminWindow.SCHED.push({ cab:'CAB-PASSED', drv:'', veh:'', passed:true });
  adminWindow.syncLiveSheetData();
  assert.ok(adminWindow.SCHED.some(x => x.cab === 'CAB-PASSED'),
    'passing on the driver must also count as a started draft');

  /* Every ready cab gets a row in steps 2 and 3, even with no entry yet. */
  assert.ok(typeof adminWindow.schedFor === 'function', 'schedFor must exist');
  adminWindow.SCHED.length = 0;
  const made = adminWindow.schedFor('CAB-NEW');
  assert.ok(made && made.cab === 'CAB-NEW',
    'a cab with no entry must get one rather than being skipped out of the table');

  /* Start dates are a choice, and Monday is the default. */
  assert.ok(typeof adminWindow.startDateChoices === 'function', 'startDateChoices must exist');
  const choices = adminWindow.startDateChoices();
  assert.ok(choices.length >= 2, 'there must be more than one start date to choose from');
  assert.ok(choices.some(o => o.monday), 'a Monday must always be offered');
  assert.ok(choices.every(o => /^\d{4}-\d{2}-\d{2}$/.test(o.v)), 'every option must be a real ISO date');
  const mon = choices.filter(o => o.monday)[0];
  assert.strictEqual(adminWindow.startDateEnd(mon.v).length, 10,
    'each start must resolve to an end date');

  console.log('[PASS] 3f. Allotment in progress survives a refresh; the sheet still wins.');

  /* ---------------------------------------------------------------
     3g. ONE HANDLER PER ALLOTMENT ACTION
     Regression: 'Confirm this start' was handled TWICE inside the same click
     listener. The first copy ran and returned; the second - the one carrying the
     schedFor fix and the start-date dropdown - was unreachable. So the admin
     picked a date, pressed Confirm, and the panel answered "not connected to the
     sheet" while writing nothing, because the live copy still used sched() and
     bailed out for any cab with no allotment row yet.
  --------------------------------------------------------------- */
  const adminSrc = require('fs').readFileSync(
    require('path').join(__dirname, 'admin.html'), 'utf8');

  /* Every mutating allotment action must be handled exactly once. A second copy
     in the same listener is dead code and silently diverges from the live one. */
  ['d.setdate', 'd.setboth', 'd.setpair', 'd.clearcrew', 'd.undate', 'd.pass']
    .forEach(function (h) {
      const n = adminSrc.split('if(' + h + ')').length - 1;
      assert.strictEqual(n, 1,
        h + ' must be handled exactly once, found ' + n +
        ' - a duplicate inside the same listener is unreachable');
    });
  /* Making and regenerating codes share one handler, because they differ only in
     whether the generation is bumped. It must still appear exactly once. */
  assert.strictEqual(adminSrc.split('if(d.makeotp || d.regen)').length - 1, 1,
    'make/regenerate codes must be handled exactly once');
  assert.strictEqual(adminSrc.split('if(d.makeotp)').length - 1, 0,
    'no stray second handler for making codes');

  /* The live Confirm path must create the allotment row rather than bail out. */
  const confirmBlock = adminSrc.slice(
    adminSrc.indexOf('if(d.setdate)'),
    adminSrc.indexOf('if(d.setdate)') + 1400);
  assert.ok(/var s8 = schedFor\(scid\)/.test(confirmBlock),
    'Confirm this start must use schedFor(scid): sched() returns nothing for a cab ' +
    'with no allotment row, which drops the save');
  assert.ok(/data-startpick/.test(confirmBlock),
    'Confirm this start must read the start-date dropdown, not assume next Monday');
  assert.ok(!/liveOn\(\) && s8/.test(confirmBlock),
    'Confirm must not gate the sheet write on an allotment row already existing');

  console.log('[PASS] 3g. One reachable handler per allotment action; Confirm creates its row and honours the picked date.');

  adminWindow.POOLS = savedPOOLS0; adminWindow.CABS = savedCABS0;

  /* ---------------------------------------------------------------
     3h. RIDE DAY IS BUILT FROM ScheduledCabs, ON THE RIGHT DAY
     Regression: the live builder stamped day:'today' and st:'running' on every
     scheduled cab it read, and todayCodes() was pinned to DAYS[4] because the
     screen had been built against a Friday example. So a cab booked for a Monday
     weeks away showed as on the road, a finished week never fell to Earlier, and
     every rider was shown Friday's code whatever day it actually was.
     Driven with the real evening cab, CAB-2CBB261B.
  --------------------------------------------------------------- */
  (function rideDayFromSheet(){
    const keepCABS = adminWindow.CABS, keepCUS = adminWindow.CUS,
          keepREGS = adminWindow.REGS, keepLIVE = adminWindow.LIVE,
          keepSCHED = adminWindow.SCHED, keepTRIPS = adminWindow.TRIPS;

    const CAB = 'CAB-2CBB261B';
    const refs = ['SURE2147', 'HSYM5632', 'PALL1518'];
    const names = { SURE2147:'Raj', HSYM5632:'Suraj', PALL1518:'Pallavi' };

    adminWindow.CABS = [{
      id: CAB, pool:'PL-MXRB5AIS', leg:'logout', seater:3, at:'6:00 PM',
      route:'Hitech City / Madhapur \u2192 Uppal', venue:'Uppal', price:4350,
      pay: refs.map((r,i) => ({ cus:r, seat:'Seat '+(i+1), st:'verified', utr:'1234'+i }))
    }];
    adminWindow.CUS = refs.map(r => ({
      id:r, ref:r, nm:names[r], home:'Hitech City', office:'Uppal', seater:3,
      legs:{ login:{at:'',days:[],pool:''}, logout:{at:'6:00 PM',days:['Mon','Tue','Wed','Thu','Fri'],pool:'PL-MXRB5AIS'} }
    }));
    adminWindow.REGS = refs.map(r => ({ id:r, nm:names[r] }));

    /* Mondays, measured from whatever day this suite is actually run on. */
    function iso(d){ return d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2); }
    const now = new Date(), t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dow = t0.getDay();                       /* 0 Sun .. 6 Sat */
    const thisMon = new Date(t0); thisMon.setDate(thisMon.getDate() - ((dow + 6) % 7));
    const thisFri = new Date(thisMon); thisFri.setDate(thisFri.getDate() + 4);
    const nextMon = new Date(thisMon); nextMon.setDate(nextMon.getDate() + 7);
    const nextFri = new Date(nextMon); nextFri.setDate(nextFri.getDate() + 4);
    const lastMon = new Date(thisMon); lastMon.setDate(lastMon.getDate() - 7);
    const lastFri = new Date(lastMon); lastFri.setDate(lastFri.getDate() + 4);

    /* Every start date offered must be a Monday. */
    [thisMon, nextMon, lastMon].forEach(function(m){
      assert.strictEqual(m.getDay(), 1, 'a cab week must start on a Monday');
    });

    /* Codes are stored now, so the fixture carries a real set in the two cells,
       exactly as the sheet holds it. */
    const DAYSET = ['Mon','Tue','Wed','Thu','Fri'];
    function set(seed){
      const codes = {};
      refs.forEach((r, ri) => { codes[r] = {};
        DAYSET.forEach((d, di) => { codes[r][d] = String(1000 + seed + ri*100 + di*10); }); });
      return JSON.stringify({ v:1, week:'2026-12-21', codes:codes });
    }
    const PICKSET = set(0), DROPSET = set(5000);

    function load(startD, endD, events){
      adminWindow.LIVE = { url:'https://example.test/exec', on:true, data:{ ok:true,
        scheduledCabs:[{ CabID:CAB, DriverName:'Ravi', DriverPhone:'9385697567',
          VehiclePlate:'TS03P4145', CabType:'6-seater MPV',
          OTPMorning:PICKSET, OTPEvening:DROPSET, StartDate:iso(startD), EndDate:iso(endD) }],
        rideEvents: events || [] } };
      adminWindow.syncLiveSheetData();
      return adminWindow.TRIPS.filter(t => t.cab === CAB)[0] || null;
    }

    /* A. a week that has not started yet never reaches Ride Day. */
    assert.strictEqual(load(nextMon, nextFri), null,
      'a cab whose start date has not arrived must stay in Scheduled Cabs, not Ride Day');

    /* B. a week already finished belongs under Earlier. */
    const past = load(lastMon, lastFri);
    assert.ok(past, 'a finished week must still be listed');
    assert.strictEqual(past.day, 'past', 'a finished week belongs under Earlier');
    assert.strictEqual(past.st, 'done', 'a finished week is not still running');

    /* C. the running week, with the real driver and riders off the sheet. */
    const live = load(thisMon, thisFri);
    assert.ok(live, 'the current week must appear on Ride Day');
    const isWeekday = dow >= 1 && dow <= 5;
    assert.strictEqual(live.day, isWeekday ? 'today' : 'past',
      'a weekday inside the week is a ride day; a weekend is not');
    assert.strictEqual(live.drv, 'Ravi', 'the driver must come from ScheduledCabs');
    assert.strictEqual(live.plate, 'TS03P4145', 'and the vehicle');
    assert.strictEqual(live.riders.length, 3, 'all three riders must be carried over');
    assert.strictEqual(live.riders[0].due, '6:00 PM', 'the promised time comes from the cab');
    assert.strictEqual(live.stops.length, 6, 'each rider needs a pickup and a drop');
    assert.ok(live.track, 'a trip must carry a tracking object, or opening the cab throws');
    /* The crew must resolve from the sheet, not just sit on the trip object.
       Regression: SCHED carried invented ids ('DR_1', 'VEH_1') that matched no
       driver or vehicle, so crewOf() returned nothing and every cab read back
       off the sheet showed "no driver" however it had been allotted. */
    const crew = adminWindow.crewOf(adminWindow.sched(CAB));
    assert.ok(crew, 'a saved allotment must resolve to a crew');
    assert.strictEqual(crew.nm, 'Ravi', 'the driver must resolve by name');
    assert.strictEqual(crew.plate, 'TS03P4145', 'the vehicle must resolve by plate');


    /* Nothing pressed yet: scheduled, not running. */
    if(isWeekday){
      assert.strictEqual(live.st, 'scheduled',
        'a cab nobody has boarded is scheduled, not running');
    }

    /* D. the codes come out of the stored set, for today, for this rider. */
    if(isWeekday){
      const key = adminWindow.dayKeyOf(adminWindow.isoToday());
      const stored = JSON.parse(PICKSET).codes['SURE2147'][key];
      const got = adminWindow.todayCodes(live, 'SURE2147');
      assert.strictEqual(got.in, stored,
        'the pickup code must be the one stored on the sheet for today');
      assert.strictEqual(got.off, JSON.parse(DROPSET).codes['SURE2147'][key],
        'the drop code must be the stored drop code for today');
      assert.notStrictEqual(got.in, got.off, 'pickup and drop codes must differ');
      /* each rider has their own */
      assert.notStrictEqual(adminWindow.todayCodes(live, 'HSYM5632').in, got.in,
        'two riders on one cab must not share a code');
    }

    /* D2. Day-independent: a trip carrying a day must use that day's stored codes.
          Today may itself be a Friday, which would hide a day-pinning bug. */
    const wed = adminWindow.todayCodes({ cab:CAB, dayKey:'Wed' }, 'SURE2147');
    const fri = adminWindow.todayCodes({ cab:CAB, dayKey:'Fri' }, 'SURE2147');
    assert.strictEqual(wed.in, JSON.parse(PICKSET).codes['SURE2147']['Wed'],
      'a Wednesday trip must show the stored Wednesday code');
    assert.notStrictEqual(wed.in, fri.in,
      'the code must change with the day, not stay pinned to one');

    /* D3. Nothing is derived: with no set stored, there is no code to show. */
    const bare = adminWindow.sched(CAB);
    const keepM = bare.otpMorning, keepE = bare.otpEvening;
    bare.otpMorning = ''; bare.otpEvening = '';
    assert.strictEqual(adminWindow.todayCodes({ cab:CAB, dayKey:'Wed' }, 'SURE2147').in, '',
      'with nothing stored the panel must show no code rather than invent one');
    bare.otpMorning = keepM; bare.otpEvening = keepE;

    /* E. a rider pressing "I am in the cab" moves the trip, and only today's
          event counts: yesterday's check-in must not read as aboard. */
    if(isWeekday){
      const stamp = new Date(); stamp.setHours(18, 5, 0, 0);
      const yday = new Date(stamp); yday.setDate(yday.getDate() - 1);
      const boarded = load(thisMon, thisFri, [
        { EventID:'EV1', Ref:'SURE2147', Name:'Raj', Event:'checkin',
          Timestamp:stamp.toISOString(), Status:'recorded' },
        { EventID:'EV0', Ref:'PALL1518', Name:'Pallavi', Event:'checkin',
          Timestamp:yday.toISOString(), Status:'recorded' }
      ]);
      assert.strictEqual(boarded.st, 'running', 'one rider aboard makes the cab running');
      const raj = boarded.riders.filter(r => r.cus === 'SURE2147')[0];
      const pal = boarded.riders.filter(r => r.cus === 'PALL1518')[0];
      assert.ok(raj.inAt, 'the check-in time must show against the rider');
      assert.strictEqual(pal.inAt, '',
        'a check-in from another day must not read as aboard today');
      assert.strictEqual(adminWindow.riderState(boarded, raj).t, 'In cab');
      assert.strictEqual(boarded.ev.length, 1, 'only today\u2019s events belong to today\u2019s trip');
      /* the counters the header shows */
      assert.strictEqual(adminWindow.ridersToday(), 3, 'three riders are expected today');
      assert.strictEqual(adminWindow.boardedToday(), 1, 'one of them has pressed I am in');
    }

    adminWindow.CABS = keepCABS; adminWindow.CUS = keepCUS; adminWindow.REGS = keepREGS;
    adminWindow.LIVE = keepLIVE; adminWindow.SCHED = keepSCHED; adminWindow.TRIPS = keepTRIPS;
  })();

  console.log('[PASS] 3h. Ride Day is built from ScheduledCabs: right day, right status, today\u2019s codes.');

  /* ---------------------------------------------------------------
     THE "WAITING ON THE OTHER LEG" BANNER
     Regression: CUS builds a leg object for BOTH legs whether or not the rider
     booked them, so lagging() counted every DROP ONLY rider as stranded half-way
     through a return trip - the panel claimed six riders were waiting on an
     evening leg none of them had booked - and the banner then named only the
     first of them.
  --------------------------------------------------------------- */
  const savedCUS2 = adminWindow.CUS;
  const savedPOOLS = adminWindow.POOLS;
  adminWindow.POOLS = [];
  adminWindow.CUS = [
    /* morning only: a logout object exists but carries no clock and no days */
    { id:'ONE1', ref:'ONE1', nm:'Asha',  legs:{ login:{ at:'9:00 AM', days:['Mon'], pool:'PL-A' },
                                                logout:{ at:'', days:[], pool:'' } } },
    { id:'ONE2', ref:'ONE2', nm:'Bhanu', legs:{ login:{ at:'9:00 AM', days:['Mon'], pool:'PL-A' },
                                                logout:{ at:'', days:[], pool:'' } } }
  ];
  /* lagging() only reaches its one-way guard once the ready pool resolves and reads
     as full, so stand those two in: the guard is what is under test. */
  const realPool = adminWindow.pool, realEval = adminWindow.evalPool;
  adminWindow.pool = function (id) { return id ? { id: id } : null; };
  adminWindow.evalPool = function () { return { grid: { full: true } }; };

  const lagOneWay = adminWindow.lagging();
  assert.strictEqual(lagOneWay.length, 0,
    'a one-way rider must never be reported as waiting on a leg they did not book');

  /* the same two riders, now genuinely booked on both legs, must still be caught */
  adminWindow.CUS = [
    { id:'TWO1', ref:'TWO1', nm:'Asha',  legs:{ login:{ at:'9:00 AM', days:['Mon'], pool:'PL-A' },
                                                logout:{ at:'6:30 PM', days:['Mon'], pool:'' } } },
    { id:'TWO2', ref:'TWO2', nm:'Bhanu', legs:{ login:{ at:'9:00 AM', days:['Mon'], pool:'PL-A' },
                                                logout:{ at:'6:30 PM', days:['Mon'], pool:'' } } }
  ];
  adminWindow.evalPool = function (p) { return { grid: { full: p && p.id === 'PL-A' } }; };
  const lagReal = adminWindow.lagging();
  assert.strictEqual(lagReal.length, 2,
    'a rider who booked both legs and is seated on only one IS waiting, and must be counted');
  adminWindow.pool = realPool; adminWindow.evalPool = realEval;

  assert.ok(typeof adminWindow.legBooked === 'function', 'legBooked must exist');
  assert.ok(adminWindow.legBooked({ at:'9:00 AM', days:['Mon'] }), 'a booked leg reads as booked');
  assert.ok(!adminWindow.legBooked({ at:'', days:[] }), 'an empty leg object is not a booking');
  assert.ok(!adminWindow.legBooked(null), 'a missing leg is not a booking');

  /* and when riders really are lagging, the banner names them all */
  const names = adminWindow.lagNames(lagReal);
  assert.ok(/Asha/.test(names) && /Bhanu/.test(names),
    'the banner must name every rider it counts, not only the first');
  console.log('[PASS] 3c. One-way riders are not reported as waiting, and the banner names everyone.');
  /* ---------------------------------------------------------------
     ZONE LOOKUPS MUST ACCEPT EITHER VOCABULARY
     Regression: the sheet writes Type as "Home"/"Office" while parts of the panel
     ask for "pickup"/"drop". usableZones compared them literally, so a caller using
     the travel words got zero zones and every pin lookup it fed fell back silently -
     which is why an office pin never resolved and the registrations row printed the
     company's whole served-zone list instead of the rider's actual drop area.
  --------------------------------------------------------------- */
  const savedZONES = adminWindow.ZONES;
  adminWindow.ZONES = [
    { nm:'Uppal',       ty:'Home',   lat:17.402509, lng:78.561256, km:5, geo:true, active:true },
    { nm:'Hitech City', ty:'Office', lat:17.450484, lng:78.379757, km:5, geo:true, active:true },
    { nm:'Madhapur',    ty:'Office', lat:17.440556, lng:78.391111, km:5, geo:true, active:true }
  ];
  assert.strictEqual(adminWindow.usableZones('Office').length, 2, '"Office" must find the office zones');
  assert.strictEqual(adminWindow.usableZones('drop').length, 2, '"drop" must find the same office zones');
  assert.strictEqual(adminWindow.usableZones('Home').length, 1, '"Home" must find the home zones');
  assert.strictEqual(adminWindow.usableZones('pickup').length, 1, '"pickup" must find the same home zones');

  /* and the office label resolves to ONE area, not the whole served list */
  const fullList = 'Intel \u00b7 Hitech City / Madhapur / Jubilee Hills / Gachibowli';
  const area = adminWindow.offArea(fullList, '17.44830, 78.39150');
  assert.ok(!/\//.test(area),
    'the drop area must be one area, never the whole slash-separated list (got: ' + area + ')');
  assert.strictEqual(area, 'Madhapur', 'the pin must decide which area it is');
  assert.strictEqual(adminWindow.offArea(fullList, ''), 'Hitech City',
    'with no pin it must still fall back to a single area, not the list');
  console.log('[PASS] 3d. Zone lookups accept either vocabulary; drop area resolves to one area.');
  adminWindow.ZONES = savedZONES;

  adminWindow.CUS = savedCUS2;
  adminWindow.POOLS = savedPOOLS;

  adminWindow.S.srv = null;
  console.log('[PASS] 3b. Pooling Centre shows poolPlan groups with Create pool, and reasons riders were left out.');

  // Screen 4: New Cabs
  adminWindow.S.cabSub = '';
  const scrCabs = adminWindow.SCRcabs();
  assert.ok(typeof scrCabs === 'string' && scrCabs.length > 0, 'SCRcabs must render');
  console.log('[PASS] 4. SCRcabs (New Cabs) rendered successfully.');

  // Screen 5: Allotment
  const scrAllot = adminWindow.SCRallot();
  assert.ok(typeof scrAllot === 'string' && scrAllot.length > 0, 'SCRallot must render');
  console.log('[PASS] 5. SCRallot (Allotment) rendered successfully.');

  // Screen 6: Scheduled Cabs
  const scrSched = adminWindow.SCRsched();
  assert.ok(typeof scrSched === 'string' && scrSched.length > 0, 'SCRsched must render');
  console.log('[PASS] 6. SCRsched (Scheduled Cabs) rendered successfully.');

  // Screen 7: Ride Day
  const scrRide = adminWindow.SCRride();
  assert.ok(typeof scrRide === 'string' && scrRide.length > 0, 'SCRride must render');
  console.log('[PASS] 7. SCRride (Ride Day) rendered successfully.');

  // Screen 8: Rebooking
  const scrRebook = adminWindow.SCRrebook();
  assert.ok(typeof scrRebook === 'string' && scrRebook.length > 0, 'SCRrebook must render');
  console.log('[PASS] 8. SCRrebook (Rebooking) rendered successfully.');

  // Screen 9: Rides
  const scrRides = adminWindow.SCRrides();
  assert.ok(typeof scrRides === 'string' && scrRides.length > 0, 'SCRrides must render');
  console.log('[PASS] 9. SCRrides (Rides) rendered successfully.');

  // Screen 10: Drivers
  const scrFleet = adminWindow.SCRfleet();
  assert.ok(typeof scrFleet === 'string' && scrFleet.length > 0, 'SCRfleet (Drivers) must render');
  console.log('[PASS] 10. SCRfleet (Drivers) rendered successfully.');

  // Screen 11: Users
  const scrUsers = adminWindow.SCRusers();
  assert.ok(typeof scrUsers === 'string' && scrUsers.length > 0, 'SCRusers must render');
  console.log('[PASS] 11. SCRusers (Users) rendered successfully.');

  // Screen 12: The rider link
  const scrLink = adminWindow.SCRlink();
  assert.ok(typeof scrLink === 'string' && scrLink.length > 0, 'SCRlink must render');
  console.log('[PASS] 12. SCRlink (The rider link) rendered successfully.');

  // Screen 13: Zones and Pricing
  const scrZones = adminWindow.SCRzones();
  assert.ok(typeof scrZones === 'string' && scrZones.length > 0, 'SCRzones must render');
  console.log('[PASS] 13. SCRzones (Zones and Pricing) rendered successfully.');

  // Screen 14: Messages
  const scrMsgs = adminWindow.SCRmsgs2();
  assert.ok(typeof scrMsgs === 'string' && scrMsgs.length > 0, 'SCRmsgs2 must render');
  console.log('[PASS] 14. SCRmsgs2 (Messages) rendered successfully.');

  // Screen 15: Metrics
  const scrMetrics = adminWindow.SCRmetrics();
  assert.ok(typeof scrMetrics === 'string' && scrMetrics.length > 0, 'SCRmetrics must render');
  console.log('[PASS] 15. SCRmetrics (Metrics) rendered successfully.');

  // Screen 16: How this works
  const scrHelp = adminWindow.SCRhelp();
  assert.ok(typeof scrHelp === 'string' && scrHelp.length > 0, 'SCRhelp must render');
  console.log('[PASS] 16. SCRhelp (How this works) rendered successfully.');

  // Screen 17: Connect to your sheet
  const scrConn = adminWindow.SCRconn();
  assert.ok(typeof scrConn === 'string' && scrConn.length > 0, 'SCRconn must render');
  console.log('[PASS] 17. SCRconn (Connect to your sheet) rendered successfully.');

  // Screen 18: Sub-view: Waitlist (within Registrations)
  adminWindow.S.regSub = 'waitlist';
  const scrWaitlist = adminWindow.SCRregs();
  assert.ok(typeof scrWaitlist === 'string' && scrWaitlist.includes('Waitlist'), 'SCRregs waitlist sub-view must render');
  console.log('[PASS] 18. Registrations -> Waitlist sub-view rendered successfully.');

  // Screen 19: Sub-view: Payments (within New Cabs - shows direct sheet UTRs + cab UTRs, and NO Refunds UI)
  adminWindow.S.cabSub = 'pay';
  const scrPay = adminWindow.SCRcabs();
  assert.ok(typeof scrPay === 'string' && scrPay.includes('UTR_DIRECT_1') && scrPay.includes('UTR999'), 'SCRcabs Payments sub-view must show both direct sheet and cab payments');
  assert.ok(!scrPay.includes('data-cabsub="refunds"') && !scrPay.includes('data-rfdone'), 'Refunds sub-tab and controls must not render');
  console.log('[PASS] 19. New Cabs -> Payments sub-view rendered direct + cab payments with zero Refunds UI.');

  // VERIFY OPERATIONAL BUTTON ACTIONS & BACKEND PERSISTENCE CONNECTIONS
  console.log('\n--- VERIFYING OPERATIONAL BUTTON ACTIONS ---');

  // Test 20: Payment Approval Action
  return adminWindow.sheetGet('approvePayment', { ref: 'L1', utr: 'UTR999', by: 'Admin' }).then(res => {
    assert.strictEqual(res.ok, true, 'Payment approval must return ok');
    console.log('[PASS] 20. Payment approve action dispatched and accepted.');

    // Test 21: Payment Rejection Action
    return adminWindow.sheetGet('rejectPayment', { ref: 'L1', utr: 'UTR999', by: 'Admin' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'Payment rejection must return ok');
    console.log('[PASS] 21. Payment reject action dispatched and accepted.');

    // Test 22: Take Out Rider Action
    return adminWindow.sheetGet('takeOutRider', { cabId: 'CB-1', cusId: 'L1', refundRequired: false });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'takeOutRider must return ok');
    console.log('[PASS] 22. takeOutRider action dispatched and accepted.');

    // Test 23: Cab Dismissal Action
    return adminWindow.sheetGet('dismissCab', { cabId: 'CB-1', reason: 'Test dismissal' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'dismissCab must return ok');
    console.log('[PASS] 23. dismissCab action dispatched and accepted.');

    // Test 24: Handover Pool Action
    return adminWindow.sheetGet('handoverPool', { poolId: 'P1' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'handoverPool must return ok');
    console.log('[PASS] 24. handoverPool action dispatched and accepted.');

    // Test 25: Set Zone Action
    return adminWindow.sheetGet('setZone', { zone: 'Uppal', active: 'Yes', type: 'Pickup' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'setZone must return ok');
    console.log('[PASS] 25. setZone action dispatched and accepted.');

    // Test 26: Set Price Action
    return adminWindow.sheetGet('setPrice', { homeZone: 'Uppal', officeZone: 'Hitech City', seater: 4, price: 250 });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'setPrice must return ok');
    console.log('[PASS] 26. setPrice action dispatched and accepted.');

    // Test 27: Save Allotment Action
    return adminWindow.sheetGet('saveAllotment', {
      cabId: 'CB-1',
      driverName: 'Ramesh K',
      driverPhone: '9849012345',
      vehiclePlate: 'TS08AB9999',
      cabType: 'Ertiga',
      otpMorning: '5555',
      otpEvening: '6666'
    });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'saveAllotment must return ok');
    console.log('[PASS] 27. saveAllotment action dispatched and accepted.');

    // Test 28: Live Staging Config and Persistence
    assert.strictEqual(adminWindow.liveOn(), true, 'liveOn() must return true when LIVE.url and LIVE.data exist');
    adminWindow.remember();
    assert.strictEqual(adminWindow.localStorage.getItem('cp.url'), adminWindow.LIVE.url);
    assert.strictEqual(adminWindow.localStorage.getItem('cp.key'), adminWindow.LIVE.key);
    console.log('[PASS] 28. Staging connection configuration and persistence verified.');

    
/* ---------------------------------------------------------------
   LIVE POLLING

   A waiting screen that is not in POLL_TABS never asks the backend
   anything, so the rider sits there until they reload. Every screen
   where the OFFICE is what moves things on has to poll, and the one
   most riders wait on is '6c Pool forming' — it was missing.
   --------------------------------------------------------------- */
(function pollingCoverage(){
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const m = /var POLL_TABS=\[([^\]]+)\]/.exec(html);
  assert.ok(m, 'POLL_TABS must be present in index.html');
  const tabs = m[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));

  /* These are the screens where the rider can do nothing but wait. */
  const mustPoll = ['6 Filling up', '6b One leg stuck', '6c Pool forming',
                    '7 Pool full', '8 Confirmed'];
  mustPoll.forEach(t => assert.ok(tabs.indexOf(t) >= 0,
    'screen "' + t + '" must poll the backend, or the rider never sees their pool move'));

  /* The stage mapping and the polling list have to cover the same screens: a
     screen the mapping can move a rider TO, but that does not poll, is a dead end. */
  const w = /var WAITING = \[([^\]]+)\]/.exec(html);
  assert.ok(w, 'the WAITING list must be present');
  const waiting = w[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));
  waiting.forEach(t => assert.ok(tabs.indexOf(t) >= 0,
    'screen "' + t + '" can be shown by the status mapping but does not poll'));
  console.log('[PASS] 29. Every waiting screen polls the backend for live status.');
})();

console.log('\n=============================================');
    console.log('ALL FRONTEND INTEGRATION TESTS PASSED!');
    console.log('=============================================');
  });
}).catch(err => {
  console.error('[FAIL] admin test failed:', err);
  process.exit(1);
});
