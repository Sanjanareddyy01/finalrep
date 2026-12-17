/**
 * CommutePro — Pooling module.
 * Groups riders by approved routes, schedule compatibility, and seater capacity.
 * Enforces seat x weekday grid coverage and reports detour limits.
 */

var POOL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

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
  var s = '';
  if (leg === 'logout') {
    s = String(lead['Logout time'] || lead['Other timings'] || lead['Time'] || '').trim();
  } else {
    s = String(lead['Login time'] || lead['Other timings'] || lead['Time'] || '').trim();
  }
  var m = s.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  /* Normalised, so "09:00 AM" and "9:00 AM" are one cab rather than two. */
  if (m) return String(Number(m[1])) + ':' + m[2] + ' ' + m[3].toUpperCase();
  return (leg === 'logout') ? '6:30 PM' : '9:00 AM';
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

/* ----------------------------------------------------------------------------
   WHICH REGISTRATIONS CAN BE POOLED

   One definition, used by the planner, the committer and the handover. These
   three used to carry the rule separately and had already drifted: all three
   accepted only 'filling', while the candidate matcher in Code.gs accepted
   'filling' or 'confirmed'. The visible effect was that a rider who had
   CONFIRMED their booking was quietly less poolable than one still filling in
   the form, and the panel gave no reason, so it read as a pooling failure.

   'confirmed' belongs here: the rider has committed and is waiting for a cab.
   'timings' does not: that registration is still being filled in.
   -------------------------------------------------------------------------- */
/* A rider belongs in a cab from the moment they commit to one, and stays eligible
   until they are actually in one.

     filling    still choosing, but has a route and times
     confirmed  committed to the booking
     checking   payment reference submitted, waiting on verification
     verified   payment confirmed

   checking and verified are here for a blunt reason: riders reach them by picking a
   seat and paying, and nothing in the flow requires a pool to exist first. Four of
   them are sitting on this sheet right now, paid, with no pool and no cab between
   them. Leaving those two out means the people who have already handed over money
   are the only ones the planner refuses to seat, which is backwards.

   This is safe because allocation, not status, is what keeps a seated rider from
   being pooled twice: anyone already in a live Pool or Cab is excluded above as
   already_allocated, whatever their status says.

   waitlist and declined stay out.

   TWO TIERS, because planning and committing are not the same promise.

   'timings' is set the moment a rider finishes choosing their times and days and
   moves on to the price screen, so their travel data is settled - they simply have
   not passed pricing yet. Keeping them out of the PLAN made them invisible: they
   appeared nowhere in the Pooling tab and nothing said why. They belong in a pool.

   What they must not do is be handed over to a real cab, which commits a seat and
   starts the payment flow for someone who has not seen the price. So handover keeps
   the stricter list. */
var POOLABLE_STATUSES_  = ['timings', 'filling', 'confirmed', 'checking', 'verified'];

/* Handover is where riders are asked for money, so it used to exclude 'timings' -
   someone who has picked their times and days but not yet passed the price screen.
   In practice that stopped a full, matched cab from ever being sent, because one
   rider sitting on the price screen held up everyone else in the pool. The owner's
   call is that a pooled cab must be sendable; handoverPool_ now names those riders
   in its answer instead, so the admin sends it knowing who has not seen the price. */
var HANDOVER_STATUSES_  = ['timings', 'filling', 'confirmed', 'checking', 'verified'];
var UNPRICED_STATUSES_  = ['timings'];

function isUnpricedStatus_(st) {
  return UNPRICED_STATUSES_.indexOf(String(st || '').trim().toLowerCase()) >= 0;
}

function isPoolableStatus_(st) {
  return POOLABLE_STATUSES_.indexOf(String(st || '').trim().toLowerCase()) >= 0;
}

/* Ready to be committed to a cab, not merely planned into a pool. */
function isHandoverStatus_(st) {
  return HANDOVER_STATUSES_.indexOf(String(st || '').trim().toLowerCase()) >= 0;
}

/* ============================================================================
   DETOUR ENGINE  —  criterion 2 ("who adds the least distance") and the
   one-way preference from criterion 3.

   Before this existed, poolPlan_ walked b.list in sheet order and gave each
   rider the first seat whose days were free. Whoever happened to sit higher in
   the Leads tab got the seat, however far out of the way they lived. The only
   distance rule was a hard corridor cut, which answers "may this rider join at
   all" and never "which of these riders should join".

   Qualifying and choosing are now two different questions:
     - ELIGIBLE_KM_ decides who is allowed to be considered at all.
     - marginal road km decides who actually gets the seat.

   Distances are straight-line x ROAD_FACTOR_, the same approximation used by
   Routes.gs and the admin panel. They are estimates, not driven figures.
   ========================================================================= */

var ROAD_FACTOR_ = 1.35;

/* Qualify radius. A rider farther than this from the route start (or from the
   nearest approved stop) is not considered for the route at all. Owner-set:
   anyone inside it is eligible, and marginal detour decides who gets in. */
var ELIGIBLE_KM_ = 5.0;

/* Cost, in km-equivalent, charged to a rider who needs both legs while the
   other leg is not settled. Criterion 3: such a rider blocks a nearly-full
   morning cab waiting for an evening cab to fill, so a one-way rider of equal
   detour is preferred. Set so it outweighs a small detour difference but not a
   large one — a 2 km-closer two-leg rider still loses, a 6 km-closer one wins. */
var CHAIN_PENALTY_KM_ = 4.0;

/** Road distance between two [lat,lng] points. Zero when either is missing. */
function roadKm_(a, b) {
  if (!a || !b || a.length !== 2 || b.length !== 2) return 0;
  var d = haversineDistKm_(a[0], a[1], b[0], b[1]);
  return (isFinite(d) ? d : 0) * ROAD_FACTOR_;
}

/** Reads "lat,lng" into [lat,lng]; null when absent or unparseable. */
function pinLL_(s) {
  var parts = String(s == null ? '' : s).split(',');
  if (parts.length !== 2) return null;
  var la = Number(parts[0]), ln = Number(parts[1]);
  if (!isFinite(la) || !isFinite(ln)) return null;
  if (la === 0 && ln === 0) return null;
  return [la, ln];
}

/** A rider's pickup point for a leg: home in the morning, office in the evening. */
function pickupLLOf_(lead, leg) {
  return pinLL_(leg === 'logout' ? lead['Office pin'] : lead['Home pin']);
}

/** A rider's drop point for a leg: the mirror of pickupLLOf_. */
function dropLLOf_(lead, leg) {
  return pinLL_(leg === 'logout' ? lead['Home pin'] : lead['Office pin']);
}

/**
 * Orders stops by nearest-neighbour from the start and totals the road km.
 *
 * Nearest-neighbour rather than exact optimisation: a pool holds at most 6
 * pickups, and the ordering only has to be sane and stable, not provably
 * shortest. It is also what produces the numbered pickup 1/2/3 sequence the
 * map needs, so ordering and costing come from one function and cannot drift.
 *
 * @param {Array} startLL  [lat,lng] of the route start, or null.
 * @param {Array} pts      [{ref, ll}] pickups to visit.
 * @param {Array} endLL    [lat,lng] of the final drop, or null.
 * @return {{km:number, order:Array}}
 */
function pathKm_(startLL, pts, endLL) {
  var remaining = (pts || []).filter(function (p) { return p && p.ll; });
  var cur = startLL;
  var km = 0;
  var order = [];

  while (remaining.length) {
    var bi = -1, bd = Infinity;
    for (var i = 0; i < remaining.length; i++) {
      var d = cur ? roadKm_(cur, remaining[i].ll) : 0;
      if (d < bd) { bd = d; bi = i; }
    }
    if (bi < 0) break;
    if (cur) km += bd;
    cur = remaining[bi].ll;
    order.push(remaining[bi]);
    remaining.splice(bi, 1);
  }

  if (endLL && cur) km += roadKm_(cur, endLL);
  return { km: isFinite(km) ? km : 0, order: order };
}

/**
 * What adding one rider costs the cab, in road km.
 *
 * This is the whole of criterion 2: a pool that runs 30 km today and 32 km with
 * this rider costs 2; one that would run 35 km costs 5; the 2 wins. Comparing
 * totals rather than each rider's own distance is what stops a rider who lives
 * near the office but far off the line of travel from beating one who is
 * already on the way.
 */
function marginalKm_(startLL, members, cand, endLL) {
  var base = pathKm_(startLL, members, endLL).km;
  var after = pathKm_(startLL, members.concat([cand]), endLL).km;
  var delta = after - base;
  return isFinite(delta) && delta > 0 ? delta : 0;
}

/**
 * True when this rider books both legs, so seating them on one leg creates an
 * obligation on the other. Criterion 3's input.
 */
function needsBothLegs_(lead) {
  var inT = String(lead['Login time'] || '').trim();
  var outT = String(lead['Logout time'] || '').trim();
  return !!(inT && outT);
}

/* ============================================================================
   THE POOL SCORE  —  one definition, computed where the data is

   The admin panel has always shown a 0-100 score for a pool. The planner chose
   riders by marginal km. Those were two different calculations that never met,
   so the panel could show a number the server had no part in and the two could
   disagree about the same cab.

   The score now lives here, beside the selection that produces the pool, and the
   panel displays what the server returns. Same three terms the panel used, same
   weights, same curves:

     distance  50   how far the shared cab runs against the longest solo journey
     coverage  30   how much of the seat x weekday grid is filled
     round     20   how little unfinished work this cab leaves elsewhere

   Selection cost and this score answer different questions on purpose. Cost
   ranks ONE rider against another for the next seat; the score rates the whole
   finished cab. They are consistent because both are built from the same path
   arithmetic and the same leg facts.
   ========================================================================= */

/* Full marks at a factor of 1.0, zero by this factor. A cab covering twice the
   longest single rider's own journey is where pooling stops being worth it. */
var DIST_FLOOR_ = 2.0;
var SCORE_W_ = { dist: 50, cover: 30, round: 20 };

/**
 * How settled a rider's OTHER leg is, 0 to 1. Mirrors the panel's tiers so the
 * two cannot grade the same rider differently.
 *   one way, nothing else owed                 1
 *   other leg already a full pool or a cab     1
 *   other leg exists, same time, partly filled 0.30 to 0.70
 *   other leg exists, different time           0.15 to 0.40
 *   both legs booked, nothing holding the other 0.05
 */
function settleOf_(cand, thisTime) {
  if (!cand.bothLegs) return 1;
  var other = cand.otherLeg;
  if (!other) return 0.05;
  if (other.full) return 1;
  var cov = isFinite(other.cov) ? Math.max(0, Math.min(1, other.cov)) : 0;
  var aligned = String(other.time || '') === String(thisTime || '');
  return aligned ? 0.30 + 0.40 * cov : 0.15 + 0.25 * cov;
}

/**
 * Scores a finished pool out of 100.
 *
 * @param {Array}  seated   the riders in the cab, each with ll and lead
 * @param {Object} grid     seat|day map, for coverage
 * @param {number} seater   seats in the cab
 * @param {Array}  startLL  route start
 * @param {Array}  endLL    final drop
 * @param {string} time     this pool's departure time
 * @return {{score:number, parts:Object, factor:number|null, reasons:Array}}
 */
function poolScore_(seated, grid, seater, startLL, endLL, time, leg) {
  var out = { parts: { dist: 0, cover: 0, round: 0 }, reasons: [], factor: null };

  if (!seated.length) {
    out.score = 0;
    out.reasons.push('Nobody in it yet.');
    return out;
  }

  /* --- distance: the cab's run against the longest solo journey in it --- */
  var path = pathKm_(startLL, seated, endLL);
  var maxAlone = 0;
  seated.forEach(function (c) {
    var from = leg === 'logout' ? c.dropLL : c.ll;
    var to   = leg === 'logout' ? c.ll     : c.dropLL;
    var solo = roadKm_(from, to);
    if (solo > maxAlone) maxAlone = solo;
  });

  if (maxAlone > 0) {
    out.factor = path.km / maxAlone;
    var share = 1 - (out.factor - 1) / (DIST_FLOOR_ - 1);
    out.parts.dist = Math.round(SCORE_W_.dist * Math.max(0, Math.min(1, share)));
  } else {
    /* No usable geometry. Scoring this zero would read as "a terrible route"
       when it means "we cannot measure the route". */
    out.reasons.push('No usable pickup coordinates, so the detour cannot be measured.');
  }

  /* --- coverage: how much of the seat x weekday grid is filled --- */
  var cells = seater * POOL_DAYS.length;
  var filled = Object.keys(grid).length;
  out.parts.cover = cells > 0 ? Math.round(SCORE_W_.cover * (filled / cells)) : 0;
  if (cells > 0 && filled < cells) {
    out.reasons.push(filled + ' of ' + cells + ' seat-days filled.');
  }

  /* --- round trip: what this cab still owes elsewhere --- */
  var settleSum = 0;
  seated.forEach(function (c) { settleSum += settleOf_(c, time); });
  out.parts.round = Math.round(SCORE_W_.round * (settleSum / seated.length));

  var owing = seated.filter(function (c) { return c.bothLegs && settleOf_(c, time) < 0.5; });
  if (owing.length) {
    out.reasons.push(owing.length + ' rider' + (owing.length === 1 ? '' : 's') +
      ' still owe a second leg that nothing is holding.');
  }

  out.score = out.parts.dist + out.parts.cover + out.parts.round;
  /* A score sits next to a decision somebody is about to make. It never leaves
     here as NaN. */
  if (!isFinite(out.score)) out.score = 0;
  return out;
}

/* ----------------------------------------------------------------------------
   REFERRALS

   A rider who signed up on a friend's reference should end up in that friend's
   cab. The Leads tab has carried "Friend Ref" since registration was built, and
   Code.gs writes it, but pooling never read it: a referred rider was grouped by
   geography alone and could easily land in a different cab from the person who
   brought them in.

   The link is a credit against the detour cost, not an override. A referral is
   worth bending the route for, but not worth sending the cab across the city,
   so a referred rider who is wildly out of the way still loses to a closer one.
   -------------------------------------------------------------------------- */

/* Credit, in km-equivalent, for joining the pool your referrer is already in.
   Tunable: raise it to honour referrals more aggressively, lower it to let
   distance dominate. */
var REFERRAL_CREDIT_KM_ = 3.0;

/** The ref code a rider named as their referrer, upper-cased and trimmed. */
function referrerOf_(lead) {
  var raw = lead['Friend Ref'];
  if (raw == null || raw === '') raw = lead['Referred by'];
  if (raw == null || raw === '') raw = lead['Referral ID'];
  return String(raw == null ? '' : raw).trim().toUpperCase();
}

/**
 * True when this candidate and someone already seated are linked by a referral,
 * in EITHER direction: the candidate named a seated rider as their referrer, or a
 * seated rider named the candidate. One direction alone would only work when the
 * referrer happened to be the cheaper rider and boarded first.
 */
function referrerSeated_(cand, seated) {
  var me = String(cand.ref || '').trim().toUpperCase();
  for (var i = 0; i < seated.length; i++) {
    var other = String(seated[i].ref || '').trim().toUpperCase();
    if (cand.refBy && other === cand.refBy) return true;
    if (me && String(seated[i].refBy || '') === me) return true;
  }
  return false;
}

/**
 * Selection cost: marginal detour, plus the chain penalty when the rider owes a
 * second leg, minus the referral credit when their referrer is already aboard.
 * Lower is better. This is the single number the greedy selector sorts on, so
 * every rule that decides who gets a seat lives in one comparable figure rather
 * than in several that could disagree.
 */
function seatCostOf_(startLL, members, cand, endLL) {
  var km = marginalKm_(startLL, members, cand, endLL);
  var chain = needsBothLegs_(cand.lead) ? CHAIN_PENALTY_KM_ : 0;
  var credit = referrerSeated_(cand, members) ? REFERRAL_CREDIT_KM_ : 0;
  return { km: km, chain: chain, credit: credit, cost: km + chain - credit };
}

/* ---------------------------------------------------------------
   DID THIS RIDER BOOK THIS LEG?

   The planner walked every approved route and offered a seat to anyone who fitted
   it geographically, without ever asking whether the rider had booked that leg.
   A DROP ONLY rider was put in an evening cab, and the cab was even timed from
   their morning phrase ("Reach office 9:00 AM"), so an evening pool appeared at
   9:00 AM. It stayed hidden only because every row carried a stale Logout time;
   clearing those stale times is what brings it into view.

   Ride is authoritative. Where it is blank - older rows written before the column
   was filled - fall back to whether that leg has a time of its own.
--------------------------------------------------------------- */
function wantsLeg_(lead, leg) {
  var ride = (typeof normRide_ === 'function') ? normRide_(lead['Ride']) : '';
  if (ride === 'in') return leg === 'login';
  if (ride === 'out') return leg === 'logout';
  if (ride === 'two') return true;

  var inT  = String(lead['Login time']  == null ? '' : lead['Login time']).trim();
  var outT = String(lead['Logout time'] == null ? '' : lead['Logout time']).trim();

  /* Nothing recorded either way (rows that carry only "Other timings"): there is no
     evidence of a one-way booking, so do not exclude - that was the old behaviour. */
  if (!inT && !outT) return true;

  /* One leg timed and the other blank is a one-way booking. */
  return (leg === 'logout') ? !!outT : !!inT;
}

/* ---------------------------------------------------------------
   IS THIS RIDER PHYSICALLY ON THIS ROUTE?

   checkRouteMatch_ matches zone NAMES: the rider's home zone must be listed in
   the route's PickupZones and their office zone must be one of its stops. With a
   single approved route (Uppal -> Hitech City) that refused every rider living in
   Boduppal or working in Madhapur or Jubilee Hills, with reason route_mismatch -
   while they sat 1 to 3 km from the corridor, well inside the eligibility radius.
   The route table, not the geography, was turning paying riders away.

   Zone names are a label on a map; the pins are the fact. So when the names do not
   line up, fall back to the same radius test the planner applies anyway. A rider
   genuinely far from the corridor (Ghatkesar is 13 km from the Uppal start) still
   fails it, and says so.
--------------------------------------------------------------- */
function routeReachable_(lead, leg, route) {
  if (typeof pickupLLOf_ !== 'function' || typeof roadKm_ !== 'function') return false;

  var startLL = pinLL_(Number(route['StartLat']) + ',' + Number(route['StartLng']));
  var stopRows = route._stops || routeStopsOf_(String(route['RouteID']));
  var pickLL = pickupLLOf_(lead, leg);
  var dropLL = dropLLOf_(lead, leg);
  if (!startLL || !pickLL || !dropLL || !stopRows.length) return false;

  if (roadKm_(pickLL, startLL) > ELIGIBLE_KM_) return false;

  var nearest = Infinity;
  stopRows.forEach(function (st) {
    var ll = pinLL_(Number(st.Lat) + ',' + Number(st.Lng));
    if (ll) { var d = roadKm_(dropLL, ll); if (d < nearest) nearest = d; }
  });
  return isFinite(nearest) && nearest <= ELIGIBLE_KM_;
}

/* ---------------------------------------------------------------
   ONE PLACE THAT RESOLVES A POOL'S ROUTE

   A derived route (a reversed return leg, RT-...-REV) exists in memory only: the
   planner builds it, so a pool can legitimately name a RouteID that no row in the
   Routes sheet carries. Every stage that re-reads the route has to know that, and
   each one that did not refused the pool with "the route for this pool is no longer
   approved" - createPool_ hit this first, handoverPool_ hit it next. Resolving it in
   one function keeps plan, create and handover from drifting apart a third time.
--------------------------------------------------------------- */
function resolveRouteForPool_(routeId, routes) {
  routeId = String(routeId || '');
  routes = routes || rows_('Routes');

  var route = routes.filter(function (r) { return String(r['RouteID']) === routeId; })[0];
  if (route) return route;

  if (!/^RT-AUTO-|-REV$/.test(routeId)) return null;

  var approved = routes.filter(function (r) { return String(r['Status']) === 'approved'; });
  var derived = withDerivedRoutes_(approved, rows_('Leads'));
  return derived.filter(function (r) { return String(r['RouteID']) === routeId; })[0] || null;
}

/* ---------------------------------------------------------------
   DERIVED RETURN ROUTES

   poolPlan_ only walks APPROVED routes, so a direction with no approved route
   produces no groups and no error: riders who booked that leg are simply absent,
   with nothing to say why. In practice every rider here books both legs while the
   admin has only ever created the morning route, so the entire evening side of the
   business was invisible.

   A commute's evening run is its morning run reversed - same two places, opposite
   ends - so the return route is derivable rather than something to re-enter by hand.
   This builds it in memory only: nothing is written to Routes or RouteStops, and a
   real approved route the admin creates later takes precedence over the derived one.
--------------------------------------------------------------- */
function reverseRoute_(route) {
  var stops = route._stops || routeStopsOf_(String(route['RouteID']));
  if (!stops.length) return null;

  var dir = String(route['Direction'] || 'login').toLowerCase();
  var back = (dir === 'login') ? 'logout' : 'login';

  /* The far end becomes the start; the old start becomes the only stop. */
  var first = stops[0];
  var startLat = Number(first.Lat), startLng = Number(first.Lng);
  var endLat = Number(route['StartLat']), endLng = Number(route['StartLng']);
  if (!isFinite(startLat) || !isFinite(startLng) || !isFinite(endLat) || !isFinite(endLng)) return null;

  var originZones = stops.map(function (st) { return String(st['Zone'] || '').trim(); })
                         .filter(function (z) { return z; });
  var backStops = String(route['PickupZones'] || '').split('|')
                    .map(function (z) { return z.trim(); })
                    .filter(function (z) { return z; });
  if (!originZones.length || !backStops.length) return null;

  return {
    RouteID: String(route['RouteID']) + '-REV',
    Direction: back,
    Status: 'approved',
    PickupZones: originZones.join('|'),
    StartLat: startLat,
    StartLng: startLng,
    _derived: true,
    _derivedFrom: String(route['RouteID']),
    _stops: backStops.map(function (z, i) {
      return { Zone: z, Lat: endLat, Lng: endLng, StopOrder: i + 1 };
    })
  };
}

/* Which legs do these leads actually book? There is no point deriving a route for a
   direction nobody has registered for. */
function legsWanted_(leads) {
  var want = { login: false, logout: false };
  (leads || []).forEach(function (l) {
    if (String(l['Login time'] || '').trim()) want.login = true;
    if (String(l['Logout time'] || '').trim()) want.logout = true;
  });
  return want;
}

function withDerivedRoutes_(routes, leads) {
  var want = legsWanted_(leads);
  var have = {};
  routes.forEach(function (r) { have[String(r['Direction'] || 'login').toLowerCase()] = true; });

  var out = routes.slice();
  ['login', 'logout'].forEach(function (leg) {
    if (!want[leg] || have[leg]) return;
    for (var i = 0; i < routes.length; i++) {
      var rev = reverseRoute_(routes[i]);
      if (rev && String(rev.Direction) === leg) { out.push(rev); break; }
    }
  });
  return out;
}

function poolPlan_(p) {
  var leads = rows_('Leads');
  var routes = rows_('Routes').filter(function (r) { return String(r['Status']) === 'approved'; });
  /* Derive the return route when riders book a leg that has no approved route. */
  routes = withDerivedRoutes_(routes, leads);
  var zones = routeZoneLists_();
  var lim = routeLimits_();

  var skippedByStatus = { waitlist: 0 };
  /* Leads the planner never considered, with the reason. Reported so the Pooling
     tab can say why a registration is absent instead of leaving a silent gap. */
  var skipped = [];
  var candidates = [];

  // Exclude riders already allocated in open pools or non-dismissed cabs
  var allocated = {};
  rows_('Pools').forEach(function (pool) {
    var pSt = String(pool['Status']).toLowerCase();
    if (pSt === 'closed' || pSt === 'dismissed' || pSt === 'inactive') return;
    try {
      var j = JSON.parse(String(pool['Riders'] || '{}'));
      var pLeg = String(pool['Leg'] || 'login').toLowerCase();
      (j.members || []).forEach(function (m) {
        /* Keyed by ref AND leg. Keyed by ref alone, a rider seated in the morning
           pool was excluded from the evening plan too, so nobody with a morning
           seat could ever be given an evening one. */
        if (m && m.ref) allocated[m.ref + '|' + pLeg] = 'already_allocated';
      });
    } catch (e) {}
  });

  rows_('Cabs').forEach(function (cab) {
    if (String(cab['Status']).toLowerCase() === 'dismissed') return;
    try {
      var rList = JSON.parse(String(cab['RidersJSON'] || '[]'));
      var cLeg = String(cab['Leg'] || 'login').toLowerCase();
      rList.forEach(function (r) {
        if (r && r.cus) allocated[r.cus + '|' + cLeg] = 'already_allocated';
      });
    } catch (e) {}
  });

  /* Which legs each rider already has a seat on. Needed to tell a two-leg rider
     who is genuinely holding a cab up from one whose evening seat is already
     sorted — only the first is worth putting the three options to. */
  var legSettled = {};
  function markLeg_(ref, lg, info) {
    if (!ref) return;
    var k = String(ref);
    if (!legSettled[k]) legSettled[k] = {};
    legSettled[k][String(lg || 'login').toLowerCase()] = info || { full: false, time: '', cov: 0 };
  }
  rows_('Pools').forEach(function (pool) {
    var pSt = String(pool['Status']).toLowerCase();
    if (pSt === 'dismissed' || pSt === 'inactive') return;
    var j; try { j = JSON.parse(String(pool['Riders'] || '{}')); } catch (e) { return; }
    var seatsUsed = {}, dayCells = {};
    (j.members || []).forEach(function (m) {
      if (!m) return;
      if (m.seat) seatsUsed[m.seat] = true;
      (m.days || []).forEach(function (d) { dayCells[m.seat + '|' + d] = true; });
    });
    var pSeater = Number(pool['Seater']) || 0;
    var cells = pSeater * POOL_DAYS.length;
    var info = {
      full: cells > 0 && Object.keys(dayCells).length >= cells,
      time: String(j.time || pool['Login time'] || ''),
      cov: cells > 0 ? Object.keys(dayCells).length / cells : 0
    };
    (j.members || []).forEach(function (m) { if (m && m.ref) markLeg_(m.ref, j.leg || pool['Leg'], info); });
  });
  rows_('Cabs').forEach(function (cab) {
    if (String(cab['Status']).toLowerCase() === 'dismissed') return;
    var rl; try { rl = JSON.parse(String(cab['RidersJSON'] || '[]')); } catch (e) { return; }
    (rl || []).forEach(function (r) {
      if (r && r.cus) markLeg_(r.cus, cab['Leg'], { full: true, time: String(cab['Time'] || ''), cov: 1 });
    });
  });

  var excluded = [];

  leads.forEach(function (lead) {
    var ref = String(lead['Ref'] || '').trim();
    var st = String(lead['Status'] || '').toLowerCase();
    if (st === 'waitlist') {
      skippedByStatus.waitlist++;
      skipped.push({ ref: ref, status: st, reason: 'waitlisted' });
      return;
    }
    /* Every lead the planner declines to consider is recorded. This used to be a
       bare return: three riders could leave the planner with nothing in excluded
       and nothing in skippedByStatus, so the panel showed a pool that had simply
       ignored them and no way to find out why. */
    if (!isPoolableStatus_(st)) {
      skippedByStatus[st] = (skippedByStatus[st] || 0) + 1;
      skipped.push({
        ref: ref,
        status: st,
        reason: 'status_not_poolable',
        poolableWhen: POOLABLE_STATUSES_.join(' or ')
      });
      return;
    }
    /* Allocation is per leg, and the leg is only known once we are walking a
       route, so this check moved into the route loop below. */
    candidates.push(lead);
  });

  var groups = [];

  routes.forEach(function (route) {
    var routeId = String(route['RouteID']);
    var leg = String(route['Direction'] || 'login').toLowerCase();
    var stops = route._stops || routeStopsOf_(routeId);

    /* ---- Stage 1: eligibility. "May this rider be considered for this route?"
       A hard radius, nothing more. It no longer decides who gets the seat. ---- */
    var startLL = pinLL_(Number(route['StartLat']) + ',' + Number(route['StartLng']));
    var endLL = null;
    for (var si = 0; si < stops.length && !endLL; si++) {
      endLL = pinLL_(Number(stops[si].Lat) + ',' + Number(stops[si].Lng));
    }

    function note_(ref, reason) {
      if (!excluded.some(function (e) { return e.ref === ref; })) {
        excluded.push({ ref: ref, reason: reason });
      }
    }

    var matching = [];
    candidates.forEach(function (cand) {
      var ref = String(cand['Ref'] || '').trim();

      if (allocated[ref + '|' + leg]) { note_(ref, 'already_allocated'); return; }

      /* A one-way rider must never be offered the leg they did not book. Pass over
         them without recording a reason: not booking the evening is not a refusal,
         and noting it here let "leg_not_booked" from the morning route mask the real
         reason an evening-only rider was turned away. */
      if (!wantsLeg_(cand, leg)) return;

      var rm = checkRouteMatch_(cand, leg, route, zones, lim);
      if (!rm.ok) { note_(ref, rm.reason); return; }

      var days = parseDaysFromLead_(cand);
      if (!days.length) { note_(ref, 'incompatible_days'); return; }

      var pickLL = pickupLLOf_(cand, leg);
      var dropLL = dropLLOf_(cand, leg);

      // Origin radius, measured on the rider's own pin against the route start.
      var originKm = null;
      if (startLL) {
        if (!pickLL) { note_(ref, 'missing_gps_pin'); return; }
        originKm = roadKm_(pickLL, startLL);
        if (originKm > ELIGIBLE_KM_) { note_(ref, 'corridor_detour_exceeded'); return; }
      }

      // Drop radius, measured against the nearest approved stop.
      var stopKm = null;
      if (stops.length) {
        if (!dropLL) { note_(ref, 'missing_gps_pin'); return; }
        var nearest = Infinity;
        stops.forEach(function (st) {
          var stLL = pinLL_(Number(st.Lat) + ',' + Number(st.Lng));
          if (stLL) {
            var d = roadKm_(dropLL, stLL);
            if (d < nearest) nearest = d;
          }
        });
        stopKm = isFinite(nearest) ? nearest : null;
        if (stopKm !== null && stopKm > ELIGIBLE_KM_) { note_(ref, 'route_mismatch'); return; }
      }

      matching.push({
        ref: ref,
        lead: cand,
        days: days,
        ll: pickLL,
        dropLL: dropLL,
        originKm: originKm,
        stopKm: stopKm,
        bothLegs: needsBothLegs_(cand),
        refBy: referrerOf_(cand),
        otherLeg: (legSettled[String(ref)] || {})[leg === 'login' ? 'logout' : 'login'] || null,
        otherLegSettled: !!(legSettled[String(ref)] || {})[leg === 'login' ? 'logout' : 'login'],
        legChoice: String(cand['Leg choice'] || '').trim().toLowerCase(),
        legOffered: !!String(cand['Leg offer'] || '').trim()
      });
    });

    /* ---- Stage 2: grouping. Exact seater and exact departure time, as before.
       Owner-set: 9:00 and 9:15 are different cabs. ---- */
    if (matching.length) {
      var buckets = {};
      matching.forEach(function (c) {
        var seater = Number(c.lead['Seater']) || 4;
        var time = parseTimeFromLead_(c.lead, leg);
        var key = seater + '|' + time;
        if (!buckets[key]) buckets[key] = { seater: seater, time: time, list: [] };
        buckets[key].list.push(c);
      });

      Object.keys(buckets).forEach(function (k) {
        var b = buckets[k];
        var seater = b.seater;
        var time = b.time;

        /* ---- One bucket can need SEVERAL cabs.
           Seven riders wanting a three-seater at 9:00 AM are three cabs, not one cab
           and a queue of four. This used to form a single pool per seater-and-time
           bucket and call everyone else the bench, so riders who matched on every
           criterion still read as unpooled when the only thing missing was a second
           cab. Now cabs keep forming until nobody left can take a seat. ---- */
        var waiting = b.list.slice();
        var cabNo = 0;

        while (waiting.length) {
        cabNo++;
        var members = [];
        var seated = [];          // [{ref, ll, lead, days, seat, cost}] in boarding order
        var grid = {};            // seat|day -> ref
        var pool = waiting.slice();

        /* ---- Stage 3: selection by marginal detour.
           Each round, every rider still waiting is costed against the pool AS IT
           STANDS, and the cheapest is seated. Costing against the current set,
           round by round, is what makes the figures mean anything: the second
           rider's detour depends on where the first one lives, so a cost worked
           out once up front would be wrong the moment anyone boards. ---- */
        function freeSeatFor_(days) {
          for (var s = 1; s <= seater; s++) {
            var clash = false;
            for (var di = 0; di < days.length; di++) {
              if (grid[s + '|' + days[di]]) { clash = true; break; }
            }
            if (!clash) return s;
          }
          return -1;
        }

        while (pool.length) {
          var best = -1, bestCost = Infinity, bestSeat = -1, bestParts = null;

          for (var i = 0; i < pool.length; i++) {
            var seat = freeSeatFor_(pool[i].days);
            if (seat < 0) continue;
            var sc = seatCostOf_(startLL, seated, pool[i], endLL);
            /* Ties broken by the rider who covers more days, so a Mon-Fri rider
               beats a Mon-only rider at equal detour and the week fills faster. */
            var tie = sc.cost === bestCost && best >= 0 &&
                      pool[i].days.length > pool[best].days.length;
            if (sc.cost < bestCost || tie) {
              best = i; bestCost = sc.cost; bestSeat = seat; bestParts = sc;
            }
          }

          if (best < 0) {
            // Nobody left can take a seat: the remaining riders are the bench.
            break;
          }

          var chosen = pool[best];
          chosen.days.forEach(function (d) { grid[bestSeat + '|' + d] = chosen.ref; });
          chosen.seat = bestSeat;
          chosen.detourKm = Math.round(bestParts.km * 10) / 10;
          chosen.chainKm = bestParts.chain;
          seated.push(chosen);
          chosen.creditKm = bestParts.credit;
          members.push({
            ref: chosen.ref,
            seat: bestSeat,
            days: chosen.days,
            detourKm: chosen.detourKm,
            bothLegs: chosen.bothLegs,
            refBy: chosen.refBy,
            /* Whether the referral actually placed them here, as opposed to them
               merely having named someone. The panel shows the difference. */
            joinedViaReferral: bestParts.credit > 0,
            otherLegSettled: chosen.otherLegSettled,
            legChoice: chosen.legChoice,
            legOffered: chosen.legOffered
          });
          pool.splice(best, 1);
        }

        /* Nobody left can take a seat in a fresh cab: the bucket is done. Without
           this the while loop above would spin forever on riders who cannot be
           seated at all. */
        if (!seated.length) break;

        /* ---- Stage 4: the bench. Riders who qualified for this route and this
           time but did not get a seat, each costed against the finished pool, so
           the admin panel can offer "next best" with a real figure beside it.
           Ordered cheapest first; the panel shows the top 10. ---- */
        var bench = b.list.filter(function (c) { return seated.indexOf(c) < 0; }).map(function (c) {
          var sc = seatCostOf_(startLL, seated, c, endLL);
          return {
            ref: c.ref,
            days: c.days,
            detourKm: Math.round(sc.km * 10) / 10,
            chainKm: sc.chain,
            creditKm: sc.credit,
            cost: Math.round(sc.cost * 10) / 10,
            bothLegs: c.bothLegs,
            refBy: c.refBy,
            referrerAboard: sc.credit > 0,
            lat: c.ll ? c.ll[0] : null,
            lng: c.ll ? c.ll[1] : null,
            blocked: freeSeatFor_(c.days) < 0 ? 'no_available_seat' : ''
          };
        }).sort(function (x, y) { return x.cost - y.cost; });

        /* Riders on the bench are waiting, not rejected. Recording them as
           excluded would show them in the panel as unpoolable when the truth is
           that this pool filled first. */
        var benchRefs = {};
        bench.forEach(function (x) { benchRefs[x.ref] = true; });
        excluded = excluded.filter(function (e) { return !benchRefs[e.ref]; });

        /* ---- Stage 5: what each seated rider costs, for the swap panel.
           Rebuilding the path without one rider gives what dropping them saves,
           which is the figure the before/after preview needs. ---- */
        var swapOut = seated.map(function (c) {
          var without = seated.filter(function (o) { return o.ref !== c.ref; });
          var saved = pathKm_(startLL, seated, endLL).km - pathKm_(startLL, without, endLL).km;
          return {
            ref: c.ref,
            seat: c.seat,
            savesKm: Math.round((saved > 0 ? saved : 0) * 10) / 10,
            bothLegs: c.bothLegs,
            lat: c.ll ? c.ll[0] : null,
            lng: c.ll ? c.ll[1] : null
          };
        });

        var path = pathKm_(startLL, seated, endLL);
        var covered = Object.keys(grid).length;
        /* The same 0-100 the panel used to compute on its own. Computed here, beside
           the selection that produced the pool, so one number is shown everywhere. */
        var sc = poolScore_(seated, grid, seater, startLL, endLL, time, leg);

        groups.push({
          routeId: routeId,
          leg: leg,
          time: time,
          seater: seater,
          /* Which cab of this time slot, so the panel can say "cab 2 of 3" rather
             than showing three pools that look identical. */
          cabNo: cabNo,
          /* Out of 100: distance 50, week coverage 30, round trip 20. */
          score: sc.score,
          scoreParts: sc.parts,
          /* How far the cab runs against the longest solo journey in it. 1.0 means
             the cab is no longer than that rider would have travelled alone. */
          detourFactor: sc.factor == null ? null : Math.round(sc.factor * 100) / 100,
          scoreNotes: sc.reasons,
          members: members,
          full: covered === (seater * POOL_DAYS.length),
          /* SEATS, not riders. Day-sharing is the whole point of the packing above:
             four part-week riders can occupy two seats, and a four-seater with two
             seats sold does not run. handoverPool_ counts distinct seats, so anything
             that reports "seats" has to count them the same way or the panel will
             call a pool full that the handover then refuses. */
          seatsTaken: (function () {
            var used = {};
            seated.forEach(function (c) { if (c.seat) used[c.seat] = true; });
            return Object.keys(used).length;
          })(),
          riderCount: seated.length,
          totalKm: Math.round(path.km * 10) / 10,
          /* Route geometry, so the panel can recompute a path for a staged swap
             with the same arithmetic the server used. */
          startLat: startLL ? startLL[0] : null,
          startLng: startLL ? startLL[1] : null,
          endLat: endLL ? endLL[0] : null,
          endLng: endLL ? endLL[1] : null,
          /* The DRIVING sequence (nearest-neighbour from the start), which is what
             pickup 1/2/3 on the map means. Not the order riders were selected in:
             the cheapest rider to add is not always the first one reached. */
          stopOrder: path.order.map(function (c, idx) {
            return { n: idx + 1, ref: c.ref, lat: c.ll ? c.ll[0] : null, lng: c.ll ? c.ll[1] : null };
          }),
          bench: bench.slice(0, 10),
          swapOut: swapOut,
          twoLegCount: seated.filter(function (c) { return c.bothLegs; }).length,
          /* Criterion 3, stated rather than implied. These riders owe a second leg
             that nothing is holding yet, so this pool cannot be confirmed on their
             account however full it looks. 'blocking' is true only once the pool is
             actually worth unblocking — full, or one seat short — because putting
             three options to a rider over a half-empty cab is just noise. */
          eveningRisk: seated.filter(function (c) {
            return c.bothLegs && !c.otherLegSettled && c.legChoice !== 'morning';
          }).map(function (c) {
            var used = Object.keys(grid).length;
            var nearlyFull = seated.length >= seater - 1;
            return {
              ref: c.ref,
              seat: c.seat,
              blocking: nearlyFull,
              offered: c.legOffered,
              choice: c.legChoice,
              options: ['timing', 'morning', 'wait']
            };
          })
        });

        /* Whoever this cab could not seat goes forward to the next one. */
        waiting = pool;
        }
      });
    }
  });

  /* Best first. With several cabs in a slot the admin should read down from the one
     most worth running, not in the order the buckets happened to be walked. */
  groups.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });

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
    /* Leads the planner never looked at, each with its status and the reason. The
       panel shows these, so an absent registration is always explained. */
    skipped: skipped,
    limits: {
      enforced: [
        { limit: 'Pickup zone corridor boundary', description: 'Riders must originate within approved pickup zones (origin distance <= 5 km from start pin when provided; marginal detour then decides who is seated)' },
        { limit: 'Office corridor drop sequence', description: 'Stops strictly followed in approved sequence (nearest stop distance <= 5 km when pins provided; distinguishes point-to-stop from polyline corridor)' }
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
    /* The planner can propose a pool on a derived route (a reversed return leg or a
       corridor), which has no row of its own. Rebuild the same derived set the planner
       used and look the id up there, rather than refusing a pool the panel just
       offered. */
    if (!route) route = resolveRouteForPool_(routeId, routes);
    if (!route || String(route['Status']) !== 'approved') {
      return { ok: false, error: 'The route for this pool is no longer approved' };
    }

    // 1. Enforce route direction consistency between route, pool and leg
    var routeDir = String(route['Direction'] || 'login').toLowerCase();
    if (routeDir !== leg) {
      return { ok: false, error: 'Route direction mismatch: route direction is ' + routeDir + ' but pool leg requested is ' + leg };
    }

    var zones = routeZoneLists_();
    var lim = routeLimits_();
    var stops = route._stops || routeStopsOf_(routeId);

    // 2. Validate existing allocations inside the locked operation
    /* Keyed by ref AND leg. Keyed by ref alone, a rider seated in the morning pool
       could never be given an evening one: poolPlan_ would correctly propose the
       evening cab and createPool_ would refuse it with "already in an open pool",
       so the evening side of the business could be planned but never created. */
    var inPools = {};
    rows_('Pools').forEach(function (pl) {
      var pSt = String(pl['Status']).toLowerCase();
      if (pSt === 'closed' || pSt === 'dismissed' || pSt === 'inactive') return;
      var pLeg = String(pl['Leg'] || 'login').toLowerCase();
      try {
        var j = JSON.parse(String(pl['Riders'] || '{}'));
        (j.members || []).forEach(function (m) {
          if (m && m.ref) inPools[m.ref + '|' + pLeg] = true;
        });
      } catch (e) {}
    });

    var inCabs = {};
    rows_('Cabs').forEach(function (cab) {
      if (String(cab['Status']).toLowerCase() === 'dismissed') return;
      var cLeg = String(cab['Leg'] || 'login').toLowerCase();
      try {
        var rList = JSON.parse(String(cab['RidersJSON'] || '[]'));
        rList.forEach(function (r) {
          if (r && r.cus) inCabs[r.cus + '|' + cLeg] = true;
        });
      } catch (e) {}
    });

    var leads = rows_('Leads');
    var members = [];
    var grid = {};
    var processedInBatch = {};

    for (var i = 0; i < refs.length; i++) {
      var ref = refs[i];

      // 3. Prevent duplicate allocations under concurrent or duplicate requests
      if (processedInBatch[ref]) {
        return { ok: false, error: 'Duplicate rider in pool request: ' + ref };
      }
      processedInBatch[ref] = true;

      if (inPools[ref + '|' + leg]) {
        return { ok: false, error: 'Rider ' + ref + ' already in an open ' + leg + ' pool' };
      }
      if (inCabs[ref + '|' + leg]) {
        return { ok: false, error: 'Rider ' + ref + ' already allocated in an active cab' };
      }

      var lead = leads.filter(function (l) { return String(l['Ref']) === ref; })[0];
      if (!lead) {
        return { ok: false, error: 'Rider not found: ' + ref };
      }

      // 4. Validate rider status inside locked operation
      /* Same rule as the planner. If these two disagree the panel proposes a pool
         and the commit then refuses it, which is exactly what used to happen to a
         confirmed rider. */
      var leadSt = String(lead['Status'] || '').toLowerCase();
      if (!isPoolableStatus_(leadSt)) {
        return { ok: false, error: 'Cannot pool rider ' + ref + ': status is ' + lead['Status'] + ' (must be ' + POOLABLE_STATUSES_.join(' or ') + ')' };
      }

      var rm = checkRouteMatch_(lead, leg, route, zones, lim);
      if (!rm.ok) {
        return { ok: false, error: 'Cannot add rider ' + ref + ': ' + rm.reason };
      }

      /* Same radius as poolPlan_ (ELIGIBLE_KM_). These must agree: the planner
         qualifies riders at 5 km, so a tighter rule here would refuse to commit the
         very pool the panel was just shown. */
      var startLL = pinLL_(Number(route['StartLat']) + ',' + Number(route['StartLng']));

      var pickLL = pickupLLOf_(lead, leg);
      if (startLL) {
        if (!pickLL) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': missing_gps_pin' };
        }
        if (roadKm_(pickLL, startLL) > ELIGIBLE_KM_) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': corridor_detour_exceeded' };
        }
      }

      var dropLL = dropLLOf_(lead, leg);
      if (stops.length) {
        if (!dropLL) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': missing_gps_pin' };
        }
        var nearest = Infinity;
        stops.forEach(function (st) {
          var stLL = pinLL_(Number(st.Lat) + ',' + Number(st.Lng));
          if (stLL) {
            var d = roadKm_(dropLL, stLL);
            if (d < nearest) nearest = d;
          }
        });
        if (isFinite(nearest) && nearest > ELIGIBLE_KM_) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': route_mismatch' };
        }
      }

      var days = parseDaysFromLead_(lead);
      var assignedSeat = -1;
      for (var s = 1; s <= seater; s++) {
        var clash = false;
        for (var di = 0; di < days.length; di++) {
          if (grid[s + '|' + days[di]]) {
            clash = true;
            break;
          }
        }
        if (!clash) {
          assignedSeat = s;
          break;
        }
      }

      if (assignedSeat > 0) {
        days.forEach(function (d) {
          grid[assignedSeat + '|' + d] = ref;
        });
        members.push({ ref: ref, seat: assignedSeat, days: days });
      } else {
        return { ok: false, error: 'No seat available for rider ' + ref };
      }
    }

    var covered = Object.keys(grid).length;
    var isFull = covered === (seater * POOL_DAYS.length);
    var poolId = uniqueId_('PL-', 'Pools', 'Pool ID');

    var shPools = ss.getSheetByName('Pools') || ensureSheet_(ss, 'Pools');
    var poolPayload = {
      poolId: poolId,
      routeId: routeId,
      leg: leg,
      time: time,
      seater: seater,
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
      'Created': nowIso_()
    });

    return {
      ok: true,
      poolId: poolId,
      full: isFull,
      members: members
    };
  } finally {
    lock.releaseLock();
  }
}
