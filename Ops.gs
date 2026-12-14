/**
 * CommutePro — Ops module (STAGING ONLY, not deployed). Fourth file next to Code.gs, Routes.gs, Pooling.gs.
 * handoverPool: pool -> real cab with timers. setWaitlist: waitlist <-> filling with service-area checks.
 * setZone / setPrice: Zones and Pricing are the authoritative configuration; changes persist to the sheet.
 */

/** Price per rider per day for this rider's zones and the pool's seater. Ambiguous or missing = refuse. */
function priceFor_(lead, seater, pricing, zones) {
  var col = seater + ' seater';
  var homes = zonesFromLabel_(lead['Home'], zones.pickup).map(function (z) { return z.toLowerCase(); });
  var offs = zonesFromLabel_(lead['Office'], zones.drop).map(function (z) { return z.toLowerCase(); });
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
    if (String(pool['Status']).toLowerCase() !== 'open') return { ok: false, error: 'Only an open pool can be handed over' };
    var j; try { j = JSON.parse(String(pool['Riders'] || '{}')); } catch (e) { return { ok: false, error: 'Pool record is unreadable' }; }
    var seater = Number(pool['Seater']), members = j.members || [], leg = j.leg;

    /* A seat may be shared by riders who travel on different weekdays. The only hard
       rule is that no seat is double-booked on the same weekday.
       This replaces the old requirement that every seat x weekday cell be filled.
       Under that rule a pool of riders who all travel Mon-Wed covered 12 of 20
       seat-days and could NEVER be handed over, however many riders joined, because
       Thursday and Friday had no demand to fill them. */
    var cells = {}, clash = false, clashAt = '';
    members.forEach(function (m) {
      (m.days || []).forEach(function (d) {
        var k = m.seat + '|' + d;
        if (cells[k]) { clash = true; clashAt = 'seat ' + m.seat + ' on ' + d; }
        cells[k] = true;
      });
    });
    var covered = Object.keys(cells).length;
    if (clash) return { ok: false, error: 'Two riders hold the same seat on the same day (' + clashAt + ')' };
    if (!covered) return { ok: false, error: 'This pool has no rider travelling on any weekday' };

    var routes = rows_('Routes'), route = routes.filter(function (r) { return String(r['RouteID']) === String(j.routeId); })[0];
    if (!route || String(route['Status'] || '').trim().toLowerCase() !== 'approved') return { ok: false, error: 'The route for this pool is no longer approved' };
    var zones = routeZoneLists_(), lim = routeLimits_(), pricing = rows_('Pricing');
    var inCabs = {};
    rows_('Cabs').forEach(function (c) {
      if (String(c['Status']).toLowerCase() === 'dismissed') return;
      try { JSON.parse(String(c['RidersJSON'] || '[]')).forEach(function (x) { if (x && x.cus) inCabs[x.cus + '|' + c['Leg'] + '|' + normTimeStr_(String(c['Time']))] = true; }); } catch (e) {}
    });
    var total = 0, riders = [], problems = [];
    var scoreMembersByRef = {};
    if (pool['ScoreJSON']) {
      try {
        var sj = JSON.parse(String(pool['ScoreJSON']));
        (sj.members || []).forEach(function (sm) {
          if (sm && sm.ref) scoreMembersByRef[String(sm.ref)] = sm;
        });
      } catch (e) {}
    }
    members.forEach(function (m) {
      var mRef = String(m.ref || '').trim();
      var lead = rows_('Leads').filter(function (l) { return String(l['Ref'] || '').trim() === mRef; })[0];
      if (!lead) { problems.push(mRef + ': rider not found'); return; }
      if (String(lead['Status']).trim().toLowerCase() !== 'filling') { problems.push(mRef + ': status is ' + lead['Status'] + ', not filling'); return; }
      if (inCabs[mRef + '|' + leg + '|' + j.time]) { problems.push(mRef + ': already in a cab'); return; }
      var rm = checkRouteMatch_(lead, leg, route, zones, lim);
      if (!rm.ok) { problems.push(mRef + ': ' + rm.reason); return; }
      var pr = priceFor_(lead, seater, pricing, zones);
      if (!pr.ok) { problems.push(mRef + ': ' + pr.reason); return; }
      var sm = scoreMembersByRef[mRef] || {};
      var memberDays = (Array.isArray(m.days) && m.days.length)
        ? m.days
        : ((Array.isArray(sm.days) && sm.days.length) ? sm.days
           : (typeof parseDaysFromLead_ === 'function' ? parseDaysFromLead_(lead) : []));
      var memberTier = m.tier || sm.tier || (typeof riderTier_ === 'function' ? riderTier_(lead) : '');
      var memberRide = String(lead['Ride'] || memberTier || '').trim();
      var memberScore = (m.score !== undefined && m.score !== null)
        ? m.score
        : ((sm.score !== undefined && sm.score !== null) ? sm.score : null);
      var memberTime = m.time || sm.time || (typeof parseTimeFromLead_ === 'function' ? parseTimeFromLead_(lead, leg) : (j.time || ''));
      total += pr.perDay * memberDays.length;
      riders.push({
        cus: mRef,
        name: lead['Name'] || '',
        seat: 'Seat ' + m.seat,
        days: memberDays,
        ride: memberRide,
        tier: memberTier,
        score: memberScore,
        time: memberTime,
        st: 'none',
        utr: ''
      });
    });
    if (problems.length) return { ok: false, error: 'Cannot hand over: ' + problems.join('; ') };

    var cabId = String(p.cabId || uniqueId_('CB-', 'Cabs', 'CabID'));
    var shC = ss.getSheetByName('Cabs') || ensureSheet_(ss, 'Cabs');
    if (rows_('Cabs').some(function (c) { return String(c['CabID']) === cabId; })) return { ok: false, error: 'Cab ' + cabId + ' already exists.' };
    var handedAt = nowIso_();
    riders.forEach(function (r) { r.timerStart = handedAt; });
    var stops = routeStopsOf_(String(route['RouteID'])), last = stops.length ? String(stops[stops.length - 1]['Zone']) : '';
    routeAppend_(shC, { CabID: cabId, PoolID: poolId, Leg: leg, Seater: seater, Time: String(pool['Login time'] || j.time || ''),
      Route: String(route['PickupZones']).split('|').join(' / ') + (last ? ' \u2192 ' + last : ''), Venue: last, Price: total,
      HandedAt: handedAt, Status: 'handed', RidersJSON: JSON.stringify(riders), AllottedDate: '' });
    routeSetCells_(shP, rowNoByCol_(shP, 'Pool ID', poolId), { Status: 'handed' });
    return { ok: true, cabId: cabId, poolId: poolId, price: total, riders: riders.length, handedAt: handedAt };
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
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0], cur = String(lead['Status'] || '').trim().toLowerCase();
    if (cur === to) return { ok: true, ref: ref, status: to, unchanged: true };
    if (cur !== 'waitlist' && cur !== 'filling') return { ok: false, error: 'A rider with status "' + cur + '" cannot be moved here' };
    if (to === 'filling') {
      var z = routeZoneLists_();
      if (!zonesFromLabel_(lead['Home'], z.pickup).length) return { ok: false, error: 'Home is not in an active pickup zone, so this rider cannot enter pooling' };
      if (!zonesFromLabel_(lead['Office'], z.drop).length) return { ok: false, error: 'Office is not in an active drop zone, so this rider cannot enter pooling' };
    }
    routeSetCells_(sh, n, { Status: to, Updated: nowIso_() });
    return { ok: true, ref: ref, status: to };
  } finally { lock.releaseLock(); }
}

function setZone_(p) {
  var zone = String(p.zone || '').trim(), type = String(p.type || ''), active = String(p.active || '');
  if (!zone || (type !== 'Pickup' && type !== 'Drop') || (active !== 'Yes' && active !== 'No')) return { ok: false, error: 'zone, type (Pickup or Drop) and active (Yes or No) are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Zones') || ensureSheet_(ss, 'Zones');
    var existing = rows_('Zones'), idx = -1;
    existing.forEach(function (r, i) { if (String(r['Zone']).toLowerCase() === zone.toLowerCase() && String(r['Type']) === type) idx = i; });
    if (active === 'No') {
      var inUse = rows_('Routes').filter(function (r) { return String(r['Status']) === 'approved' &&
        (String(r['PickupZones']).toLowerCase().split('|').indexOf(zone.toLowerCase()) >= 0 ||
         routeStopsOf_(String(r['RouteID'])).some(function (s) { return String(s['Zone']).toLowerCase() === zone.toLowerCase(); })); });
      if (inUse.length) return { ok: false, error: 'Zone is used by approved route(s): ' + inUse.map(function (r) { return r['RouteID']; }).join(', ') + '. Retire them first.' };
    }
    if (idx >= 0) routeSetCells_(sh, idx + 2, { Active: active });
    else routeAppend_(sh, { Zone: zone, Type: type, Active: active });
    return { ok: true, zone: zone, type: type, active: active, created: idx < 0 };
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

/* ---------------- Rider Panel status (public, but only for the rider whose ref AND phone match) ---------------- */
function riderStatus_(p) {
  var ref = String(p.ref || '').trim(), digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  if (!ref || digits.length < 10) return { ok: false, error: 'ref and phone are required' };
  var lead = rows_('Leads').filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0];
  if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) return { ok: false, error: 'No matching rider' };
  var sched = rows_('ScheduledCabs'), cabs = [];
  rows_('Cabs').forEach(function (c) {
    var arr; try { arr = JSON.parse(String(c['RidersJSON'] || '[]')); } catch (e) { return; }
    var seat = arr.filter(function (x) { return x && String(x.cus || '').trim() === ref; })[0];
    if (!seat) return;
    var dismissed = String(c['Status']).toLowerCase() === 'dismissed';
    var h = seat.timerStart ? (Date.now() - Date.parse(seat.timerStart)) / 3600000 : null;
    var al = dismissed ? null : sched.filter(function (s) { return String(s['CabID']) === String(c['CabID']); })[0];
    cabs.push({ cabId: c['CabID'], leg: c['Leg'], time: c['Time'], route: c['Route'], cabStatus: c['Status'], seat: seat.seat || '', payment: seat.st || '',
      timerStart: seat.timerStart || '', hoursLeft: h === null || isNaN(h) ? null : Math.max(0, Math.round((24 - h) * 10) / 10),
      allotment: al ? { driverName: al['DriverName'], driverPhone: al['DriverPhone'], plate: al['VehiclePlate'], cabType: al['CabType'],
        otpMorning: al['OTPMorning'], otpEvening: al['OTPEvening'], startDate: al['StartDate'], endDate: al['EndDate'] } : null });
  });
  var cfg = (typeof settingsMap_ === 'function') ? settingsMap_() : {};
  var rebookOpen = String(cfg['REBOOK_OPEN'] || '').trim().toLowerCase() === 'true';
  var rebookRow = null;
  try {
    var rbRows = rows_('Rebooking').filter(function (r) { return String(r['Ref'] || '').trim() === ref; });
    if (rbRows.length) rebookRow = rbRows[rbRows.length - 1];
  } catch (e) {}
  var openSos = [];
  try {
    openSos = rows_('SOS').filter(function (s) {
      return String(s['Ref'] || '').trim() === ref && String(s['Status'] || '').toLowerCase() === 'open';
    });
  } catch (e) {}
  return {
    ok: true, ref: ref, status: String(lead['Status']), pay: payStatus_(ref), cabs: cabs,
    rebookOpen: rebookOpen, rebook: rebookRow, openSosCount: openSos.length
  };
}

/** Admin: does the hourly expiry trigger exist on THIS project? (run it on staging to verify) */
function triggerStatus_() {
  var t = ScriptApp.getProjectTriggers().filter(function (x) { return x.getHandlerFunction() === 'checkExpiredTimers'; });
  return { ok: true, installed: t.length === 1, count: t.length, intervalHours: t.length ? (t[0].getIntervalHours ? t[0].getIntervalHours() : null) : null,
    note: t.length === 0 ? 'Missing: run setup() once from the Apps Script editor.' : t.length > 1 ? 'Duplicates found: remove extras in Triggers.' : '' };
}

function findActiveCabForRider_(ref) {
  ref = String(ref || '').trim();
  if (!ref) return '';
  var hit = '';
  try {
    rows_('Cabs').forEach(function (c) {
      if (hit || String(c['Status'] || '').toLowerCase() === 'dismissed') return;
      var arr = [];
      try { arr = JSON.parse(String(c['RidersJSON'] || '[]')); } catch (e) {}
      if (arr.some(function (x) { return x && String(x.cus || '').trim() === ref && String(x.st || '').toLowerCase() !== 'vacant'; })) {
        hit = String(c['CabID'] || '').trim();
      }
    });
  } catch (e) {}
  return hit;
}

/* ---------------- Rider check-in/check-out persistence ---------------- */
function recordRideEvent_(p) {
  var ref = String(p.ref || '').trim();
  var digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  var event = String(p.event || '').trim().toLowerCase();
  if (!ref || digits.length < 10 || !event) {
    return { ok: false, error: 'ref, phone, and event are required' };
  }
  if (['checkin', 'checkout', 'onride', 'done', 'sos'].indexOf(event) < 0) {
    return { ok: false, error: 'Invalid event type. Supported: checkin, checkout, sos' };
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0];
    if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) {
      return { ok: false, error: 'No matching rider' };
    }
    var cabId = String(p.cabId || '').trim() || findActiveCabForRider_(ref);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shEvents = ss.getSheetByName('RideEvents') || ensureSheet_(ss, 'RideEvents');
    var evId = 'EV-' + Date.now().toString(36).toUpperCase();
    var now = nowIso_();
    routeAppend_(shEvents, {
      'EventID': evId,
      'Ref': ref,
      'CabID': cabId,
      'Name': lead['Name'] || '',
      'Phone': lead['WhatsApp'] || '',
      'Event': event,
      'Timestamp': now,
      'Status': 'recorded'
    });
    return { ok: true, eventId: evId, ref: ref, cabId: cabId, event: event, recordedAt: now };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- SOS safety workflow (rider + admin) ---------------- */
function raiseSos_(p) {
  var ref = String(p.ref || '').trim();
  var digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  if (!ref || digits.length < 10) return { ok: false, error: 'ref and phone are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0];
    if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) {
      return { ok: false, error: 'No matching rider' };
    }
    var cabId = String(p.cabId || '').trim() || findActiveCabForRider_(ref);
    var tripId = String(p.tripId || (cabId ? 'TRIP-' + cabId : '')).trim();
    var where = String(p.where || lead['Home'] || 'Last known trip position').trim();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shSos = ss.getSheetByName('SOS') || ensureSheet_(ss, 'SOS');
    var sosId = uniqueId_('SOS', 'SOS', 'SosID');
    var now = nowIso_();
    routeAppend_(shSos, {
      'SosID': sosId,
      'TripID': tripId,
      'CabID': cabId,
      'Ref': ref,
      'Name': lead['Name'] || '',
      'Phone': String(lead['WhatsApp'] || ''),
      'Where': where,
      'Lat': p.lat !== undefined ? p.lat : '',
      'Lng': p.lng !== undefined ? p.lng : '',
      'RaisedBy': 'rider',
      'RaisedAt': now,
      'Status': 'open',
      'ResolvedAt': '',
      'ResolvedBy': '',
      'Note': String(p.note || '').trim()
    });
    return { ok: true, sosId: sosId, ref: ref, cabId: cabId, tripId: tripId, status: 'open', raisedAt: now };
  } finally {
    lock.releaseLock();
  }
}

function adminRaiseSos_(p) {
  var cabId = String(p.cabId || '').trim();
  var tripId = String(p.tripId || (cabId ? 'TRIP-' + cabId : '')).trim();
  var ref = String(p.ref || '').trim();
  if (!cabId && !ref) return { ok: false, error: 'cabId or ref is required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var leads = rows_('Leads');
    if (!ref && cabId) {
      var cab = rows_('Cabs').filter(function (c) { return String(c['CabID']).trim() === cabId; })[0];
      if (cab) {
        try {
          var arr = JSON.parse(String(cab['RidersJSON'] || '[]'));
          var active = arr.filter(function (x) { return x && x.cus && String(x.st || '').toLowerCase() !== 'vacant'; })[0];
          if (active) ref = String(active.cus).trim();
        } catch (e) {}
      }
    }
    var lead = ref ? leads.filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0] : null;
    var shSos = ss.getSheetByName('SOS') || ensureSheet_(ss, 'SOS');
    var sosId = uniqueId_('SOS', 'SOS', 'SosID');
    var now = nowIso_();
    routeAppend_(shSos, {
      'SosID': sosId,
      'TripID': tripId,
      'CabID': cabId,
      'Ref': ref,
      'Name': lead ? (lead['Name'] || '') : '',
      'Phone': lead ? String(lead['WhatsApp'] || '') : '',
      'Where': String(p.where || (lead && lead['Home']) || 'Last known position').trim(),
      'Lat': p.lat !== undefined ? p.lat : '',
      'Lng': p.lng !== undefined ? p.lng : '',
      'RaisedBy': String(p.by || 'panel').trim(),
      'RaisedAt': now,
      'Status': 'open',
      'ResolvedAt': '',
      'ResolvedBy': '',
      'Note': String(p.note || '').trim()
    });
    return { ok: true, sosId: sosId, cabId: cabId, tripId: tripId, ref: ref, status: 'open', raisedAt: now };
  } finally {
    lock.releaseLock();
  }
}

function resolveSos_(p) {
  var sosId = String(p.sosId || '').trim();
  if (!sosId) return { ok: false, error: 'sosId is required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shSos = ss.getSheetByName('SOS');
    if (!shSos) return { ok: false, error: 'No SOS records found.' };
    var rowNo = rowNoByCol_(shSos, 'SosID', sosId);
    if (rowNo < 0) return { ok: false, error: 'SOS not found: ' + sosId };
    var now = nowIso_();
    var upd = {
      'Status': 'resolved',
      'ResolvedAt': now,
      'ResolvedBy': String(p.by || 'Admin').trim()
    };
    if (p.note !== undefined && String(p.note).trim()) upd['Note'] = String(p.note).trim();
    routeSetCells_(shSos, rowNo, upd);
    return { ok: true, sosId: sosId, status: 'resolved', resolvedAt: now };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- Rebooking persistence (next-week continuity) ---------------- */
function requestRebook_(p) {
  var ref = String(p.ref || '').trim();
  var digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  if (!ref || digits.length < 10) return { ok: false, error: 'ref and phone are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0];
    if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) {
      return { ok: false, error: 'No matching rider' };
    }
    var action = String(p.action || p.status || 'requested').trim().toLowerCase();
    var cfg = (typeof settingsMap_ === 'function') ? settingsMap_() : {};
    var isUnlocked = String(cfg['REBOOK_OPEN'] || '').trim().toLowerCase() === 'true';
    var changeType = String(p.changeType || p.change || (action === 'keep' ? 'none' : 'timing')).trim();
    var status = (action === 'requested' && !isUnlocked) ? 'requested'
               : (action === 'keep' || changeType === 'none') ? 'ready'
               : 'review';
    var cabId = String(p.cabId || '').trim() || findActiveCabForRider_(ref);
    var leg = String(p.leg || 'login').trim().toLowerCase();
    var was = String(p.was || (leg === 'logout' ? (lead['Logout time'] || '') : (lead['Login time'] || ''))).trim();
    var nowStr = String(p.now || p.newTime || was).trim();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shRb = ss.getSheetByName('Rebooking') || ensureSheet_(ss, 'Rebooking');
    var rbId = uniqueId_('RB', 'Rebooking', 'RebookID');
    var ts = nowIso_();
    routeAppend_(shRb, {
      'RebookID': rbId,
      'Ref': ref,
      'Name': lead['Name'] || '',
      'CabID': cabId,
      'Leg': leg,
      'ChangeType': changeType,
      'Was': was,
      'Now': nowStr,
      'NewTime': String(p.newTime || '').trim(),
      'NewDays': String(p.newDays || '').trim(),
      'NewSeater': p.newSeater ? String(p.newSeater) : '',
      'Status': status,
      'RequestedAt': ts,
      'UpdatedAt': ts
    });
    return { ok: true, rebookId: rbId, ref: ref, cabId: cabId, status: status, unlocked: isUnlocked };
  } finally {
    lock.releaseLock();
  }
}

function sendRebookToPooling_(p) {
  var ref = String(p.ref || '').trim();
  var cabId = String(p.cabId || '').trim();
  if (!ref && !cabId) return { ok: false, error: 'ref or cabId is required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shLeads = ss.getSheetByName('Leads');
    var shRb = ss.getSheetByName('Rebooking') || ensureSheet_(ss, 'Rebooking');
    var rbRows = rows_('Rebooking');
    var leads = rows_('Leads');
    var sentRefs = [];
    var now = nowIso_();

    function queueRider(rRef, rbRow) {
      rRef = String(rRef || '').trim();
      if (!rRef || sentRefs.indexOf(rRef) >= 0) return;
      var lRowNo = rowNoByCol_(shLeads, 'Ref', rRef);
      if (lRowNo > 0) {
        var updLead = { 'Status': 'filling', 'Updated': now_() };
        if (rbRow) {
          var leg = String(rbRow['Leg'] || 'login').toLowerCase();
          if (String(rbRow['NewTime'] || '').trim()) {
            updLead[leg === 'logout' ? 'Logout time' : 'Login time'] = String(rbRow['NewTime']).trim();
          }
          if (String(rbRow['NewDays'] || '').trim()) {
            updLead['Days'] = String(rbRow['NewDays']).trim();
          }
          if (rbRow['NewSeater']) {
            updLead['Seater'] = Number(rbRow['NewSeater']) || 4;
          }
        }
        routeSetCells_(shLeads, lRowNo, updLead);
        sentRefs.push(rRef);
      }
      rbRows.forEach(function (rr) {
        if (String(rr['Ref'] || '').trim() === rRef && String(rr['Status'] || '').toLowerCase() !== 'sent') {
          var rNo = rowNoByCol_(shRb, 'RebookID', rr['RebookID']);
          if (rNo > 0) routeSetCells_(shRb, rNo, { 'Status': 'sent', 'UpdatedAt': now });
        }
      });
    }

    if (ref) {
      var latest = rbRows.filter(function (r) { return String(r['Ref'] || '').trim() === ref; }).pop() || null;
      queueRider(ref, latest);
    } else if (cabId) {
      var cab = rows_('Cabs').filter(function (c) { return String(c['CabID'] || '').trim() === cabId; })[0];
      if (!cab) return { ok: false, error: 'Cab not found: ' + cabId };
      var riders = [];
      try { riders = JSON.parse(String(cab['RidersJSON'] || '[]')); } catch (e) {}
      var changedRefs = {};
      rbRows.forEach(function (rr) {
        if (String(rr['CabID'] || '').trim() === cabId && String(rr['Status'] || '').toLowerCase() !== 'sent') {
          var chType = String(rr['ChangeType'] || '').toLowerCase();
          if (chType && chType !== 'none') changedRefs[String(rr['Ref'] || '').trim()] = rr;
        }
      });
      riders.forEach(function (r) {
        var rRef = String(r && r.cus || '').trim();
        if (!rRef || String(r.st || '').toLowerCase() === 'vacant') return;
        // Skip riders who asked to move to a different slot; keep staying riders on this cab's next-week pool
        if (changedRefs[rRef]) return;
        queueRider(rRef, null);
      });
      // Mark any pending cab rebooking rows sent
      rbRows.forEach(function (rr) {
        if (String(rr['CabID'] || '').trim() === cabId && String(rr['Status'] || '').toLowerCase() !== 'sent' &&
            String(rr['ChangeType'] || '').toLowerCase() === 'none') {
          var rNo = rowNoByCol_(shRb, 'RebookID', rr['RebookID']);
          if (rNo > 0) routeSetCells_(shRb, rNo, { 'Status': 'sent', 'UpdatedAt': now });
        }
      });
    }

    return { ok: true, sentRefs: sentRefs, count: sentRefs.length };
  } finally {
    lock.releaseLock();
  }
}
