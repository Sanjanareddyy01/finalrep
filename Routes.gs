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
  var stops = routeStopsOf_(String(route['RouteID'])).map(function (s) { return String(s['Zone'] || '').trim().toLowerCase(); });

  if (leg === 'login') {
    var leadHomes = zonesFromLabel_(lead['Home'], zones.pickup).map(function (z) { return z.toLowerCase(); });
    var leadOffices = zonesFromLabel_(lead['Office'], zones.drop).map(function (z) { return z.toLowerCase(); });

    if (!leadHomes.length) return { ok: false, reason: 'unknown_pickup_zone' };
    if (!leadOffices.length) return { ok: false, reason: 'unknown_destination_zone' };

    var homeMatch = leadHomes.some(function (h) { return pz.indexOf(h) >= 0; });
    var officeMatch = leadOffices.some(function (o) { return stops.indexOf(o) >= 0; });

    if (!homeMatch || !officeMatch) {
      return { ok: false, reason: 'route_mismatch' };
    }
    return { ok: true };
  } else {
    // logout leg (Office -> Home)
    var leadHomesOut = zonesFromLabel_(lead['Home'], zones.pickup).map(function (z) { return z.toLowerCase(); });
    var leadOfficesOut = zonesFromLabel_(lead['Office'], zones.drop).map(function (z) { return z.toLowerCase(); });

    if (!leadOfficesOut.length) return { ok: false, reason: 'unknown_pickup_zone' };
    if (!leadHomesOut.length) return { ok: false, reason: 'unknown_destination_zone' };

    var offMatch = leadOfficesOut.some(function (o) { return pz.indexOf(o) >= 0; });
    var homeMatchOut = leadHomesOut.some(function (h) { return stops.indexOf(h) >= 0; });

    if (!offMatch || !homeMatchOut) {
      return { ok: false, reason: 'route_mismatch' };
    }
    return { ok: true };
  }
}

function mandatoryViaZone_() {
  var cfg = (typeof settingsMap_ === 'function') ? settingsMap_() : {};
  var v = cfg['MANDATORY_VIA_ZONE'];
  return String(v !== undefined && v !== null ? v : 'Begumpet').trim();
}

function zoneCoordsFromSheet_(zoneName) {
  var want = String(zoneName || '').trim().toLowerCase();
  if (!want) return null;
  var rows = rows_('Zones');
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r['Zone'] || '').trim().toLowerCase() !== want) continue;
    var act = String(r['Active'] || '').trim().toLowerCase();
    if (act && (act === 'no' || act === 'false' || act === '0' || act === 'inactive')) continue;
    var lat = Number(r['Lat'] !== undefined ? r['Lat'] : (r['Latitude'] !== undefined ? r['Latitude'] : r['lat']));
    var lng = Number(r['Lng'] !== undefined ? r['Lng'] : (r['Lon'] !== undefined ? r['Lon'] : (r['Longitude'] !== undefined ? r['Longitude'] : r['lng'])));
    if (isFinite(lat) && isFinite(lng) && !(lat === 0 && lng === 0)) {
      return { zone: String(r['Zone']).trim(), lat: lat, lng: lng, source: 'zones' };
    }
  }
  return null;
}

function geocodeZoneViaGoogle_(zoneName, apiKey) {
  if (!zoneName || !apiKey) return null;
  try {
    var resp = UrlFetchApp.fetch(
      'https://maps.googleapis.com/maps/api/geocode/json?address=' +
      encodeURIComponent(zoneName + ', Hyderabad, India') + '&key=' + encodeURIComponent(apiKey),
      { method: 'get', muteHttpExceptions: true }
    );
    if (resp.getResponseCode() < 200 || resp.getResponseCode() >= 300) return null;
    var data = JSON.parse(resp.getContentText() || '{}');
    var loc = data && data.results && data.results[0] && data.results[0].geometry && data.results[0].geometry.location;
    if (loc && isFinite(Number(loc.lat)) && isFinite(Number(loc.lng))) {
      return { zone: zoneName, lat: Number(loc.lat), lng: Number(loc.lng), source: 'geocode' };
    }
  } catch (e) {}
  return null;
}

function computeRoutesGoogle_(apiKey, startLat, startLng, intermediateStops, destStop) {
  var intermediates = (intermediateStops || []).map(function (s) {
    return { location: { latLng: { latitude: Number(s.lat), longitude: Number(s.lng) } } };
  });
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
  return { ok: true, distanceMeters: distanceMeters, duration: duration, encodedPolyline: encodedPolyline };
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

  var viaZone = mandatoryViaZone_();
  var viaLower = viaZone.toLowerCase();
  if (viaZone && (p.omitVia === true || p.omitVia === 'true' || p.noVia === true || p.noVia === 'true' || p.withoutVia === true || p.withoutVia === 'true')) {
    return { ok: false, error: 'Proposal rejected: every route must pass through mandatory corridor zone "' + viaZone + '".' };
  }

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
    if (viaLower && sZone.toLowerCase() === viaLower) continue;
    var foundD = expectedStopZones.some(function (z) { return z.toLowerCase() === sZone.toLowerCase(); });
    if (!foundD) return { ok: false, error: 'Zone ' + sZone + ' is not an active ' + stopTypeLabel + ' zone' };
  }

  // 2b. Resolve mandatory intermediate corridor stop (without hard-coding coordinates)
  var nonViaStops = viaLower
    ? stopsArr.filter(function (s) { return String(s.zone || '').trim().toLowerCase() !== viaLower; })
    : stopsArr.slice();
  if (!nonViaStops.length) {
    return { ok: false, error: 'Route must include at least one ' + stopTypeLabel + ' destination stop in addition to "' + viaZone + '".' };
  }

  var destStop = nonViaStops[nonViaStops.length - 1];
  var directIntermediates = nonViaStops.slice(0, -1);
  var viaStopsOrdered = nonViaStops.slice();

  if (viaZone) {
    var callerVia = stopsArr.filter(function (s) { return String(s.zone || '').trim().toLowerCase() === viaLower; })[0];
    var viaStop = null;
    if (callerVia && isFinite(Number(callerVia.lat)) && isFinite(Number(callerVia.lng)) &&
        !(Number(callerVia.lat) === 0 && Number(callerVia.lng) === 0)) {
      viaStop = { zone: String(callerVia.zone || viaZone).trim(), lat: Number(callerVia.lat), lng: Number(callerVia.lng) };
    } else {
      viaStop = zoneCoordsFromSheet_(viaZone) || geocodeZoneViaGoogle_(viaZone, apiKey);
    }
    if (!viaStop) {
      return {
        ok: false,
        error: 'Proposal rejected: mandatory corridor zone "' + viaZone + '" has no coordinates in the Zones tab ' +
               'and could not be geocoded. Please add "' + viaZone + '" with Lat and Lng to the Zones tab and try again.'
      };
    }

    // Order intermediate stops between pickup and destination sensibly by distance from start
    var allIntermediates = directIntermediates.concat([{ zone: viaStop.zone || viaZone, lat: viaStop.lat, lng: viaStop.lng }]);
    allIntermediates.sort(function (a, b) {
      var da = Math.pow(Number(a.lat) - startLat, 2) + Math.pow(Number(a.lng) - startLng, 2);
      var db = Math.pow(Number(b.lat) - startLat, 2) + Math.pow(Number(b.lng) - startLng, 2);
      return da - db;
    });
    viaStopsOrdered = allIntermediates.concat([destStop]);
  }

  // 3. Request Google Routes API (direct vs with mandatory via stop)
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var directRes = computeRoutesGoogle_(apiKey, startLat, startLng, directIntermediates, destStop);
    if (!directRes.ok) return directRes;

    var viaRes = viaZone
      ? computeRoutesGoogle_(apiKey, startLat, startLng, viaStopsOrdered.slice(0, -1), destStop)
      : directRes;
    if (!viaRes.ok) return viaRes;

    var directMeters = directRes.distanceMeters;
    var distanceMeters = viaRes.distanceMeters;
    var viaExtraMeters = distanceMeters - directMeters;
    var duration = viaRes.duration;
    var encodedPolyline = viaRes.encodedPolyline;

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
      DirectMeters: directMeters,
      ViaExtraMeters: viaExtraMeters,
      Duration: duration,
      Polyline: encodedPolyline,
      Status: 'proposed',
      Created: nowIso_(),
      ApprovedBy: '',
      RetiredBy: '',
      Note: ''
    });

    viaStopsOrdered.forEach(function (st, idx) {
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
      viaZone: viaZone,
      distanceMeters: distanceMeters,
      directMeters: directMeters,
      viaExtraMeters: viaExtraMeters,
      duration: duration
    };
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

  var viaZone = mandatoryViaZone_();
  if (viaZone) {
    var rStops = routeStopsOf_(routeId);
    var hasVia = rStops.some(function (s) {
      return String(s['Zone'] || '').trim().toLowerCase() === viaZone.toLowerCase();
    });
    if (!hasVia) {
      return { ok: false, error: 'Route ' + routeId + ' cannot be approved because it does not include the mandatory "' + viaZone + '" corridor stop.' };
    }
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

function routeAppend_(sh, obj) {
  var head = headers_(sh);
  var row = head.map(function (h) { return obj[h] !== undefined ? obj[h] : ''; });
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
