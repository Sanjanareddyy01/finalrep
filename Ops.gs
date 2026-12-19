/**
 * CommutePro — Ops module. Fourth file next to Code.gs, Routes.gs, Pooling.gs.
 * This IS deployed and live: Code.gs routes handoverPool, setZone, setPrice, setWaitlist and
 * riderStatus straight to it. The header used to read "STAGING ONLY, not deployed", which was
 * wrong and invited someone to skip pasting it — leaving the web app without its handover and
 * zone endpoints while every call to them failed.
 * handoverPool: pool -> real cab with timers. setWaitlist: waitlist <-> filling with service-area checks.
 * setZone / setPrice: Zones and Pricing are the authoritative configuration; changes persist to the sheet.
 */

/** Price per rider per day for this rider's zones and the pool's seater. Ambiguous or missing = refuse. */
function priceFor_(lead, seater, pricing, zones) {
  var col = seater + ' seater';
  /* Pin first, name only as a fallback: one pin lands in one circle, so this cannot
     come back ambiguous for a rider who dropped a pin. */
  var homes = zonesForLead_(lead, 'pickup').map(function (z) { return z.toLowerCase(); });
  var offs = zonesForLead_(lead, 'drop').map(function (z) { return z.toLowerCase(); });
  var vals = [];
  pricing.forEach(function (r) {
    if (homes.indexOf(String(r['Home zone']).toLowerCase()) >= 0 && offs.indexOf(String(r['Office zone']).toLowerCase()) >= 0) {
      var v = Number(r[col]);
      if (v > 0 && vals.indexOf(v) < 0) vals.push(v);
    }
  });
  if (vals.length !== 1) return { ok: false, reason: vals.length ? 'price_ambiguous' : 'price_missing' };
  return { ok: true, perDay: vals[0] };
}

function handoverPool_(p) {
  var poolId = String(p.poolId || '').trim();
  if (!poolId) return { ok: false, error: 'poolId is required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shP = ss.getSheetByName('Pools'), pool = shP ? rows_('Pools').filter(function (r) { return String(r['Pool ID']) === poolId; })[0] : null;
    if (!pool) return { ok: false, error: 'Pool not found: ' + poolId };
    /* open OR approved. The approval gate made approved the normal state of a pool
       the office is happy with, so insisting on open here would block the very
       pools most ready to become cabs. Anything else (handed, dismissed, closed)
       is still refused by name. */
    var poolSt = String(pool['Status']).toLowerCase();
    if (poolSt !== 'open' && poolSt !== 'approved') {
      return { ok: false, error: 'Only an open or approved pool can be handed over (this one is ' + (poolSt || 'blank') + ')' };
    }
    var j; try { j = JSON.parse(String(pool['Riders'] || '{}')); } catch (e) { return { ok: false, error: 'Pool record is unreadable' }; }
    var seater = Number(pool['Seater']), members = j.members || [], leg = j.leg;

    /* A pool is full when every seat is taken and no two riders hold the same seat on
       the same day. It is NOT required that every seat is occupied on all five weekdays:
       a rider who travels Monday to Wednesday has bought a seat for Monday to Wednesday,
       and demanding seater x 5 seat-days refused pools the board correctly showed as
       full — four riders at three days each is twelve of twenty, and the handover died
       with no visible reason. Part-week seats are the product, not an incomplete pool. */
    var cells = {}, clash = false, clashAt = '';
    var seats = {};
    members.forEach(function (m) {
      seats[m.seat] = true;
      (m.days || []).forEach(function (d) {
        var k = m.seat + '|' + d;
        if (cells[k]) { clash = true; if (!clashAt) clashAt = 'seat ' + m.seat + ' on ' + d; }
        cells[k] = true;
      });
    });
    if (clash) return { ok: false, error: 'Two riders hold the same seat on the same day (' + clashAt + ')' };

    var seatsTaken = Object.keys(seats).length;
    if (seatsTaken !== seater) {
      return { ok: false, error: 'Pool is not full: ' + seatsTaken + ' of ' + seater + ' seats taken' };
    }
    /* Every seat must carry at least one travelling day, or it is a seat in name only. */
    var emptySeats = [];
    Object.keys(seats).forEach(function (s) {
      var any = members.some(function (m) { return String(m.seat) === String(s) && (m.days || []).length; });
      if (!any) emptySeats.push(s);
    });
    if (emptySeats.length) {
      return { ok: false, error: 'Seat ' + emptySeats.join(', ') + ' has no travelling days booked' };
    }
    var covered = Object.keys(cells).length;

    /* A pool can name a derived route that has no row of its own, so resolve it the
       same way the planner and createPool_ do rather than refusing the pool. */
    var routes = rows_('Routes');
    var route = resolveRouteForPool_(String(j.routeId), routes);
    if (!route || String(route['Status']) !== 'approved') {
      return { ok: false, error: 'The route for this pool is no longer approved (' + String(j.routeId) + ')' };
    }
    var zones = routeZoneLists_(), lim = routeLimits_(), pricing = rows_('Pricing');
    var inCabs = {};
    rows_('Cabs').forEach(function (c) {
      if (String(c['Status']).toLowerCase() === 'dismissed') return;
      try { JSON.parse(String(c['RidersJSON'] || '[]')).forEach(function (x) { if (x && x.cus) inCabs[x.cus + '|' + c['Leg'] + '|' + normTimeStr_(String(c['Time']))] = true; }); } catch (e) {}
    });
    var total = 0, riders = [], problems = [];
    var notices = [];   /* worth saying, but not a reason to stop */
    members.forEach(function (m) {
      var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === m.ref; })[0];
      if (!lead) { problems.push(m.ref + ': rider not found'); return; }
      /* Third copy of the poolable-status rule, now sharing the one definition in
         Pooling.gs so plan, commit and handover cannot drift apart again. */
      /* Handover commits a seat and starts the rider's payment flow, so it uses the
         stricter list: a rider still on the price screen can sit in a pool but must
         not be put in a cab. */
      if (!isHandoverStatus_(lead['Status'])) { problems.push(m.ref + ': status is ' + lead['Status'] + ', must be ' + HANDOVER_STATUSES_.join(' or ')); return; }
      /* Allowed through, but the admin should know: this rider is about to be asked
         for money without having reached the price screen in their own link. */
      if (typeof isUnpricedStatus_ === 'function' && isUnpricedStatus_(lead['Status'])) {
        notices.push(m.ref + (lead['Name'] ? ' (' + String(lead['Name']) + ')' : '') +
                     ' has not reached the price screen yet');
      }
      if (inCabs[m.ref + '|' + leg + '|' + j.time]) { problems.push(m.ref + ': already in a cab'); return; }
      var rm = checkRouteMatch_(lead, leg, route, zones, lim);
      if (!rm.ok) { problems.push(m.ref + ': ' + rm.reason); return; }
      var pr = priceFor_(lead, seater, pricing, zones);
      if (!pr.ok) { problems.push(m.ref + ': ' + pr.reason); return; }
      total += pr.perDay * m.days.length;
      riders.push({ cus: m.ref, seat: 'Seat ' + m.seat, st: 'none', utr: '' });
    });
    if (problems.length) return { ok: false, error: 'Cannot hand over: ' + problems.join('; ') };

    var cabId = String(p.cabId || uniqueId_('CB-', 'Cabs', 'CabID'));
    var shC = ss.getSheetByName('Cabs') || ensureSheet_(ss, 'Cabs');
    if (rows_('Cabs').some(function (c) { return String(cellOf_(c, 'CabID')) === cabId; })) return { ok: false, error: 'Cab ' + cabId + ' already exists.' };
    var handedAt = nowIso_();
    riders.forEach(function (r) { r.timerStart = handedAt; });
    var stops = route._stops || routeStopsOf_(String(route['RouteID']));
    var last = stops.length ? String(stops[stops.length - 1]['Zone']) : '';
    routeAppend_(shC, { CabID: cabId, PoolID: poolId, Leg: leg, Seater: seater, Time: String(pool['Login time']),
      Route: String(route['PickupZones']).split('|').join(' / ') + (last ? ' \u2192 ' + last : ''), Venue: last, Price: total,
      HandedAt: handedAt, Status: 'handed', RidersJSON: JSON.stringify(riders), AllottedDate: '' });
    /* Handing over IS an act of the office, so it records the approval if one was
       never given separately. Otherwise a handed pool would read as unapproved and
       the rider link would hide a cab that genuinely exists. */
    routeSetCells_(shP, rowNoByCol_(shP, 'Pool ID', poolId), {
      Status: 'handed',
      'Approved by': String(pool['Approved by'] || 'handover'),
      'Approved at': String(pool['Approved at'] || handedAt)
    });
    return { ok: true, notices: notices, cabId: cabId, poolId: poolId, price: total, riders: riders.length,
             handedAt: handedAt, seats: seater, seatDays: covered, seatDaysMax: seater * POOL_DAYS.length };
  } finally { lock.releaseLock(); }
}

function setWaitlist_(p) {
  var ref = String(p.ref || '').trim(), to = String(p.status || '').toLowerCase();
  if (!ref || (to !== 'waitlist' && to !== 'filling')) return { ok: false, error: 'ref and status (waitlist or filling) are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Leads');
    var n = sh ? rowNoByCol_(sh, 'Ref', ref) : -1;
    if (n < 0) return { ok: false, error: 'Rider not found: ' + ref };
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0], cur = String(lead['Status']);
    if (cur === to) return { ok: true, ref: ref, status: to, unchanged: true };
    if (cur !== 'waitlist' && cur !== 'filling') return { ok: false, error: 'A rider with status "' + cur + '" cannot be moved here' };
    if (to === 'filling') {
      var z = routeZoneLists_();
      if (!zonesForLead_(lead, 'pickup').length) return { ok: false, error: 'Home is not in an active pickup zone, so this rider cannot enter pooling' };
      if (!zonesForLead_(lead, 'drop').length) return { ok: false, error: 'Office is not in an active drop zone, so this rider cannot enter pooling' };
    }
    routeSetCells_(sh, n, { Status: to, Updated: nowIso_() });
    return { ok: true, ref: ref, status: to };
  } finally { lock.releaseLock(); }
}

/**
 * A zone is a circle: a centre and a radius. Without geometry the rider link cannot
 * decide whether a dropped pin is in area, so lat, lng and radius are stored here and
 * are the single source of truth for both panels. Geometry is optional on this call so
 * an activate/deactivate toggle does not have to resend it; rows that have never been
 * given a centre are reported by zonesMissingGeometry_ rather than silently treated as
 * "nobody is in area".
 */
function setZone_(p) {
  var zone = String(p.zone || '').trim(), type = String(p.type || ''), active = String(p.active || '');
  if (!zone || (type !== 'Pickup' && type !== 'Drop') || (active !== 'Yes' && active !== 'No')) return { ok: false, error: 'zone, type (Pickup or Drop) and active (Yes or No) are required' };

  var hasGeo = (p.lat !== undefined && p.lat !== null && p.lat !== '') ||
               (p.lng !== undefined && p.lng !== null && p.lng !== '') ||
               (p.radiusKm !== undefined && p.radiusKm !== null && p.radiusKm !== '');
  var lat, lng, radiusKm;
  if (hasGeo) {
    lat = Number(p.lat); lng = Number(p.lng); radiusKm = Number(p.radiusKm);
    /* Hyderabad sits near 17.4 N, 78.5 E, but the bounds below are deliberately the whole
       globe minus nonsense: the product may well open in another city. */
    if (!isFinite(lat) || lat < -90 || lat > 90) return { ok: false, error: 'lat must be a number between -90 and 90' };
    if (!isFinite(lng) || lng < -180 || lng > 180) return { ok: false, error: 'lng must be a number between -180 and 180' };
    if (!isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 50) return { ok: false, error: 'radiusKm must be a number greater than 0 and no more than 50' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Zones') || ensureSheet_(ss, 'Zones');
    /* A Zones tab created before geometry existed has no Lat/Lng/RadiusKm columns, and
       without them the write below would be dropped on the floor. */
    ensureColumns_(ss, 'Zones');
    var existing = rows_('Zones'), idx = -1;
    existing.forEach(function (r, i) { if (String(r['Zone']).toLowerCase() === zone.toLowerCase() && String(r['Type']) === type) idx = i; });
    if (active === 'No') {
      var inUse = rows_('Routes').filter(function (r) { return String(r['Status']) === 'approved' &&
        (String(r['PickupZones']).toLowerCase().split('|').indexOf(zone.toLowerCase()) >= 0 ||
         routeStopsOf_(String(r['RouteID'])).some(function (s) { return String(s['Zone']).toLowerCase() === zone.toLowerCase(); })); });
      if (inUse.length) return { ok: false, error: 'Zone is used by approved route(s): ' + inUse.map(function (r) { return r['RouteID']; }).join(', ') + '. Retire them first.' };
    }
    if (idx >= 0) {
      var patch = { Active: active };
      if (hasGeo) { patch.Lat = lat; patch.Lng = lng; patch.RadiusKm = radiusKm; }
      routeSetCells_(sh, idx + 2, patch);
    } else {
      var row = { Zone: zone, Type: type, Active: active };
      if (hasGeo) { row.Lat = lat; row.Lng = lng; row.RadiusKm = radiusKm; }
      routeAppend_(sh, row);
    }
    var out = { ok: true, zone: zone, type: type, active: active, created: idx < 0 };
    if (hasGeo) { out.lat = lat; out.lng = lng; out.radiusKm = radiusKm; }
    else if (idx < 0) out.warning = 'Zone created without a centre. Set its latitude, longitude and radius before riders can be matched to it.';
    return out;
  } finally { lock.releaseLock(); }
}

function setPrice_(p) {
  var home = String(p.homeZone || '').trim(), off = String(p.officeZone || '').trim(), seater = Number(p.seater), price = Number(p.price);
  if (!home || !off || [3, 4, 6].indexOf(seater) < 0 || !(price > 0) || price > 5000 || Math.floor(price) !== price)
    return { ok: false, error: 'homeZone, officeZone, seater (3, 4 or 6) and a whole-number price from 1 to 5000 are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Pricing') || ensureSheet_(ss, 'Pricing');
    var z = rows_('Zones');
    var has = function (name, type) { return z.some(function (r) { return String(r['Zone']).toLowerCase() === name.toLowerCase() && String(r['Type']) === type; }); };
    if (!has(home, 'Pickup') || !has(off, 'Drop')) return { ok: false, error: 'Both zones must exist in the Zones tab (home = Pickup, office = Drop)' };
    var idx = -1;
    rows_('Pricing').forEach(function (r, i) { if (String(r['Home zone']).toLowerCase() === home.toLowerCase() && String(r['Office zone']).toLowerCase() === off.toLowerCase()) idx = i; });
    var col = seater + ' seater';
    if (idx >= 0) routeSetCells_(sh, idx + 2, (function () { var o = {}; o[col] = price; return o; })());
    else { var o2 = { 'Home zone': home, 'Office zone': off }; o2[col] = price; routeAppend_(sh, o2); }
    return { ok: true, homeZone: home, officeZone: off, seater: seater, price: price, created: idx < 0 };
  } finally { lock.releaseLock(); }
}

/* ============================================================================
   APPROVAL GATE

   A pool being full is a fact about seats. A pool being APPROVED is the
   office's decision, and the two are not the same thing: the owner wants the
   rider link to keep saying "3 of 4 seats filled" until a person has looked at
   the pool and accepted it, even once the fourth seat is taken.

   Before this, the rider link moved itself to "pool full" the moment seats
   filled, because seats were the only signal the backend offered. Status now
   carries the decision: open -> approved -> handed.

   Handover is deliberately NOT gated on approval. Handing a pool to a cab is
   itself an act of the office, and a stronger one; requiring two approvals
   would be friction with nothing behind it. A handover records the approval if
   it was never given separately.
   ========================================================================= */

/** Finds a Pools row by id. Returns { sh, rowNo, row } or null. */
function poolRowOf_(poolId) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureColumns_(ss, 'Pools');
  var sh = ensureSheet_(ss, 'Pools');
  var all = rows_('Pools');
  for (var i = 0; i < all.length; i++) {
    if (String(all[i]['Pool ID']) === String(poolId)) {
      return { sh: sh, rowNo: i + 2, row: all[i] };   // +2: header row, 1-based
    }
  }
  return null;
}

function approvePool_(p) {
  var poolId = String((p && p.poolId) || '').trim();
  if (!poolId) return { ok: false, error: 'poolId is required' };
  var by = String((p && p.by) || '').trim() || 'admin';

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy, try again' };
  try {
    var hit = poolRowOf_(poolId);
    if (!hit) return { ok: false, error: 'No pool with id ' + poolId };

    var st = String(hit.row['Status'] || '').toLowerCase();
    if (st === 'handed') return { ok: false, error: 'Pool ' + poolId + ' is already handed over to a cab' };
    if (st === 'dismissed' || st === 'closed' || st === 'inactive') {
      return { ok: false, error: 'Pool ' + poolId + ' is ' + st + ' and cannot be approved' };
    }
    if (st === 'approved') return { ok: true, poolId: poolId, status: 'approved', alreadyApproved: true };

    var j = {}; try { j = JSON.parse(String(hit.row['Riders'] || '{}')); } catch (e) {}
    var members = j.members || [];
    var seater = Number(hit.row['Seater']) || 0;
    var seatsUsed = {};
    members.forEach(function (m) { if (m && m.seat) seatsUsed[m.seat] = true; });
    var taken = Object.keys(seatsUsed).length;

    routeSetCells_(hit.sh, hit.rowNo, {
      'Status': 'approved',
      'Approved by': by,
      'Approved at': nowIso_()
    });

    return {
      ok: true,
      poolId: poolId,
      status: 'approved',
      seater: seater,
      seatsTaken: taken,
      /* Stated plainly so the panel can warn rather than imply the pool was full. */
      partial: seater > 0 && taken < seater,
      riders: members.length
    };
  } finally {
    lock.releaseLock();
  }
}

/** Puts an approved pool back to open, so a mistaken approval can be undone. */
function unapprovePool_(p) {
  var poolId = String((p && p.poolId) || '').trim();
  if (!poolId) return { ok: false, error: 'poolId is required' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy, try again' };
  try {
    var hit = poolRowOf_(poolId);
    if (!hit) return { ok: false, error: 'No pool with id ' + poolId };

    var st = String(hit.row['Status'] || '').toLowerCase();
    if (st === 'handed') {
      return { ok: false, error: 'Pool ' + poolId + ' is already a cab; dismiss the cab instead' };
    }
    if (st !== 'approved') return { ok: false, error: 'Pool ' + poolId + ' is not approved (it is ' + (st || 'blank') + ')' };

    routeSetCells_(hit.sh, hit.rowNo, { 'Status': 'open', 'Approved by': '', 'Approved at': '' });
    return { ok: true, poolId: poolId, status: 'open' };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
   EVENING-LEG OFFER

   The situation this exists for: a rider needs a morning cab and an evening cab.
   The morning one is nearly full, but it cannot be confirmed while this rider's
   evening seat is unsettled, so one rider holds up three others.

   Selection already prefers one-way riders (CHAIN_PENALTY_KM_ in Pooling.gs),
   but preference alone cannot resolve a pool that is ALREADY stuck. Then the
   rider has to be asked, and there are only three honest answers:

     'timing'  move to a time where both legs can be filled
     'morning' take the morning cab now and wait separately for an evening seat
     'wait'    hold both legs together until an evening cab fills

   The office puts the question (offerLegChoice_). The rider answers it
   (setLegChoice_). Neither one decides for the other, and nothing is pooled or
   confirmed off the back of it: the answer is recorded against the lead so the
   planner and the panel can see what the rider agreed to.
   ========================================================================= */

var LEG_CHOICES_ = ['timing', 'morning', 'wait'];

/** Admin: record that the three options were put to this rider. */
function offerLegChoice_(p) {
  var ref = String((p && p.ref) || '').trim();
  if (!ref) return { ok: false, error: 'ref is required' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy, try again' };
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureColumns_(ss, 'Leads');
    var sh = ss.getSheetByName('Leads');
    if (!sh) return { ok: false, error: 'Leads tab is missing' };
    var rowNo = rowNoByCol_(sh, 'Ref', ref);
    if (!rowNo) return { ok: false, error: 'No rider with ref ' + ref };

    routeSetCells_(sh, rowNo, { 'Leg offer': nowIso_() });
    return { ok: true, ref: ref, offered: true, options: LEG_CHOICES_ };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Rider: record which of the three they chose.
 * Public, so it proves who is asking the same way riderStatus_ does — ref plus
 * the last ten digits of the WhatsApp number on their own row. Without that a
 * bare ref would let anyone answer on anyone's behalf.
 */
function setLegChoice_(p) {
  var ref = String((p && p.ref) || '').trim();
  var digits = String((p && p.phone) || '').replace(/\D/g, '').slice(-10);
  var choice = String((p && p.choice) || '').trim().toLowerCase();

  if (!ref || digits.length < 10) return { ok: false, error: 'ref and phone are required' };
  if (LEG_CHOICES_.indexOf(choice) < 0) {
    return { ok: false, error: 'choice must be one of: ' + LEG_CHOICES_.join(', ') };
  }

  var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0];
  if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) {
    return { ok: false, error: 'No matching rider' };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy, try again' };
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureColumns_(ss, 'Leads');
    var sh = ss.getSheetByName('Leads');
    var rowNo = rowNoByCol_(sh, 'Ref', ref);
    if (!rowNo) return { ok: false, error: 'No rider with ref ' + ref };

    routeSetCells_(sh, rowNo, { 'Leg choice': choice, 'Leg choice at': nowIso_() });

    /* 'morning' is the only answer that changes what the rider is asking for: they
       have released the evening leg, so the planner should stop treating them as a
       two-leg rider. The logout time is cleared for that reason, and only then. */
    if (choice === 'morning' && String(lead['Logout time'] || '').trim()) {
      routeSetCells_(sh, rowNo, { 'Logout time': '' });
    }

    return { ok: true, ref: ref, choice: choice, releasedEveningLeg: choice === 'morning' };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- Rider Panel status (public, but only for the rider whose ref AND phone match) ---------------- */
function riderStatus_(p) {
  var ref = String(p.ref || '').trim(), digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  if (!ref || digits.length < 10) return { ok: false, error: 'ref and phone are required' };
  var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0];
  if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) return { ok: false, error: 'No matching rider' };
  var sched = rows_('ScheduledCabs'), cabs = [];
  rows_('Cabs').forEach(function (c) {
    var arr; try { arr = JSON.parse(String(c['RidersJSON'] || '[]')); } catch (e) { return; }
    var seat = arr.filter(function (x) { return x && String(x.cus) === ref; })[0];
    if (!seat) return;
    var dismissed = String(c['Status']).toLowerCase() === 'dismissed';
    var h = seat.timerStart ? (Date.now() - Date.parse(seat.timerStart)) / 3600000 : null;
    var al = dismissed ? null : sched.filter(function (s) { return String(cellOf_(s, 'CabID')) === String(cellOf_(c, 'CabID')); })[0];
    /* How many seats this cab actually holds and how many are actually taken. The rider
       link needs these to draw the seat row honestly: without them it had nothing to go
       on and painted every other seat as "Booked", telling a rider their cab was full
       when nobody else was in it. Counts only — never another rider's name or number. */
    var seatsTotal = Number(c['Seater']) || arr.length || 0;
    var seatsTaken = arr.filter(function (x) { return x && x.cus; }).length;
    var seatsPaid  = arr.filter(function (x) { return x && String(x.st || '').toLowerCase() === 'verified'; }).length;

    cabs.push({ cabId: cellOf_(c, 'CabID'), leg: c['Leg'], time: c['Time'], route: c['Route'], cabStatus: c['Status'], seat: seat.seat || '', payment: seat.st || '',
      seatsTotal: seatsTotal, seatsTaken: seatsTaken, seatsPaid: seatsPaid,
      timerStart: seat.timerStart || '', hoursLeft: h === null || isNaN(h) ? null : Math.max(0, Math.round((24 - h) * 10) / 10),
      allotment: al ? { driverName: al['DriverName'], driverPhone: al['DriverPhone'], plate: al['VehiclePlate'], cabType: al['CabType'],
        /* This rider's own codes for today, read out of the stored set. The rider
           link shows otpMorning as the PICKUP code and otpEvening as the DROP code,
           which is what those two columns have always meant here. Nothing is sent
           for another rider, and nothing for another day. */
        otpMorning: codeFor_(al['OTPMorning'], ref, dayKeyFor_(new Date())),
        otpEvening: codeFor_(al['OTPEvening'], ref, dayKeyFor_(new Date())),
        otpDay: dayKeyFor_(new Date()),
        /* The driver's live-location link, if one has been put against this cab.
           There is no GPS feed in this system, so when it is empty the rider is
           told there is nothing to open rather than shown a dead map. */
        trackUrl: safeTrackUrl_(al['TrackURL']),
        startDate: al['StartDate'], endDate: al['EndDate'] } : null,
      /* Where this rider is up to today, from RideEvents - so the screen survives
         a refresh instead of forgetting that they are already in the cab. */
      rideState: rideStateOf_(ref),
      /* The contact this rider gave at registration, so Share and SOS can reach
         a real person instead of a placeholder. Only their own contact. */
      emergencyName: String(lead['Emergency name'] || ''),
      emergencyPhone: String(lead['Emergency phone'] || '') });
  });
  /* Which pool, if any, the office has put this rider in, and how full it is.
     Without this the rider link had no way to tell "nobody has pooled you yet" from
     "your pool is full", so it let the rider decide — and a rider who pressed a button
     was shown a full pool and a confirmed cab that did not exist. Pooling is the
     office's decision, and this is how the link is told what that decision was.
     Counts and status only; never another rider's name, number or reference. */
  var pools = [];
  rows_('Pools').forEach(function (pr) {
    var j; try { j = JSON.parse(String(pr['Riders'] || '{}')); } catch (e) { return; }
    var members = j.members || (Array.isArray(j) ? j : []);
    var mine = members.filter(function (m) { return m && String(m.ref) === ref; })[0];
    if (!mine) return;
    var seater = Number(pr['Seater']) || 0;
    var taken = members.filter(function (m) { return m && m.ref; }).length;
    var seatsUsed = {};
    members.forEach(function (m) { if (m && m.seat) seatsUsed[m.seat] = true; });
    var status = String(pr['Status'] || '').toLowerCase();
    pools.push({
      poolId: String(pr['Pool ID'] || ''),
      leg: String(j.leg || ''),
      time: String(pr['Login time'] || j.time || ''),
      seater: seater,
      seatsTaken: Object.keys(seatsUsed).length || taken,
      riders: taken,
      mySeat: mine.seat || '',
      myDays: mine.days || [],
      status: status,
      /* "full" is a statement about seats and nothing else. It is NOT on its own
         enough to tell a rider their pool is full: see "approved" below. */
      full: seater > 0 && Object.keys(seatsUsed).length >= seater,
      /* The office's decision, which is a separate thing from the seat count. The
         rider link may only say "your pool is full" or "your cab is confirmed"
         once this is true, however many seats are taken. A handed pool is
         approved by implication: a cab exists. */
      approved: (status === 'approved' || status === 'handed'),
      approvedAt: String(pr['Approved at'] || ''),
      seatsLeft: Math.max(0, seater - (Object.keys(seatsUsed).length || taken)),
      /* An estimate of the remaining wait, extrapolated from how fast THIS pool has
         actually filled: if two seats took six days, two more are likely to take
         about six. Null when there is nothing to extrapolate from, and the rider
         link says nothing rather than inventing a date. */
      etaDays: (function () {
        var createdMs = Date.parse(String(pr['Created'] || ''));
        var used = Object.keys(seatsUsed).length || taken;
        var left = seater - used;
        if (!isFinite(createdMs) || used <= 0 || left <= 0 || seater <= 0) return null;
        var ageDays = (Date.now() - createdMs) / 86400000;
        if (!(ageDays > 0)) return null;
        var est = Math.ceil((ageDays / used) * left);
        return est > 0 && est < 400 ? est : null;
      })(),
      /* The office has handed this pool over to a real cab. */
      handed: status === 'handed'
    });
  });

  return {
    ok: true, ref: ref, status: String(lead['Status']), pay: payStatus_(ref),
    cabs: cabs, pools: pools,
    /* The evening-leg question, if it has been put to this rider. The link shows
       the three options while offered is true and choice is still blank. */
    legOffer: {
      offered: !!String(lead['Leg offer'] || '').trim(),
      choice: String(lead['Leg choice'] || '').trim().toLowerCase(),
      bothLegs: !!(String(lead['Login time'] || '').trim() && String(lead['Logout time'] || '').trim())
    }
  };
}

/** Admin: does the hourly expiry trigger exist on THIS project? (run it on staging to verify) */
function triggerStatus_() {
  var t = ScriptApp.getProjectTriggers().filter(function (x) { return x.getHandlerFunction() === 'checkExpiredTimers'; });
  return { ok: true, installed: t.length === 1, count: t.length, intervalHours: t.length ? (t[0].getIntervalHours ? t[0].getIntervalHours() : null) : null,
    note: t.length === 0 ? 'Missing: run setup() once from the Apps Script editor.' : t.length > 1 ? 'Duplicates found: remove extras in Triggers.' : '' };
}

/* ---------------- Rider check-in/check-out persistence ---------------- */
function recordRideEvent_(p) {
  var ref = String(p.ref || '').trim();
  var digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  var event = String(p.event || '').trim().toLowerCase();
  if (!ref || digits.length < 10 || !event) {
    return { ok: false, error: 'ref, phone, and event are required' };
  }
  /* 'sos' is recorded like any other ride event so an alert leaves a trail,
     and so the office can see it next to the check-in it belongs to. */
  if (['checkin', 'checkout', 'onride', 'done', 'sos'].indexOf(event) < 0) {
    return { ok: false, error: 'Invalid event type. Supported: checkin, checkout, sos' };
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0];
    if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) {
      return { ok: false, error: 'No matching rider' };
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shEvents = ss.getSheetByName('RideEvents') || ensureSheet_(ss, 'RideEvents');
    var evId = 'EV-' + Date.now().toString(36).toUpperCase();
    var now = nowIso_();
    routeAppend_(shEvents, {
      'EventID': evId,
      'Ref': ref,
      'Name': lead['Name'] || '',
      'Phone': lead['WhatsApp'] || '',
      'Event': event,
      'Timestamp': now,
      'Status': 'recorded'
    });
    return { ok: true, eventId: evId, ref: ref, event: event, recordedAt: now };
  } finally {
    lock.releaseLock();
  }
}

/* ======================= RIDE CODES, STORED =============================
   A rider's pickup and drop codes used to be DERIVED - a hash of the cab id,
   the rider's reference and the weekday - and never written anywhere. Two
   things were wrong with that. Anyone who knew a cab id and a reference could
   work the code out, and because nothing was stored, a code was only ever as
   stable as the function that produced it: change the derivation and every
   code in the field silently changes with it.

   Codes are now generated once, when the cab is allotted, and kept in the
   cab's ScheduledCabs row. OTPMorning holds the PICKUP set, OTPEvening the
   DROP set - which is how the rider link has always read those two columns.

   Each cell holds one set:

     { "v": 1,
       "week": "2026-12-21",
       "codes": { "SURE2147": { "Mon": "4821", "Tue": "9930", ... }, ... } }

   v     the generation. Regenerating bumps it and overwrites the cell in the
         same write, so every code of the previous set stops existing - there
         is nothing left for an old code to match against.
   week  the Monday the set belongs to. The Saturday rollover writes the next
         Monday's set into these same cells.

   A cell holding a bare four-digit code is an older row from before this
   change; it is read as one code for everyone, so nothing breaks on the way.
------------------------------------------------------------------------ */

var DAY_KEYS_ = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

function dayKeyFor_(d) {
  var i = (d || new Date()).getDay();              /* 0 Sun .. 6 Sat */
  return (i >= 1 && i <= 5) ? DAY_KEYS_[i - 1] : '';
}

function isoDate_(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) +
         '-' + ('0' + d.getDate()).slice(-2);
}

/* The Monday after today, in the script's own timezone. */
function nextMondayISO_() {
  var d = new Date();
  var add = (8 - (d.getDay() || 7)) % 7;
  if (add === 0) add = 7;
  d.setDate(d.getDate() + add);
  return isoDate_(d);
}

function randomCode_() {
  return String(1000 + Math.floor(Math.random() * 9000));
}

function codeSetParse_(cell) {
  if (cell === undefined || cell === null) return null;
  var s = String(cell).trim();
  if (s.charAt(0) !== '{') return null;
  try {
    var o = JSON.parse(s);
    if (!o || typeof o !== 'object' || !o.codes) return null;
    return { v: Number(o.v) || 1, week: String(o.week || ''), codes: o.codes };
  } catch (e) {
    return null;
  }
}

/* One rider's code for one day. An unreadable or missing set gives nothing
   rather than a guess - a wrong code shown to a rider is worse than none. */
function codeFor_(cell, ref, day) {
  var set = codeSetParse_(cell);
  if (!set) {
    /* An older row kept a single code in the cell for the whole cab. Pass it
       through unchanged so nothing in the field breaks while rows are migrated. */
    return String(cell === undefined || cell === null ? '' : cell).trim();
  }
  if (!day) return '';
  var forRider = set.codes[String(ref)];
  if (!forRider) return '';
  return String(forRider[day] || '');
}

/* Same riders, same days, new numbers, next generation. */
function regenCodeSet_(set, week) {
  var out = { v: (Number(set.v) || 1) + 1, week: week, codes: {} };
  Object.keys(set.codes).forEach(function (ref) {
    out.codes[ref] = {};
    Object.keys(set.codes[ref] || {}).forEach(function (day) {
      out.codes[ref][day] = randomCode_();
    });
  });
  return out;
}

/**
 * The Saturday rollover. Every allotted cab's codes are replaced with the next
 * week's set, written into the same two cells, so the week that has just ended
 * cannot be read back out of the sheet.
 */
function rolloverWeeklyCodes() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('ScheduledCabs');
  if (!sh || sh.getLastRow() < 2) return { ok: true, rolled: 0, note: 'No scheduled cabs.' };

  var head = headers_(sh);
  var mCol = findColIdx_(head, 'OTPMorning'), eCol = findColIdx_(head, 'OTPEvening');
  if (mCol < 0 || eCol < 0) return { ok: false, error: 'ScheduledCabs has no OTP columns.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var week = nextMondayISO_(), rolled = 0, skipped = 0;
    for (var row = 2; row <= sh.getLastRow(); row++) {
      var pick = codeSetParse_(sh.getRange(row, mCol + 1).getValue());
      var drop = codeSetParse_(sh.getRange(row, eCol + 1).getValue());
      if (!pick && !drop) { skipped++; continue; }
      if (pick) sh.getRange(row, mCol + 1).setValue(JSON.stringify(regenCodeSet_(pick, week)));
      if (drop) sh.getRange(row, eCol + 1).setValue(JSON.stringify(regenCodeSet_(drop, week)));
      rolled++;
    }
    return { ok: true, rolled: rolled, skipped: skipped, week: week };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Installs the Saturday rollover. Idempotent: run it as often as you like.
 * The hour is the script project's own timezone, which is Asia/Kolkata.
 */
function installCodeRollover() {
  var handler = 'rolloverWeeklyCodes';
  var existing = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === handler;
  });
  for (var i = 1; i < existing.length; i++) ScriptApp.deleteTrigger(existing[i]);
  if (!existing.length) {
    ScriptApp.newTrigger(handler).timeBased()
      .onWeekDay(ScriptApp.WeekDay.SATURDAY).atHour(2).create();
    return { ok: true, handler: handler, created: true };
  }
  return { ok: true, handler: handler, created: false, kept: 1, removedDuplicates: Math.max(0, existing.length - 1) };
}


/**
 * What a rider's own screen should show today: before the ride, on it, or done.
 * Read from RideEvents, today only - yesterday's check-in is not today's.
 */
function rideStateOf_(ref) {
  var today = isoDate_(new Date()), state = 'before';
  rows_('RideEvents').forEach(function (ev) {
    if (String(ev['Ref']) !== String(ref)) return;
    var stamp = String(ev['Timestamp'] || '');
    if (stamp.slice(0, 10) !== today) return;
    var kind = String(ev['Event'] || '').toLowerCase();
    if (kind === 'checkin' || kind === 'onride') state = 'onride';
    else if (kind === 'checkout' || kind === 'done') state = 'done';
  });
  return state;
}
