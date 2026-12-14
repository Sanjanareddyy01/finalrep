/**
 * CommutePro — Pooling module.
 * Groups riders by approved routes, schedule compatibility, and seater capacity.
 * Enforces seat x weekday grid coverage and reports detour limits.
 */

var POOL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
var POOL_ROAD_FACTOR_ = 1.35;
var POOL_CORRIDOR_KM_ = 2.5;
var POOL_LIM_ = { home: 8, office: 5, extraMin: 25, kmh: 22 };

/**
 * Reads the exact weekdays a rider travels.
 *
 * Owner-agreed rules:
 *   - "Other timings" wins only when it actually names a day; otherwise "Days" is used.
 *     When neither source carries day text at all, the pool default is Mon to Fri.
 *   - The text is split into segments on "·", "/", ";" and newlines, because the rider
 *     panel writes one segment per timing, e.g.
 *       "Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon, Wed".
 *     Each segment is read on its own and the results are unioned.
 *   - Inside a segment, a RANGE exists only when exactly two day tokens are joined by an
 *     explicit "to", "through", "till", "until", "-", "–" or "—". Everything else is a
 *     literal list, so "Mon-Wed-Fri" is Mon, Wed, Fri and never Mon, Tue, Wed, Fri.
 *   - A comma list is never widened into a range.
 *   - Saturday or Sunday anywhere means the rider cannot join a weekday pool (existing rule).
 *   - Text that names no readable day gives no days. Single letters ("M W F") are
 *     deliberately NOT read as days, because "T" is ambiguous between Tue and Thu and a
 *     wrong day is worse than no day.
 */
var DAY_CANON_ = [
  { key: 'Mon', re: /^(?:mon|monday)$/i },
  { key: 'Tue', re: /^(?:tue|tues|tuesday)$/i },
  { key: 'Wed', re: /^(?:wed|weds|wednesday)$/i },
  { key: 'Thu', re: /^(?:thu|thur|thurs|thursday)$/i },
  { key: 'Fri', re: /^(?:fri|friday)$/i }
];

var DAY_WORD_RE_ = /(?:^|[^a-z])(?:mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday)(?:$|[^a-z])/i;
var WEEKEND_RE_ = /(?:^|[^a-z])(?:sat|saturday|sun|sunday)(?:$|[^a-z])/i;
var RANGE_SEP_RE_ = /^\s*(?:to|through|till|until|-|–|—)\s*$/i;

function canonDay_(word) {
  for (var i = 0; i < DAY_CANON_.length; i++) {
    if (DAY_CANON_[i].re.test(word)) return DAY_CANON_[i].key;
  }
  return '';
}

function namesAnyDay_(s) {
  return DAY_WORD_RE_.test(String(s || ''));
}

/** Day tokens inside one segment, in order, each remembering the text just before it. */
function dayTokens_(s) {
  var re = /[a-z]+/gi, m, out = [], lastEnd = 0;
  while ((m = re.exec(s)) !== null) {
    var key = canonDay_(m[0]);
    if (key) {
      out.push({ key: key, sep: s.slice(lastEnd, m.index) });
      lastEnd = m.index + m[0].length;
    }
  }
  return out;
}

/** Days named by a single segment. Returns null when the segment is unreadable. */
function daysInSegment_(seg) {
  var toks = dayTokens_(seg);
  if (!toks.length) return null;

  var set = {};
  if (toks.length === 2 && RANGE_SEP_RE_.test(toks[1].sep)) {
    var a = POOL_DAYS.indexOf(toks[0].key), b = POOL_DAYS.indexOf(toks[1].key);
    if (a < 0 || b < 0 || a > b) return null; // reversed or unusable range
    for (var i = a; i <= b; i++) set[POOL_DAYS[i]] = true;
    return set;
  }

  toks.forEach(function (t) { set[t.key] = true; });
  return set;
}

function parseDaysFromLead_(lead) {
  var ot = String((lead && lead['Other timings']) || '').trim();
  var dy = String((lead && lead['Days']) || '').trim();

  // "Other timings" only takes precedence when it actually names a day.
  var src = namesAnyDay_(ot) ? ot : dy;

  // Neither field carries day text -> pool default.
  if (!src) return POOL_DAYS.slice();

  // Existing rule: a weekend request cannot join a Mon-Fri pool.
  if (WEEKEND_RE_.test(src)) return [];

  var segs = src.split(/[·\/;\n\r]+/);
  var union = {}, readAny = false;
  for (var i = 0; i < segs.length; i++) {
    var got = daysInSegment_(segs[i]);
    if (!got) continue;
    readAny = true;
    for (var k in got) if (got[k]) union[k] = true;
  }

  if (!readAny) return []; // unreadable
  return POOL_DAYS.filter(function (d) { return union[d]; });
}

function parseTimeFromLead_(lead, leg) {
  var rawVal = (leg === 'logout') ? (lead && lead['Logout time']) : (lead && lead['Login time']);
  if (rawVal instanceof Date) {
    var dh = rawVal.getHours(), dm = ('0' + rawVal.getMinutes()).slice(-2);
    var dap = dh >= 12 ? 'PM' : 'AM', dh12 = dh % 12 || 12;
    return dh12 + ':' + dm + ' ' + dap;
  }
  var raw = String(rawVal || '').trim();
  if (!raw && lead && lead['Other timings']) {
    var ot = String(lead['Other timings']).trim();
    var segs = ot.split(/[·\/;\n\r]+/);
    var wantRe = (leg === 'logout') ? /leave\s*office/i : /reach\s*office/i;
    for (var i = 0; i < segs.length; i++) {
      if (wantRe.test(segs[i])) {
        raw = segs[i].trim();
        break;
      }
    }
    if (!raw && segs.length === 1 && !/leave\s*office|reach\s*office/i.test(ot)) {
      raw = ot;
    } else if (!raw && leg !== 'logout' && !/leave\s*office/i.test(ot)) {
      raw = ot;
    } else if (!raw && leg === 'logout' && !/reach\s*office/i.test(ot)) {
      raw = ot;
    }
  }
  if (!raw && lead && lead['Time']) raw = String(lead['Time']).trim();
  var m12 = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (m12) {
    var h12 = parseInt(m12[1], 10);
    if (h12 === 0) h12 = 12;
    return h12 + ':' + m12[2] + ' ' + m12[3].toUpperCase();
  }
  var m24 = raw.match(/\b(\d{1,2}):(\d{2})\b/);
  if (m24) {
    var h24 = parseInt(m24[1], 10);
    var min = m24[2];
    if (h24 >= 0 && h24 <= 23) {
      var ap = h24 >= 12 ? 'PM' : 'AM';
      var hh = h24 % 12;
      if (hh === 0) hh = 12;
      return hh + ':' + min + ' ' + ap;
    }
  }
  return leg === 'logout' ? '6:30 PM' : '9:00 AM';
}

function parseClockMin_(timeStr) {
  var m = String(timeStr || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return 9 * 60;
  var h = parseInt(m[1], 10);
  var mi = parseInt(m[2], 10);
  var ap = (m[3] || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h * 60 + mi;
}

function parsePin_(pinStr) {
  if (pinStr === undefined || pinStr === null) return null;
  var s = String(pinStr).trim();
  if (!s) return null;
  var raw = s.split(/\s*,\s*/);
  if (raw.length !== 2) return null;
  var a = raw[0].trim(), b = raw[1].trim();
  if (!a || !b) return null;
  var lat = Number(a), lng = Number(b);
  if (!isFinite(lat) || !isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return [lat, lng];
}

function riderTier_(lead) {
  var hasIn = !!String((lead && lead['Login time']) || '').trim();
  var hasOut = !!String((lead && lead['Logout time']) || '').trim();
  if (hasIn !== hasOut) return 'oneway';
  if (hasIn && hasOut) return 'two-way';
  var ride = String((lead && lead['Ride']) || '').trim().toLowerCase();
  if (ride === 'in' || ride === 'out') return 'oneway';
  if (ride === 'two' || ride === 'both') return 'two-way';
  var ot = String((lead && lead['Other timings']) || '').trim();
  var hasReach = /reach\s*office/i.test(ot);
  var hasLeave = /leave\s*office/i.test(ot);
  if (hasReach !== hasLeave) return 'oneway';
  return 'two-way';
}

function bookedLeg_(lead, leg) {
  var ride = String((lead && lead['Ride']) || '').trim().toLowerCase();
  var hasIn = !!String((lead && lead['Login time']) || '').trim();
  var hasOut = !!String((lead && lead['Logout time']) || '').trim();
  var ot = String((lead && lead['Other timings']) || '').trim();
  var hasReach = /reach\s*office/i.test(ot);
  var hasLeave = /leave\s*office/i.test(ot);
  if (leg === 'login') {
    if (ride === 'out') return false;
    if (!hasIn && hasOut && !hasReach) return false;
    return true;
  } else {
    if (ride === 'in') return false;
    if (!hasOut && hasIn && !hasLeave) return false;
    return true;
  }
}

function createdSortKey_(lead) {
  var val = lead && (lead['Created'] || lead['Updated']);
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? { ms: 9e15, raw: '' } : { ms: val.getTime(), raw: val.toISOString() };
  }
  var raw = String(val || '').trim();
  if (!raw) return { ms: 9e15, raw: '' };
  var norm = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(raw) ? raw.replace(/\s+/, 'T') : raw;
  var ms = Date.parse(norm);
  if (isNaN(ms)) ms = Date.parse(raw);
  return { ms: isNaN(ms) ? 9e15 : ms, raw: raw };
}

function poolingConfig_() {
  var cfg = (typeof settingsMap_ === 'function') ? settingsMap_() : {};
  function readNonNeg(key, defVal) {
    var v = cfg[key];
    if (v === undefined || v === null || String(v).trim() === '') return defVal;
    var n = Number(v);
    return (isFinite(n) && n >= 0) ? n : defVal;
  }
  var wLoc = readNonNeg('W_LOCATION', 40);
  var wDays = readNonNeg('W_DAYS', 30);
  var wTime = readNonNeg('W_TIME', 30);
  var wSum = wLoc + wDays + wTime;
  if (!(wSum > 0)) {
    wLoc = 40; wDays = 30; wTime = 30; wSum = 100;
  }
  var tolMin = readNonNeg('TIME_TOLERANCE_MIN', 30);
  var normW = largestRemainder3_(wLoc * 100 / wSum, wDays * 100 / wSum, wTime * 100 / wSum, 100);
  return {
    wLoc: wLoc,
    wDays: wDays,
    wTime: wTime,
    wSum: wSum,
    weights: normW,
    tolMin: tolMin
  };
}

function largestRemainder3_(a, b, c, targetSum) {
  var fa = Math.floor(a), fb = Math.floor(b), fc = Math.floor(c);
  var target = (targetSum !== undefined) ? targetSum : Math.round(a + b + c);
  var rem = target - (fa + fb + fc);
  var fracs = [
    { k: 'locations', f: a - fa },
    { k: 'days', f: b - fb },
    { k: 'timings', f: c - fc }
  ].sort(function (x, y) { return y.f - x.f; });
  var out = { locations: fa, days: fb, timings: fc };
  for (var i = 0; i < rem && i < 3; i++) {
    out[fracs[i].k]++;
  }
  while (rem < 0) {
    if (out.timings > 0) { out.timings--; rem++; }
    else if (out.days > 0) { out.days--; rem++; }
    else if (out.locations > 0) { out.locations--; rem++; }
    else break;
  }
  return out;
}

function weightedParts_(criteria, cfg) {
  var rawLoc = criteria.locations * cfg.wLoc / cfg.wSum;
  var rawDays = criteria.days * cfg.wDays / cfg.wSum;
  var rawTime = criteria.timings * cfg.wTime / cfg.wSum;
  var total = Math.round(rawLoc + rawDays + rawTime);
  if (total < 0) total = 0;
  if (total > 100) total = 100;
  var parts = largestRemainder3_(rawLoc, rawDays, rawTime, total);
  return { score: total, parts: parts };
}

function haversineDistKm_(lat1, lon1, lat2, lon2) {
  var R = 6371;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLon = (lon2 - lon1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
          Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function roadKm_(km) {
  return km * POOL_ROAD_FACTOR_;
}

function pinKey_(ll) {
  return ll[0].toFixed(5) + ',' + ll[1].toFixed(5);
}

function centroidLL_(pts) {
  var la = 0, lo = 0;
  pts.forEach(function (p) { la += p.ll[0]; lo += p.ll[1]; });
  return [la / pts.length, lo / pts.length];
}

function sortFromAnchor_(pts, anchor, dir) {
  return pts.slice().sort(function (a, b) {
    var d = roadKm_(haversineDistKm_(a.ll[0], a.ll[1], anchor[0], anchor[1])) -
            roadKm_(haversineDistKm_(b.ll[0], b.ll[1], anchor[0], anchor[1]));
    return dir === 'far' ? -d : d;
  });
}

function spreadKm_(pts) {
  var mx = 0;
  for (var i = 0; i < pts.length; i++) {
    for (var j = i + 1; j < pts.length; j++) {
      var d = roadKm_(haversineDistKm_(pts[i].ll[0], pts[i].ll[1], pts[j].ll[0], pts[j].ll[1]));
      if (d > mx) mx = d;
    }
  }
  return mx;
}

function buildSweepPath_(entries, leg) {
  var homeMap = {}, offMap = {};
  var homes = [], offices = [];
  entries.forEach(function (e) {
    if (e.homePin) {
      var hk = pinKey_(e.homePin);
      if (!homeMap[hk]) {
        homeMap[hk] = { key: hk, ll: e.homePin, kind: 'home' };
        homes.push(homeMap[hk]);
      }
    }
    if (e.officePin) {
      var ok = pinKey_(e.officePin);
      if (!offMap[ok]) {
        offMap[ok] = { key: ok, ll: e.officePin, kind: 'office' };
        offices.push(offMap[ok]);
      }
    }
  });

  if (!homes.length || !offices.length) {
    return { path: [], homeSpread: null, officeSpread: null, totalKm: 0, totalMin: 0, extraByRef: {} };
  }

  var homeSpread = spreadKm_(homes);
  var officeSpread = spreadKm_(offices);
  var first = (leg === 'logout') ? offices : homes;
  var second = (leg === 'logout') ? homes : offices;
  var anchor = centroidLL_(second);
  var sortedFirst = sortFromAnchor_(first, anchor, 'far');
  var sortedSecond = sortFromAnchor_(second, sortedFirst[sortedFirst.length - 1].ll, 'near');
  var path = sortedFirst.concat(sortedSecond);

  var totalKm = 0;
  for (var i = 1; i < path.length; i++) {
    totalKm += roadKm_(haversineDistKm_(path[i - 1].ll[0], path[i - 1].ll[1], path[i].ll[0], path[i].ll[1]));
  }
  var totalMin = Math.round(totalKm / POOL_LIM_.kmh * 60);

  var extraByRef = {};
  entries.forEach(function (e) {
    if (!e.homePin || !e.officePin) return;
    var fromLL = (leg === 'logout') ? e.officePin : e.homePin;
    var toLL = (leg === 'logout') ? e.homePin : e.officePin;
    var fromK = pinKey_(fromLL), toK = pinKey_(toLL);
    var aloneKm = roadKm_(haversineDistKm_(fromLL[0], fromLL[1], toLL[0], toLL[1]));
    var idxA = -1, idxB = -1;
    for (var k = 0; k < path.length; k++) {
      if (idxA < 0 && path[k].key === fromK) idxA = k;
      if (path[k].key === toK) idxB = k;
    }
    if (idxA < 0 || idxB <= idxA) {
      extraByRef[e.ref] = 0;
      return;
    }
    var mineKm = 0;
    for (var m = idxA + 1; m <= idxB; m++) {
      mineKm += roadKm_(haversineDistKm_(path[m - 1].ll[0], path[m - 1].ll[1], path[m].ll[0], path[m].ll[1]));
    }
    var ex = Math.round((mineKm - aloneKm) / POOL_LIM_.kmh * 60);
    extraByRef[e.ref] = Math.max(0, ex);
  });

  return {
    path: path,
    homeSpread: homeSpread,
    officeSpread: officeSpread,
    totalKm: totalKm,
    totalMin: totalMin,
    extraByRef: extraByRef
  };
}

function bestSeatInGrid_(grid, seater, days) {
  if (!days || !days.length) return null;
  var best = null;
  for (var s = 1; s <= seater; s++) {
    var taken = {}, occupied = false, clash = false;
    for (var di = 0; di < POOL_DAYS.length; di++) {
      if (grid[s + '|' + POOL_DAYS[di]]) {
        taken[POOL_DAYS[di]] = true;
        occupied = true;
      }
    }
    for (var j = 0; j < days.length; j++) {
      if (taken[days[j]]) { clash = true; break; }
    }
    if (clash) continue;
    var after = 0;
    for (var k = 0; k < POOL_DAYS.length; k++) {
      if (taken[POOL_DAYS[k]] || days.indexOf(POOL_DAYS[k]) >= 0) after++;
    }
    var left = POOL_DAYS.length - after;
    var key = left * 10 + (occupied ? 0 : 1);
    if (!best || key < best.key) {
      best = { seat: s, key: key, left: left, completes: left === 0, shared: occupied };
    }
  }
  return best;
}

function maxFreeDaysInSeat_(grid, seater, days) {
  if (!days || !days.length) return 0;
  var bestCount = 0;
  for (var s = 1; s <= seater; s++) {
    var cnt = 0;
    for (var i = 0; i < days.length; i++) {
      if (!grid[s + '|' + days[i]]) cnt++;
    }
    if (cnt > bestCount) bestCount = cnt;
  }
  return bestCount;
}

function destStopsForCorridor_(stops, destLabel) {
  if (!stops || !stops.length) return [];
  var via = (typeof mandatoryViaZone_ === 'function' ? mandatoryViaZone_() : 'Begumpet').toLowerCase();
  var lbl = String(destLabel || '').toLowerCase();
  var nonVia = stops.filter(function (st) {
    var z = String(st['Zone'] || '').trim().toLowerCase();
    if (!via || z !== via) return true;
    return lbl && lbl.indexOf(via) >= 0;
  });
  return nonVia.length ? nonVia : stops;
}

function corridorDistances_(pickupPin, dropPin, route, stops, destLabel) {
  var startLat = Number(route && route['StartLat']), startLng = Number(route && route['StartLng']);
  var hasStart = !isNaN(startLat) && !isNaN(startLng) && startLat !== 0;
  var pickupKm = null;
  if (pickupPin && hasStart) {
    pickupKm = haversineDistKm_(pickupPin[0], pickupPin[1], startLat, startLng);
  }
  var dropKm = null;
  var useStops = destStopsForCorridor_(stops, destLabel);
  if (dropPin && useStops.length) {
    var nearest = 9999;
    useStops.forEach(function (st) {
      var stLat = Number(st.Lat), stLng = Number(st.Lng);
      if (!isNaN(stLat) && !isNaN(stLng) && !(stLat === 0 && stLng === 0)) {
        var d = haversineDistKm_(dropPin[0], dropPin[1], stLat, stLng);
        if (d < nearest) nearest = d;
      }
    });
    if (nearest < 9999) dropKm = nearest;
  }
  return { pickupKm: pickupKm, dropKm: dropKm };
}

function scoreCandidateForPool_(cand, currentMembers, currentGrid, seater, poolTime, route, stops, leg, cfg) {
  cfg = cfg || poolingConfig_();
  var ref = String((cand && cand['Ref']) || '').trim();
  var days = parseDaysFromLead_(cand);
  var reqTime = parseTimeFromLead_(cand, leg);
  var reqMin = parseClockMin_(reqTime);
  var poolMin = parseClockMin_(poolTime);
  var timeDiff = Math.abs(reqMin - poolMin);
  var tier = riderTier_(cand);
  var created = createdSortKey_(cand);
  var why = [];
  var reasons = [];

  // 1. TIMINGS criterion (0-100)
  var timCrit = 0;
  if (cfg.tolMin <= 0) {
    timCrit = (timeDiff === 0) ? 100 : 0;
  } else if (timeDiff <= cfg.tolMin) {
    timCrit = Math.max(0, Math.round(100 * (1 - timeDiff / cfg.tolMin)));
  } else {
    timCrit = 0;
    reasons.push('Requested time ' + reqTime + ' is ' + timeDiff + ' min from pool time ' + poolTime + ' (tolerance ' + cfg.tolMin + ' min).');
  }
  why.push(timeDiff === 0 ? 'Exact time match (' + reqTime + ')' : (timeDiff + ' min from pool time ' + poolTime));

  // 2. DAYS criterion (0-100)
  var bestSeat = bestSeatInGrid_(currentGrid || {}, seater, days);
  var maxFree = maxFreeDaysInSeat_(currentGrid || {}, seater, days);
  var daysCrit = days.length ? Math.round(100 * maxFree / days.length) : 0;
  if (!days.length) {
    reasons.push('No valid weekday schedule.');
    why.push('No valid weekday schedule');
  } else if (!bestSeat) {
    reasons.push('Only ' + maxFree + ' of ' + days.length + ' requested days fit in the remaining seat cells.');
    why.push(maxFree + ' of ' + days.length + ' days fit free cells');
  } else {
    why.push(days.length + ' of ' + days.length + ' days fit seat ' + bestSeat.seat);
  }

  // 3. LOCATIONS criterion (0-100)
  var homePin = parsePin_(cand && cand['Home pin']);
  var officePin = parsePin_(cand && cand['Office pin']);
  var pickupPin = (leg === 'logout') ? officePin : homePin;
  var dropPin = (leg === 'logout') ? homePin : officePin;
  var missingPin = !homePin || !officePin;
  var locCrit = 0;
  var pickupCorridorKm = null, dropCorridorKm = null, extraMin = 0;

  if (missingPin) {
    locCrit = 0;
    var missWhich = !homePin && !officePin ? 'Home pin and Office pin' : (!homePin ? 'Home pin' : 'Office pin');
    reasons.push('Missing or unreadable ' + missWhich + ' for ' + ref + '.');
    why.push('Missing ' + missWhich);
  } else {
    var cd = corridorDistances_(pickupPin, dropPin, route, stops, (leg === 'logout' ? cand['Home'] : cand['Office']));
    pickupCorridorKm = cd.pickupKm;
    dropCorridorKm = cd.dropKm;
    var pFrac = (pickupCorridorKm === null) ? 1 : Math.max(0, 1 - pickupCorridorKm / POOL_CORRIDOR_KM_);
    var dFrac = (dropCorridorKm === null) ? 1 : Math.max(0, 1 - dropCorridorKm / POOL_CORRIDOR_KM_);
    var corridorScore = 50 * pFrac + 50 * dFrac;

    var sweepEntries = (currentMembers || []).map(function (m) {
      return {
        ref: m.ref,
        homePin: parsePin_(m.lead && m.lead['Home pin']),
        officePin: parsePin_(m.lead && m.lead['Office pin'])
      };
    });
    sweepEntries.push({ ref: ref, homePin: homePin, officePin: officePin });
    var sweep = buildSweepPath_(sweepEntries, leg);
    extraMin = sweep.extraByRef[ref] || 0;
    var detourScore = Math.max(0, Math.min(100, 100 * (1 - extraMin / POOL_LIM_.extraMin)));

    locCrit = Math.round(0.5 * corridorScore + 0.5 * detourScore);
    if (pickupCorridorKm !== null && pickupCorridorKm > POOL_CORRIDOR_KM_) {
      reasons.push('Pickup pin is ' + pickupCorridorKm.toFixed(1) + ' km from route start (limit ' + POOL_CORRIDOR_KM_ + ' km).');
    }
    if (dropCorridorKm !== null && dropCorridorKm > POOL_CORRIDOR_KM_) {
      reasons.push('Drop pin is ' + dropCorridorKm.toFixed(1) + ' km from nearest route stop (limit ' + POOL_CORRIDOR_KM_ + ' km).');
    }
    if (sweep.homeSpread !== null && sweep.homeSpread > POOL_LIM_.home) {
      reasons.push('Homes are ' + sweep.homeSpread.toFixed(1) + ' km apart (limit ' + POOL_LIM_.home + ' km).');
    }
    if (sweep.officeSpread !== null && sweep.officeSpread > POOL_LIM_.office) {
      reasons.push('Offices are ' + sweep.officeSpread.toFixed(1) + ' km apart (limit ' + POOL_LIM_.office + ' km).');
    }
    if (extraMin > POOL_LIM_.extraMin) {
      reasons.push(ref + ' rides ' + extraMin + ' extra minutes door to door (limit ' + POOL_LIM_.extraMin + ' min).');
    }
    why.push('+' + extraMin + ' min detour' + (pickupCorridorKm !== null ? ', ' + pickupCorridorKm.toFixed(1) + ' km to start' : ''));
  }

  if (Number((cand && cand['Seater']) || seater) !== seater) {
    reasons.push('Seater mismatch: rider booked ' + cand['Seater'] + '-seater, pool is ' + seater + '-seater.');
  }

  var criteria = { locations: locCrit, days: daysCrit, timings: timCrit };
  var wp = weightedParts_(criteria, cfg);

  return {
    ref: ref,
    lead: cand,
    tier: tier,
    createdMs: created.ms,
    createdRaw: created.raw,
    days: days,
    reqTime: reqTime,
    reqMin: reqMin,
    timeDiff: timeDiff,
    bestSeat: bestSeat,
    criteria: criteria,
    parts: wp.parts,
    score: wp.score,
    weights: cfg.weights,
    missingPin: missingPin,
    feasible: reasons.length === 0,
    reasons: reasons,
    why: why,
    pickupCorridorKm: pickupCorridorKm,
    dropCorridorKm: dropCorridorKm,
    extraMin: extraMin
  };
}

function scorePoolMembers_(membersInput, grid, seater, poolTime, route, stops, leg, cfg) {
  cfg = cfg || poolingConfig_();
  var poolMin = parseClockMin_(poolTime);
  var sweepEntries = membersInput.map(function (m) {
    return {
      ref: m.ref,
      homePin: parsePin_(m.lead && m.lead['Home pin']),
      officePin: parsePin_(m.lead && m.lead['Office pin'])
    };
  });
  var sweep = buildSweepPath_(sweepEntries, leg);

  var reasons = [];
  var anyMissingPin = false;
  var worstExtra = 0, worstWho = '';
  var memberResults = [];
  var sumScore = 0, sumLoc = 0, sumDays = 0, sumTime = 0;
  var sumCritLoc = 0, sumCritDays = 0, sumCritTime = 0;

  if (!membersInput.length) {
    reasons.push('Nobody in this pool yet.');
  }

  membersInput.forEach(function (m) {
    var lead = m.lead || {};
    var ref = m.ref;
    var days = m.days || [];
    var reqTime = parseTimeFromLead_(lead, leg);
    var reqMin = parseClockMin_(reqTime);
    var timeDiff = Math.abs(reqMin - poolMin);
    var tier = riderTier_(lead);
    var why = [];

    // Timings
    var timCrit = 0;
    if (cfg.tolMin <= 0) {
      timCrit = (timeDiff === 0) ? 100 : 0;
    } else if (timeDiff <= cfg.tolMin) {
      timCrit = Math.max(0, Math.round(100 * (1 - timeDiff / cfg.tolMin)));
    } else {
      timCrit = 0;
      reasons.push(ref + ' requested ' + reqTime + ' (' + timeDiff + ' min from ' + poolTime + ', limit ' + cfg.tolMin + ' min).');
    }
    why.push(timeDiff === 0 ? 'Exact time (' + reqTime + ')' : (timeDiff + ' min off (' + reqTime + ')'));

    // Days: check seat occupancy for this member
    var fitCount = 0;
    days.forEach(function (d) {
      if (grid[m.seat + '|' + d] === ref || !grid[m.seat + '|' + d]) fitCount++;
    });
    var daysCrit = days.length ? Math.round(100 * fitCount / days.length) : 0;
    why.push(days.join(', '));

    // Locations
    var homePin = parsePin_(lead['Home pin']);
    var officePin = parsePin_(lead['Office pin']);
    var pickupPin = (leg === 'logout') ? officePin : homePin;
    var dropPin = (leg === 'logout') ? homePin : officePin;
    var mMissingPin = !homePin || !officePin;
    var locCrit = 0;
    var extraMin = 0;

    if (mMissingPin) {
      anyMissingPin = true;
      locCrit = 0;
      var missWhich = !homePin && !officePin ? 'Home pin and Office pin' : (!homePin ? 'Home pin' : 'Office pin');
      reasons.push('Missing ' + missWhich + ' for ' + ref + '.');
      why.push('Missing ' + missWhich);
    } else {
      var cd = corridorDistances_(pickupPin, dropPin, route, stops, (leg === 'logout' ? lead['Home'] : lead['Office']));
      var pFrac = (cd.pickupKm === null) ? 1 : Math.max(0, 1 - cd.pickupKm / POOL_CORRIDOR_KM_);
      var dFrac = (cd.dropKm === null) ? 1 : Math.max(0, 1 - cd.dropKm / POOL_CORRIDOR_KM_);
      var corridorScore = 50 * pFrac + 50 * dFrac;

      extraMin = sweep.extraByRef[ref] || 0;
      if (extraMin > worstExtra || !worstWho) {
        worstExtra = extraMin;
        worstWho = String(lead['Name'] || ref);
      }
      var detourScore = Math.max(0, Math.min(100, 100 * (1 - extraMin / POOL_LIM_.extraMin)));
      locCrit = Math.round(0.5 * corridorScore + 0.5 * detourScore);

      if (cd.pickupKm !== null && cd.pickupKm > POOL_CORRIDOR_KM_) {
        reasons.push(ref + ' pickup is ' + cd.pickupKm.toFixed(1) + ' km from route start (limit ' + POOL_CORRIDOR_KM_ + ' km).');
      }
      if (cd.dropKm !== null && cd.dropKm > POOL_CORRIDOR_KM_) {
        reasons.push(ref + ' drop is ' + cd.dropKm.toFixed(1) + ' km from route stop (limit ' + POOL_CORRIDOR_KM_ + ' km).');
      }
      why.push('+' + extraMin + ' min detour');
    }

    if (lead['Seater'] && Number(lead['Seater']) !== seater) {
      reasons.push(ref + ' booked a ' + lead['Seater'] + '-seater, pool is ' + seater + '-seater.');
    }

    var criteria = { locations: locCrit, days: daysCrit, timings: timCrit };
    var wp = weightedParts_(criteria, cfg);

    sumScore += wp.score;
    sumLoc += wp.parts.locations;
    sumDays += wp.parts.days;
    sumTime += wp.parts.timings;
    sumCritLoc += locCrit;
    sumCritDays += daysCrit;
    sumCritTime += timCrit;

    memberResults.push({
      ref: ref,
      seat: m.seat,
      days: days,
      time: reqTime,
      score: wp.score,
      parts: wp.parts,
      criteria: criteria,
      tier: tier,
      why: why,
      missingPin: mMissingPin,
      extraMin: extraMin
    });
  });

  if (sweep.homeSpread !== null && sweep.homeSpread > POOL_LIM_.home) {
    reasons.push('Homes are ' + sweep.homeSpread.toFixed(1) + ' km apart, limit is ' + POOL_LIM_.home + ' km.');
  }
  if (sweep.officeSpread !== null && sweep.officeSpread > POOL_LIM_.office) {
    reasons.push('Offices are ' + sweep.officeSpread.toFixed(1) + ' km apart, limit is ' + POOL_LIM_.office + ' km.');
  }
  if (worstExtra > POOL_LIM_.extraMin) {
    reasons.push(worstWho + ' rides ' + worstExtra + ' extra minutes door to door, limit is ' + POOL_LIM_.extraMin + '.');
  }

  // Grid coverage
  var filled = 0;
  var gapDaysMap = {};
  for (var s = 1; s <= seater; s++) {
    for (var di = 0; di < POOL_DAYS.length; di++) {
      if (grid[s + '|' + POOL_DAYS[di]]) filled++;
      else gapDaysMap[POOL_DAYS[di]] = true;
    }
  }
  var cells = seater * POOL_DAYS.length;
  var gapDays = POOL_DAYS.filter(function (d) { return !!gapDaysMap[d]; });
  var n = memberResults.length;
  var poolScore = n ? Math.round(sumScore / n) : 0;
  var poolParts = n
    ? largestRemainder3_(sumLoc / n, sumDays / n, sumTime / n, poolScore)
    : { locations: 0, days: 0, timings: 0 };
  var poolCriteria = n
    ? { locations: Math.round(sumCritLoc / n), days: Math.round(sumCritDays / n), timings: Math.round(sumCritTime / n) }
    : { locations: 0, days: 0, timings: 0 };

  return {
    score: poolScore,
    parts: poolParts,
    criteria: poolCriteria,
    weights: cfg.weights,
    feasible: reasons.length === 0,
    missingPin: anyMissingPin,
    reasons: reasons,
    grid: {
      filled: filled,
      cells: cells,
      coveragePct: cells ? Math.round(filled * 100 / cells) : 0,
      gapDays: gapDays,
      full: filled === cells
    },
    members: memberResults,
    km: Math.round(sweep.totalKm * 10) / 10,
    min: sweep.totalMin,
    homeSpread: sweep.homeSpread,
    officeSpread: sweep.officeSpread,
    extra: worstExtra,
    extraWho: worstWho
  };
}

function scoreSavedPool_(poolRow) {
  var cfg = poolingConfig_();
  var parsed = {};
  try { parsed = JSON.parse(String(poolRow['Riders'] || '{}')); } catch (e) {}
  var rawMembers = Array.isArray(parsed) ? parsed : (parsed.members || []);
  var routeId = String(poolRow['Route'] || parsed.routeId || '').trim();
  var leg = String(poolRow['Leg'] || parsed.leg || 'login').toLowerCase();
  var time = String(poolRow['Login time'] || parsed.time || (leg === 'logout' ? '6:30 PM' : '9:00 AM')).trim();
  var seater = Number(poolRow['Seater'] || parsed.seater) || 4;

  var route = rows_('Routes').filter(function (r) { return String(r['RouteID']) === routeId; })[0] || null;
  var stops = routeId ? routeStopsOf_(routeId) : [];
  var leads = rows_('Leads');
  var leadByRef = {};
  leads.forEach(function (l) { leadByRef[String(l['Ref'] || '').trim()] = l; });

  var grid = {};
  var membersInput = [];
  rawMembers.forEach(function (m) {
    if (!m || !m.ref) return;
    var ref = String(m.ref).trim();
    var lead = leadByRef[ref] || { Ref: ref };
    var days = (Array.isArray(m.days) && m.days.length) ? m.days : parseDaysFromLead_(lead);
    var seat = Number(m.seat) || 1;
    days.forEach(function (d) { grid[seat + '|' + d] = ref; });
    membersInput.push({ ref: ref, seat: seat, days: days, lead: lead });
  });

  return scorePoolMembers_(membersInput, grid, seater, time, route, stops, leg, cfg);
}

function enrichPoolsWithScores_(poolRows) {
  if (!Array.isArray(poolRows)) return [];
  return poolRows.map(function (row) {
    var copy = {};
    Object.keys(row).forEach(function (k) { copy[k] = row[k]; });
    var parsed = null;
    if (row['ScoreJSON']) {
      try { parsed = JSON.parse(String(row['ScoreJSON'])); } catch (e) {}
    }
    if (parsed && typeof parsed.score === 'number' && parsed.parts) {
      copy._serverEval = parsed;
    } else {
      copy._serverEval = scoreSavedPool_(row);
    }
    return copy;
  });
}

function poolPlan_(p) {
  var leads = rows_('Leads');
  var cfg = poolingConfig_();
  /* The owner approves a route by typing into the Routes sheet, so "Approved",
     "approved" and a stray trailing space must all count. The old exact match on
     lowercase 'approved' silently ignored a route an admin had in fact approved. */
  var routes = rows_('Routes').filter(function (r) {
    return String(r['Status'] || '').trim().toLowerCase() === 'approved';
  });
  var zones = routeZoneLists_();
  var lim = routeLimits_();

  var skippedByStatus = { waitlist: 0 };
  var candidates = [];

  // Exclude riders already allocated in open pools or non-dismissed cabs
  var allocated = {};
  rows_('Pools').forEach(function (pool) {
    var pSt = String(pool['Status']).toLowerCase();
    if (pSt === 'closed' || pSt === 'dismissed' || pSt === 'inactive') return;
    try {
      var j = JSON.parse(String(pool['Riders'] || '{}'));
      (j.members || []).forEach(function (m) {
        if (m && m.ref) allocated[m.ref] = 'already_allocated';
      });
    } catch (e) {}
  });

  rows_('Cabs').forEach(function (cab) {
    if (String(cab['Status']).toLowerCase() === 'dismissed') return;
    try {
      var rList = JSON.parse(String(cab['RidersJSON'] || '[]'));
      rList.forEach(function (r) {
        if (r && r.cus) allocated[r.cus] = 'already_allocated';
      });
    } catch (e) {}
  });

  var excluded = [];

  leads.forEach(function (lead) {
    var ref = String(lead['Ref'] || '').trim();
    var st = String(lead['Status'] || '').toLowerCase();
    if (st === 'waitlist') {
      skippedByStatus.waitlist++;
      return;
    }
    if (st !== 'filling') {
      return;
    }
    if (allocated[ref]) {
      excluded.push({ ref: ref, reason: 'already_allocated' });
      return;
    }
    candidates.push(lead);
  });

  var groups = [];

  routes.forEach(function (route) {
    var routeId = String(route['RouteID']);
    var leg = String(route['Direction'] || 'login').toLowerCase();
    var stops = routeStopsOf_(routeId);
    var routeArea = String(route['PickupZones'] || '').split('|').filter(Boolean).join(' / ');
    var routeVenue = stops.map(function (s) { return s['Zone']; }).filter(Boolean).join(' / ');

    // Filter candidates matching this route
    var matching = [];
    candidates.forEach(function (cand) {
      if (!bookedLeg_(cand, leg)) return;
      var ref = String(cand['Ref'] || '').trim();
      var rm = checkRouteMatch_(cand, leg, route, zones, lim);
      if (!rm.ok) {
        if (!excluded.some(function (e) { return e.ref === ref; })) {
          excluded.push({ ref: ref, reason: rm.reason });
        }
        return;
      }

      var days = parseDaysFromLead_(cand);
      if (!days.length) {
        if (!excluded.some(function (e) { return e.ref === ref; })) {
          excluded.push({ ref: ref, reason: 'incompatible_days' });
        }
        return;
      }

      // Check 2.5 km corridor distance on GPS pins; flag missing GPS explicitly instead of skipping
      var startLat = Number(route['StartLat']), startLng = Number(route['StartLng']);
      var hasStart = !isNaN(startLat) && !isNaN(startLng) && startLat !== 0;

      // Check pickup pin: Home pin for login, Office pin for logout
      var pickupPinStr = (leg === 'logout') ? cand['Office pin'] : cand['Home pin'];
      var pickupPin = parsePin_(pickupPinStr);
      if (hasStart) {
        if (!pickupPin) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            var evMissP = scoreCandidateForPool_(cand, [], {}, Number(cand['Seater']) || 4, parseTimeFromLead_(cand, leg), route, stops, leg, cfg);
            excluded.push({
              ref: ref, reason: 'missing_gps_pin',
              score: evMissP.score, parts: evMissP.parts, criteria: evMissP.criteria,
              tier: evMissP.tier, reasons: evMissP.reasons
            });
          }
          return;
        }
        var pDist = haversineDistKm_(pickupPin[0], pickupPin[1], startLat, startLng);
        if (pDist > POOL_CORRIDOR_KM_) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            excluded.push({ ref: ref, reason: 'corridor_detour_exceeded' });
          }
          return;
        }
      }

      // Check drop pin: Office pin for login, Home pin for logout (measure against destination stop, not mandatory via waypoint)
      var dropPinStr = (leg === 'logout') ? cand['Home pin'] : cand['Office pin'];
      var dropLabel = (leg === 'logout') ? cand['Home'] : cand['Office'];
      var dropPin = parsePin_(dropPinStr);
      var stopsWithCoords = destStopsForCorridor_(stops, dropLabel).filter(function (st) {
        var stLat = Number(st.Lat), stLng = Number(st.Lng);
        return !isNaN(stLat) && !isNaN(stLng) && !(stLat === 0 && stLng === 0);
      });
      if (stopsWithCoords.length) {
        if (!dropPin) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            var evMissD = scoreCandidateForPool_(cand, [], {}, Number(cand['Seater']) || 4, parseTimeFromLead_(cand, leg), route, stops, leg, cfg);
            excluded.push({
              ref: ref, reason: 'missing_gps_pin',
              score: evMissD.score, parts: evMissD.parts, criteria: evMissD.criteria,
              tier: evMissD.tier, reasons: evMissD.reasons
            });
          }
          return;
        }
        var nearest = 9999;
        stopsWithCoords.forEach(function (st) {
          var d = haversineDistKm_(dropPin[0], dropPin[1], Number(st.Lat), Number(st.Lng));
          if (d < nearest) nearest = d;
        });
        if (nearest > POOL_CORRIDOR_KM_) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            excluded.push({ ref: ref, reason: 'route_mismatch' });
          }
          return;
        }
      }

      matching.push(cand);
    });

    // Separate strictly by seater type (never mix seater types), then bucket within TIME_TOLERANCE_MIN
    if (matching.length) {
      var bySeater = {};
      matching.forEach(function (cand) {
        var seater = Number(cand['Seater']) || 4;
        if (!bySeater[seater]) bySeater[seater] = [];
        bySeater[seater].push(cand);
      });

      Object.keys(bySeater).map(Number).sort(function (a, b) { return a - b; }).forEach(function (seater) {
        var remaining = bySeater[seater].map(function (cand) {
          var reqTime = parseTimeFromLead_(cand, leg);
          return { cand: cand, ref: String(cand['Ref'] || '').trim(), reqTime: reqTime, reqMin: parseClockMin_(reqTime) };
        });

        while (remaining.length) {
          // Pick deterministic anchor time: highest demand time slot, ties broken by earliest clock minutes
          var counts = {};
          var timeLabelByMin = {};
          remaining.forEach(function (item) {
            counts[item.reqMin] = (counts[item.reqMin] || 0) + 1;
            if (!timeLabelByMin[item.reqMin]) timeLabelByMin[item.reqMin] = item.reqTime;
          });
          var anchorMin = Object.keys(counts).map(Number).sort(function (a, b) {
            if (counts[b] !== counts[a]) return counts[b] - counts[a];
            return a - b;
          })[0];
          var poolTime = timeLabelByMin[anchorMin];

          // Gather all candidates within TIME_TOLERANCE_MIN of anchorMin
          var bucket = [];
          var nextRemaining = [];
          remaining.forEach(function (item) {
            if (Math.abs(item.reqMin - anchorMin) <= cfg.tolMin) {
              bucket.push(item);
            } else {
              nextRemaining.push(item);
            }
          });

          // Fill one or more pools from this tolerance bucket using one-way priority & score ordering
          var unseated = bucket.slice();
          while (unseated.length) {
            var membersInput = [];
            var grid = {};

            while (unseated.length) {
              var scoredFitting = [];
              unseated.forEach(function (item) {
                var ev = scoreCandidateForPool_(item.cand, membersInput, grid, seater, poolTime, route, stops, leg, cfg);
                if (ev.bestSeat) {
                  scoredFitting.push({ item: item, ev: ev });
                }
              });

              if (!scoredFitting.length) break;

              // Priority tier: one-way first, then score desc, then Created asc, then Ref asc
              scoredFitting.sort(function (a, b) {
                var ta = a.ev.tier === 'oneway' ? 0 : 1;
                var tb = b.ev.tier === 'oneway' ? 0 : 1;
                if (ta !== tb) return ta - tb;
                if (b.ev.score !== a.ev.score) return b.ev.score - a.ev.score;
                if (a.ev.createdMs !== b.ev.createdMs) return a.ev.createdMs - b.ev.createdMs;
                if (a.ev.createdRaw !== b.ev.createdRaw) return a.ev.createdRaw < b.ev.createdRaw ? -1 : 1;
                return a.ev.ref < b.ev.ref ? -1 : (a.ev.ref > b.ev.ref ? 1 : 0);
              });

              var pick = scoredFitting[0];
              var seat = pick.ev.bestSeat.seat;
              var days = pick.ev.days;
              days.forEach(function (d) { grid[seat + '|' + d] = pick.ev.ref; });
              membersInput.push({ ref: pick.ev.ref, seat: seat, days: days, lead: pick.item.cand });
              unseated = unseated.filter(function (u) { return u.ref !== pick.ev.ref; });
            }

            if (!membersInput.length) {
              // No remaining candidate could fit a fresh grid (e.g., invalid days)
              unseated.forEach(function (u) {
                if (!excluded.some(function (e) { return e.ref === u.ref; })) {
                  excluded.push({ ref: u.ref, reason: 'no_available_seat' });
                }
              });
              break;
            }

            var poolEval = scorePoolMembers_(membersInput, grid, seater, poolTime, route, stops, leg, cfg);
            groups.push({
              routeId: routeId,
              leg: leg,
              time: poolTime,
              seater: seater,
              area: routeArea,
              venue: routeVenue,
              score: poolEval.score,
              parts: poolEval.parts,
              criteria: poolEval.criteria,
              weights: poolEval.weights,
              feasible: poolEval.feasible,
              missingPin: poolEval.missingPin,
              reasons: poolEval.reasons,
              grid: poolEval.grid,
              km: poolEval.km,
              min: poolEval.min,
              homeSpread: poolEval.homeSpread,
              officeSpread: poolEval.officeSpread,
              extra: poolEval.extra,
              extraWho: poolEval.extraWho,
              members: poolEval.members,
              full: poolEval.grid.full
            });
          }

          remaining = nextRemaining;
        }
      });
    }
  });

  /* A rider who failed to match one route but was pooled on another must NOT appear
     in the excluded list. Exclusions are recorded per route as the routes are walked,
     so with more than one approved route the raw list contains riders who did get a
     seat. Drop those, or the admin panel shows a rider as both pooled and excluded. */
  var pooledRefs = {};
  groups.forEach(function (g) {
    g.members.forEach(function (m) { pooledRefs[String(m.ref)] = true; });
  });
  excluded = excluded.filter(function (e) { return !pooledRefs[String(e.ref)]; });

  return {
    ok: true,
    groups: groups,
    excluded: excluded,
    skippedByStatus: skippedByStatus,
    weights: cfg.weights,
    timeToleranceMin: cfg.tolMin,
    limits: {
      enforced: [
        { limit: 'Pickup zone corridor boundary', description: 'Riders must originate within approved pickup zones (origin distance <= 2.5 km from start pin when provided)' },
        { limit: 'Office corridor drop sequence', description: 'Stops strictly followed in approved sequence (nearest stop distance <= 2.5 km when pins provided; distinguishes point-to-stop from polyline corridor)' }
      ],
      notEnforced: [
        { limit: 'Real-time traffic detour duration limit', reason: 'Live traffic matrix API not available in offline spreadsheet mode' },
        { limit: 'Dynamic waypoint reordering limit', reason: 'Dynamic TSP route optimization not available without active Google Maps fleet license' }
      ],
      warningOnly: [
        { limit: 'Travel-time detour duration threshold', reason: 'Missing agreed owner threshold for maximum detour travel minutes (flagged for owner decision)' },
        { limit: 'Full route polyline cross-track corridor validation', reason: 'Dynamic perpendicular cross-track corridor distance along decoded polyline requires runtime Google Routes API polyline decoding (distinguished from origin/stop radius checks)' }
      ]
    }
  };
}

function createPool_(p) {
  var leg = String(p.leg || 'login').toLowerCase();
  var routeId = String(p.routeId || '').trim();
  var time = String(p.time || '9:00 AM').trim();
  var seater = Number(p.seater) || 4;
  var refsStr = String(p.refs || '').trim();

  if (!routeId || !refsStr) {
    return { ok: false, error: 'leg, routeId, time, seater, and refs are required' };
  }

  var refs = refsStr.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var routes = rows_('Routes');
    var route = routes.filter(function (r) { return String(r['RouteID']) === routeId; })[0];
    if (!route || String(route['Status'] || '').trim().toLowerCase() !== 'approved') {
      return { ok: false, error: 'The route for this pool is no longer approved' };
    }

    // 1. Enforce route direction consistency between route, pool and leg
    var routeDir = String(route['Direction'] || 'login').toLowerCase();
    if (routeDir !== leg) {
      return { ok: false, error: 'Route direction mismatch: route direction is ' + routeDir + ' but pool leg requested is ' + leg };
    }

    var zones = routeZoneLists_();
    var lim = routeLimits_();
    var stops = routeStopsOf_(routeId);
    var cfg = poolingConfig_();

    // 2. Validate existing allocations inside the locked operation
    var inPools = {};
    rows_('Pools').forEach(function (pl) {
      var pSt = String(pl['Status']).toLowerCase();
      if (pSt === 'closed' || pSt === 'dismissed' || pSt === 'inactive') return;
      try {
        var j = JSON.parse(String(pl['Riders'] || '{}'));
        (j.members || []).forEach(function (m) {
          if (m && m.ref) inPools[m.ref] = true;
        });
      } catch (e) {}
    });

    var inCabs = {};
    rows_('Cabs').forEach(function (cab) {
      if (String(cab['Status']).toLowerCase() === 'dismissed') return;
      try {
        var rList = JSON.parse(String(cab['RidersJSON'] || '[]'));
        rList.forEach(function (r) {
          if (r && r.cus) inCabs[r.cus] = true;
        });
      } catch (e) {}
    });

    var leads = rows_('Leads');
    var processedInBatch = {};
    var validLeads = [];

    for (var i = 0; i < refs.length; i++) {
      var ref = refs[i];

      // 3. Prevent duplicate allocations under concurrent or duplicate requests
      if (processedInBatch[ref]) {
        return { ok: false, error: 'Duplicate rider in pool request: ' + ref };
      }
      processedInBatch[ref] = true;

      if (inPools[ref]) {
        return { ok: false, error: 'Rider ' + ref + ' already in an open pool' };
      }
      if (inCabs[ref]) {
        return { ok: false, error: 'Rider ' + ref + ' already allocated in an active cab' };
      }

      var lead = leads.filter(function (l) { return String(l['Ref'] || '').trim() === ref; })[0];
      if (!lead) {
        return { ok: false, error: 'Rider not found: ' + ref };
      }

      // 4. Validate rider status inside locked operation
      var leadSt = String(lead['Status'] || '').toLowerCase();
      if (leadSt !== 'filling') {
        return { ok: false, error: 'Cannot pool rider ' + ref + ': status is ' + lead['Status'] + ' (must be filling)' };
      }

      var rm = checkRouteMatch_(lead, leg, route, zones, lim);
      if (!rm.ok) {
        return { ok: false, error: 'Cannot add rider ' + ref + ': ' + rm.reason };
      }

      // Enforce 2.5 km corridor distance on GPS pins and reject missing pins explicitly
      var startLat = Number(route['StartLat']), startLng = Number(route['StartLng']);
      var hasStart = !isNaN(startLat) && !isNaN(startLng) && startLat !== 0;

      var pickupPinStr = (leg === 'logout') ? lead['Office pin'] : lead['Home pin'];
      var pickupPin = parsePin_(pickupPinStr);
      if (hasStart) {
        if (!pickupPin) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': missing_gps_pin' };
        }
        var pDist = haversineDistKm_(pickupPin[0], pickupPin[1], startLat, startLng);
        if (pDist > POOL_CORRIDOR_KM_) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': corridor_detour_exceeded' };
        }
      }

      var dropPinStr = (leg === 'logout') ? lead['Home pin'] : lead['Office pin'];
      var dropLabel = (leg === 'logout') ? lead['Home'] : lead['Office'];
      var dropPin = parsePin_(dropPinStr);
      var cDropStops = destStopsForCorridor_(stops, dropLabel);
      if (cDropStops.length) {
        if (!dropPin) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': missing_gps_pin' };
        }
        var nearest = 9999;
        cDropStops.forEach(function (st) {
          var stLat = Number(st.Lat), stLng = Number(st.Lng);
          if (!isNaN(stLat) && !isNaN(stLng)) {
            var d = haversineDistKm_(dropPin[0], dropPin[1], stLat, stLng);
            if (d < nearest) nearest = d;
          }
        });
        if (nearest > POOL_CORRIDOR_KM_) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': corridor_detour_exceeded' };
        }
      }

      validLeads.push(lead);
    }

    // Assign seats in deterministic priority order (one-way first, score desc, Created asc, Ref asc)
    var membersInput = [];
    var grid = {};
    var remaining = validLeads.slice();

    while (remaining.length) {
      var scored = remaining.map(function (ld) {
        return scoreCandidateForPool_(ld, membersInput, grid, seater, time, route, stops, leg, cfg);
      });
      scored.sort(function (a, b) {
        var ta = a.tier === 'oneway' ? 0 : 1;
        var tb = b.tier === 'oneway' ? 0 : 1;
        if (ta !== tb) return ta - tb;
        if (b.score !== a.score) return b.score - a.score;
        if (a.createdMs !== b.createdMs) return a.createdMs - b.createdMs;
        if (a.createdRaw !== b.createdRaw) return a.createdRaw < b.createdRaw ? -1 : 1;
        return a.ref < b.ref ? -1 : (a.ref > b.ref ? 1 : 0);
      });
      var top = scored[0];
      if (!top.bestSeat) {
        return { ok: false, error: 'No seat available for rider ' + top.ref };
      }
      top.days.forEach(function (d) { grid[top.bestSeat.seat + '|' + d] = top.ref; });
      membersInput.push({ ref: top.ref, seat: top.bestSeat.seat, days: top.days, lead: top.lead });
      remaining = remaining.filter(function (ld) { return String(ld['Ref'] || '').trim() !== top.ref; });
    }

    var poolEval = scorePoolMembers_(membersInput, grid, seater, time, route, stops, leg, cfg);
    var members = poolEval.members.map(function (m) {
      return {
        ref: m.ref,
        seat: m.seat,
        days: m.days,
        time: m.time,
        score: m.score,
        parts: m.parts,
        criteria: m.criteria,
        tier: m.tier,
        why: m.why
      };
    });

    var isFull = poolEval.grid.full;
    var poolId = uniqueId_('PL-', 'Pools', 'Pool ID');

    var shPools = ss.getSheetByName('Pools') || ensureSheet_(ss, 'Pools');
    var poolPayload = {
      poolId: poolId,
      routeId: routeId,
      leg: leg,
      time: time,
      seater: seater,
      score: poolEval.score,
      parts: poolEval.parts,
      weights: poolEval.weights,
      feasible: poolEval.feasible,
      reasons: poolEval.reasons,
      grid: poolEval.grid,
      members: members
    };

    var scorePayload = {
      score: poolEval.score,
      parts: poolEval.parts,
      criteria: poolEval.criteria,
      weights: poolEval.weights,
      feasible: poolEval.feasible,
      missingPin: poolEval.missingPin,
      reasons: poolEval.reasons,
      grid: poolEval.grid,
      km: poolEval.km,
      min: poolEval.min,
      homeSpread: poolEval.homeSpread,
      officeSpread: poolEval.officeSpread,
      extra: poolEval.extra,
      extraWho: poolEval.extraWho,
      members: members
    };

    routeAppend_(shPools, {
      'Pool ID': poolId,
      'Route': routeId,
      'Leg': leg,
      'Login time': time,
      'Seater': seater,
      'Status': 'open',
      'Riders': JSON.stringify(poolPayload),
      'Created': nowIso_(),
      'Score': poolEval.missingPin ? '' : poolEval.score,
      'ScoreJSON': JSON.stringify(scorePayload)
    });

    return {
      ok: true,
      poolId: poolId,
      full: isFull,
      score: poolEval.score,
      parts: poolEval.parts,
      feasible: poolEval.feasible,
      reasons: poolEval.reasons,
      members: members
    };
  } finally {
    lock.releaseLock();
  }
}
