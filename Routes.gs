/**
 * CommutePro — Routes module.
 * Manages Google Routes API route computation, route proposals, approver authorization,
 * stop ordering, and zone validation.
 */

function listRoutes_(p) {
  var routes = rows_('Routes');
  return { ok: true, routes: routes };
}

function routeZoneLists_() {
  var rows = rows_('Zones');
  var p = [], d = [];
  rows.forEach(function (r) {
    if (String(r['Active'] || '').toLowerCase() === 'yes') {
      var name = String(r['Zone'] || '').trim();
      var type = String(r['Type'] || '').toLowerCase();
      if (type === 'pickup' && p.indexOf(name) < 0) p.push(name);
      if (type === 'drop' && d.indexOf(name) < 0) d.push(name);
    }
  });
  return { pickup: p, drop: d };
}

/* ---------------------------------------------------------------
   RESOLVING A RIDER TO A ZONE

   Matching a zone by its NAME appearing in the rider's address is a guess, and it
   gets more wrong the more zones you have. A rider whose Home reads "Uppal X Roads"
   matches BOTH the "Uppal" and the "Uppal X Roads" circles, so priceFor_ finds two
   different prices and refuses the handover with price_ambiguous — every Uppal rider
   blocked, with nothing on screen to say why.

   A zone is a circle and the rider dropped a pin. Measure the pin. One pin falls in
   one circle (the nearest, if circles overlap), so the answer is single by
   construction. The name match stays as a fallback for rows with no pin, and the
   admin panel resolves zones exactly the same way, so both ends agree.
   --------------------------------------------------------------- */
function parsePin_(s) {
  if (!s) return null;
  var m = String(s).match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  var la = Number(m[1]), ln = Number(m[2]);
  if (!isFinite(la) || !isFinite(ln)) return null;
  if (la < -90 || la > 90 || ln < -180 || ln > 180) return null;
  if (la === 0 && ln === 0) return null;
  return [la, ln];
}

/* Active zones of one type that carry a usable circle. */
function zoneCirclesOf_(type) {
  var want = (type === 'pickup') ? 'pickup' : 'drop', out = [];
  rows_('Zones').forEach(function (r) {
    if (String(r['Active'] || '').toLowerCase() !== 'yes') return;
    if (String(r['Type'] || '').toLowerCase() !== want) return;
    var la = Number(r['Lat']), ln = Number(r['Lng']), km = Number(r['RadiusKm']);
    if (!isFinite(la) || !isFinite(ln) || !isFinite(km) || km <= 0) return;
    if (la === 0 && ln === 0) return;
    out.push({ name: String(r['Zone'] || ''), lat: la, lng: ln, km: km });
  });
  return out;
}

/* The one zone a point belongs to: the circle it falls inside, nearest first when
   circles overlap. Road distance uses the same 1.35 factor as the admin panel. */
function zoneForPoint_(ll, type) {
  if (!ll) return null;
  var best = null;
  zoneCirclesOf_(type).forEach(function (z) {
    var d = haversineDistKm_(ll[0], ll[1], z.lat, z.lng) * 1.35;
    if (d <= z.km && (!best || d < best.d)) best = { z: z, d: d };
  });
  return best ? best.z.name : null;
}

/* Zones for one end of a lead: exactly one when there is a pin, otherwise the name
   match. Returns an array so every existing call site keeps working unchanged. */
function zonesForLead_(lead, type) {
  var pin = parsePin_(type === 'pickup' ? lead['Home pin'] : lead['Office pin']);
  var byPin = zoneForPoint_(pin, type);
  if (byPin) return [byPin];
  var allowed = routeZoneLists_();
  return zonesFromLabel_(type === 'pickup' ? lead['Home'] : lead['Office'],
                         type === 'pickup' ? allowed.pickup : allowed.drop);
}

function zonesFromLabel_(label, allowedList) {
  if (!label || !allowedList) return [];
  var s = String(label).toLowerCase();
  var matched = [];
  allowedList.forEach(function (z) {
    var esc = z.toLowerCase().replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    var re = new RegExp('(?:^|[^a-z0-9])' + esc + '(?:$|[^a-z0-9])', 'i');
    if (re.test(s) && matched.indexOf(z) < 0) matched.push(z);
  });
  return matched;
}

function routeStopsOf_(routeId) {
  var rows = rows_('RouteStops');
  return rows.filter(function (r) {
    return String(r['RouteID']) === String(routeId);
  }).sort(function (a, b) {
    return Number(a['StopOrder'] || 0) - Number(b['StopOrder'] || 0);
  });
}

function routeLimits_() {
  return {
    maxPickupDetourKm: 5,
    maxPickupDetourMin: 15,
    maxDropDetourKm: 7,
    maxDropDetourMin: 20,
    maxRouteDurationMin: 90
  };
}

function checkRouteMatch_(lead, leg, route, zones, lim) {
  if (!lead || !route) return { ok: false, reason: 'invalid_args' };
  var pz = String(route['PickupZones'] || '').split('|').map(function (s) { return s.trim().toLowerCase(); });
  /* A derived route carries its stops inline: it has no RouteStops rows to look up. */
  var stopRows = route._stops || routeStopsOf_(String(route['RouteID']));
  var stops = stopRows.map(function (s) { return String(s['Zone'] || '').trim().toLowerCase(); });

  if (leg === 'login') {
    var leadHomes = zonesForLead_(lead, 'pickup').map(function (z) { return z.toLowerCase(); });
    var leadOffices = zonesForLead_(lead, 'drop').map(function (z) { return z.toLowerCase(); });

    if (!leadHomes.length) return { ok: false, reason: 'unknown_pickup_zone' };
    if (!leadOffices.length) return { ok: false, reason: 'unknown_destination_zone' };

    var homeMatch = leadHomes.some(function (h) { return pz.indexOf(h) >= 0; });
    var officeMatch = leadOffices.some(function (o) { return stops.indexOf(o) >= 0; });

    if (!homeMatch || !officeMatch) {
      /* Names disagree - let the pins decide. */
      if (typeof routeReachable_ === 'function' && routeReachable_(lead, leg, route)) {
        return { ok: true, via: 'geometry' };
      }
      return { ok: false, reason: 'route_mismatch' };
    }
    return { ok: true };
  } else {
    // logout leg (Office -> Home)
    var leadHomesOut = zonesForLead_(lead, 'pickup').map(function (z) { return z.toLowerCase(); });
    var leadOfficesOut = zonesForLead_(lead, 'drop').map(function (z) { return z.toLowerCase(); });

    if (!leadOfficesOut.length) return { ok: false, reason: 'unknown_pickup_zone' };
    if (!leadHomesOut.length) return { ok: false, reason: 'unknown_destination_zone' };

    var offMatch = leadOfficesOut.some(function (o) { return pz.indexOf(o) >= 0; });
    var homeMatchOut = leadHomesOut.some(function (h) { return stops.indexOf(h) >= 0; });

    if (!offMatch || !homeMatchOut) {
      if (typeof routeReachable_ === 'function' && routeReachable_(lead, leg, route)) {
        return { ok: true, via: 'geometry' };
      }
      return { ok: false, reason: 'route_mismatch' };
    }
    return { ok: true };
  }
}

function proposeRoute_(p) {
  var direction = String(p.direction || 'login').toLowerCase();
  var pickupZones = String(p.pickupZones || '').trim();
  var startLat = Number(p.startLat), startLng = Number(p.startLng);
  var rawStops = p.stops;
  var stopsArr = [];
  try {
    stopsArr = typeof rawStops === 'string' ? JSON.parse(rawStops || '[]') : (rawStops || []);
  } catch (e) {
    return { ok: false, error: 'Malformed stops JSON' };
  }

  if (!pickupZones || !stopsArr.length || isNaN(startLat) || isNaN(startLng)) {
    return { ok: false, error: 'direction, pickupZones, stops, startLat and startLng are required' };
  }

  // 1. Verify API Key
  var apiKey = PropertiesService.getScriptProperties().getProperty('ROUTES_API_KEY');
  if (!apiKey) return { ok: false, error: 'Routes API key is not configured' };

  // 2. Validate zones against active Zones tab
  var zLists = routeZoneLists_();
  var pzList = pickupZones.split('|').map(function (s) { return s.trim(); });
  var expectedOriginZones = (direction === 'logout') ? zLists.drop : zLists.pickup;
  var expectedStopZones = (direction === 'logout') ? zLists.pickup : zLists.drop;
  var originTypeLabel = (direction === 'logout') ? 'drop' : 'pickup';
  var stopTypeLabel = (direction === 'logout') ? 'pickup' : 'drop';

  for (var i = 0; i < pzList.length; i++) {
    if (!pzList[i]) continue;
    var foundP = expectedOriginZones.some(function (z) { return z.toLowerCase() === pzList[i].toLowerCase(); });
    if (!foundP) return { ok: false, error: 'Zone ' + pzList[i] + ' is not an active ' + originTypeLabel + ' zone' };
  }
  for (var j = 0; j < stopsArr.length; j++) {
    var sZone = String(stopsArr[j].zone || '').trim();
    var foundD = expectedStopZones.some(function (z) { return z.toLowerCase() === sZone.toLowerCase(); });
    if (!foundD) return { ok: false, error: 'Zone ' + sZone + ' is not an active ' + stopTypeLabel + ' zone' };
  }

  // 3. Request Google Routes API
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var intermediates = stopsArr.slice(0, -1).map(function (s) {
      return { location: { latLng: { latitude: Number(s.lat), longitude: Number(s.lng) } } };
    });
    var destStop = stopsArr[stopsArr.length - 1];
    var reqBody = {
      origin: { location: { latLng: { latitude: startLat, longitude: startLng } } },
      destination: { location: { latLng: { latitude: Number(destStop.lat), longitude: Number(destStop.lng) } } },
      intermediates: intermediates,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE'
    };

    var resp = UrlFetchApp.fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'
      },
      payload: JSON.stringify(reqBody)
    });

    /* Google's answer must be checked before anything is written. Without this,
       a missing API key, disabled billing or a disabled API returns an error body,
       data.routes is undefined, and a route gets written with zero distance and an
       empty polyline while reporting success. Nothing is written on failure. */
    var code = resp.getResponseCode();
    var body = resp.getContentText() || '';
    if (code < 200 || code >= 300) {
      var gMsg = '';
      try {
        var errJson = JSON.parse(body);
        gMsg = (errJson.error && (errJson.error.message || errJson.error.status)) || '';
      } catch (e) { gMsg = body.slice(0, 300); }
      return { ok: false, error: 'Google Routes API refused the request (HTTP ' + code + ')' +
        (gMsg ? ': ' + gMsg : '') + '. Check that ROUTES_API_KEY is correct, that the Routes API ' +
        'is enabled and that billing is on. No route was created.' };
    }

    var data;
    try {
      data = JSON.parse(body || '{}');
    } catch (e) {
      return { ok: false, error: 'Google Routes API sent a reply that could not be read. No route was created.' };
    }

    var routeRes = (data.routes && data.routes[0]) || null;
    if (!routeRes) {
      return { ok: false, error: 'Google Routes API found no route between those points. ' +
        'Check the start coordinates and the stop coordinates. No route was created.' };
    }

    var distanceMeters = Number(routeRes.distanceMeters) || 0;
    var duration = String(routeRes.duration || '0s');
    var encodedPolyline = (routeRes.polyline && routeRes.polyline.encodedPolyline) || '';

    if (!(distanceMeters > 0)) {
      return { ok: false, error: 'Google Routes API returned a zero-distance route, which is not usable. ' +
        'No route was created.' };
    }

    var routeId = 'RT-' + Date.now().toString(36).toUpperCase();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shRoutes = ss.getSheetByName('Routes') || ensureSheet_(ss, 'Routes');
    var shStops = ss.getSheetByName('RouteStops') || ensureSheet_(ss, 'RouteStops');

    routeAppend_(shRoutes, {
      RouteID: routeId,
      Direction: direction,
      PickupZones: pickupZones,
      StartLat: startLat,
      StartLng: startLng,
      DistanceMeters: distanceMeters,
      Duration: duration,
      Polyline: encodedPolyline,
      Status: 'proposed',
      Created: nowIso_(),
      ApprovedBy: '',
      RetiredBy: '',
      Note: ''
    });

    stopsArr.forEach(function (st, idx) {
      routeAppend_(shStops, {
        RouteID: routeId,
        StopOrder: idx + 1,
        Zone: st.zone,
        Lat: st.lat,
        Lng: st.lng
      });
    });

    return {
      ok: true,
      routeId: routeId,
      status: 'proposed',
      warnings: [],
      distanceMeters: distanceMeters,
      duration: duration
    };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------------------------------------------------------
   CREATING A ROUTE WITHOUT THE GOOGLE ROUTES API

   Pooling groups riders by route: poolPlan_ loops over the Routes tab, so with that
   tab empty it returns zero groups, zero exclusions and no error. Nothing appears to
   go wrong; riders sent to pooling simply vanish into nothing. That is the state a
   brand-new installation starts in.

   The only way to fill that tab was proposeRoute_, which needs a ROUTES_API_KEY, and
   then approveRoute_, which needs a ROUTE_APPROVERS list. Neither is set on a fresh
   project, and the admin panel never called either one — so the table could not be
   filled at all, and pooling could never start.

   What pooling actually needs from a route is its direction, its origin zones and its
   ordered stops. Distance, duration and the map polyline are for display. All three
   can be estimated from the zone centres already in the Zones tab, which means a
   usable route needs no API key, no billing and no approver list.

   The estimates are labelled as estimates in the Note column and the route is marked
   source=manual, so nobody later mistakes a straight-line figure for a driven one. A
   route built by Google remains strictly better; this is the floor, not the ceiling.
   --------------------------------------------------------------- */
function createRoute_(p) {
  var direction = String(p.direction || 'login').toLowerCase();
  if (direction !== 'login' && direction !== 'logout') {
    return { ok: false, error: 'direction must be login or logout' };
  }
  var by = String(p.by || '').trim();
  if (!by) return { ok: false, error: 'by (who is creating this route) is required' };

  var originZones = String(p.pickupZones || '').split('|').map(function (s) { return s.trim(); }).filter(Boolean);
  var stopZones   = String(p.dropZones   || '').split('|').map(function (s) { return s.trim(); }).filter(Boolean);
  if (!originZones.length) return { ok: false, error: 'pickupZones is required (pipe-separated)' };
  if (!stopZones.length)   return { ok: false, error: 'dropZones is required (pipe-separated)' };

  /* An origin zone for a login route is a pickup zone; for a logout route it is a drop
     zone. Getting this backwards would build a route nobody can be matched to. */
  var zLists = routeZoneLists_();
  var expectOrigin = (direction === 'logout') ? zLists.drop   : zLists.pickup;
  var expectStop   = (direction === 'logout') ? zLists.pickup : zLists.drop;
  var originLabel  = (direction === 'logout') ? 'drop' : 'pickup';
  var stopLabel    = (direction === 'logout') ? 'pickup' : 'drop';

  var bad = [];
  originZones.forEach(function (z) {
    if (!expectOrigin.some(function (a) { return a.toLowerCase() === z.toLowerCase(); }))
      bad.push(z + ' is not an active ' + originLabel + ' zone');
  });
  stopZones.forEach(function (z) {
    if (!expectStop.some(function (a) { return a.toLowerCase() === z.toLowerCase(); }))
      bad.push(z + ' is not an active ' + stopLabel + ' zone');
  });
  if (bad.length) return { ok: false, error: bad.join('; ') };

  /* Centres come from the Zones tab. A zone with no centre cannot anchor a route. */
  var centres = {};
  rows_('Zones').forEach(function (r) {
    var la = Number(r['Lat']), ln = Number(r['Lng']);
    if (isFinite(la) && isFinite(ln) && !(la === 0 && ln === 0)) {
      centres[String(r['Zone'] || '').toLowerCase()] = { lat: la, lng: ln };
    }
  });
  var missingGeo = originZones.concat(stopZones).filter(function (z) { return !centres[z.toLowerCase()]; });
  if (missingGeo.length) {
    return { ok: false, error: 'These zones have no centre set in the Zones tab, so a route cannot be ' +
      'anchored to them: ' + missingGeo.join(', ') + '. Add Lat, Lng and RadiusKm first.' };
  }

  var start = centres[originZones[0].toLowerCase()];
  var stops = stopZones.map(function (z) {
    var c = centres[z.toLowerCase()];
    return { zone: z, lat: c.lat, lng: c.lng };
  });

  /* Straight-line hops with the same 1.35 road factor used everywhere else, and a
     25 km/h city average for duration. Both are estimates and both say so. */
  var meters = 0, prev = start;
  stops.forEach(function (s) {
    meters += haversineDistKm_(prev.lat, prev.lng, s.lat, s.lng) * 1.35 * 1000;
    prev = s;
  });
  meters = Math.round(meters);
  var seconds = Math.round((meters / 1000) / 25 * 3600);

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shRoutes = ss.getSheetByName('Routes') || ensureSheet_(ss, 'Routes');
    var shStops  = ss.getSheetByName('RouteStops') || ensureSheet_(ss, 'RouteStops');
    ensureColumns_(ss, 'Routes'); ensureColumns_(ss, 'RouteStops');

    /* One approved route per direction + origin zone set. A second one would split the
       riders who should be sharing a cab across two pools. */
    var clash = rows_('Routes').filter(function (r) {
      return String(r['Direction'] || '').toLowerCase() === direction &&
             String(r['PickupZones'] || '').toLowerCase() === originZones.join('|').toLowerCase() &&
             String(r['Status'] || '').toLowerCase() === 'approved';
    })[0];
    if (clash) {
      return { ok: false, error: 'An approved ' + direction + ' route for ' + originZones.join('|') +
        ' already exists (' + clash['RouteID'] + '). Retire it first if you want to replace it.' };
    }

    var routeId = 'RT-' + Date.now().toString(36).toUpperCase();
    routeAppend_(shRoutes, {
      RouteID: routeId,
      Direction: direction,
      PickupZones: originZones.join('|'),
      StartLat: start.lat,
      StartLng: start.lng,
      DistanceMeters: meters,
      Duration: seconds + 's',
      Polyline: '',
      Status: 'approved',
      Created: nowIso_(),
      ApprovedBy: by,
      RetiredBy: '',
      Note: 'Manual route built from zone centres. Distance and duration are straight-line ' +
            'estimates (x1.35 road factor, 25 km/h), not driven figures, and there is no map ' +
            'polyline. Recreate it with the Google Routes API for exact numbers.'
    });
    stops.forEach(function (st, i) {
      routeAppend_(shStops, { RouteID: routeId, StopOrder: i + 1, Zone: st.zone, Lat: st.lat, Lng: st.lng });
    });

    return { ok: true, routeId: routeId, status: 'approved', direction: direction,
             pickupZones: originZones, stops: stops.map(function (s) { return s.zone; }),
             distanceMeters: meters, duration: seconds + 's', estimated: true };
  } finally {
    lock.releaseLock();
  }
}

function approveRoute_(p) {
  var routeId = String(p.routeId || '').trim();
  var by = String(p.by || '').trim();
  if (!routeId || !by) return { ok: false, error: 'routeId and by are required' };

  var approversConfig = PropertiesService.getScriptProperties().getProperty('ROUTE_APPROVERS');
  if (!approversConfig) return { ok: false, error: 'No route approvers configured' };

  var approvers = approversConfig.split(/[,;|]/).map(function (s) { return s.trim(); });
  if (approvers.indexOf(by) < 0) {
    return { ok: false, error: 'Only a configured approver (' + approversConfig + ') can approve a route' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Routes');
    var rowNo = sh ? rowNoByCol_(sh, 'RouteID', routeId) : -1;
    if (rowNo < 0) return { ok: false, error: 'Route not found: ' + routeId };

    routeSetCells_(sh, rowNo, { Status: 'approved', ApprovedBy: by, ApprovedAt: nowIso_() });
    return { ok: true, routeId: routeId, status: 'approved', approvedBy: by };
  } finally {
    lock.releaseLock();
  }
}

function retireRoute_(p) {
  var routeId = String(p.routeId || '').trim();
  var by = String(p.by || '').trim();
  var note = String(p.note || '').trim();
  if (!routeId) return { ok: false, error: 'routeId is required' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Routes');
    var rowNo = sh ? rowNoByCol_(sh, 'RouteID', routeId) : -1;
    if (rowNo < 0) return { ok: false, error: 'Route not found: ' + routeId };

    routeSetCells_(sh, rowNo, { Status: 'retired', RetiredBy: by, Note: note, RetiredAt: nowIso_() });
    return { ok: true, routeId: routeId, status: 'retired' };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------------------------------------------------------
   APPENDING A ROW WITHOUT LOSING HALF OF IT

   This matched the object's keys against the sheet's headers EXACTLY, while every
   other part of the code matches them through normCol_, which ignores spaces, case
   and underscores. So a sheet whose header reads "Cab ID" silently dropped a value
   written as CabID: the row was appended with that cell blank and nothing said so.
   That is how every cab ended up with no Cab ID and no Pool ID - which in turn left
   the panel's "Check it" buttons pointing at an empty cab, so they opened the wrong
   rider or nothing at all. The Leg column was lost the same way earlier.

   Matching the way the rest of the code matches means a header's spelling no longer
   decides whether the data survives.
--------------------------------------------------------------- */
function routeAppend_(sh, obj) {
  var head = headers_(sh);

  /* key by normalised name, so CabID, "Cab ID" and cab_id are one column */
  var byNorm = {};
  Object.keys(obj || {}).forEach(function (k) {
    if (obj[k] !== undefined) byNorm[normCol_(k)] = obj[k];
  });

  var row = head.map(function (h) {
    var v = byNorm[normCol_(h)];
    return v !== undefined ? v : '';
  });
  sh.appendRow(row);
}

function routeSetCells_(sh, rowNo, obj) {
  var head = headers_(sh);
  Object.keys(obj).forEach(function (k) {
    var colIdx = findColIdx_(head, k);
    if (colIdx >= 0) {
      sh.getRange(rowNo, colIdx + 1).setValue(obj[k]);
    }
  });
}

function rowNoByCol_(sh, colName, val) {
  var head = headers_(sh);
  var colIdx = findColIdx_(head, colName);
  if (colIdx < 0) return -1;
  var numRows = sh.getLastRow() - 1;
  if (numRows < 1) return -1;
  var vals = sh.getRange(2, colIdx + 1, numRows, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === String(val).trim()) return i + 2;
  }
  return -1;
}

function nowIso_() {
  return new Date().toISOString();
}
