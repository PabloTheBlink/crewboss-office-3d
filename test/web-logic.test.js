import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCESSORIES, BOARD_ASPECT, BOARD_TOP, ROOM_MIN_D, ROOM_MIN_W, ZONES_START_Z, appearanceOf, assignSeats, classifyRun,
  fitFontSize, fitPill, formatAgo, formatElapsed, frameBox, initialView, layoutLabels, layoutZones, nudgeClearOf, numberRuns,
  planZones, presentChildren, roomSize, selectPeople, signalPriority, signalsOf, viewAvoid, viewInsets, wallLayout, zoneNameOf,
  CEO_DESK_X, CEO_JACKETS, CEO_SLOT_Z, MAX_CEOS, SUITE_D, SUITE_W, ceoAgentSet, ceoLook, ceoPlacement,
  ceoHudLine, ceoLabelOf, directingText, selectCeos, wholeBox, windowZs,
  isTaskStale, projectNameOf, projectNamesOf,
  MAX_DUTY_MARKERS, dutyLastRunSummary, dutyMessageMeta, dutyStatusOf, formatDutyNextCheck,
  formatRelativeNext, isDutiesApiMissing, isDutyRunning, orderDutyMessages, selectSceneDuties, sortDuties,
  dotHudLabel, dotMessageMeta, dotPulseState, groupDutiesByDot, isDotsApiMissing, isDotThinking,
  isHomeDuty, splitDotResponsibilities,
} from '../web/logic.js';

const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const MIN = 60_000;

function run(id, extra = {}) {
  return {
    id, kind: 'agent', name: 'dev', status: 'running', dry_run: 0, started_at: iso(5 * MIN), ended_at: null, duration_ms: null, ...extra,
  };
}

test('presentChildren drops null, undefined and false (they printed as "null" in the HUD) and flattens', () => {
  assert.deepEqual(presentChildren([null, 'a', undefined, false, ['b', null, ['c']], 0, '']), ['a', 'b', 'c', 0, '']);
  assert.deepEqual(presentChildren(null), []);
  assert.deepEqual(presentChildren([null, null]), []);
});

test('classifyRun: only running runs are people; finished, dry and skipped runs are hidden', () => {
  assert.equal(classifyRun(run(1)), 'working');
  assert.equal(classifyRun(run(1, { dry_run: 1 })), 'hidden');
  for (const status of ['ok', 'issues', 'error', 'skipped']) {
    assert.equal(classifyRun(run(1, { status, ended_at: iso(MIN) })), 'hidden', status);
  }
  assert.equal(classifyRun(null), 'hidden');
});

test('numberRuns numbers the runs of a persona by order of start; a lone run has no number', () => {
  const runs = [
    run(30, { started_at: iso(1 * MIN) }),
    run(10, { started_at: iso(9 * MIN) }),
    run(20, { started_at: iso(4 * MIN) }),
    run(40, { name: 'qa', started_at: iso(2 * MIN) }),
    run(50, { kind: 'routine', name: 'dev', started_at: iso(2 * MIN) }),
  ];
  const numbers = numberRuns(runs);
  assert.deepEqual(numbers.get(10), { n: 1, count: 3, label: 'dev #1' });
  assert.deepEqual(numbers.get(20), { n: 2, count: 3, label: 'dev #2' });
  assert.deepEqual(numbers.get(30), { n: 3, count: 3, label: 'dev #3' });
  assert.deepEqual(numbers.get(40), { n: 1, count: 1, label: 'qa' });
  assert.deepEqual(numbers.get(50), { n: 1, count: 1, label: 'dev' }, 'a routine is another persona than an agent of the same name');
});

test('numberRuns breaks ties in the start time by id', () => {
  const same = iso(MIN);
  const numbers = numberRuns([run(8, { started_at: same }), run(7, { started_at: same })]);
  assert.equal(numbers.get(7).n, 1);
  assert.equal(numbers.get(8).n, 2);
});

test('selectPeople: one person per running run, oldest start first; finished and dry runs left out', () => {
  const runs = [
    run(1, { status: 'ok', started_at: iso(30 * MIN), ended_at: iso(25 * MIN) }),
    run(2, { status: 'error', started_at: iso(8 * MIN), ended_at: iso(6 * MIN) }),
    run(3, { started_at: iso(3 * MIN) }),
    run(4, { status: 'ok', started_at: iso(5 * MIN), ended_at: iso(1 * MIN) }),
    run(5, { dry_run: 1, started_at: iso(1 * MIN) }),
    run(6, { name: 'qa', started_at: iso(7 * MIN) }),
    run(7, { started_at: iso(4 * MIN) }),
  ];
  const people = selectPeople(runs);
  assert.deepEqual(people.map((p) => [p.run.id, p.state]), [[6, 'working'], [7, 'working'], [3, 'working']]);
  // Numbering counts only the running runs of the persona: 7 and 3 are dev #1 and dev #2.
  assert.deepEqual(people.map((p) => p.label), ['qa', 'dev #1', 'dev #2']);
  assert.deepEqual(selectPeople([run(1, { status: 'ok' }), run(2, { status: 'error' })]), []);
  assert.deepEqual(selectPeople([]), []);
});

test('selectPeople: the same agent running twice at once is two people, a lone one keeps its plain name', () => {
  const two = selectPeople([run(1, { started_at: iso(5 * MIN) }), run(2, { started_at: iso(2 * MIN) })]);
  assert.deepEqual(two.map((p) => p.label), ['dev #1', 'dev #2']);
  const one = selectPeople([run(1), run(2, { dry_run: 1 })]);
  assert.deepEqual(one.map((p) => p.label), ['dev']);
});

test('appearanceOf: same shirt, skin and hairstyle for a persona, different details per run', () => {
  const a = appearanceOf(run(1), 1, 3);
  const b = appearanceOf(run(2), 2, 3);
  const c = appearanceOf(run(3), 3, 3);
  assert.deepEqual(a.shirt, b.shirt);
  assert.equal(a.skin, c.skin);
  assert.equal(a.hairStyle, b.hairStyle);
  assert.equal(new Set([a.accessory, b.accessory, c.accessory]).size, ACCESSORIES.length);
  assert.notEqual(a.hairColor, b.hairColor);
  // A lone run has no accessory; another persona has another shirt.
  assert.equal(appearanceOf(run(1), 1, 1).accessory, 'none');
  assert.notDeepEqual(appearanceOf(run(1, { name: 'reviewer' }), 1, 1).shirt, a.shirt);
  // Deterministic.
  assert.deepEqual(appearanceOf(run(1), 1, 3), a);
});

test('appearanceOf: routines wear a vest over a plain shirt, agents do not', () => {
  const routine = appearanceOf(run(1, { kind: 'routine', name: 'deps-audit' }), 1, 1);
  assert.ok(routine.vest);
  assert.equal(routine.shirt.s, 0);
  assert.equal(appearanceOf(run(1), 1, 1).vest, null);
});

test('formatElapsed gives mm:ss and keeps counting minutes; bad values give --:--', () => {
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(59_999), '00:59');
  assert.equal(formatElapsed(61_000), '01:01');
  assert.equal(formatElapsed(75 * MIN + 3000), '75:03');
  assert.equal(formatElapsed(-5000), '00:00');
  assert.equal(formatElapsed(Number.NaN), '--:--');
  assert.equal(formatElapsed(undefined), '--:--');
});

test('formatAgo', () => {
  assert.equal(formatAgo(10_000), 'just now');
  assert.equal(formatAgo(4 * MIN + 5000), '4 min ago');
  assert.equal(formatAgo(Number.NaN), '');
});

test('isTaskStale: only in-progress tasks older than two days are stale; missing or invalid dates are not', () => {
  const now = NOW;
  assert.equal(isTaskStale({ status: 'in_progress', updated_at: new Date(now - 2 * 24 * 60 * 60 * 1000 - 1).toISOString() }, now), true);
  assert.equal(isTaskStale({ status: 'in_progress', updated_at: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString() }, now), false);
  assert.equal(isTaskStale({ status: 'in_progress', updated_at: iso(1) }, now), false);
  assert.equal(isTaskStale({ status: 'in_progress' }, now), false);
  assert.equal(isTaskStale({ status: 'in_progress', updated_at: 'not a date' }, now), false);
  assert.equal(isTaskStale({ status: 'open', updated_at: iso(4 * 24 * 60 * 60 * 1000) }, now), false);
  assert.equal(isTaskStale({ status: 'done', updated_at: iso(4 * 24 * 60 * 60 * 1000) }, now), false);
});

test('projectNameOf resolves API names and record project_name, with the ID as fallback', () => {
  const names = projectNamesOf([{ id: 'p-1', name: 'Crewboss' }, { id: 2, name: 'Office' }]);
  assert.deepEqual([...names], [['p-1', 'Crewboss'], ['2', 'Office']]);
  assert.equal(projectNameOf('p-1', names), 'Crewboss');
  assert.equal(projectNameOf(2, names), 'Office');
  assert.equal(projectNameOf('p-1', names, 'Preferred name'), 'Preferred name');
  assert.equal(projectNameOf('unknown', names), 'unknown');
  assert.equal(projectNameOf(null, names), 'workspace');
});

test('layoutLabels hides the lower-priority label of an overlapping pair and keeps the rest', () => {
  const items = [
    { id: 'person', x: 100, y: 100, w: 200, h: 60, priority: 20 },
    { id: 'sign', x: 150, y: 110, w: 260, h: 80, priority: 100 },
    { id: 'far', x: 800, y: 400, w: 200, h: 60, priority: 20 },
  ];
  assert.deepEqual([...layoutLabels(items)].sort(), ['far', 'sign']);
  // Rectangles with a gap between them do not overlap, unless the required gap is larger.
  const apart = [
    { id: 'a', x: 0, y: 0, w: 100, h: 50, priority: 1 },
    { id: 'b', x: 120, y: 0, w: 100, h: 50, priority: 1 },
  ];
  assert.equal(layoutLabels(apart).size, 2);
  assert.equal(layoutLabels(apart, 30).size, 1);
});

test('layoutLabels: equal priority keeps the first one; a chain of overlaps keeps every other label', () => {
  const items = [
    { id: 1, x: 0, y: 0, w: 100, h: 50, priority: 5 },
    { id: 2, x: 60, y: 0, w: 100, h: 50, priority: 5 },
    { id: 3, x: 120, y: 0, w: 100, h: 50, priority: 5 },
  ];
  assert.deepEqual([...layoutLabels(items)], [1, 3]);
  assert.equal(layoutLabels([]).size, 0);
});

test('assignSeats keeps the desk of whoever already had one and fills the lowest free ones', () => {
  const first = assignSeats(new Map(), ['a', 'b', 'c']);
  assert.deepEqual([...first.seats], [['a', 0], ['b', 1], ['c', 2]]);
  assert.equal(first.count, 4, 'desks come in pairs');
  const second = assignSeats(first.seats, ['c', 'd', 'a']);
  assert.equal(second.seats.get('a'), 0);
  assert.equal(second.seats.get('c'), 2);
  assert.equal(second.seats.get('d'), 1, 'the desk left by b');
  assert.equal(second.count, 4);
});

test('assignSeats: an empty zone has the minimum, and the zone grows with its people', () => {
  assert.deepEqual(assignSeats(new Map(), []), { seats: new Map(), count: 2 });
  const ids = Array.from({ length: 5 }, (_, i) => `r${i}`);
  assert.equal(assignSeats(new Map(), ids).count, 6);
  assert.equal(assignSeats(new Map(), ['x'], 4).count, 4);
});

test('layoutZones puts zones in centred rows and reports the extent', () => {
  const zone = (key, depth = 8) => ({ key, width: 10, depth });
  const one = layoutZones([zone('a')]);
  assert.deepEqual(one.positions.get('a'), { x: 0, z: 4 });
  assert.equal(one.width, 10);
  assert.equal(one.depth, 12);

  const three = layoutZones([zone('a'), zone('b'), zone('c')]);
  assert.deepEqual([...three.positions.values()].map((p) => p.x), [-11.5, 0, 11.5]);
  assert.equal(three.width, 33);

  // 4 zones of 10 plus 3 gaps of 1.5 are 44.5 wide: they fit in 45 but not in 44. The fifth starts a second row, centred, after the tallest of the first.
  const five = layoutZones([zone('a', 8), zone('b', 12), zone('c'), zone('d'), zone('e')], { maxRowWidth: 45 });
  assert.equal(five.positions.get('d').z, 4);
  assert.equal(five.positions.get('e').z, 4 + 12 + 1.5);
  assert.equal(five.positions.get('e').x, 0);
  assert.equal(five.depth, 4 + 12 + 1.5 + 8);
  assert.equal(layoutZones([]).positions.size, 0);
});

test('layoutZones: four zones do not fit a row of 44 (44.5 needed): the fourth goes to a second row', () => {
  const four = layoutZones(['a', 'b', 'c', 'd'].map((key) => ({ key, width: 10, depth: 8 })), { maxRowWidth: 44 });
  assert.equal(four.positions.get('d').z, 4 + 8 + 1.5);
  assert.equal(four.width, 33);
});

test('layoutLabels: nothing is drawn under a blocker rectangle (HUD, side panel)', () => {
  const items = [
    { id: 'under', x: 100, y: 50, w: 100, h: 40, priority: 99 },
    { id: 'edge', x: 260, y: 50, w: 100, h: 40, priority: 1 },
    { id: 'clear', x: 500, y: 300, w: 100, h: 40, priority: 1 },
  ];
  const hud = { x0: 0, y0: 0, x1: 200, y1: 120 };
  assert.deepEqual([...layoutLabels(items, 4, [hud])].sort(), ['clear', 'edge']);
  assert.equal(layoutLabels(items, 4, []).size, 3);
});

test('roomSize fits the room to the zones, with a reasonable minimum', () => {
  assert.deepEqual(roomSize({ width: 0, depth: 4 }), { w: ROOM_MIN_W, d: ROOM_MIN_D });
  const two = roomSize(layoutZones([{ key: 'a', width: 10, depth: 8 }, { key: 'b', width: 10, depth: 8 }]));
  assert.deepEqual(two, { w: ROOM_MIN_W, d: ROOM_MIN_D }, 'two zones fit the minimum room');
  const six = roomSize(layoutZones(Array.from({ length: 6 }, (_, i) => ({ key: `z${i}`, width: 20, depth: 8 }))));
  assert.ok(six.w > ROOM_MIN_W && six.d > ROOM_MIN_D, 'more zones, bigger room');
  assert.equal(six.w, 42 + 8, 'two zones per row (three do not fit 44) plus the side margins');
  assert.deepEqual(roomSize(undefined), { w: ROOM_MIN_W, d: ROOM_MIN_D });
});

test('wallLayout: back-wall furniture side by side, inside the wall, whiteboard keeps its post-it columns', () => {
  for (const w of [ROOM_MIN_W, 40, 52.5, 80]) {
    const l = wallLayout(w);
    const spans = [
      [l.calendar.x - l.calendar.w / 2, l.calendar.x + l.calendar.w / 2],
      [l.board.x - l.board.w / 2, l.board.x + l.board.w / 2],
      [l.cabinet.x - 0.7, l.cabinet.x + 0.7],
      [l.rack.x - 0.8, l.rack.x + 0.8],
    ];
    assert.ok(spans[0][0] >= -w / 2 && spans[3][1] <= w / 2, `inside the wall at w=${w}`);
    for (let i = 1; i < spans.length; i += 1) assert.ok(spans[i][0] > spans[i - 1][1], `no overlap at w=${w}`);
    assert.ok(l.perRow >= 4 && l.perRow <= 6, `post-its per row at w=${w}`);
  }
  assert.ok(Math.abs(wallLayout(30).board.w - (30 - 17.2)) < 1e-9, 'the board takes what is left');
  assert.equal(wallLayout(80).board.w, 19);
  assert.equal(wallLayout(80).perRow, 5);
});

test('wallLayout: the whiteboard is proportioned to the wall, hangs below its top edge and holds 3 rows of post-its', () => {
  for (const w of [ROOM_MIN_W, 40, 52.5, 80]) {
    const { board } = wallLayout(w);
    assert.ok(Math.abs(board.w / board.h - BOARD_ASPECT) < 1e-9, 'keeps the proportions of its header');
    const top = board.y + board.h / 2 + 0.15; // with the frame
    assert.ok(Math.abs(top - (BOARD_TOP + 0.15)) < 1e-9);
    assert.ok(top < 8 - 1.5, `well under the top of the 8 high wall at w=${w}`);
    assert.ok(board.y - board.h / 2 - 0.15 > 1, 'clear of the floor');
    // header + 3 rows of post-its (first centre 1.15 from the top, pitch 1.2, 0.9 high) fit inside
    assert.ok(1.15 + 2 * 1.2 + 0.45 < board.h, `3 rows fit at w=${w}`);
  }
  assert.ok(Math.abs(wallLayout(80).board.h - 19 / 4.4) < 1e-9);
});

test('fitPill sizes the pill to the measured text with padding on both sides', () => {
  assert.deepEqual(fitPill(100), { width: 148, textX: 24 });
  assert.deepEqual(fitPill(100, { pad: 10 }), { width: 120, textX: 10 });
  assert.deepEqual(fitPill(20, { minWidth: 80 }), { width: 80, textX: 30 });
  assert.deepEqual(fitPill(100.2), { width: 149, textX: 24 });
});

test('fitFontSize shrinks until the text fits, and reports when even the minimum does not', () => {
  const measure = (text, px) => text.length * px * 0.5;
  assert.deepEqual(fitFontSize(measure, 'abcd', 200, 70, 30), { px: 70, fits: true });
  assert.deepEqual(fitFontSize(measure, 'a'.repeat(10), 200, 70, 30), { px: 40, fits: true });
  assert.deepEqual(fitFontSize(measure, 'a'.repeat(40), 200, 70, 30), { px: 30, fits: false });
});

test('frameBox centres the box, looks from the front and above, and backs off for wider boxes', () => {
  const small = { minX: -5, maxX: 5, minZ: 4, maxZ: 12, height: 3.4 };
  const f = frameBox(small, { fov: 45, aspect: 1.6 });
  assert.ok(Math.abs(f.target.x) < 1e-9, 'a symmetric box is centred sideways');
  assert.ok(f.target.z > 4 && f.target.z < 12, 'the target is over the box');
  assert.ok(f.position.z > f.target.z, 'in front');
  assert.ok(f.position.y > f.target.y, 'above');
  assert.ok(Math.abs(f.position.x) < 1e-9);

  const wide = frameBox({ ...small, minX: -20, maxX: 20 }, { fov: 45, aspect: 1.6 });
  assert.ok(wide.distance > f.distance);
  const narrow = frameBox(small, { fov: 45, aspect: 0.6 });
  assert.ok(narrow.distance > f.distance, 'a narrow window needs more distance');
  const deep = frameBox({ ...small, maxZ: 40 }, { fov: 45, aspect: 1.6 });
  assert.ok(deep.distance > f.distance);
  // The box fits horizontally in the view at the target distance.
  const halfWidthAtTarget = f.distance * Math.tan((45 * Math.PI) / 360) * 1.6;
  assert.ok(halfWidthAtTarget >= 5);
});

/** Project a world point with the camera frameBox returned: NDC x and y, or null if behind. */
function project(f, [x, y, z], { fov, aspect }) {
  const dir = { x: f.target.x - f.position.x, y: f.target.y - f.position.y, z: f.target.z - f.position.z };
  const len = Math.hypot(dir.x, dir.y, dir.z);
  const fw = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
  const up = { x: 0, y: -fw.z, z: fw.y }; // perpendicular to forward, in the YZ plane, pointing up
  const upLen = Math.hypot(up.y, up.z);
  const v = { x: x - f.position.x, y: y - f.position.y, z: z - f.position.z };
  const depth = v.x * fw.x + v.y * fw.y + v.z * fw.z;
  if (depth <= 0) return null;
  const tanV = Math.tan((fov * Math.PI) / 360);
  return {
    x: v.x / depth / (tanV * aspect),
    y: (v.y * up.y / upLen + v.z * up.z / upLen) / depth / tanV,
  };
}

test('frameBox on the whole room (44 x 16, walls 8 high): the room fills the free part of the view, even with the HUD on the left', () => {
  const room = { minX: -22.4, maxX: 22.4, minZ: -0.4, maxZ: 16, height: 8 };
  const view = { fov: 45, aspect: 1.8 };
  const corners = [];
  for (const x of [-22.4, 22.4]) for (const z of [-0.4, 16]) for (const y of [0, 8]) corners.push([x, y, z]);
  const extent = (f) => {
    const ps = corners.map((c) => project(f, c, view));
    const xs = ps.map((p) => p.x);
    const ys = ps.map((p) => p.y);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };

  const plain = frameBox(room, view);
  assert.ok(plain.position.z > plain.target.z && plain.position.y > plain.target.y);
  const e = extent(plain);
  for (const v of [e.x0, e.x1, e.y0, e.y1]) assert.ok(Math.abs(v) <= 0.97 + 1e-6, `every corner inside the view: ${JSON.stringify(e)}`);
  const fill = Math.max((e.x1 - e.x0) / 2, (e.y1 - e.y0) / 2);
  assert.ok(fill > 0.93, `the room fills the view along its limiting axis (${fill.toFixed(3)})`);
  assert.ok(Math.abs((e.x0 + e.x1) / 2) < 0.02 && Math.abs((e.y0 + e.y1) / 2) < 0.02, 'and it is centred');

  // With a 300 px HUD on a 1400 px wide view the room fills the free 78 % and is centred there.
  const insets = viewInsets([{ x0: 6, x1: 306 }], 1400);
  assert.ok(Math.abs(insets.left - 306 / 1400) < 1e-12 && insets.right === 0);
  const withHud = frameBox(room, { ...view, insetLeft: insets.left });
  const h = extent(withHud);
  const freeMin = -1 + 2 * insets.left;
  assert.ok(h.x0 >= freeMin - 1e-6 && h.x1 <= 1 + 1e-6, `clear of the HUD: ${JSON.stringify(h)}`);
  assert.ok(Math.abs(h.y0) <= 1 && Math.abs(h.y1) <= 1);
  const freeFill = Math.max((h.x1 - h.x0) / (1 - freeMin), (h.y1 - h.y0) / 2);
  assert.ok(freeFill > 0.93, `it fills what the HUD leaves (${freeFill.toFixed(3)})`);
  assert.ok(Math.abs((h.x0 + h.x1) / 2 - (freeMin + 1) / 2) < 0.03, 'centred in the free part');
  assert.ok(withHud.target.x < 0, 'the view moves left so the room appears to the right of the HUD');
  // A tall narrow window needs more distance than a wide one.
  assert.ok(frameBox(room, { fov: 45, aspect: 0.7 }).distance > plain.distance);
});

test('frameBox: the whole room takes most of the window (at least 75 % of its height or width) on typical screens', () => {
  const room = { minX: -22.4, maxX: 22.4, minZ: -0.4, maxZ: 22, height: 8 };
  for (const aspect of [1.3, 1.78, 2.2]) {
    const view = { fov: 45, aspect };
    const f = frameBox(room, view);
    const ps = [];
    for (const x of [room.minX, room.maxX]) for (const z of [room.minZ, room.maxZ]) for (const y of [0, 8]) ps.push(project(f, [x, y, z], view));
    const w = Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x));
    const hh = Math.max(...ps.map((p) => p.y)) - Math.min(...ps.map((p) => p.y));
    assert.ok(Math.max(w, hh) / 2 >= 0.75, `aspect ${aspect}: ${w.toFixed(2)} x ${hh.toFixed(2)} of 2`);
  }
});

test('viewInsets: overlays in the left half cover the left, the rest the right; each side is capped', () => {
  assert.deepEqual(viewInsets([], 1000), { left: 0, right: 0 });
  assert.deepEqual(viewInsets([{ x0: 0, x1: 250 }, { x0: 700, x1: 1000 }], 1000), { left: 0.25, right: 0.3 });
  assert.deepEqual(viewInsets([{ x0: 0, x1: 240 }], 500), { left: 0.45, right: 0 });
  assert.deepEqual(viewInsets([{ x0: 0, x1: 100 }], 0), { left: 0, right: 0 });
  assert.deepEqual(viewInsets([{ x0: 8, x1: 382 }], 390), { left: 0, right: 0 }, 'a bar across a phone is not a side');
});

test('frameBox with an azimuth: looks from the front-left, every corner inside the free view, as close as it fits', () => {
  const box = { minX: -16, maxX: 16, minZ: 8, maxZ: 18, height: 3.4 };
  const fov = 45;
  const aspect = 1600 / 900;
  const opts = { fov, aspect, elevation: 0.7, azimuth: -0.5, margin: 0, insetLeft: 0.2, pad: 0 };
  const f = frameBox(box, opts);
  assert.ok(f.position.x < f.target.x && f.position.z > f.target.z && f.position.y > f.target.y, 'front-left and above');
  // Project the corners with a camera basis built from position and target (up = world up).
  const fw = [f.target.x - f.position.x, f.target.y - f.position.y, f.target.z - f.position.z];
  const n = Math.hypot(...fw);
  const F = fw.map((v) => v / n);
  const R = [-F[2], 0, F[0]].map((v, _, a) => v / Math.hypot(a[0], a[2]));
  const U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
  const tanV = Math.tan((fov * Math.PI) / 360);
  const xs = [];
  const ys = [];
  for (const x of [box.minX, box.maxX]) for (const z of [box.minZ, box.maxZ]) for (const y of [0, box.height]) {
    const d = [x - f.position.x, y - f.position.y, z - f.position.z];
    const depth = d[0] * F[0] + d[1] * F[1] + d[2] * F[2];
    xs.push((d[0] * R[0] + d[2] * R[2]) / depth / (tanV * aspect));
    ys.push((d[0] * U[0] + d[1] * U[1] + d[2] * U[2]) / depth / tanV);
  }
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  assert.ok(x0 >= -0.6 - 1e-6 && x1 <= 1 + 1e-6, `clear of the HUD: ${x0.toFixed(3)}..${x1.toFixed(3)}`);
  assert.ok(Math.min(...ys) >= -1 - 1e-6 && Math.max(...ys) <= 1 + 1e-6);
  assert.ok(x1 - x0 > 1.55 || Math.max(...ys) - Math.min(...ys) > 1.95, 'it fills the limiting axis');
  assert.deepEqual(frameBox(box, { fov, aspect }), frameBox(box, { fov, aspect, azimuth: 0 }), 'azimuth 0 is the front view');

  // alignTop: a wide box sits against the top of the view; the spare height is below it.
  const office = { minX: -11, maxX: 22, minZ: 0, maxZ: 27.2, height: 5.6 };
  const top = frameBox(office, { ...opts, alignTop: true });
  const ndcY = (f, [x, y, z]) => {
    const g = [f.target.x - f.position.x, f.target.y - f.position.y, f.target.z - f.position.z];
    const m = Math.hypot(...g);
    const Fw = g.map((v) => v / m);
    const Rw = [-Fw[2], 0, Fw[0]].map((v, _, a) => v / Math.hypot(a[0], a[2]));
    const Uw = [Rw[1] * Fw[2] - Rw[2] * Fw[1], Rw[2] * Fw[0] - Rw[0] * Fw[2], Rw[0] * Fw[1] - Rw[1] * Fw[0]];
    const d = [x - f.position.x, y - f.position.y, z - f.position.z];
    return (d[0] * Uw[0] + d[1] * Uw[1] + d[2] * Uw[2]) / (d[0] * Fw[0] + d[1] * Fw[1] + d[2] * Fw[2]) / tanV;
  };
  const tops = [];
  for (const x of [office.minX, office.maxX]) for (const z of [office.minZ, office.maxZ]) for (const y of [0, office.height]) tops.push(ndcY(top, [x, y, z]));
  assert.ok(Math.abs(Math.max(...tops) - 1) < 0.01, `top edge at the top: ${Math.max(...tops).toFixed(3)} .. ${Math.min(...tops).toFixed(3)}`);
});

test('signalsOf: a question or blocked notice waits for an answer, a note is brief', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const at = (s) => new Date(now - s * 1000).toISOString();
  const ev = (id, run, kind, direction = 'out', ago = 5) => ({ id, run_id: run, kind, direction, at: at(ago), message: `${kind} ${id}` });
  const s = signalsOf([
    ev(1, 1, 'started'),
    ev(2, 1, 'question', 'out', 600),
    ev(3, 2, 'blocked'),
    ev(4, 2, 'reply', 'in'),
    ev(5, 3, 'note', 'out', 5),
    ev(6, 4, 'note', 'out', 60),
    ev(8, 5, 'note', 'out', 3),
    ev(7, 5, 'question', 'out', 9),
  ], now);
  assert.deepEqual(s.get(1), { kind: 'question', message: 'question 2', id: 2 }, 'still waiting, however old');
  assert.equal(s.has(2), false, 'answered');
  assert.equal(s.get(3).kind, 'note', 'a fresh note');
  assert.equal(s.has(4), false, 'an old note is gone');
  assert.equal(s.get(5).kind, 'question', 'a note does not hide a pending question');
  assert.equal(signalsOf(null, now).size, 0);
});

test('signalPriority ranks pending questions and blockers above notes and regular labels', () => {
  assert.ok(signalPriority({ kind: 'question' }) > signalPriority({ kind: 'note' }));
  assert.equal(signalPriority({ kind: 'blocked' }), signalPriority({ kind: 'question' }));
  assert.ok(signalPriority({ kind: 'note' }) > signalPriority(null));
});

test('nudgeClearOf lifts a bubble above an overlapping zone sign, drops below if clipped at top, and clamps x', () => {
  const sign = { x0: 100, y0: 200, x1: 300, y1: 240 };
  // Clear already: stays put.
  assert.deepEqual(nudgeClearOf({ x: 200, y: 120, w: 120, h: 40 }, [sign]), { x: 200, y: 120 });
  // Overlaps sign: lifted above sign.y0 - gap - h/2 = 200 - 6 - 20 = 174.
  assert.deepEqual(nudgeClearOf({ x: 200, y: 215, w: 120, h: 40 }, [sign]), { x: 200, y: 174 });
  // Sign too close to top (minY = 60): cannot lift above, drops below sign.y1 + gap + h/2 = 100 + 6 + 20 = 126.
  const highSign = { x0: 100, y0: 65, x1: 300, y1: 100 };
  assert.deepEqual(nudgeClearOf({ x: 200, y: 80, w: 120, h: 40 }, [highSign], { minY: 60, maxY: 600 }), { x: 200, y: 126 });
  // Clamps x within viewport [pad + w/2, maxX - pad - w/2].
  assert.deepEqual(nudgeClearOf({ x: 380, y: 300, w: 120, h: 40 }, [], { maxX: 390, pad: 8 }), { x: 322, y: 300 });
  assert.deepEqual(nudgeClearOf({ x: 10, y: 300, w: 120, h: 40 }, [], { maxX: 390, pad: 8 }), { x: 68, y: 300 });
});

test('initialView: the busy zones if somebody works, the whole room otherwise', () => {
  assert.equal(initialView(0), 'all');
  assert.equal(initialView(1), 'busy');
  assert.equal(initialView(5), 'busy');
});

test('zoneNameOf: the project of a routine, the repository of an agent, workspace when unknown', () => {
  const projects = new Map([['audit', 'isquadapi']]);
  assert.equal(zoneNameOf({ kind: 'routine', name: 'audit', repo: 'x' }, projects), 'isquadapi');
  assert.equal(zoneNameOf({ kind: 'routine', name: 'gone', repo: 'foreman' }, projects), 'foreman');
  assert.equal(zoneNameOf({ kind: 'agent', name: 'dev', repo: 'foreman' }, projects), 'foreman');
  assert.equal(zoneNameOf({ kind: 'agent', name: 'dev', repo: null }), 'workspace');
});

test('zoneNameOf uses the project display name for routine and repository IDs', () => {
  const projects = new Map([['project-id', 'Friendly project']]);
  assert.equal(zoneNameOf({ kind: 'routine', name: 'audit', repo: 'x' }, new Map([['audit', 'project-id']]), projects), 'Friendly project');
  assert.equal(zoneNameOf({ kind: 'agent', name: 'dev', repo: 'project-id' }, new Map(), projects), 'Friendly project');
  assert.equal(zoneNameOf({ kind: 'agent', name: 'dev', repo: 'unknown-id' }, new Map(), projects), 'unknown-id');
});

test('planZones: one zone per repository in the history and per routine project, alphabetical, stable between polls', () => {
  const routines = [{ name: 'audit', project: 'isquadapi' }, { name: 'deps', project: 'Foreman' }];
  const busy = [
    run('1', { repo: 'foreman' }),
    run('2', { repo: 'bal_isquad', status: 'ok', ended_at: iso(MIN) }),
    run('3', { repo: 'isquadapi', status: 'error', ended_at: iso(MIN) }),
  ];
  const names = (plan) => plan.zones.map((z) => z.name);
  const first = planZones({ runs: busy, routines });
  assert.deepEqual(names(first), ['bal_isquad', 'Foreman', 'isquadapi'], 'sorted by lowercase key; the first spelling seen is kept');
  assert.deepEqual(first.zones.map((z) => z.key), ['bal_isquad', 'foreman', 'isquadapi']);
  assert.equal(first.hidden, 0);

  // The foreman agent finishes: the zone is still there, with the same neighbours in the same order.
  const done = busy.map((r) => (r.id === '1' ? { ...r, status: 'ok', ended_at: iso(1) } : r));
  assert.deepEqual(planZones({ runs: done, routines }), first);
  // Same set in another order of runs: same result (nothing jumps between polls).
  assert.deepEqual(planZones({ runs: [...busy].reverse(), routines }), first);
  // Dry and skipped runs count as history too.
  assert.deepEqual(names(planZones({ runs: [run('9', { repo: 'zeta', status: 'skipped', dry_run: 1 })] })), ['zeta']);
  // A zone seen before stays even when its runs fall out of the loaded history.
  assert.deepEqual(names(planZones({ runs: [], routines: [], sticky: ['foreman', 'isquadapi'] })), ['foreman', 'isquadapi']);
  // Nothing at all: no zones, no crash.
  assert.deepEqual(planZones({}), { zones: [], hidden: 0 });
  assert.deepEqual(names(planZones({ runs: [run('4', { repo: null })] })), ['workspace']);
});

test('planZones: over the cap, zones with people win, the rest go alphabetically, and the result stays sorted', () => {
  const runs = ['a', 'b', 'c', 'd', 'e'].map((repo, i) => run(String(i), { repo, status: 'ok', ended_at: iso(MIN) }));
  runs.push(run('w', { repo: 'e' })); // e is busy
  const plan = planZones({ runs, max: 3 });
  assert.deepEqual(plan.zones.map((z) => z.key), ['a', 'b', 'e']);
  assert.equal(plan.hidden, 2);
  assert.deepEqual(planZones({ runs, max: 5 }).zones.map((z) => z.key), ['a', 'b', 'c', 'd', 'e']);
});

test('office.js loads as a module without a browser', async () => {
  const office = await import('../web/office.js');
  assert.equal(typeof office.mountOffice, 'function');
  // Without WebGL (here: no window at all) it asks for the plain page instead of throwing.
  const result = await office.mountOffice({}, { el() {}, withTimeout: (p) => p, loadTimeoutMs: 10 });
  assert.equal(result.ok, false);
});

test('vendored OrbitControls resolves its local Three.js import', async () => {
  const { OrbitControls } = await import('../web/vendor/OrbitControls.js');
  assert.equal(typeof OrbitControls, 'function');
});

// ---- CEOs ---------------------------------------------------------------------------------

const presence = (session, extra = {}) => ({
  session, state: 'busy', cwd: '/w', started_at: iso(10 * MIN), updated_at: iso(MIN), agent_count: 0, agents: [], ...extra,
});

test('directingText: singular, plural and nobody', () => {
  assert.equal(directingText(0), 'no agents running');
  assert.equal(directingText(1), 'directing 1 agent');
  assert.equal(directingText(3), 'directing 3 agents');
  assert.equal(directingText(undefined), 'no agents running');
  assert.equal(directingText(-2), 'no agents running');
});

test('selectCeos: one CEO per live presence, oldest first, with their agents and text', () => {
  const { ceos, hidden } = selectCeos([
    presence('beta', { started_at: iso(5 * MIN), state: 'idle' }),
    presence('alpha', { started_at: iso(30 * MIN), agent_count: 2, agents: [{ id: 7 }, { id: 9 }] }),
  ]);
  assert.equal(hidden, 0);
  assert.deepEqual(ceos.map((c) => [c.session, c.state, c.count, c.text]), [
    ['alpha', 'busy', 2, 'directing 2 agents'],
    ['beta', 'idle', 0, 'no agents running'],
  ]);
  assert.deepEqual(ceos[0].agentIds, [7, 9]);
  assert.equal(ceos[0].cwd, '/w');
});

test('selectCeos: nobody present means an empty office; bad entries and repeats are ignored; unknown state is idle', () => {
  assert.deepEqual(selectCeos([]), { ceos: [], hidden: 0 });
  assert.deepEqual(selectCeos(undefined), { ceos: [], hidden: 0 });
  assert.deepEqual(selectCeos(null), { ceos: [], hidden: 0 });
  const { ceos } = selectCeos([null, {}, { session: '' }, { session: 5 }, presence('a'), presence('a', { state: 'idle' }),
    presence('b', { state: 'weird' })]);
  assert.deepEqual(ceos.map((c) => [c.session, c.state]), [['a', 'busy'], ['b', 'idle']]);
});

test('selectCeos: agent_count wins over the list, the list is the fallback, and over MAX_CEOS the rest are hidden', () => {
  assert.equal(selectCeos([presence('a', { agent_count: 4, agents: [{ id: 1 }] })]).ceos[0].count, 4);
  const noCount = { session: 'a', state: 'busy', agents: [{ id: 1 }, { id: 2 }] };
  assert.equal(selectCeos([noCount]).ceos[0].count, 2);
  const many = ['a', 'b', 'c', 'd', 'e'].map((name, i) => presence(name, { started_at: iso((10 - i) * MIN) }));
  const { ceos, hidden } = selectCeos(many);
  assert.equal(MAX_CEOS, 3);
  assert.deepEqual(ceos.map((c) => c.session), ['a', 'b', 'c']);
  assert.equal(hidden, 2);
  assert.deepEqual(selectCeos(many, { max: 1 }).ceos.map((c) => c.session), ['a']);
});

test('selectCeos: same start time orders by name, so nothing flips between polls', () => {
  const when = iso(MIN);
  const names = (list) => selectCeos(list).ceos.map((c) => c.session);
  assert.deepEqual(names([presence('z', { started_at: when }), presence('m', { started_at: when })]), ['m', 'z']);
  assert.deepEqual(names([presence('m', { started_at: when }), presence('z', { started_at: when })]), ['m', 'z']);
});

test('ceoPlacement: busy sits at the desk facing the office, idle stands by the glass; the slot keeps its place', () => {
  const busy = ceoPlacement('busy', 0);
  const idle = ceoPlacement('idle', 0);
  assert.equal(busy.pose, 'seated');
  assert.equal(idle.pose, 'standing');
  assert.ok(busy.x > CEO_DESK_X, 'the seated CEO is east of the desk, facing west (the office)');
  assert.ok(idle.x < busy.x && idle.x > 0 && idle.x < SUITE_W);
  assert.equal(busy.rotY, Math.PI / 2);
  assert.equal(idle.rotY, Math.PI / 2);
  assert.equal(busy.z, SUITE_D / 2);
  const zs = [0, 1, 2].map((slot) => ceoPlacement('busy', slot).z);
  assert.equal(new Set(zs).size, 3);
  assert.deepEqual(zs, CEO_SLOT_Z.map((dz) => SUITE_D / 2 + dz));
  for (const z of zs) assert.ok(z > 0.5 && z < SUITE_D - 0.5, 'inside the suite');
  // The same slot is the same z in both poses; out-of-range slots are clamped.
  assert.equal(ceoPlacement('idle', 1).z, ceoPlacement('busy', 1).z);
  assert.equal(ceoPlacement('busy', 9).z, ceoPlacement('busy', 2).z);
  assert.equal(ceoPlacement('busy', -1).z, ceoPlacement('busy', 0).z);
});

test('ceoLook: a suit nobody else wears, and the same look every time for the same session', () => {
  const look = ceoLook('workspace-fd');
  assert.deepEqual(ceoLook('workspace-fd'), look);
  assert.ok(CEO_JACKETS.includes(look.jacket));
  assert.ok(look.tie.startsWith('#'));
  assert.ok(look.shirt.l > 0.9, 'white shirt');
  assert.equal(look.vest, null);
  for (const agent of ['dev', 'reviewer', 'workspace-fd']) assert.equal(appearanceOf({ name: agent, kind: 'agent' }).jacket, undefined);
  const jackets = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((name) => ceoLook(name).jacket));
  assert.ok(jackets.size > 1, 'different sessions do not all look the same');
});

test('wholeBox: floor and walls only, because the executive office is inside the room; the zones start in front of it', () => {
  const room = { w: 44, d: 24 };
  assert.deepEqual(wholeBox(room), { minX: -22.4, maxX: 22.4, minZ: -0.4, maxZ: 24, height: 8 });
  const f = frameBox(wholeBox(room), { fov: 45, aspect: 16 / 9 });
  assert.ok(Number.isFinite(f.position.x) && Number.isFinite(f.position.y) && Number.isFinite(f.position.z));
  // The corner of the suite (x from w/2 - SUITE_W, z up to SUITE_D) is free of zones, which start after it.
  assert.ok(ZONES_START_Z > SUITE_D);
  const placed = layoutZones([{ key: 'a', width: 10, depth: 8 }, { key: 'b', width: 10, depth: 8 }], { startZ: ZONES_START_Z });
  for (const { z } of placed.positions.values()) assert.ok(z >= SUITE_D);
  // The room grows to fit them; the minimum already leaves room for the suite beside the wall furniture.
  assert.ok(ROOM_MIN_W >= SUITE_W + 36);
  assert.ok(roomSize(placed).d >= ZONES_START_Z + 8);
});

test('wallLayout with reserveRight: the wall furniture keeps out of the back-right corner of the executive office', () => {
  for (const w of [ROOM_MIN_W, 52, 80]) {
    const l = wallLayout(w, { reserveRight: SUITE_W });
    const spans = [
      [l.calendar.x - l.calendar.w / 2, l.calendar.x + l.calendar.w / 2],
      [l.board.x - l.board.w / 2, l.board.x + l.board.w / 2],
      [l.cabinet.x - 0.7, l.cabinet.x + 0.7],
      [l.rack.x - 0.8, l.rack.x + 0.8],
    ];
    assert.ok(spans[0][0] >= -w / 2 && spans[3][1] <= w / 2 - SUITE_W, `left of the suite at w=${w}`);
    for (let i = 1; i < spans.length; i += 1) assert.ok(spans[i][0] > spans[i - 1][1], `no overlap at w=${w}`);
  }
  assert.ok(Math.abs(wallLayout(ROOM_MIN_W, { reserveRight: SUITE_W }).board.w - 18.8) < 1e-9, 'the minimum room keeps a nearly full whiteboard');
  assert.equal(wallLayout(ROOM_MIN_W, { reserveRight: SUITE_W }).perRow, 5);
  assert.deepEqual(wallLayout(50), wallLayout(50, { reserveRight: 0 }));
});

test('windowZs: both walls have windows (the suite is inside the room, behind the right wall)', () => {
  assert.deepEqual(windowZs(-1, 30), [12, 20]);
  assert.deepEqual(windowZs(1, 30), [6, 14, 22]);
  assert.deepEqual(windowZs(1, 16), [6]);
});

test('ceoHudLine and ceoAgentSet', () => {
  const { ceos } = selectCeos([presence('workspace-fd', { agent_count: 2, agents: [{ id: 4 }, { id: 5 }] }), presence('idle-one', { state: 'idle' })]);
  assert.equal(ceoHudLine(ceos.find((c) => c.session === 'workspace-fd')), 'CEO · workspace-fd · busy · directing 2 agents');
  assert.equal(ceoHudLine(ceos.find((c) => c.session === 'idle-one')), 'CEO · idle-one · idle · no agents running');
  assert.deepEqual([...ceoAgentSet(ceos, 'workspace-fd')].sort(), [4, 5]);
  assert.equal(ceoAgentSet(ceos, 'idle-one').size, 0);
  assert.equal(ceoAgentSet(ceos, 'nobody').size, 0);
  assert.equal(ceoAgentSet(ceos, null).size, 0);
});

test('ceoLabelOf and selectCeos: the label is what is shown; a socket address never is', () => {
  assert.equal(ceoLabelOf({ session: 'uds:/tmp/cc-socks/61164.sock', label: 'Workspace·61164' }), 'Workspace·61164');
  assert.equal(ceoLabelOf({ session: 'uds:/tmp/cc-socks/61164.sock' }), 'session·61164');
  assert.equal(ceoLabelOf({ session: 'workspace-fd' }), 'workspace-fd');
  assert.equal(ceoLabelOf({ session: 'uds:', label: '  ' }), 'session');
  const { ceos } = selectCeos([{ session: 'uds:/tmp/cc-socks/61164.sock', label: 'Workspace·61164', state: 'busy', agent_count: 2 }]);
  assert.equal(ceos[0].label, 'Workspace·61164');
  assert.equal(ceos[0].session, 'uds:/tmp/cc-socks/61164.sock', 'the session stays as the key');
  const line = ceoHudLine(ceos[0]);
  assert.equal(line, 'CEO · Workspace·61164 · busy · directing 2 agents');
  assert.ok(!line.includes('/tmp'));
});

test('viewAvoid keeps partial-height HUD cards as 2D overlays while full-height panels stay side insets', () => {
  const hud = { x0: 6, y0: 6, x1: 274, y1: 454 };
  const panel = { x0: 1200, y0: 0, x1: 1600, y1: 900 };
  const res = viewAvoid([hud, panel], 1600, 900);
  assert.equal(res.left, 0);
  assert.equal(res.right, 0.25);
  assert.equal(res.overlays.length, 1);
  assert.equal(res.overlays[0].side, 'left');
  assert.ok(Math.abs(res.overlays[0].x1 - (-1 + 2 * (274 / 1600))) < 1e-9);
  assert.ok(res.overlays[0].y0 < 0.05 && res.overlays[0].y1 > 0.95);
  // A phone top bar is ignored.
  assert.deepEqual(viewAvoid([{ x0: 8, y0: 8, x1: 382, y1: 60 }], 390, 844), { left: 0, right: 0, overlays: [] });
});

test('frameBox with partial-height left overlay keeps upper boxes clear while letting the foreground fill bottom-left', () => {
  const hud = viewAvoid([{ x0: 6, y0: 6, x1: 274, y1: 454 }], 1600, 900);
  const boxes = [
    { minX: -12.9, maxX: 13, minZ: 0, maxZ: 1.2, height: 5.6 },
    { minX: 13, maxX: 23, minZ: 0, maxZ: 8.5, height: 4.5 },
    { minX: -6, maxX: 4, minZ: 10, maxZ: 15.6, height: 2.6 },
    { minX: -6, maxX: 4, minZ: 17.1, maxZ: 22.7, height: 2.6 },
  ];
  const opts = { fov: 45, aspect: 1600 / 900, elevation: 0.66, azimuth: 0.08, margin: 0.2, pad: 0.02 };
  const fullStrip = frameBox(boxes, { ...opts, insetLeft: 274 / 1600 });
  const cornerAware = frameBox(boxes, { ...opts, overlays: hud.overlays });
  assert.ok(cornerAware.distance < fullStrip.distance, 'corner-aware framing zooms closer than a full-height strip');
  // Every corner inside the HUD vertical band stays to the right of the HUD.
  const ov = hud.overlays[0];
  const fw = [cornerAware.target.x - cornerAware.position.x, cornerAware.target.y - cornerAware.position.y, cornerAware.target.z - cornerAware.position.z];
  const n = Math.hypot(...fw);
  const F = fw.map((v) => v / n);
  const R = [-F[2], 0, F[0]].map((v, _, a) => v / Math.hypot(a[0], a[2]));
  const U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
  const tanV = Math.tan((opts.fov * Math.PI) / 360);
  for (const b of boxes) {
    for (const x of [b.minX, b.maxX]) for (const z of [b.minZ, b.maxZ]) for (const y of [0, b.height]) {
      const d = [x - cornerAware.position.x, y - cornerAware.position.y, z - cornerAware.position.z];
      const depth = d[0] * F[0] + d[1] * F[1] + d[2] * F[2];
      const sx = (d[0] * R[0] + d[2] * R[2]) / depth / (tanV * opts.aspect);
      const sy = (d[0] * U[0] + d[1] * U[1] + d[2] * U[2]) / depth / tanV;
      if (sy >= ov.y0 && sy <= ov.y1) assert.ok(sx >= ov.x1 - 1e-3, `corner clear of HUD: sx=${sx.toFixed(3)} sy=${sy.toFixed(3)}`);
    }
  }
});

// ---- Duties -------------------------------------------------------------------------------

function duty(id, extra = {}) {
  return {
    id,
    title: `Duty ${id}`,
    goal: `Goal for ${id}`,
    mode: 'read',
    status: 'active',
    awaiting_reply: 0,
    next_check_at: new Date(NOW + 60 * MIN).toISOString(),
    last_run_at: null,
    created_at: iso(120 * MIN),
    updated_at: iso(30 * MIN),
    ...extra,
  };
}

test('dutyStatusOf maps active, waiting for reply, paused, done and unknown statuses', () => {
  assert.deepEqual(dutyStatusOf(duty('a')), { key: 'active', label: 'Active', badge: 'active', waiting: false });
  assert.deepEqual(dutyStatusOf(duty('w', { awaiting_reply: 1 })), {
    key: 'waiting', label: 'Waiting for reply', badge: 'waiting', waiting: true,
  });
  assert.deepEqual(dutyStatusOf(duty('w2', { awaiting_reply: true })), {
    key: 'waiting', label: 'Waiting for reply', badge: 'waiting', waiting: true,
  });
  assert.deepEqual(dutyStatusOf(duty('p', { status: 'paused', awaiting_reply: 1 })), {
    key: 'paused', label: 'Paused', badge: 'paused', waiting: false,
  });
  assert.deepEqual(dutyStatusOf(duty('d', { status: 'done', awaiting_reply: 1 })), {
    key: 'done', label: 'Done', badge: 'done', waiting: false,
  });
  assert.deepEqual(dutyStatusOf(duty('x', { status: 'custom' })), {
    key: 'custom', label: 'custom', badge: 'skipped', waiting: false,
  });
  assert.equal(dutyStatusOf(null).key, 'active');
});

test('sortDuties puts waiting-for-reply first, then active by next check, then paused, then done', () => {
  const list = [
    duty('done1', { status: 'done', updated_at: iso(5 * MIN) }),
    duty('act-later', { next_check_at: new Date(NOW + 180 * MIN).toISOString() }),
    duty('paused1', { status: 'paused', updated_at: iso(10 * MIN) }),
    duty('wait-new', { awaiting_reply: 1, next_check_at: null, updated_at: iso(2 * MIN) }),
    duty('act-soon', { next_check_at: new Date(NOW + 15 * MIN).toISOString() }),
    duty('wait-old', { awaiting_reply: 1, next_check_at: null, updated_at: iso(40 * MIN) }),
    duty('paused2', { status: 'paused', updated_at: iso(1 * MIN) }),
  ];
  const copy = list.slice();
  const sorted = sortDuties(list);
  assert.deepEqual(list, copy, 'input array is not mutated');
  assert.deepEqual(sorted.map((d) => d.id), [
    'wait-old', 'wait-new', 'act-soon', 'act-later', 'paused2', 'paused1', 'done1',
  ]);
  // Tie-break deterministically by id.
  const tied = sortDuties([duty('b'), duty('a')]);
  assert.deepEqual(tied.map((d) => d.id), ['a', 'b']);
  assert.deepEqual(sortDuties(null), []);
});

test('formatRelativeNext formats due now, minutes, hours, days and invalid dates', () => {
  const future = (ms) => new Date(NOW + ms).toISOString();
  assert.equal(formatRelativeNext(iso(5 * MIN), NOW), 'due now');
  assert.equal(formatRelativeNext(future(0), NOW), 'due now');
  assert.equal(formatRelativeNext(future(30_000), NOW), 'in <1 min');
  assert.equal(formatRelativeNext(future(15 * MIN), NOW), 'in 15 min');
  assert.equal(formatRelativeNext(future(59 * MIN), NOW), 'in 59 min');
  assert.equal(formatRelativeNext(future(60 * MIN), NOW), 'in 1 h');
  assert.equal(formatRelativeNext(future(2 * 60 * MIN), NOW), 'in 2 h');
  assert.equal(formatRelativeNext(future(23 * 60 * MIN), NOW), 'in 23 h');
  assert.equal(formatRelativeNext(future(24 * 60 * MIN), NOW), 'in 1 d');
  assert.equal(formatRelativeNext(future(3 * 24 * 60 * MIN), NOW), 'in 3 d');
  assert.equal(formatRelativeNext(null, NOW), '—');
  assert.equal(formatRelativeNext('not-a-date', NOW), '—');
});

test('formatDutyNextCheck handles running, waiting, paused, done and scheduled active duties', () => {
  const future = (ms) => new Date(NOW + ms).toISOString();
  assert.equal(formatDutyNextCheck(duty('a', { next_check_at: future(2 * 60 * MIN) }), NOW), 'in 2 h');
  assert.equal(formatDutyNextCheck(duty('w', { awaiting_reply: 1, next_check_at: null }), NOW), 'waiting for reply');
  assert.equal(formatDutyNextCheck(duty('p', { status: 'paused' }), NOW), 'paused');
  assert.equal(formatDutyNextCheck(duty('d', { status: 'done' }), NOW), 'done');
  assert.equal(formatDutyNextCheck(duty('r', { runs: [{ status: 'running' }] }), NOW), 'running now');
  assert.equal(formatDutyNextCheck(null, NOW), '—');
});

test('isDutyRunning and dutyLastRunSummary inspect inline fields and runs arrays', () => {
  assert.equal(isDutyRunning(duty('a')), false);
  assert.equal(isDutyRunning(duty('a', { running: true })), true);
  assert.equal(isDutyRunning(duty('a', { last_run: { status: 'running' } })), true);
  assert.equal(isDutyRunning(duty('a', { runs: [{ status: 'running', summary: '' }, { status: 'ok', summary: 'Checked' }] })), true);
  assert.equal(dutyLastRunSummary(duty('a', { last_run_summary: ' Triaged 3 issues ' })), 'Triaged 3 issues');
  assert.equal(dutyLastRunSummary(duty('a', { last_run: { summary: 'All clear' } })), 'All clear');
  assert.equal(dutyLastRunSummary(duty('a', { runs: [{ status: 'running', summary: '' }, { status: 'ok', summary: 'Previous summary' }] })), 'Previous summary');
  assert.equal(dutyLastRunSummary(duty('a')), '');
});

test('orderDutyMessages sorts conversation oldest to newest with id tie-breaking', () => {
  const msgs = [
    { id: 3, at: iso(1 * MIN), direction: 'in', kind: 'message', text: 'Yes' },
    { id: 1, at: iso(10 * MIN), direction: 'out', kind: 'message', text: 'Started' },
    { id: 5, at: iso(5 * MIN), direction: 'out', kind: 'question', text: 'Second at same time' },
    { id: 2, at: iso(5 * MIN), direction: 'out', kind: 'message', text: 'First at same time' },
  ];
  const ordered = orderDutyMessages(msgs);
  assert.deepEqual(ordered.map((m) => m.id), [1, 2, 5, 3]);
  assert.equal(msgs[0].id, 3, 'does not mutate input');
  assert.deepEqual(orderDutyMessages(null), []);
});

test('dutyMessageMeta maps user vs duty roles and question/error kind markers', () => {
  assert.deepEqual(dutyMessageMeta({ direction: 'in', kind: 'message' }), {
    role: 'user', senderLabel: 'You', kind: 'message', kindLabel: null, kindMarker: '', badgeClass: '', itemClass: 'duty-msg user',
  });
  assert.deepEqual(dutyMessageMeta({ direction: 'out', kind: 'message' }), {
    role: 'duty', senderLabel: 'Duty', kind: 'message', kindLabel: null, kindMarker: '', badgeClass: '', itemClass: 'duty-msg duty',
  });
  assert.deepEqual(dutyMessageMeta({ direction: 'out', kind: 'question' }), {
    role: 'duty', senderLabel: 'Duty', kind: 'question', kindLabel: 'Question', kindMarker: '?', badgeClass: 'badge question', itemClass: 'duty-msg duty kind-question',
  });
  assert.deepEqual(dutyMessageMeta({ direction: 'out', kind: 'error' }), {
    role: 'duty', senderLabel: 'Duty', kind: 'error', kindLabel: 'Error', kindMarker: '!', badgeClass: 'badge error', itemClass: 'duty-msg duty kind-error',
  });
});

test('isDutiesApiMissing detects 404/501 from older crewboss and ignores other errors', () => {
  assert.equal(isDutiesApiMissing({ status: 404, message: 'not found' }), true);
  assert.equal(isDutiesApiMissing({ status: 501, message: 'not implemented' }), true);
  assert.equal(isDutiesApiMissing(404), true);
  assert.equal(isDutiesApiMissing(501), true);
  assert.equal(isDutiesApiMissing(new Error('request failed (404)')), true);
  assert.equal(isDutiesApiMissing(new Error('not found')), true);
  assert.equal(isDutiesApiMissing({ status: 500, message: 'internal error' }), false);
  assert.equal(isDutiesApiMissing({ status: 401, message: 'missing or invalid token' }), false);
  assert.equal(isDutiesApiMissing({ status: 400, message: 'invalid duty status' }), false);
  assert.equal(isDutiesApiMissing({ status: 403, message: 'not found' }), false);
  assert.equal(isDutiesApiMissing(new Error('Failed to fetch')), false);
  assert.equal(isDutiesApiMissing(null), false);
});

test('selectSceneDuties keeps active duties with waiting first, pulses waiting or running, and caps at MAX_DUTY_MARKERS', () => {
  const duties = [
    duty('p', { status: 'paused' }),
    duty('d', { status: 'done' }),
    duty('a1', { next_check_at: new Date(NOW + 30 * MIN).toISOString() }),
    duty('r1', { next_check_at: new Date(NOW + 60 * MIN).toISOString(), runs: [{ status: 'running' }] }),
    duty('w1', { awaiting_reply: 1, next_check_at: null }),
  ];
  const { items, hidden } = selectSceneDuties(duties);
  assert.equal(hidden, 0);
  assert.deepEqual(items.map((x) => [x.id, x.tone, x.pulsing]), [
    ['w1', 'waiting', true],
    ['a1', 'active', false],
    ['r1', 'running', true],
  ]);
  const many = Array.from({ length: MAX_DUTY_MARKERS + 3 }, (_, i) => duty(`d${i}`));
  const capped = selectSceneDuties(many);
  assert.equal(capped.items.length, MAX_DUTY_MARKERS);
  assert.equal(capped.hidden, 3);
});

// ---- Dots ---------------------------------------------------------------------------------

function dotObj(id, name, extra = {}) {
  return {
    id,
    name,
    mode: 'write',
    brief_at: '09:00',
    rules: '',
    home_duty_id: `home-${id}`,
    ...extra,
  };
}

test('isDotsApiMissing detects 404/501 from older crewboss and ignores other errors', () => {
  assert.equal(isDotsApiMissing({ status: 404, message: 'not found' }), true);
  assert.equal(isDotsApiMissing({ status: 501, message: 'not implemented' }), true);
  assert.equal(isDotsApiMissing(404), true);
  assert.equal(isDotsApiMissing(501), true);
  assert.equal(isDotsApiMissing(new Error('request failed (404)')), true);
  assert.equal(isDotsApiMissing(new Error('not implemented')), true);
  assert.equal(isDotsApiMissing({ status: 500, message: 'internal error' }), false);
  assert.equal(isDotsApiMissing({ status: 401, message: 'unauthorized' }), false);
  assert.equal(isDotsApiMissing({ status: 409, message: 'dot already exists' }), false);
  assert.equal(isDotsApiMissing(new Error('Failed to fetch')), false);
  assert.equal(isDotsApiMissing(null), false);
});

test('dotHudLabel returns the dot name when there is one dot and "Dots" when none or several', () => {
  assert.equal(dotHudLabel([dotObj('d1', 'Nova')]), 'Nova');
  assert.equal(dotHudLabel([dotObj('d1', '  Nova  ')]), 'Nova');
  assert.equal(dotHudLabel([dotObj('d1', 'Nova'), dotObj('d2', 'Atlas')]), 'Dots');
  assert.equal(dotHudLabel([]), 'Dots');
  assert.equal(dotHudLabel(null), 'Dots');
  assert.equal(dotHudLabel([dotObj('d1', '   ')]), 'Dots');
});

test('groupDutiesByDot groups duties by owning dot, puts unowned under "No dot", and hides home duties', () => {
  const dots = [dotObj('dot1', 'Nova'), dotObj('dot2', 'Atlas'), dotObj('dot3', 'Empty')];
  const list = [
    duty('u1', { dot_id: null, next_check_at: new Date(NOW + 90 * MIN).toISOString() }),
    duty('home1', { dot_id: 'dot1', role: 'home' }),
    duty('n2', { dot_id: 'dot1', next_check_at: new Date(NOW + 120 * MIN).toISOString() }),
    duty('n1', { dot_id: 'dot1', awaiting_reply: 1, next_check_at: null }),
    duty('a1', { dot_id: 'dot2', role: 'responsibility' }),
    duty('orphan-dot', { dot_id: 'dot9' }),
    duty('u2', { awaiting_reply: 1, next_check_at: null }),
  ];
  const copy = list.slice();
  const groups = groupDutiesByDot(list, dots);
  assert.deepEqual(list, copy, 'does not mutate input');
  assert.deepEqual(groups.map((g) => ({ dotId: g.dotId, name: g.name, ids: g.duties.map((d) => d.id) })), [
    { dotId: 'dot1', name: 'Nova', ids: ['n1', 'n2'] },
    { dotId: 'dot2', name: 'Atlas', ids: ['a1'] },
    { dotId: 'dot9', name: 'Dot dot9', ids: ['orphan-dot'] },
    { dotId: null, name: 'No dot', ids: ['u2', 'u1'] },
  ]);
  assert.equal(isHomeDuty({ role: 'home' }), true);
  assert.equal(isHomeDuty({ role: 'responsibility' }), false);
  // selectSceneDuties also excludes home duties if ever returned.
  const scene = selectSceneDuties([duty('home1', { role: 'home', awaiting_reply: 1 }), duty('r1')]);
  assert.deepEqual(scene.items.map((x) => x.id), ['r1']);
});

test('splitDotResponsibilities partitions keeping-an-eye, in-progress (with dot own turn), needs-you and inactive', () => {
  const resps = [
    duty('eye-late', { next_check_at: new Date(NOW + 180 * MIN).toISOString() }),
    duty('eye-soon', { next_check_at: new Date(NOW + 20 * MIN).toISOString() }),
    duty('run-1', { last_run: { status: 'running', summary: '' } }),
    duty('wait-1', { awaiting_reply: 1, next_check_at: null }),
    duty('paused-1', { status: 'paused' }),
    duty('done-1', { status: 'done' }),
    duty('home-1', { role: 'home', running: true }),
  ];
  const plain = splitDotResponsibilities(resps, { dotName: 'Nova' });
  assert.deepEqual(plain.keepingAnEye.map((d) => d.id), ['eye-soon', 'eye-late']);
  assert.deepEqual(plain.inProgress.map((d) => d.id), ['run-1']);
  assert.deepEqual(plain.needsYou.map((d) => d.id), ['wait-1']);
  assert.deepEqual(plain.inactive.map((d) => d.id), ['paused-1', 'done-1']);

  const withHomeTurn = splitDotResponsibilities(resps, {
    dotName: 'Nova',
    homeDuty: { id: 'home-d1', role: 'home', runs: [{ status: 'running' }] },
  });
  assert.equal(withHomeTurn.inProgress.length, 2);
  assert.equal(withHomeTurn.inProgress[0].isDotTurn, true);
  assert.equal(withHomeTurn.inProgress[0].title, 'Nova (answering)');
  assert.equal(withHomeTurn.inProgress[1].id, 'run-1');

  const withHomeFlag = splitDotResponsibilities([], { dotName: 'Nova', homeRunning: true });
  assert.equal(withHomeFlag.inProgress.length, 1);
  assert.equal(withHomeFlag.inProgress[0].isDotTurn, true);
});

test('dotPulseState pulses while answering or any responsibility is running or waiting, and stays calm otherwise', () => {
  // No dots -> hidden, not pulsing.
  const empty = dotPulseState([]);
  assert.equal(empty.visible, false);
  assert.equal(empty.pulsing, false);

  // One calm dot with active responsibility -> visible, not pulsing, labelled with dot name.
  const calm = dotPulseState([dotObj('d1', 'Nova', { responsibilities: [duty('r1')] })]);
  assert.equal(calm.visible, true);
  assert.equal(calm.pulsing, false);
  assert.equal(calm.tone, 'active');
  assert.equal(calm.label, 'Nova');
  assert.equal(calm.targetDotId, 'd1');

  // Dot answering its own turn -> pulses with running tone.
  const answering = dotPulseState([dotObj('d1', 'Nova', { responsibilities: [] })], {
    homeDuties: new Map([['d1', { id: 'home-d1', runs: [{ status: 'running' }] }]]),
  });
  assert.equal(answering.pulsing, true);
  assert.equal(answering.answering, true);
  assert.equal(answering.tone, 'running');

  // Responsibility running -> pulses with running tone.
  const runningResp = dotPulseState([dotObj('d1', 'Nova', {
    responsibilities: [duty('r1', { last_run: { status: 'running' } })],
  })]);
  assert.equal(runningResp.pulsing, true);
  assert.equal(runningResp.runningCount, 1);
  assert.equal(runningResp.tone, 'running');

  // Responsibility waiting for reply -> pulses with waiting tone (takes priority over running).
  const waitingResp = dotPulseState([
    dotObj('d1', 'Nova', { responsibilities: [duty('r1', { last_run: { status: 'running' } })] }),
    dotObj('d2', 'Atlas', { responsibilities: [duty('r2', { awaiting_reply: 1 })] }),
  ]);
  assert.equal(waitingResp.pulsing, true);
  assert.equal(waitingResp.waitingCount, 1);
  assert.equal(waitingResp.runningCount, 1);
  assert.equal(waitingResp.tone, 'waiting');
  assert.equal(waitingResp.label, 'Dots');
  assert.equal(waitingResp.targetDotId, null);

  // Paused duty with awaiting_reply does not pulse.
  const pausedWaiting = dotPulseState([dotObj('d1', 'Nova', {
    responsibilities: [duty('r1', { status: 'paused', awaiting_reply: 1 })],
  })]);
  assert.equal(pausedWaiting.pulsing, false);
  assert.equal(pausedWaiting.tone, 'idle');
});

test('isDotThinking stays pending until a newer outgoing message arrives', () => {
  const olderOut = { id: 9, at: iso(5 * MIN), direction: 'out', kind: 'message', text: 'Earlier reply' };
  const userSent = { id: 10, at: iso(1 * MIN), direction: 'in', kind: 'message', text: 'Hello Nova' };
  const newerIn = { id: 11, at: iso(30_000), direction: 'in', kind: 'message', text: 'Second question' };
  const dotReply = { id: 12, at: iso(10_000), direction: 'out', kind: 'message', text: 'On it!' };
  const dotError = { id: 13, at: iso(5_000), direction: 'out', kind: 'error', text: 'Failed' };
  const pending = { afterId: 10, sentAt: userSent.at };

  assert.equal(isDotThinking([olderOut, userSent], null), false);
  assert.equal(isDotThinking([olderOut, userSent], pending), true, 'older outgoing message does not resolve thinking');
  assert.equal(isDotThinking([olderOut, userSent, newerIn], pending), true, 'another incoming message does not resolve thinking');
  assert.equal(isDotThinking([olderOut, userSent, dotReply], pending), false, 'newer outgoing reply resolves thinking');
  assert.equal(isDotThinking([olderOut, userSent, dotError], pending), false, 'newer outgoing error resolves thinking');
  // Fallback to timestamp comparison when ids are absent.
  assert.equal(isDotThinking([{ at: iso(2 * MIN), direction: 'out', text: 'old' }], { sentAt: iso(1 * MIN) }), true);
  assert.equal(isDotThinking([{ at: iso(10_000), direction: 'out', text: 'new' }], { sentAt: iso(1 * MIN) }), false);
});

test('dotMessageMeta maps user vs dot roles with dot name and question/error markers', () => {
  assert.deepEqual(dotMessageMeta({ direction: 'in', kind: 'message' }, 'Nova'), {
    role: 'user', senderLabel: 'You', kind: 'message', kindLabel: null, kindMarker: '', badgeClass: '', itemClass: 'duty-msg user',
  });
  assert.deepEqual(dotMessageMeta({ direction: 'out', kind: 'message' }, 'Nova'), {
    role: 'dot', senderLabel: 'Nova', kind: 'message', kindLabel: null, kindMarker: '', badgeClass: '', itemClass: 'duty-msg from-dot',
  });
  assert.deepEqual(dotMessageMeta({ direction: 'out', kind: 'question' }, 'Nova'), {
    role: 'dot', senderLabel: 'Nova', kind: 'question', kindLabel: 'Question', kindMarker: '?', badgeClass: 'badge question', itemClass: 'duty-msg from-dot kind-question',
  });
  assert.deepEqual(dotMessageMeta({ direction: 'out', kind: 'error' }, ''), {
    role: 'dot', senderLabel: 'Dot', kind: 'error', kindLabel: 'Error', kindMarker: '!', badgeClass: 'badge error', itemClass: 'duty-msg from-dot kind-error',
  });
});

test('dot outgoing message class does not collide with the 8px office HUD status .dot rule', () => {
  for (const kind of ['message', 'question', 'error']) {
    const classes = dotMessageMeta({ direction: 'out', kind }, 'Nova').itemClass.split(/\s+/);
    assert.ok(classes.includes('duty-msg'), `kind=${kind} keeps .duty-msg bubble base`);
    assert.ok(classes.includes('from-dot'), `kind=${kind} uses dedicated .from-dot modifier`);
    assert.ok(!classes.includes('dot'), `kind=${kind} must not use bare .dot class`);
  }
  const css = readFileSync(new URL('../web/app.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.office\s+\.dot\b/, 'HUD status dot rule must be scoped to .office .hud .dot');
  assert.match(css, /\.office\s+\.hud\s+\.dot\s*\{/, 'HUD status dot rule stays active inside .office .hud');
  assert.match(css, /\.duty-msg\.from-dot\b/, 'dot outgoing bubble style matches .duty-msg.from-dot');
});
