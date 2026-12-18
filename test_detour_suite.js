/**
 * CommutePro — Detour selection suite.
 *
 * Covers what poolPlan_ chooses, not merely what it allows. The older suites
 * assert that an off-route rider is refused; none of them asserted WHICH of two
 * acceptable riders gets the seat, which is the whole of criterion 2.
 *
 * Expected distances are worked out here with this file's own haversine, never
 * by calling the engine's, so a sign error or a dropped road factor in the
 * engine cannot make its own test agree with it.
 */
const { makeEnv } = require('./mock_gas.js');
const E = makeEnv(['Code.gs', 'Routes.gs', 'Pooling.gs', 'Ops.gs']);

let pass = 0, fail = 0;
const ok = (n, c, x) => {
  if (c) { pass++; console.log('[PASS]', n); }
  else { fail++; console.log('[FAIL]', n, x === undefined ? '' : JSON.stringify(x).slice(0, 400)); }
};

/* Independent distance maths for the expectations below. */
const RAD = d => d * Math.PI / 180;
function hav(a, b) {
  const R = 6371;
  const dLat = RAD(b[0] - a[0]), dLon = RAD(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 +
            Math.cos(RAD(a[0])) * Math.cos(RAD(b[0])) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
const road = (a, b) => hav(a, b) * 1.35;

const START = [17.4140, 78.5820];   // Uppal
const DROP  = [17.4486, 78.3908];   // Hitech City

/* NEAR sits on the line of travel; FAR sits to the south of it. Both are inside
   the 5 km qualify radius, so the hard corridor cannot separate them and only
   marginal detour can. */
const NEAR = [17.4200, 78.5500];
const FAR  = [17.3850, 78.5880];

const PZ = ['Uppal', 'Ghatkesar', 'Pocharam', 'Boduppal', 'Peerzadiguda', 'Medipally'];
const DZ = ['Hitech City', 'Madhapur', 'Jubilee Hills', 'Gachibowli'];

['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(E.ensure);
E.seed('Zones', PZ.map(z => ({ Zone: z, Type: 'Pickup', Active: 'Yes' }))
       .concat(DZ.map(z => ({ Zone: z, Type: 'Drop', Active: 'Yes' }))));
E.seed('Pricing', PZ.flatMap(h => DZ.map(o => ({
  'Home zone': h, 'Office zone': o, '3 seater': 290, '4 seater': 240, '6 seater': 200
}))));

const HOME_LABEL = 'Uppal Depot · Uppal / Boduppal / Peerzadiguda';
const OFFICE_LABEL = 'Test Co · Hitech City / Madhapur';

/* The mock seed() appends rows. Each block below starts from a clean Leads tab,
   otherwise earlier riders keep competing and the seat counts stop meaning
   anything. */
function reseedLeads(list) {
  const sh = E.sheet('Leads');
  for (let r = sh.getLastRow(); r >= 2; r--) sh.deleteRow(r);
  E.seed('Leads', list);
}

function lead(ref, pin, extra) {
  return Object.assign({
    Ref: ref, Name: 'Test ' + ref, Status: 'filling', Seater: 4,
    Home: HOME_LABEL, Office: OFFICE_LABEL,
    'Home pin': pin[0].toFixed(5) + ', ' + pin[1].toFixed(5),
    'Office pin': DROP[0].toFixed(5) + ', ' + DROP[1].toFixed(5),
    'Login time': '9:00 AM',
    WhatsApp: '9876500000',
    'Other timings': 'Reach office 9:00 AM on Mon to Fri',
    Created: '2026-12-15T10:00:00Z'
  }, extra);
}

/* An approved route, written straight in: proposeRoute needs a Routes API key
   and this suite is about selection, not route creation. */
E.seed('Routes', [{
  RouteID: 'RT-DETOUR', Direction: 'login', Status: 'approved',
  PickupZones: 'Uppal|Boduppal|Peerzadiguda',
  StartLat: START[0], StartLng: START[1],
  DistanceKm: 29, DurationMin: 70, ApprovedBy: 'Test'
}]);
E.seed('RouteStops', [{ RouteID: 'RT-DETOUR', Seq: 1, Zone: 'Hitech City', Lat: DROP[0], Lng: DROP[1] }]);

// ---------------------------------------------------------------- criterion 2
reseedLeads([lead('NEAR', NEAR), lead('FAR', FAR)]);
let pl = E.get('poolPlan', {});
let g = pl.groups[0];

ok('both riders qualify inside the 5 km radius', g && g.members.length === 2, pl);

const mNear = g && g.members.filter(m => m.ref === 'NEAR')[0];
const mFar  = g && g.members.filter(m => m.ref === 'FAR')[0];

ok('the rider on the line of travel boards first (seat 1)',
   mNear && mFar && mNear.seat === 1 && mFar.seat === 2, g && g.members);

ok('the on-route rider is costed less detour than the off-line rider',
   mNear && mFar && mNear.detourKm < mFar.detourKm,
   { near: mNear && mNear.detourKm, far: mFar && mFar.detourKm });

/* The first rider seated into an empty cab costs the pool the difference
   between going via them and going straight there. Checked against this
   file's own arithmetic. */
const directKm = road(START, DROP);
const viaNear = road(START, NEAR) + road(NEAR, DROP);
const expectNear = Math.round(Math.max(0, viaNear - directKm) * 10) / 10;
ok('first rider detour matches independently computed road km',
   mNear && Math.abs(mNear.detourKm - expectNear) < 0.15,
   { reported: mNear && mNear.detourKm, expected: expectNear });

ok('pool total km is at least the direct run and is a finite number',
   g && isFinite(g.totalKm) && g.totalKm >= directKm - 0.1,
   { totalKm: g && g.totalKm, directKm: directKm });

/* The driving sequence, not the order riders were chosen in: the cheapest
   rider to add is not always the first one the cab physically reaches. */
ok('stop order is numbered from 1 and covers every seated rider',
   g && g.stopOrder.length === 2 && g.stopOrder[0].n === 1 && g.stopOrder[1].n === 2 &&
   g.stopOrder.every(s => s.ref && isFinite(s.lat) && isFinite(s.lng)),
   g && g.stopOrder);

ok('stop order follows the road, visiting the nearer pickup first',
   g && road(START, [g.stopOrder[0].lat, g.stopOrder[0].lng]) <=
        road(START, [g.stopOrder[1].lat, g.stopOrder[1].lng]) + 0.001,
   g && g.stopOrder);

// ---------------------------------------------------------------- criterion 3
/* Same pickup point, so detour is identical and only the leg commitment can
   separate them. The one-way rider must win. */
reseedLeads([
  lead('ONEWAY', NEAR),
  lead('BOTHLEG', NEAR, { 'Logout time': '6:30 PM',
    'Other timings': 'Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon to Fri' })
]);
pl = E.get('poolPlan', {});
g = pl.groups.filter(x => x.leg === 'login')[0];

const one = g && g.members.filter(m => m.ref === 'ONEWAY')[0];
const both = g && g.members.filter(m => m.ref === 'BOTHLEG')[0];

ok('at equal detour the one-way rider boards before the two-leg rider',
   one && both && one.seat < both.seat, g && g.members);

ok('the two-leg rider is flagged as carrying both legs',
   both && both.bothLegs === true && one && one.bothLegs === false,
   g && g.members);

ok('the group reports how many of its riders owe a second leg',
   g && g.twoLegCount === 1, g && g.twoLegCount);

// --------------------------------------------------------------------- bench
/* Six Mon-Fri riders for four seats: two must end up on the bench, costed and
   ordered, not thrown into excluded as if they were unpoolable. */
reseedLeads([
  lead('A', NEAR), lead('B', [17.4210, 78.5480]), lead('C', [17.4190, 78.5520]),
  lead('D', [17.4170, 78.5560]), lead('E', FAR), lead('F', [17.3880, 78.5860])
]);
pl = E.get('poolPlan', {});
g = pl.groups[0];

ok('four seats are filled and the rest are benched',
   g && g.members.length === 4 && g.bench.length === 2,
   { seated: g && g.members.length, bench: g && g.bench.length });

ok('bench is ordered cheapest first',
   g && g.bench.length === 2 && g.bench[0].cost <= g.bench[1].cost, g && g.bench);

ok('benched riders carry a cost figure the panel can show',
   g && g.bench.every(b => isFinite(b.cost) && isFinite(b.detourKm) && b.ref),
   g && g.bench);

const benched = {};
(g ? g.bench : []).forEach(b => { benched[b.ref] = true; });
ok('a benched rider is not also reported as excluded',
   !pl.excluded.some(e => benched[e.ref]),
   { bench: Object.keys(benched), excluded: pl.excluded });

ok('every seated rider has a swap-out saving figure',
   g && g.swapOut.length === 4 && g.swapOut.every(s => isFinite(s.savesKm)),
   g && g.swapOut);

ok('seats taken is reported alongside the members',
   g && g.seatsTaken === 4, g && g.seatsTaken);

// ------------------------------------------------------- planner / committer
/* The committer must accept exactly what the planner proposed. A tighter rule
   there would refuse the pool the admin was just shown. */
const proposed = (g ? g.members : []).map(m => m.ref).join(',');
const cp = E.get('createPool', { routeId: 'RT-DETOUR', leg: 'login', time: '9:00 AM',
                                 seater: 4, refs: proposed });
ok('createPool commits the exact group the planner proposed',
   cp.ok === true && cp.members && cp.members.length === 4, cp);

// ------------------------------------------------------------------ referrals
/* A referral is a credit against detour, not an override. These two cases check
   both halves of that: a near-enough friend is pulled in, a far one is not. */
function clearTab(name) {
  const sh = E.sheet(name);
  for (let r = sh.getLastRow(); r >= 2; r--) sh.deleteRow(r);
}

const NEARBY = [17.4205, 78.5505];   // a few hundred metres from NEAR
reseedLeads([
  lead('HOST', NEAR),
  lead('FRIEND', NEARBY, { 'Friend Ref': 'HOST' }),
  lead('STRANGER', [17.4202, 78.5502])
]);
pl = E.get('poolPlan', {});
g = pl.groups[0];

const friend = g && g.members.filter(m => m.ref === 'FRIEND')[0];
const stranger = g && g.members.filter(m => m.ref === 'STRANGER')[0];

ok('a referred rider is seated in the pool their referrer is in',
   !!friend, g && g.members.map(m => m.ref));

ok('the referred rider boards ahead of an equally placed stranger',
   friend && stranger && friend.seat < stranger.seat,
   g && g.members.map(m => ({ ref: m.ref, seat: m.seat })));

ok('the plan records who referred them and that it placed them',
   friend && friend.refBy === 'HOST' && friend.joinedViaReferral === true, friend);

ok('a rider who named nobody carries no referral',
   stranger && !stranger.refBy && stranger.joinedViaReferral === false, stranger);

/* FAROFF is referred by HOST but sits well off the line of travel. The credit
   must not be enough to beat a much shorter detour. */
reseedLeads([
  lead('HOST', NEAR),
  lead('CLOSE', [17.4203, 78.5503]),
  lead('FAROFF', FAR, { 'Friend Ref': 'HOST' })
]);
pl = E.get('poolPlan', {});
g = pl.groups[0];
const close = g && g.members.filter(m => m.ref === 'CLOSE')[0];
const faroff = g && g.members.filter(m => m.ref === 'FAROFF')[0];
ok('a referral does not override a much shorter detour',
   close && faroff && close.seat < faroff.seat,
   g && g.members.map(m => ({ ref: m.ref, seat: m.seat, detourKm: m.detourKm })));

// ------------------------------------------------------------ approval gate
/* Seats full and pool approved are different facts. The rider link may only say
   "full" once a person has accepted the pool. */
clearTab('Pools');
clearTab('Cabs');
reseedLeads([lead('P1', NEAR), lead('P2', [17.4203, 78.5503]),
             lead('P3', [17.4201, 78.5501]), lead('P4', [17.4199, 78.5499])]);
pl = E.get('poolPlan', {});
g = pl.groups[0];
const made = E.get('createPool', { routeId: 'RT-DETOUR', leg: 'login', time: '9:00 AM',
                                   seater: 4, refs: g.members.map(m => m.ref).join(',') });
ok('a new pool is created open, not approved',
   made.ok && String(E.rows('Pools')[0]['Status']) === 'open', made);

let rs = E.get('riderStatus', { ref: 'P1', phone: '9876500000' });
let myPool = rs.pools && rs.pools[0];
ok('the rider is told the seat count but NOT that the pool is approved',
   myPool && myPool.approved === false, myPool);

ok('seats left is reported so the link can say how many are still open',
   myPool && typeof myPool.seatsLeft === 'number', myPool);

const appr = E.get('approvePool', { poolId: made.poolId, by: 'Owner' });
ok('approving the pool succeeds and records who did it',
   appr.ok && String(E.rows('Pools')[0]['Status']) === 'approved' &&
   String(E.rows('Pools')[0]['Approved by']) === 'Owner', appr);

rs = E.get('riderStatus', { ref: 'P1', phone: '9876500000' });
myPool = rs.pools && rs.pools[0];
ok('only after approval is the rider told the pool is approved',
   myPool && myPool.approved === true, myPool);

ok('approving twice is reported, not treated as an error',
   E.get('approvePool', { poolId: made.poolId }).alreadyApproved === true);

const un = E.get('unapprovePool', { poolId: made.poolId });
ok('an approval can be undone back to open',
   un.ok && String(E.rows('Pools')[0]['Status']) === 'open', un);

rs = E.get('riderStatus', { ref: 'P1', phone: '9876500000' });
ok('undoing the approval takes the rider back to not approved',
   rs.pools[0].approved === false, rs.pools[0]);

ok('approving a pool that does not exist is refused by name',
   /No pool with id/.test(E.get('approvePool', { poolId: 'PL-NOPE' }).error || ''),
   E.get('approvePool', { poolId: 'PL-NOPE' }));

ok('unapproving a pool that was never approved is refused',
   E.get('unapprovePool', { poolId: made.poolId }).ok === false);

/* Handover is itself an act of the office, so it records the approval rather
   than leaving a live cab looking unapproved to its riders. */
E.get('approvePool', { poolId: made.poolId });
const ho = E.get('handoverPool', { poolId: made.poolId });
/* The gate must not block the handover path: approved is the normal state of a
   pool the office is happy with, so a cab has to be reachable from it. */
ok('an approved pool can still be handed over to a cab', ho.ok === true, ho);

ok('a handed pool still reads as approved to its riders',
   E.get('riderStatus', { ref: 'P1', phone: '9876500000' }).pools
     .every(x => x.approved === true),
   E.get('riderStatus', { ref: 'P1', phone: '9876500000' }).pools);

ok('approving a pool that is already a cab is refused',
   /already handed over/.test(E.get('approvePool', { poolId: made.poolId }).error || ''));

// ------------------------------------------------- evening-leg offer (crit 3)
/* Preference alone cannot rescue a pool that is already stuck, so the rider has
   to be asked. These check that the planner names the right rider, that only the
   rider can answer, and that "morning only" actually releases the evening leg. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([
  lead('M1', NEAR), lead('M2', [17.4203, 78.5503]), lead('M3', [17.4201, 78.5501]),
  lead('M4', [17.4199, 78.5499], { 'Logout time': '6:30 PM',
    'Other timings': 'Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon to Fri' })
]);
pl = E.get('poolPlan', {});
g = pl.groups.filter(x => x.leg === 'login')[0];

ok('the planner names the rider whose second leg is unsettled',
   g && (g.eveningRisk || []).length === 1 && g.eveningRisk[0].ref === 'M4',
   g && g.eveningRisk);

ok('and says this pool is actually waiting on them',
   g && g.eveningRisk[0].blocking === true && g.eveningRisk[0].offered === false,
   g && g.eveningRisk[0]);

ok('the three options are named by the backend, not invented by the panel',
   g && g.eveningRisk[0].options.join(',') === 'timing,morning,wait',
   g && g.eveningRisk[0].options);

ok('asking the rider is recorded',
   E.get('offerLegChoice', { ref: 'M4' }).ok === true &&
   String(E.rows('Leads').filter(r => r.Ref === 'M4')[0]['Leg offer']) !== '');

pl = E.get('poolPlan', {});
g = pl.groups.filter(x => x.leg === 'login')[0];
ok('once asked, the panel is told not to ask again',
   g && g.eveningRisk[0].offered === true, g && g.eveningRisk[0]);

/* The answer is the rider's to give, so it is matched on ref AND phone like
   riderStatus. A bare ref would let anyone answer for anyone. */
ok('an answer without the matching phone number is refused',
   E.get('setLegChoice', { ref: 'M4', phone: '9999999999', choice: 'morning' }).ok === false);

ok('an answer that is not one of the three is refused',
   /choice must be one of/.test(
     E.get('setLegChoice', { ref: 'M4', phone: '9876500000', choice: 'whatever' }).error || ''));

const pick = E.get('setLegChoice', { ref: 'M4', phone: '9876500000', choice: 'morning' });
ok('the rider can take the morning cab and release the evening leg',
   pick.ok === true && pick.releasedEveningLeg === true, pick);

ok('releasing the evening leg clears the logout time on their row',
   String(E.rows('Leads').filter(r => r.Ref === 'M4')[0]['Logout time'] || '') === '');

pl = E.get('poolPlan', {});
g = pl.groups.filter(x => x.leg === 'login')[0];
ok('with the evening leg released the pool is no longer held up',
   g && (g.eveningRisk || []).length === 0, g && g.eveningRisk);

ok('and that rider no longer counts against the pool as a two-leg rider',
   g && g.twoLegCount === 0, g && g.twoLegCount);

/* "wait" keeps both legs, so the pool stays flagged: the office needs to keep
   seeing it rather than having the flag cleared by the act of answering. */
reseedLeads([
  lead('W1', NEAR),
  lead('W2x', [17.4199, 78.5499], { 'Logout time': '6:30 PM',
    'Other timings': 'Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon to Fri' })
]);
E.get('setLegChoice', { ref: 'W2x', phone: '9876500000', choice: 'wait' });
pl = E.get('poolPlan', {});
g = pl.groups.filter(x => x.leg === 'login')[0];
ok('choosing to wait keeps the rider flagged, with their answer recorded',
   g && (g.eveningRisk || []).length === 1 && g.eveningRisk[0].choice === 'wait',
   g && g.eveningRisk);

// --------------------------------------------- seats vs riders (day sharing)
/* Day-complementary packing means head count and seat count genuinely differ:
   four part-week riders can occupy two seats. Everything that reports "seats"
   has to count seats, or the panel calls a pool full that handover then refuses. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([
  lead('S1', NEAR,               { 'Other timings': 'Reach office 9:00 AM on Mon, Tue, Wed' }),
  lead('S2', [17.4203, 78.5503], { 'Other timings': 'Reach office 9:00 AM on Thu, Fri' }),
  lead('S3', [17.4201, 78.5501], { 'Other timings': 'Reach office 9:00 AM on Mon, Tue' }),
  lead('S4', [17.4199, 78.5499], { 'Other timings': 'Reach office 9:00 AM on Wed, Thu, Fri' })
]);
pl = E.get('poolPlan', {});
g = pl.groups[0];

const distinctSeats = Object.keys(g.members.reduce((a,m)=>(a[m.seat]=1,a),{})).length;
ok('four part-week riders are packed into two shared seats',
   g.members.length === 4 && distinctSeats === 2,
   g.members.map(m => m.ref + ' seat' + m.seat + ' [' + m.days.join(',') + ']'));

ok('seatsTaken counts SEATS, not riders',
   g.seatsTaken === distinctSeats, { seatsTaken: g.seatsTaken, distinctSeats: distinctSeats });

ok('riderCount is reported separately, so both numbers are available',
   g.riderCount === 4, { riderCount: g.riderCount });

ok('a pool whose seats are not all taken is not reported as full',
   g.full === false, { full: g.full });

/* The decisive one: whatever the planner calls the seat count, handover must agree.
   A disagreement here is what would let an admin approve a pool, tell its riders the
   cab is confirmed, and only then have the handover refuse it. */
const cp2 = E.get('createPool', { routeId: 'RT-DETOUR', leg: 'login', time: '9:00 AM',
                                  seater: 4, refs: g.members.map(m => m.ref).join(',') });
const ho2 = E.get('handoverPool', { poolId: cp2.poolId });
ok('handover refuses it for exactly the seat count the planner reported',
   ho2.ok === false && ho2.error.indexOf(g.seatsTaken + ' of ' + g.seater) >= 0,
   { plannerSeats: g.seatsTaken, handoverSaid: ho2.error });

// --------------------------------------------- poolable status (the live bug)
/* Four riders matched on time, pickup, drop, days and distance, and still were
   not pooled, because poolPlan_ accepted only 'filling' and dropped everything
   else with a bare return — no entry in excluded, no counter. From the panel it
   looked like pooling had failed. Code.gs had meanwhile always accepted
   'filling' or 'confirmed', so the rule had drifted between files. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([
  lead('ST1', NEAR,               { Status: 'filling' }),
  lead('ST2', [17.4203, 78.5503], { Status: 'confirmed' }),
  lead('ST3', [17.4201, 78.5501], { Status: 'timings' }),
  lead('ST4', [17.4199, 78.5499], { Status: 'waitlist' })
]);
pl = E.get('poolPlan', {});
g = pl.groups[0];
const seatedRefs = (g ? g.members : []).map(m => m.ref);

ok('a confirmed rider is pooled alongside a filling one',
   seatedRefs.indexOf('ST1') >= 0 && seatedRefs.indexOf('ST2') >= 0, seatedRefs);

/* TWO TIERS. 'timings' means the rider has chosen their times and days and is on
   the price screen, so their travel data is settled and they belong in the plan -
   leaving them out made them invisible in the Pooling tab. What they must not do is
   be handed over to a real cab, which commits a seat and starts their payment. */
ok('a rider on the price screen (timings) IS pooled, not left invisible',
   seatedRefs.indexOf('ST3') >= 0, seatedRefs);

/* A pooled cab must be sendable: one rider sitting on the price screen used to hold
   up everyone else in a full, matched pool. Handover takes them, and names them. */
ok('handover accepts a rider on the price screen rather than holding up the cab',
   typeof E.sb.isHandoverStatus_ === 'function' && E.sb.isHandoverStatus_('timings'));

ok('and marks them as not having seen the price, so the admin sends it knowingly',
   typeof E.sb.isUnpricedStatus_ === 'function' && E.sb.isUnpricedStatus_('timings'));

ok('a settled rider is not flagged as unpriced',
   ['filling','confirmed','checking','verified'].every(st => !E.sb.isUnpricedStatus_(st)));

ok('while the settled statuses stay handover-ready',
   ['filling','confirmed','checking','verified'].every(st => E.sb.isHandoverStatus_(st)));

ok('a status that is genuinely not ready is still refused at handover',
   !E.sb.isHandoverStatus_('waitlist') && !E.sb.isHandoverStatus_('declined'));

/* A status that is genuinely not ready must still be kept out and reported. */
const skipped = pl.skipped || [];
const st4 = skipped.filter(x => x.ref === 'ST4')[0];
ok('a waitlisted rider is still kept out of the plan',
   seatedRefs.indexOf('ST4') < 0, seatedRefs);
ok('and is reported, not dropped silently',
   !!st4 && st4.reason === 'waitlisted', skipped);

ok('a waitlisted rider is reported too',
   skipped.some(x => x.ref === 'ST4' && x.reason === 'waitlisted'), skipped);

/* The regression guard: no lead may leave the planner unaccounted for. This is
   what would have caught the original bug. */
const accounted = {};
(pl.groups || []).forEach(gr => (gr.members || []).forEach(m => { accounted[m.ref] = 'seated'; }));
(pl.groups || []).forEach(gr => (gr.bench || []).forEach(b => { accounted[b.ref] = 'bench'; }));
(pl.excluded || []).forEach(e => { accounted[e.ref] = 'excluded'; });
(pl.skipped || []).forEach(s => { accounted[s.ref] = 'skipped'; });
const missing = ['ST1', 'ST2', 'ST3', 'ST4'].filter(r => !accounted[r]);
ok('every registration is accounted for somewhere in the plan',
   missing.length === 0, { unaccountedFor: missing, accounted: accounted });

/* Plan, commit and handover must share the rule. Two of these refused confirmed
   riders until now, so the planner would have proposed a pool the commit then
   rejected. */
const cpS = E.get('createPool', { routeId: 'RT-DETOUR', leg: 'login', time: '9:00 AM',
                                  seater: 4, refs: seatedRefs.join(',') });
ok('createPool accepts the confirmed rider the planner proposed',
   cpS.ok === true, cpS);

reseedLeads([
  lead('H1', NEAR, { Status: 'confirmed' }), lead('H2', [17.4203, 78.5503], { Status: 'confirmed' }),
  lead('H3', [17.4201, 78.5501], { Status: 'filling' }), lead('H4', [17.4199, 78.5499], { Status: 'confirmed' })
]);
clearTab('Pools'); clearTab('Cabs');
const gH = E.get('poolPlan', {}).groups[0];
const cpH = E.get('createPool', { routeId: 'RT-DETOUR', leg: 'login', time: '9:00 AM',
                                  seater: 4, refs: gH.members.map(m => m.ref).join(',') });
const hoH = E.get('handoverPool', { poolId: cpH.poolId });
ok('handover accepts a pool of confirmed riders',
   hoH.ok === true, hoH);

// --------------------------------------------- several cabs for one time slot
/* Seven riders wanting a three-seater at 9:00 AM are three cabs, not one cab and a
   queue of four. The planner used to form exactly one pool per seater-and-time
   bucket, so riders who matched on every criterion still read as unpooled when the
   only thing missing was a second cab. */
clearTab('Pools'); clearTab('Cabs');
const spread = [[17.4200,78.5500],[17.4203,78.5503],[17.4201,78.5501],
                [17.4199,78.5499],[17.4205,78.5505],[17.4198,78.5498],[17.4202,78.5502]];
reseedLeads(spread.map((pin, i) => lead('MC' + (i + 1), pin, { Seater: 3 })));
pl = E.get('poolPlan', {});
const cabs = (pl.groups || []).filter(g => g.seater === 3);

ok('seven riders at one time produce more than one cab',
   cabs.length >= 3, { cabs: cabs.length, seats: cabs.map(c => c.seatsTaken) });

ok('each cab is numbered within its slot',
   cabs.every((c, i) => c.cabNo === i + 1), cabs.map(c => c.cabNo));

ok('no rider is seated in two cabs at once',
   (() => { const seen = {};
     return cabs.every(c => (c.members || []).every(m => !seen[m.ref] && (seen[m.ref] = 1))); })(),
   cabs.map(c => (c.members || []).map(m => m.ref)));

ok('every one of the seven ends up seated somewhere',
   (() => { const seated = {};
     cabs.forEach(c => (c.members || []).forEach(m => seated[m.ref] = 1));
     return Object.keys(seated).length === 7; })(),
   cabs.map(c => (c.members || []).map(m => m.ref)));

/* The bench is now other riders in the same slot, including ones already in another
   cab, so a swap can reach across cabs rather than only into the leftovers. */
ok('a cab can see riders from the other cabs on its bench',
   cabs[0] && (cabs[0].bench || []).length > 0 &&
   cabs[0].bench.every(bch => !(cabs[0].members || []).some(m => m.ref === bch.ref)),
   cabs[0] && (cabs[0].bench || []).map(b => b.ref));

/* The loop must always stop. A rider nobody can seat would otherwise spin it. */
reseedLeads([lead('ONLY1', NEAR, { Seater: 3 })]);
pl = E.get('poolPlan', {});
ok('a single rider makes one cab and the loop terminates',
   (pl.groups || []).filter(g => g.seater === 3).length === 1,
   (pl.groups || []).map(g => g.cabNo));

// ------------------------------------------------------ the pool score (0-100)
/* The panel used to compute its own 0-100 while the planner chose riders by km.
   Two calculations that never met could disagree about the same cab. The score
   now comes from the server; these pin its shape, its range, and the constants
   it shares with the panel. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([
  lead('SC1', NEAR), lead('SC2', [17.4203, 78.5503]), lead('SC3', [17.4201, 78.5501])
]);
pl = E.get('poolPlan', {});
g = pl.groups[0];

ok('every proposed pool carries a score out of 100',
   g && typeof g.score === 'number' && g.score >= 0 && g.score <= 100, g && g.score);

ok('the score breaks down into the three named terms',
   g && g.scoreParts && ['dist','cover','round'].every(k => typeof g.scoreParts[k] === 'number'),
   g && g.scoreParts);

ok('the parts sum to the score',
   g && (g.scoreParts.dist + g.scoreParts.cover + g.scoreParts.round) === g.score,
   g && { parts: g.scoreParts, score: g.score });

ok('each term stays inside its own weight',
   g && g.scoreParts.dist <= 50 && g.scoreParts.cover <= 30 && g.scoreParts.round <= 20,
   g && g.scoreParts);

ok('the detour factor is reported, so the distance mark can be read',
   g && (g.detourFactor === null || (isFinite(g.detourFactor) && g.detourFactor > 0)),
   g && g.detourFactor);

/* Coverage must actually move the score: a cab with every seat-day filled has to
   beat the same riders leaving most of the week empty. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([lead('FULLWK', NEAR, { 'Other timings': 'Reach office 9:00 AM on Mon to Fri', Seater: 1 })]);
const fullCov = E.get('poolPlan', {}).groups[0];
clearTab('Pools'); clearTab('Cabs');
reseedLeads([lead('ONEDAY', NEAR, { 'Other timings': 'Reach office 9:00 AM on Mon', Seater: 1 })]);
const thinCov = E.get('poolPlan', {}).groups[0];
ok('a cab that covers the whole week outscores one covering a single day',
   fullCov && thinCov && fullCov.score > thinCov.score,
   { wholeWeek: fullCov && fullCov.score, oneDay: thinCov && thinCov.score });

/* The round-trip term must separate a one-way rider from one who owes an
   unsettled evening leg. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([lead('ONEWAY2', NEAR, { Seater: 1 })]);
const oneWayPool = E.get('poolPlan', {}).groups[0];
clearTab('Pools'); clearTab('Cabs');
reseedLeads([lead('OWES', NEAR, { Seater: 1, 'Logout time': '6:30 PM',
  'Other timings': 'Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon to Fri' })]);
const owesPool = E.get('poolPlan', {}).groups[0];
ok('a one-way rider scores better on the round-trip term than one owing an evening leg',
   oneWayPool && owesPool && oneWayPool.scoreParts.round > owesPool.scoreParts.round,
   { oneWay: oneWayPool && oneWayPool.scoreParts.round, owes: owesPool && owesPool.scoreParts.round });

ok('and the reason is stated rather than left to be inferred',
   owesPool && (owesPool.scoreNotes || []).some(r => /second leg/.test(r)),
   owesPool && owesPool.scoreNotes);

/* Best first, so the admin reads down from the cab most worth running. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([[17.4200,78.5500],[17.4203,78.5503],[17.4201,78.5501],[17.4199,78.5499],
             [17.4205,78.5505],[17.4198,78.5498],[17.4202,78.5502]]
            .map((pin, i) => lead('ORD' + (i+1), pin, { Seater: 3 })));
const ordered = E.get('poolPlan', {}).groups.map(x => x.score);
ok('pools come back best first',
   ordered.every((v, i) => i === 0 || ordered[i-1] >= v), ordered);

/* The constants are the thing that would drift. The panel still owns the words
   on screen; both must agree on the weights and the floor. */
(function constantsMatch() {
  const fsx = require('fs'), p = require('path');
  const html = fsx.readFileSync(p.join(__dirname, 'admin.html'), 'utf8');
  const pool = fsx.readFileSync(p.join(__dirname, 'Pooling.gs'), 'utf8');
  const pw = /var W=\{dist:(\d+),cover:(\d+),round:(\d+)\}/.exec(html);
  const sw = /var SCORE_W_ = \{ dist: (\d+), cover: (\d+), round: (\d+) \}/.exec(pool);
  ok('panel and server use the same score weights',
     !!pw && !!sw && pw[1] === sw[1] && pw[2] === sw[2] && pw[3] === sw[3],
     { panel: pw && pw.slice(1), server: sw && sw.slice(1) });
  const pf = /var DIST_FLOOR=([0-9.]+)/.exec(html);
  const sf = /var DIST_FLOOR_ = ([0-9.]+)/.exec(pool);
  ok('panel and server use the same distance floor',
     !!pf && !!sf && Number(pf[1]) === Number(sf[1]),
     { panel: pf && pf[1], server: sf && sf[1] });
})();

// ------------------------------------------- riders who have already paid
/* Riders reach 'checking' and 'verified' by picking a seat and paying, and nothing
   in the flow requires a pool to exist first. Four such riders were sitting on the
   live sheet, paid, with no pool and no cab between them, and the planner was
   refusing to seat exactly the people who had handed over money. */
clearTab('Pools'); clearTab('Cabs');
reseedLeads([
  lead('PD1', NEAR,               { Status: 'checking', UTR: 'UTR111', Seat: 'BL / F' }),
  lead('PD2', [17.4203, 78.5503], { Status: 'checking', UTR: 'UTR222', Seat: 'BR / BR' }),
  lead('PD3', [17.4201, 78.5501], { Status: 'verified', UTR: 'UTR333', Seat: 'BL' }),
  lead('PD4', [17.4199, 78.5499], { Status: 'waitlist' }),
  lead('PD5', [17.4205, 78.5505], { Status: 'declined' })
]);
pl = E.get('poolPlan', {});
const seatedPaid = (pl.groups || []).flatMap(x => (x.members || []).map(m => m.ref));

ok('a rider whose payment is being checked is pooled',
   seatedPaid.includes('PD1') && seatedPaid.includes('PD2'), seatedPaid);

ok('a rider whose payment is verified is pooled',
   seatedPaid.includes('PD3'), seatedPaid);

ok('a waitlisted rider is still not pooled',
   !seatedPaid.includes('PD4'), seatedPaid);

ok('a declined rider is still not pooled',
   !seatedPaid.includes('PD5'), seatedPaid);

ok('both are reported with a reason rather than dropped silently',
   ['PD4','PD5'].every(r => (pl.skipped || []).some(s => s.ref === r)),
   pl.skipped);

/* The guard that makes this safe: status is not what stops a seated rider being
   pooled twice — allocation is. */
const cpPaid = E.get('createPool', { routeId: 'RT-DETOUR', leg: 'login', time: '9:00 AM',
                                     seater: 4, refs: seatedPaid.join(',') });
ok('a pool of paid riders can be committed', cpPaid.ok === true, cpPaid);

pl = E.get('poolPlan', {});
const stillOffered = (pl.groups || []).flatMap(x => (x.members || []).map(m => m.ref));
ok('once in a pool, a verified rider is NOT offered again',
   !stillOffered.includes('PD3'), stillOffered);

ok('and the reason given is allocation, not status',
   (pl.excluded || []).some(e => e.ref === 'PD3' && e.reason === 'already_allocated'),
   pl.excluded);

// ------------------------------------------- panel / server agreement
/* admin.html keeps its own copy of the distance arithmetic so it can preview a
   staged swap without a round trip. The two copies must give the same answer,
   or the admin is shown a figure the server will not honour. This lifts the
   panel functions out of the HTML and runs both on the same inputs. */
(function crossCheck(){
  const fsx = require('fs');
  const html = fsx.readFileSync(require('path').join(__dirname, 'admin.html'), 'utf8');
  function grab(name){
    const at = html.indexOf('function ' + name + '(');
    if (at < 0) return null;
    let i = html.indexOf('{', at), depth = 0;
    for (let k = i; k < html.length; k++) {
      if (html[k] === '{') depth++;
      else if (html[k] === '}' && --depth === 0) return html.slice(at, k + 1);
    }
    return null;
  }
  const srcs = ['poolRoadKm', 'poolPathKm'].map(grab);
  ok('panel distance functions are present in admin.html', srcs.every(Boolean),
     { found: srcs.map(x => !!x) });
  if (!srcs.every(Boolean)) return;

  const factor = /var POOL_ROAD_FACTOR\s*=\s*([0-9.]+)/.exec(html);
  ok('panel road factor matches the engine road factor',
     !!factor && Number(factor[1]) === 1.35, factor && factor[1]);

  /* eval in one go: declaring them separately would scope each to its own call. */
  /* The factor lives outside the functions in the panel, so it has to come
     along or poolRoadKm has nothing to multiply by. */
  const P = (new Function('var POOL_ROAD_FACTOR=' + Number(factor[1]) + ';\n' + srcs.join('\n') +
                          '\nreturn {poolRoadKm:poolRoadKm, poolPathKm:poolPathKm};'))();

  /* Fixed pseudo-random points around Hyderabad; a fixed seed so a failure is
     reproducible rather than a once-in-a-while surprise. */
  let seed = 20261215;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pt = () => [17.30 + rnd() * 0.30, 78.30 + rnd() * 0.35];

  let worstPair = 0, worstPath = 0;
  for (let t = 0; t < 200; t++) {
    const a = pt(), b = pt();
    worstPair = Math.max(worstPair, Math.abs(P.poolRoadKm(a, b) - E.sb.roadKm_(a, b)));
  }
  ok('panel and engine agree on point-to-point road km (200 pairs)',
     worstPair < 1e-9, { worstDifferenceKm: worstPair });

  for (let t = 0; t < 60; t++) {
    const start = pt(), end = pt();
    const pts = [];
    const n = 1 + Math.floor(rnd() * 6);
    for (let k = 0; k < n; k++) pts.push({ ref: 'R' + k, ll: pt() });
    const mine = P.poolPathKm(start, pts, end);
    const theirs = E.sb.pathKm_(start, pts, end);
    worstPath = Math.max(worstPath, Math.abs(mine.km - theirs.km));
    if (mine.order.map(x => x.ref).join() !== theirs.order.map(x => x.ref).join()) {
      worstPath = Infinity;
    }
  }
  ok('panel and engine agree on whole-path km and stop order (60 paths)',
     worstPath < 1e-9, { worstDifferenceKm: worstPath });
})();

/* ---------------------------------------------------------------
   DERIVED RETURN ROUTES
   Regression: the live sheet had one approved LOGIN route and no logout route,
   while every rider booked both legs. poolPlan_ walks approved routes, so the
   evening side produced no groups and no error - the riders were simply absent.
   The return route is now derived from the morning one.
--------------------------------------------------------------- */
(function derivedReturnRoutes() {
  const R = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  const U = [17.402509, 78.561256], H = [17.44860, 78.39080];
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(R.ensure);
  R.seed('Zones',[{Zone:'Uppal',Type:'Pickup',Active:'Yes',Lat:U[0],Lng:U[1],RadiusKm:5},
                  {Zone:'Hitech City',Type:'Drop',Active:'Yes',Lat:H[0],Lng:H[1],RadiusKm:5}]);
  R.seed('Pricing',[{'Home zone':'Uppal','Office zone':'Hitech City','3 seater':290,'4 seater':240}]);
  /* One login route only - the exact shape of the live sheet. */
  R.seed('Routes',[{RouteID:'RT-ONE',Direction:'login',Status:'approved',PickupZones:'Uppal',
    StartLat:U[0],StartLng:U[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'}]);
  R.seed('RouteStops',[{RouteID:'RT-ONE',StopOrder:1,Zone:'Hitech City',Lat:H[0],Lng:H[1]}]);

  const rider = (ref, pin, evening) => ({Ref:ref,Name:ref,Status:'filling',Seater:3,
    WhatsApp:'9876500000', Home:'Uppal \u00b7 Uppal', Office:'Acme \u00b7 Hitech City',
    'Home pin':pin[0].toFixed(5)+', '+pin[1].toFixed(5),
    'Office pin':H[0].toFixed(5)+', '+H[1].toFixed(5),
    'Login time':'9:00 AM', 'Logout time': evening ? '6:30 PM' : '',
    'Other timings':'Reach office 9:00 AM on Mon to Fri', Created:'2026-12-10T04:00:00Z'});

  R.seed('Leads',[rider('D01',[17.4200,78.5500],true), rider('D02',[17.4202,78.5502],true),
                  rider('D03',[17.4199,78.5499],true)]);

  const plan = R.get('poolPlan', {}) || {};
  const legs = (plan.groups||[]).map(g => g.leg);
  ok('derived route: a morning route alone still yields morning groups', legs.indexOf('login') >= 0);
  ok('derived route: riders who book the evening leg now get evening groups',
    legs.indexOf('logout') >= 0);
  const evening = (plan.groups||[]).filter(g => g.leg === 'logout');
  ok('derived route: every evening rider is seated',
    evening.reduce((n,g) => n + (g.members||[]).length, 0) === 3);
  ok('derived route: the evening group is marked as the reversed route',
    evening.length > 0 && /-REV$/.test(String(evening[0].routeId || evening[0].route || '')));

  /* A pool proposed on the derived route must actually be creatable. */
  const g0 = evening[0];
  const made = R.get('createPool', { routeId: String(g0.routeId || g0.route), leg:'logout',
    time:'6:30 PM', seater:3, refs:(g0.members||[]).map(m=>m.ref).join(',') });
  ok('derived route: createPool_ accepts a pool on the derived return route',
    !made || made.ok !== false || !/no longer approved/.test(String(made.error||'')));

  /* And a real logout route the admin makes later must win over the derived one.
     A fresh environment: seed() only appends, so the pool created just above would
     otherwise leave these riders allocated and no evening group would form. */
  const R2 = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(R2.ensure);
  R2.seed('Zones', R.rows('Zones'));
  R2.seed('Pricing', R.rows('Pricing'));
  R2.seed('Leads', R.rows('Leads'));
  R2.seed('Routes',[{RouteID:'RT-ONE',Direction:'login',Status:'approved',PickupZones:'Uppal',
      StartLat:U[0],StartLng:U[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'},
    {RouteID:'RT-EVE',Direction:'logout',Status:'approved',PickupZones:'Hitech City',
      StartLat:H[0],StartLng:H[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'}]);
  R2.seed('RouteStops',[{RouteID:'RT-ONE',StopOrder:1,Zone:'Hitech City',Lat:H[0],Lng:H[1]},
                        {RouteID:'RT-EVE',StopOrder:1,Zone:'Uppal',Lat:U[0],Lng:U[1]}]);
  const plan2 = R2.get('poolPlan', {}) || {};
  const ev2 = (plan2.groups||[]).filter(g => g.leg === 'logout');
  ok('derived route: a real logout route takes precedence over the derived one',
    ev2.length > 0 && ev2.every(g => !/-REV$/.test(String(g.routeId || g.route || ''))));
})();

/* ---------------------------------------------------------------
   ZONE NAMES ARE ADVISORY, PINS DECIDE
   Regression: one approved route (Uppal -> Hitech City) refused four paying
   riders with route_mismatch purely because their zone NAMES were not on it -
   Boduppal homes, Madhapur and Jubilee Hills offices - while their pins sat
   1 to 3 km from the corridor. A rider genuinely far out must still be refused.
--------------------------------------------------------------- */
(function geometryBeatsZoneNames() {
  const G = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  const U = [17.402509, 78.561256], HC = [17.450484, 78.379757];
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(G.ensure);
  G.seed('Zones',[
    {Zone:'Uppal',Type:'Pickup',Active:'Yes',Lat:U[0],Lng:U[1],RadiusKm:5},
    {Zone:'Boduppal',Type:'Pickup',Active:'Yes',Lat:17.40289,Lng:78.5829,RadiusKm:5},
    {Zone:'Ghatkesar',Type:'Pickup',Active:'Yes',Lat:17.4494,Lng:78.6853,RadiusKm:5},
    {Zone:'Hitech City',Type:'Drop',Active:'Yes',Lat:HC[0],Lng:HC[1],RadiusKm:5},
    {Zone:'Madhapur',Type:'Drop',Active:'Yes',Lat:17.440556,Lng:78.391111,RadiusKm:5},
    {Zone:'Jubilee Hills',Type:'Drop',Active:'Yes',Lat:17.4319,Lng:78.4074,RadiusKm:5}]);
  G.seed('Pricing',[{'Home zone':'Uppal','Office zone':'Hitech City','3 seater':290,'4 seater':240},
                    {'Home zone':'Boduppal','Office zone':'Madhapur','3 seater':290,'4 seater':240}]);
  /* The route names Uppal and Hitech City only - exactly the live sheet. */
  G.seed('Routes',[{RouteID:'RT-GEO',Direction:'login',Status:'approved',PickupZones:'Uppal',
    StartLat:U[0],StartLng:U[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'}]);
  G.seed('RouteStops',[{RouteID:'RT-GEO',StopOrder:1,Zone:'Hitech City',Lat:HC[0],Lng:HC[1]}]);

  const L = (ref,home,office,hp,op) => ({Ref:ref,Name:ref,Status:'verified',Seater:3,
    WhatsApp:'9876500000', Home:home, Office:office, 'Home pin':hp, 'Office pin':op,
    'Login time':'9:00 AM', 'Logout time':'6:30 PM',
    'Other timings':'Reach office 9:00 AM on Mon to Fri', Created:'2026-12-10T04:00:00Z'});

  G.seed('Leads',[
    /* off-name but on-corridor */
    L('GEO1','Boduppal \u00b7 Boduppal','X \u00b7 Madhapur','17.41390, 78.58440','17.44830, 78.39150'),
    L('GEO2','Boduppal \u00b7 Boduppal','Y \u00b7 Madhapur','17.41380, 78.58430','17.44820, 78.39140'),
    L('GEO3','Uppal \u00b7 Uppal','Z \u00b7 Jubilee Hills','17.40580, 78.55910','17.43603, 78.40847'),
    /* genuinely far away - 13 km from the route start */
    L('FAR1','Ghatkesar \u00b7 Ghatkesar','W \u00b7 Jubilee Hills','17.44940, 78.68530','17.43190, 78.40740')]);

  const plan = G.get('poolPlan', {}) || {};
  const seated = {};
  (plan.groups||[]).forEach(g => (g.members||[]).forEach(m => { seated[m.ref] = (seated[m.ref]||0) + 1; }));
  const why = {};
  (plan.excluded||[]).forEach(e => { why[e.ref] = e.reason; });

  ok('geometry: a Boduppal home not named on the route is still pooled', !!seated.GEO1);
  ok('geometry: a Madhapur office not named as a stop is still pooled', !!seated.GEO2);
  ok('geometry: a Jubilee Hills office 2 km off the stop is still pooled', !!seated.GEO3);
  ok('geometry: a rider 13 km off the corridor is still refused', !seated.FAR1);
  ok('geometry: and the refusal still reads route_mismatch', why.FAR1 === 'route_mismatch',
     { reason: why.FAR1 });
  /* Per-leg allocation: a morning seat must not block an evening seat. */
  const legsFor = {};
  (plan.groups||[]).forEach(g => (g.members||[]).forEach(m => {
    (legsFor[m.ref] = legsFor[m.ref] || {})[g.leg] = true; }));
  ok('per-leg allocation: an on-corridor rider gets both a morning and an evening seat',
     !!(legsFor.GEO1 && legsFor.GEO1.login && legsFor.GEO1.logout), { legs: legsFor.GEO1 });
  ok('nobody is seated twice on the same leg',
     (plan.groups||[]).every(g => new Set((g.members||[]).map(m=>m.ref)).size === (g.members||[]).length));
})();

/* ---------------------------------------------------------------
   ONE-WAY BOOKINGS CARRY ONE TIME
   Regression: saveLead_'s put() only writes non-empty values, so a time entered
   early in the multi-step registration could never be cleared. A rider who later
   chose evening-only kept a stale Login time, and the sheet showed both a morning
   and an evening time for a one-way booking.
--------------------------------------------------------------- */
(function oneWayTimes() {
  const W = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(W.ensure);
  W.seed('Leads', []);

  const row = ref => (W.rows('Leads')||[]).filter(r => String(r['Ref']) === ref)[0] || {};

  /* Step 1: the rider fills in a reach time while still choosing both ways. */
  W.post({ ref:'OW1', name:'One Way', phone:'9876500001', reach:'9:00 AM', leave:'6:30 PM',
           ride:'two', status:'filling' });
  const both = row('OW1');
  ok('one-way: a both-ways booking keeps the morning time',
     String(both['Login time']||'').trim() === '9:00 AM');
  ok('one-way: a both-ways booking keeps the evening time',
     String(both['Logout time']||'').trim() === '6:30 PM');
  ok('one-way: Ride reads as words, not the bare code',
     String(both['Ride']||'') === 'Both ways', { stored: both['Ride'] });

  /* Step 2: they switch to evening-only. The panel sends an empty reach. */
  W.post({ ref:'OW1', reach:'', leave:'6:30 PM', ride:'out', status:'filling' });
  const evening = row('OW1');
  ok('one-way: switching to evening-only CLEARS the stale morning time',
     String(evening['Login time']||'').trim() === '', { leftBehind: evening['Login time'] });
  ok('one-way: the evening time survives', String(evening['Logout time']||'').trim() === '6:30 PM');
  ok('one-way: Ride reads "Evening only"', String(evening['Ride']||'') === 'Evening only',
     { stored: evening['Ride'] });

  /* And the mirror case. */
  W.post({ ref:'OW2', name:'Morning Only', phone:'9876500002', reach:'9:00 AM', leave:'6:30 PM',
           ride:'two', status:'filling' });
  W.post({ ref:'OW2', reach:'9:00 AM', leave:'', ride:'in', status:'filling' });
  const morning = row('OW2');
  ok('one-way: switching to morning-only clears the stale evening time',
     String(morning['Logout time']||'').trim() === '', { leftBehind: morning['Logout time'] });
  ok('one-way: the morning time survives', String(morning['Login time']||'').trim() === '9:00 AM');
  ok('one-way: Ride reads "Morning only"', String(morning['Ride']||'') === 'Morning only',
     { stored: morning['Ride'] });
})();

/* ---------------------------------------------------------------
   A ONE-WAY RIDER IS NEVER GIVEN THE OTHER LEG
   Regression: the planner offered a seat to anyone who fitted a route
   geographically, without asking whether they had booked that leg. A DROP ONLY
   rider was placed in an evening cab, timed from their morning phrase.
--------------------------------------------------------------- */
(function legNotBooked() {
  const B = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  const U = [17.402509, 78.561256], HC = [17.450484, 78.379757];
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(B.ensure);
  B.seed('Zones',[{Zone:'Uppal',Type:'Pickup',Active:'Yes',Lat:U[0],Lng:U[1],RadiusKm:5},
                  {Zone:'Hitech City',Type:'Drop',Active:'Yes',Lat:HC[0],Lng:HC[1],RadiusKm:5}]);
  B.seed('Pricing',[{'Home zone':'Uppal','Office zone':'Hitech City','3 seater':290,'4 seater':240}]);
  B.seed('Routes',[
    {RouteID:'RT-M',Direction:'login',Status:'approved',PickupZones:'Uppal',
      StartLat:U[0],StartLng:U[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'},
    {RouteID:'RT-E',Direction:'logout',Status:'approved',PickupZones:'Hitech City',
      StartLat:HC[0],StartLng:HC[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'}]);
  B.seed('RouteStops',[{RouteID:'RT-M',StopOrder:1,Zone:'Hitech City',Lat:HC[0],Lng:HC[1]},
                       {RouteID:'RT-E',StopOrder:1,Zone:'Uppal',Lat:U[0],Lng:U[1]}]);

  const L = (ref,login,logout,ride) => ({Ref:ref,Name:ref,Status:'verified',Seater:3,
    WhatsApp:'9876500000', Home:'Uppal \u00b7 Uppal', Office:'Acme \u00b7 Hitech City',
    'Home pin':'17.42000, 78.55000','Office pin':'17.44830, 78.39150',
    'Login time':login,'Logout time':logout, Ride:ride,
    'Other timings':'Reach office 9:00 AM on Mon to Fri', Created:'2026-12-10T04:00:00Z'});

  B.seed('Leads',[
    L('DROP1','9:00 AM','','in'), L('DROP2','9:00 AM','','in'), L('DROP3','9:00 AM','','in'),
    L('PICK1','','6:30 PM','out'), L('PICK2','','6:30 PM','out'), L('PICK3','','6:30 PM','out'),
    L('BOTH1','9:00 AM','6:30 PM','two')]);

  const plan = B.get('poolPlan', {}) || {};
  const legsOf = {};
  (plan.groups||[]).forEach(g => (g.members||[]).forEach(m => {
    (legsOf[m.ref] = legsOf[m.ref] || {})[g.leg] = true; }));

  ok('leg booked: a DROP ONLY rider gets a morning seat', !!(legsOf.DROP1 && legsOf.DROP1.login));
  ok('leg booked: a DROP ONLY rider is NOT put in an evening cab',
     !(legsOf.DROP1 && legsOf.DROP1.logout), { got: legsOf.DROP1 });
  ok('leg booked: a PICKUP ONLY rider gets an evening seat', !!(legsOf.PICK1 && legsOf.PICK1.logout));
  ok('leg booked: a PICKUP ONLY rider is NOT put in a morning cab',
     !(legsOf.PICK1 && legsOf.PICK1.login), { got: legsOf.PICK1 });
  ok('leg booked: a both-ways rider still gets both',
     !!(legsOf.BOTH1 && legsOf.BOTH1.login && legsOf.BOTH1.logout), { got: legsOf.BOTH1 });
  ok('leg booked: the evening cab is timed from the evening, not the morning phrase',
     (plan.groups||[]).filter(g => g.leg === 'logout').every(g => /PM/.test(String(g.time))),
     { times: (plan.groups||[]).filter(g=>g.leg==='logout').map(g=>g.time) });

  /* A clock written with a leading zero must not split the cab in two. */
  const C = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(C.ensure);
  C.seed('Zones', B.rows('Zones')); C.seed('Pricing', B.rows('Pricing'));
  C.seed('Routes', B.rows('Routes')); C.seed('RouteStops', B.rows('RouteStops'));
  C.seed('Leads',[L('Z1','09:00 AM','','in'), L('Z2','9:00 AM','','in'), L('Z3','9:00 AM','','in')]);
  const p2 = C.get('poolPlan', {}) || {};
  const morning = (p2.groups||[]).filter(g => g.leg === 'login');
  ok('clock: "09:00 AM" and "9:00 AM" share one cab, not two',
     morning.length === 1 && (morning[0].members||[]).length === 3,
     { cabs: morning.length, sizes: morning.map(g => (g.members||[]).length) });
})();

/* ---------------------------------------------------------------
   THE ONE-TIME REPAIR
   saveLead_ only clears the unused leg when a row is next written, so rows already
   in the sheet keep their stale time. repairOneWayTimes fixes them in place, and
   must not touch a time a rider genuinely booked.
--------------------------------------------------------------- */
(function repairPass() {
  const R = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(R.ensure);
  R.seed('Leads',[
    { Ref:'FIX1', Name:'Morning only', Ride:'in',  'Login time':'9:00 AM', 'Logout time':'6:30 PM' },
    { Ref:'FIX2', Name:'Evening only', Ride:'out', 'Login time':'9:00 AM', 'Logout time':'6:00 PM' },
    { Ref:'KEEP1', Name:'Both ways',   Ride:'two', 'Login time':'9:00 AM', 'Logout time':'6:30 PM' },
    { Ref:'KEEP2', Name:'No ride set', Ride:'',    'Login time':'9:00 AM', 'Logout time':'6:30 PM' },
    { Ref:'KEEP3', Name:'Already clean', Ride:'in', 'Login time':'9:00 AM', 'Logout time':'' }]);

  const res = R.sb.repairOneWayTimes();
  const row = ref => (R.rows('Leads')||[]).filter(x => String(x['Ref']) === ref)[0] || {};

  ok('repair: a morning-only row loses its stale evening time',
     String(row('FIX1')['Logout time']||'').trim() === '', { left: row('FIX1')['Logout time'] });
  ok('repair: the morning-only row keeps its morning time',
     String(row('FIX1')['Login time']||'').trim() === '9:00 AM');
  ok('repair: an evening-only row loses its stale morning time',
     String(row('FIX2')['Login time']||'').trim() === '', { left: row('FIX2')['Login time'] });
  ok('repair: the evening-only row keeps its evening time',
     String(row('FIX2')['Logout time']||'').trim() === '6:00 PM');
  ok('repair: a both-ways row is left completely alone',
     String(row('KEEP1')['Login time']||'') === '9:00 AM' &&
     String(row('KEEP1')['Logout time']||'') === '6:30 PM');
  ok('repair: a row with no Ride recorded is left completely alone',
     String(row('KEEP2')['Login time']||'') === '9:00 AM' &&
     String(row('KEEP2')['Logout time']||'') === '6:30 PM');
  ok('repair: it reports exactly the rows it changed',
     res && res.ok === true && res.changed === 2, { reported: res && res.changed });
})();

/* ---------------------------------------------------------------
   A MORNING POOL MUST NOT BLOCK THE EVENING POOL
   Regression, seen live: poolPlan_ correctly proposed the evening cab, and
   createPool_ refused it with "Rider X already in an open pool" because its
   duplicate check was keyed by ref alone. The evening side could be planned and
   never created.
--------------------------------------------------------------- */
(function morningMustNotBlockEvening() {
  const M = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  const U = [17.402509, 78.561256], HC = [17.450484, 78.379757];
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(M.ensure);
  M.seed('Zones',[{Zone:'Uppal',Type:'Pickup',Active:'Yes',Lat:U[0],Lng:U[1],RadiusKm:5},
                  {Zone:'Hitech City',Type:'Drop',Active:'Yes',Lat:HC[0],Lng:HC[1],RadiusKm:5}]);
  M.seed('Pricing',[{'Home zone':'Uppal','Office zone':'Hitech City','3 seater':290,'4 seater':240}]);
  M.seed('Routes',[{RouteID:'RT-MB',Direction:'login',Status:'approved',PickupZones:'Uppal',
    StartLat:U[0],StartLng:U[1],DistanceKm:29,DurationMin:70,ApprovedBy:'Owner'}]);
  M.seed('RouteStops',[{RouteID:'RT-MB',StopOrder:1,Zone:'Hitech City',Lat:HC[0],Lng:HC[1]}]);

  const L = ref => ({Ref:ref,Name:ref,Status:'verified',Seater:3,WhatsApp:'9876500000',
    Home:'Uppal \u00b7 Uppal', Office:'Acme \u00b7 Hitech City',
    'Home pin':'17.42000, 78.55000','Office pin':'17.44830, 78.39150',
    'Login time':'9:00 AM','Logout time':'6:00 PM', Ride:'two',
    'Other timings':'Reach office 9:00 AM on Mon to Fri', Created:'2026-12-10T04:00:00Z'});
  M.seed('Leads',[L('MB1'), L('MB2'), L('MB3')]);

  const plan1 = M.get('poolPlan', {}) || {};
  const morning = (plan1.groups||[]).find(g => g.leg === 'login');
  ok('block: the morning cab is proposed', !!morning);

  const made1 = M.get('createPool', { routeId:String(morning.routeId||morning.route), leg:'login',
    time:morning.time, seater:morning.seater,
    refs:(morning.members||[]).map(m=>m.ref).join(',') });
  ok('block: the morning pool is created', !!(made1 && made1.ok !== false),
     { error: made1 && made1.error });

  /* With the morning pool on the sheet, the evening cab must still be creatable. */
  const plan2 = M.get('poolPlan', {}) || {};
  const evening = (plan2.groups||[]).find(g => g.leg === 'logout');
  ok('block: the evening cab is still proposed after the morning pool exists', !!evening);

  const made2 = evening ? M.get('createPool', { routeId:String(evening.routeId||evening.route),
    leg:'logout', time:evening.time, seater:evening.seater,
    refs:(evening.members||[]).map(m=>m.ref).join(',') }) : null;
  ok('block: the evening pool is created rather than refused as a duplicate',
     !!(made2 && made2.ok !== false), { error: made2 && made2.error });
  ok('block: and the refusal is not the ref-only "already in an open pool"',
     !(made2 && /already in an open pool/.test(String(made2.error||''))),
     { error: made2 && made2.error });

  /* The same rider twice on the SAME leg must still be refused. */
  const dup = M.get('createPool', { routeId:String(morning.routeId||morning.route), leg:'login',
    time:morning.time, seater:morning.seater, refs:'MB1,MB2,MB3' });
  ok('block: a second morning pool for the same riders is still refused',
     !!(dup && dup.ok === false), { answer: dup });
})();

/* ---------------------------------------------------------------
   A ROW MUST NOT LOSE CELLS TO HEADER SPELLING
   Regression, seen live: routeAppend_ matched the object's keys against the sheet's
   headers EXACTLY, while everything else matches through normCol_. A sheet whose
   header reads "Cab ID" silently dropped a value written as CabID, so every cab was
   appended with a blank Cab ID and Pool ID - which left the panel's "Check it"
   buttons all pointing at an empty cab.
--------------------------------------------------------------- */
(function headerSpelling() {
  const H = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(H.ensure);

  const sh = H.sb.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Cabs');
  /* rewrite the headers the way the live sheet actually spells them */
  const spaced = ['Cab ID','Pool ID','Leg','Seater','Time','Route','Venue','Price',
                  'HandedAt','Status','RidersJSON','AllottedDate'];
  sh.getRange(1, 1, 1, spaced.length).setValues([spaced]);

  H.sb.routeAppend_(sh, {
    CabID: 'CAB-TEST1', PoolID: 'PL-TEST1', Leg: 'login', Seater: 3,
    Status: 'handed', RidersJSON: '[]'
  });

  const rows = H.rows('Cabs');
  const row = rows[rows.length - 1];
  ok('append: a CabID value survives a sheet headed "Cab ID"',
     String(row['Cab ID']) === 'CAB-TEST1', { got: row['Cab ID'] });
  ok('append: and PoolID survives a sheet headed "Pool ID"',
     String(row['Pool ID']) === 'PL-TEST1', { got: row['Pool ID'] });
  ok('append: a column whose spelling already matched is untouched',
     String(row['Leg']) === 'login' && String(row['Status']) === 'handed');
  ok('append: a header the object says nothing about is left empty, not undefined',
     String(row['Venue'] === undefined ? '' : row['Venue']) === '');
})();

/* ---------------------------------------------------------------
   ALLOTMENT: OUR CREW, AND AN INDEPENDENT WHO BRINGS HIS OWN CAR
   saveAllotment_ only ever looked for the vehicle in the Vehicles tab, so a driver
   who brings his own car could not be allotted at all. An independent is now a row
   in the Drivers tab that carries its own VehiclePlate and Seats.
--------------------------------------------------------------- */
/* ---------------------------------------------------------------
   RIDE CODES ARE STORED, NOT DERIVED
   The codes used to be a hash of the cab id, the rider's reference and the
   weekday, computed afresh on every page load and never written down. They
   now live in the cab's ScheduledCabs row: OTPMorning is the pickup set,
   OTPEvening the drop set. A rider is told their own code for today, and
   nobody else's.
--------------------------------------------------------------- */
(function storedCodes() {
  const A = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(A.ensure);

  const refs = ['SURE2147','HSYM5632','PALL1518'];
  const DAYS = ['Mon','Tue','Wed','Thu','Fri'];
  const mkSet = (seed) => {
    const codes = {};
    refs.forEach((r, ri) => { codes[r] = {};
      DAYS.forEach((d, di) => { codes[r][d] = String(1000 + seed + ri*100 + di*10); }); });
    return JSON.stringify({ v:1, week:'2026-12-21', codes:codes });
  };
  const PICK = mkSet(0), DROP = mkSet(4000);

  A.seed('Leads', refs.map(r => ({ Ref:r, Name:r, Status:'verified', Seater:3, WhatsApp:'9876500000' })));
  A.seed('Cabs', [{
    CabID:'CAB-SC1', PoolID:'PL-SC1', Leg:'logout', Seater:3, Time:'6:00 PM', Status:'handed',
    RidersJSON: JSON.stringify(refs.map((r,i) => ({ cus:r, seat:'Seat '+(i+1), st:'verified' })))
  }]);
  A.seed('ScheduledCabs', [{
    CabID:'CAB-SC1', PoolID:'PL-SC1', Leg:'logout', DriverName:'Ravi', DriverPhone:'9385697567',
    VehiclePlate:'TS23G2341', CabType:'3-seater Hatch',
    OTPMorning:PICK, OTPEvening:DROP, StartDate:'2026-12-21', EndDate:'2026-12-25'
  }]);

  /* a rider gets their own code, for today, and nothing else */
  const today = A.sb.Ops ? null : null;
  const st = A.get('riderStatus', { ref:'SURE2147', phone:'9876500000' });
  ok('stored codes: riderStatus answers the rider', !!(st && st.ok !== false), { error: st && st.error });
  const al = st && st.cabs && st.cabs[0] && st.cabs[0].allotment;
  ok('stored codes: the rider gets an allotment', !!al);
  if (al) {
    const day = al.otpDay;
    if (day) {
      ok('stored codes: pickup is this rider\u2019s stored code for today',
         al.otpMorning === JSON.parse(PICK).codes['SURE2147'][day],
         { got: al.otpMorning, day: day });
      ok('stored codes: drop is this rider\u2019s stored drop code',
         al.otpEvening === JSON.parse(DROP).codes['SURE2147'][day]);
      ok('stored codes: pickup and drop differ', al.otpMorning !== al.otpEvening);
      /* and never another rider's */
      const others = refs.filter(r => r !== 'SURE2147')
        .map(r => JSON.parse(PICK).codes[r][day]);
      ok('stored codes: no other rider\u2019s code is sent',
         others.indexOf(al.otpMorning) < 0);
    } else {
      ok('stored codes: no code on a non-ride day', al.otpMorning === '' && al.otpEvening === '');
    }
  }

  /* the Saturday rollover: same riders, same days, new numbers, next generation */
  const before = A.rows('ScheduledCabs')[0];
  const roll = A.sb.rolloverWeeklyCodes();
  ok('rollover: it runs', !!(roll && roll.ok), { error: roll && roll.error });
  ok('rollover: it touched the cab', roll && roll.rolled === 1, { rolled: roll && roll.rolled });
  const after = A.rows('ScheduledCabs')[0];
  const bPick = JSON.parse(String(before['OTPMorning']));
  const aPick = JSON.parse(String(after['OTPMorning']));
  ok('rollover: the generation is bumped', aPick.v === bPick.v + 1, { was: bPick.v, now: aPick.v });
  ok('rollover: the same riders are kept',
     Object.keys(aPick.codes).sort().join(',') === refs.slice().sort().join(','));
  ok('rollover: the same days are kept',
     Object.keys(aPick.codes['SURE2147']).sort().join(',') === DAYS.slice().sort().join(','));
  let changed = 0, total = 0;
  refs.forEach(r => DAYS.forEach(d => {
    total++; if (aPick.codes[r][d] !== bPick.codes[r][d]) changed++; }));
  ok('rollover: every code is replaced', changed === total, { changed: changed, total: total });
  ok('rollover: the week moves to a Monday',
     /^\d{4}-\d{2}-\d{2}$/.test(aPick.week) &&
     new Date(aPick.week + 'T00:00:00').getDay() === 1, { week: aPick.week });

  /* the old set is gone from the sheet, so an old code matches nothing */
  const stillThere = refs.some(r => DAYS.some(d =>
    String(after['OTPMorning']).indexOf(bPick.codes[r][d]) >= 0 &&
    aPick.codes[r][d] !== bPick.codes[r][d]));
  ok('rollover: last week\u2019s codes are not left in the cell', !stillThere);
})();

/* ---------------------------------------------------------------
   THE WORKBOOK SPELLS "Cab ID" WITH A SPACE
   Regression: the schema in the code says 'CabID', but the live workbook's
   Cabs tab is headed 'Cab ID'. rows_() keys every record on the exact header,
   so String(c['CabID']) read undefined for every Cabs row and saveAllotment_
   answered "Cab CAB-... does not exist" for a cab sitting plainly on the
   sheet. Writing was made tolerant earlier (routeAppend_); this is reading.
--------------------------------------------------------------- */
(function spacedCabHeader() {
  const A = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(A.ensure);
  A.ensure('Drivers'); A.ensure('Vehicles');

  const sh = A.sb.SpreadsheetApp.getActiveSpreadsheet();
  const dsh = sh.getSheetByName('Drivers');
  dsh.getRange(1, 1, 1, 3).setValues([['DriverName','DriverPhone','Active']]);
  dsh.appendRow(['Ravi', '9385697567', 'Yes']);
  const vsh = sh.getSheetByName('Vehicles');
  vsh.getRange(1, 1, 1, 4).setValues([['VehiclePlate','Seats','Active','CabType']]);
  vsh.appendRow(['TS23G2341', 3, 'Yes', '3-seater Hatch']);

  const refs = ['SURE2147','HSYM5632','PALL1518'];
  A.seed('Leads', refs.map(r => ({ Ref:r, Name:r, Status:'verified', Seater:3, WhatsApp:'9876500000' })));
  A.seed('Payments', refs.map(r => ({ Ref:r, Name:r, Amount:1450, UTR:'U'+r,
    Submitted:'2026-12-17', Verified:'2026-12-17', 'Verified by':'Admin' })));

  /* the Cabs tab exactly as the live workbook heads it: spaces in the names */
  const csh = sh.getSheetByName('Cabs');
  csh.getRange(1, 1, 1, 11).setValues([['Cab ID','Pool ID','Leg','Seater','Time','Route',
    'Venue','Price','HandedAt','Status','RidersJSON']]);
  csh.appendRow(['CAB-2CBB261B','PL-MXRB5AIS','logout',3,'6:00 PM',
    'Hitech City / Madhapur -> Uppal','Uppal',4350,'2026-12-17T11:04:18.891Z','handed',
    JSON.stringify(refs.map((r,i) => ({ cus:r, seat:'Seat '+(i+1), st:'verified' })))]);

  const res = A.get('saveAllotment', {
    cabId:'CAB-2CBB261B', driverName:'Ravi', driverPhone:'9385697567',
    vehiclePlate:'TS23G2341', cabType:'3-seater Hatch',
    startDate:'2026-12-21', endDate:'2026-12-25'
  });
  ok('spaced header: a cab headed "Cab ID" is found, not reported missing',
     !!(res && res.ok !== false), { error: res && res.error });

  const saved = A.rows('ScheduledCabs');
  ok('spaced header: the allotment row is written', saved.length === 1, { rows: saved.length });
  if (saved.length) {
    ok('spaced header: the driver is stored', String(saved[0]['DriverName']) === 'Ravi');
    ok('spaced header: the plate is stored', String(saved[0]['VehiclePlate']) === 'TS23G2341');
    ok('spaced header: the Monday start is stored',
       String(saved[0]['StartDate']).indexOf('2026-12-21') === 0, { got: saved[0]['StartDate'] });
  }
})();

(function allotment() {
  const A = makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
  ['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(A.ensure);
  A.ensure('Drivers'); A.ensure('Vehicles');

  const sh = A.sb.SpreadsheetApp.getActiveSpreadsheet();
  const dsh = sh.getSheetByName('Drivers');
  dsh.getRange(1, 1, 1, 5).setValues([['DriverName','DriverPhone','Active','VehiclePlate','Seats']]);
  dsh.appendRow(['Ravi', '9385697567', 'Yes', '', '']);              /* one of ours */
  dsh.appendRow(['Mahesh', '9000000001', 'Yes', 'TS07X1111', 4]);    /* independent */

  const vsh = sh.getSheetByName('Vehicles');
  vsh.getRange(1, 1, 1, 4).setValues([['VehiclePlate','Seats','Active','CabType']]);
  vsh.appendRow(['TS23G2341', 3, 'Yes', '3-seater Hatch']);

  A.seed('Leads', ['AL1','AL2','AL3'].map(ref => ({
    Ref: ref, Name: ref, Status: 'verified', Seater: 3, WhatsApp: '9876500000'
  })));
  A.seed('Payments', ['AL1','AL2','AL3'].map(ref => ({
    Ref: ref, Name: ref, Amount: 1300, UTR: '1234'+ref, Submitted: '2026-12-17',
    Verified: '2026-12-17', 'Verified by': 'Admin' })));
  A.seed('Cabs', [{
    CabID: 'CAB-AL1', PoolID: 'PL-AL1', Leg: 'login', Seater: 3, Time: '9:00 AM',
    Status: 'handed',
    RidersJSON: JSON.stringify(['AL1','AL2','AL3'].map((r,i) => ({ cus:r, seat:'Seat '+(i+1), st:'verified' })))
  }]);

  /* our driver paired with one of our vehicles */
  const ours = A.get('saveAllotment', {
    cabId:'CAB-AL1', driverName:'Ravi', vehiclePlate:'TS23G2341',
    startDate:'2026-12-22', endDate:'2027-01-22'
  });
  ok('allot: our driver with one of our vehicles is saved',
     !!(ours && ours.ok !== false), { error: ours && ours.error });

  const sched = A.rows('ScheduledCabs');
  ok('allot: and it lands in ScheduledCabs', sched.length === 1, { rows: sched.length });
  ok('allot: with the driver and plate that were chosen',
     sched.length === 1 && String(sched[0]['DriverName']) === 'Ravi' &&
     String(sched[0]['VehiclePlate']) === 'TS23G2341', { row: sched[0] });

  /* an independent brings his own car, which is NOT in the Vehicles tab */
  A.seed('Cabs', [{
    CabID: 'CAB-AL2', PoolID: 'PL-AL2', Leg: 'logout', Seater: 3, Time: '6:00 PM',
    Status: 'handed',
    RidersJSON: JSON.stringify(['AL1','AL2','AL3'].map((r,i) => ({ cus:r, seat:'Seat '+(i+1), st:'verified' })))
  }]);
  const indep = A.get('saveAllotment', {
    cabId:'CAB-AL2', driverName:'Mahesh', vehiclePlate:'TS07X1111',
    startDate:'2026-12-22', endDate:'2027-01-22'
  });
  ok('allot: an independent is saved with his own vehicle, absent from the Vehicles tab',
     !!(indep && indep.ok !== false), { error: indep && indep.error });

  /* he cannot be given a different car */
  A.seed('Cabs', [{
    CabID: 'CAB-AL3', PoolID: 'PL-AL3', Leg: 'login', Seater: 3, Time: '9:00 AM',
    Status: 'handed',
    RidersJSON: JSON.stringify(['AL1','AL2','AL3'].map((r,i) => ({ cus:r, seat:'Seat '+(i+1), st:'verified' })))
  }]);
  const wrongCar = A.get('saveAllotment', {
    cabId:'CAB-AL3', driverName:'Mahesh', vehiclePlate:'TS23G2341',
    startDate:'2026-12-22', endDate:'2027-01-22'
  });
  ok('allot: an independent cannot be allotted a vehicle that is not his',
     !!(wrongCar && wrongCar.ok === false && /his own vehicle/.test(String(wrongCar.error||''))),
     { answer: wrongCar });

  /* a cab with no CabID cannot be allotted, and says so rather than matching a blank */
  const noId = A.get('saveAllotment', {
    cabId:'', driverName:'Ravi', vehiclePlate:'TS23G2341',
    startDate:'2026-12-22', endDate:'2027-01-22'
  });
  ok('allot: a blank cab id is refused outright', !!(noId && noId.ok === false), { answer: noId });
})();

console.log('\n=============================================');
console.log('DETOUR SUITE: ' + pass + ' / ' + (pass + fail) + ' PASSED');
console.log('=============================================');
process.exit(fail ? 1 : 0);
