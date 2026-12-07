import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCESSORIES, BOARD_ASPECT, BOARD_TOP, ROOM_MIN_D, ROOM_MIN_W, ZONES_START_Z, appearanceOf, assignSeats, classifyRun,
  fitFontSize, fitPill, formatAgo, formatElapsed, frameBox, initialView, layoutLabels, layoutZones, nudgeClearOf, numberRuns,
  presentChildren, roomSize, selectPeople, signalPriority, signalsOf, viewAvoid, viewInsets, wallLayout,
  CEO_DESK_X, CEO_JACKETS, CEO_SLOT_Z, MAX_CEOS, SUITE_D, SUITE_W, ceoAgentSet, ceoLook, ceoPlacement,
  ceoHudLine, ceoLabelOf, directingText, selectCeos, wholeBox, windowZs,
  isTaskStale, projectNameOf, projectNamesOf,
  MAX_LOUNGE_SLOTS, MAX_REST_SLOTS, buildMemberState, chooseGridColumns, compactBuildingSize,
  conversationMessageMeta, describeRunWork, formatRelativeNext,
  formatTaskCadence, formatTaskNextCheck, formatTeamMetric, groupRecurringTasksByTeam, isRecurringTask,
  isTaskRunning, isTeamThinking, layoutOfficeGrid, memberLastRun, memberLastRunSummary, memberRunsFor,
  orderMessages, parseMetricComparison,
  planTeamRooms, restSlotPlacement, sharedLoungeLayout, sharedLoungeSlotPlacement, sortRecurringTasks,
  splitTeamActivity, taskLastRunSummary, taskStatusOf,
  teamHudLabel, teamMetricOf,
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
    run(50, { kind: 'task', name: 'dev', started_at: iso(2 * MIN) }),
  ];
  const numbers = numberRuns(runs);
  assert.deepEqual(numbers.get(10), { n: 1, count: 3, label: 'dev #1' });
  assert.deepEqual(numbers.get(20), { n: 2, count: 3, label: 'dev #2' });
  assert.deepEqual(numbers.get(30), { n: 3, count: 3, label: 'dev #3' });
  assert.deepEqual(numbers.get(40), { n: 1, count: 1, label: 'qa' });
  assert.deepEqual(numbers.get(50), { n: 1, count: 1, label: 'dev' }, 'a task run is numbered separately from an agent run of the same name');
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

test('appearanceOf: task runs wear a vest over a plain shirt, leads carry lead=true without a CEO jacket', () => {
  const taskRun = appearanceOf(run(1, { kind: 'task', name: 'deps-audit' }), 1, 1);
  assert.ok(taskRun.vest);
  assert.equal(taskRun.shirt.s, 0);
  assert.equal(taskRun.lead, false);
  const agentLook = appearanceOf(run(1), 1, 1);
  assert.equal(agentLook.vest, null);
  assert.equal(agentLook.lead, false);
  const leadLook = appearanceOf({ name: 'Ada', lead: true }, 1, 1);
  assert.equal(leadLook.lead, true);
  assert.equal(leadLook.jacket, undefined);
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

test('initialView: the busy rooms if somebody works, the whole office otherwise', () => {
  assert.equal(initialView(0), 'all');
  assert.equal(initialView(1), 'busy');
  assert.equal(initialView(5), 'busy');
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

// ---- Unified Tasks (crewboss 0.4) ---------------------------------------------------------

function recurringTask(id, extra = {}) {
  return {
    id,
    title: `Task ${id}`,
    goal: `Goal for ${id}`,
    mode: 'read',
    status: 'open',
    recurrence: 'adaptive',
    schedule: null,
    every_minutes: null,
    awaiting_reply: 0,
    next_check_at: new Date(NOW + 60 * MIN).toISOString(),
    last_run_at: null,
    member_id: 'm1',
    member_name: 'Ada',
    team_id: 't1',
    team_name: 'Platform',
    source: 'store',
    created_at: iso(120 * MIN),
    updated_at: iso(30 * MIN),
    ...extra,
  };
}

function teamObj(id, name, extra = {}) {
  return {
    id,
    name,
    goal: `Goal of ${name}`,
    rules: '',
    brief_at: '09:00',
    paused_at: null,
    lead: null,
    members: [],
    tasks: [],
    watches: [],
    proposals: [],
    messages: [],
    ...extra,
  };
}

function memberObj(id, name, extra = {}) {
  return {
    id,
    name,
    team_id: 't1',
    team_name: 'Platform',
    role: 'dev',
    lead: false,
    size: 'medium',
    mode: 'write',
    paused_at: null,
    last_run: null,
    ...extra,
  };
}

test('isRecurringTask and taskStatusOf map unified /api/tasks rows cleanly', () => {
  assert.equal(isRecurringTask({ id: 'a', recurrence: null }), false);
  assert.equal(isRecurringTask(recurringTask('a')), true);
  assert.equal(isRecurringTask(recurringTask('a', { recurrence: 'schedule', schedule: 'daily' })), true);
  assert.deepEqual(taskStatusOf(recurringTask('a')), { key: 'open', label: 'Active', badge: 'active', waiting: false });
  assert.deepEqual(taskStatusOf(recurringTask('w', { awaiting_reply: 1 })), {
    key: 'waiting', label: 'Waiting for reply', badge: 'waiting', waiting: true,
  });
  assert.deepEqual(taskStatusOf(recurringTask('p', { status: 'paused', awaiting_reply: 1 })), {
    key: 'paused', label: 'Paused', badge: 'paused', waiting: false,
  });
  assert.deepEqual(taskStatusOf(recurringTask('d', { status: 'done', awaiting_reply: 1 })), {
    key: 'done', label: 'Done', badge: 'done', waiting: false,
  });
  assert.deepEqual(taskStatusOf(recurringTask('r', { status: 'retired' })), {
    key: 'retired', label: 'Retired', badge: 'skipped', waiting: false,
  });
  assert.equal(taskStatusOf(null).key, 'open');
});

test('sortRecurringTasks puts waiting-for-reply first, then active by next check, then paused, done and retired', () => {
  const list = [
    recurringTask('ret1', { status: 'retired', updated_at: iso(2 * MIN) }),
    recurringTask('done1', { status: 'done', updated_at: iso(5 * MIN) }),
    recurringTask('act-later', { next_check_at: new Date(NOW + 180 * MIN).toISOString() }),
    recurringTask('paused1', { status: 'paused', updated_at: iso(10 * MIN) }),
    recurringTask('wait-new', { awaiting_reply: 1, next_check_at: null, updated_at: iso(2 * MIN) }),
    recurringTask('act-soon', { next_check_at: new Date(NOW + 15 * MIN).toISOString() }),
    recurringTask('wait-old', { awaiting_reply: 1, next_check_at: null, updated_at: iso(40 * MIN) }),
    recurringTask('paused2', { status: 'paused', updated_at: iso(1 * MIN) }),
  ];
  const copy = list.slice();
  const sorted = sortRecurringTasks(list);
  assert.deepEqual(list, copy, 'input array is not mutated');
  assert.deepEqual(sorted.map((t) => t.id), [
    'wait-old', 'wait-new', 'act-soon', 'act-later', 'paused2', 'paused1', 'done1', 'ret1',
  ]);
  const tied = sortRecurringTasks([recurringTask('b'), recurringTask('a')]);
  assert.deepEqual(tied.map((t) => t.id), ['a', 'b']);
  assert.deepEqual(sortRecurringTasks(null), []);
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

test('formatTaskNextCheck, formatTaskCadence, isTaskRunning and taskLastRunSummary handle unified tasks', () => {
  const future = (ms) => new Date(NOW + ms).toISOString();
  assert.equal(formatTaskNextCheck(recurringTask('a', { next_check_at: future(2 * 60 * MIN) }), NOW), 'in 2 h');
  assert.equal(formatTaskNextCheck(recurringTask('w', { awaiting_reply: 1, next_check_at: null }), NOW), 'waiting for reply');
  assert.equal(formatTaskNextCheck(recurringTask('p', { status: 'paused' }), NOW), 'paused');
  assert.equal(formatTaskNextCheck(recurringTask('d', { status: 'done' }), NOW), 'done');
  assert.equal(formatTaskNextCheck(recurringTask('x', { status: 'retired' }), NOW), 'retired');
  assert.equal(formatTaskNextCheck(recurringTask('r', { runs: [{ status: 'running' }] }), NOW), 'running now');
  assert.equal(formatTaskNextCheck(recurringTask('r2'), NOW, [run(9, { kind: 'task', task_id: 'r2' })]), 'running now');
  assert.equal(formatTaskNextCheck(null, NOW), '—');

  assert.equal(formatTaskCadence(recurringTask('a', { schedule: 'Mon *-*-* 09:00:00' })), 'Mon *-*-* 09:00:00');
  assert.equal(formatTaskCadence(recurringTask('a', { every_minutes: 30 })), 'every 30 min');
  assert.equal(formatTaskCadence(recurringTask('a')), 'adaptive');

  assert.equal(isTaskRunning(recurringTask('a')), false);
  assert.equal(isTaskRunning(recurringTask('a', { running: true })), true);
  assert.equal(isTaskRunning(recurringTask('a', { last_run: { status: 'running' } })), true);
  assert.equal(isTaskRunning(recurringTask('a'), [run(7, { kind: 'task', task_id: 'a' })]), true);

  assert.equal(taskLastRunSummary(recurringTask('a', { last_run_summary: ' Triaged 3 issues ' })), 'Triaged 3 issues');
  assert.equal(taskLastRunSummary(recurringTask('a', { last_run: { summary: 'All clear' } })), 'All clear');
  assert.equal(taskLastRunSummary(recurringTask('a', { runs: [{ status: 'running', summary: '' }, { status: 'ok', summary: 'Previous' }] })), 'Previous');
  assert.equal(taskLastRunSummary(recurringTask('a')), '');
});

test('groupRecurringTasksByTeam groups recurring tasks by team and puts unassigned under "No team"', () => {
  const teams = [teamObj('t1', 'Platform'), teamObj('t2', 'Growth'), teamObj('t3', 'Empty')];
  const list = [
    recurringTask('u1', { team_id: null, team_name: null, next_check_at: new Date(NOW + 90 * MIN).toISOString() }),
    recurringTask('p2', { team_id: 't1', next_check_at: new Date(NOW + 120 * MIN).toISOString() }),
    recurringTask('p1', { team_id: 't1', awaiting_reply: 1, next_check_at: null }),
    recurringTask('g1', { team_id: 't2' }),
    recurringTask('orphan', { team_id: 't9', team_name: 'External' }),
    recurringTask('u2', { team_id: null, team_name: null, awaiting_reply: 1, next_check_at: null }),
  ];
  const groups = groupRecurringTasksByTeam(list, teams);
  assert.deepEqual(groups.map((g) => ({ teamId: g.teamId, name: g.name, ids: g.tasks.map((t) => t.id) })), [
    { teamId: 't1', name: 'Platform', ids: ['p1', 'p2'] },
    { teamId: 't2', name: 'Growth', ids: ['g1'] },
    { teamId: 't9', name: 'External', ids: ['orphan'] },
    { teamId: null, name: 'No team', ids: ['u2', 'u1'] },
  ]);
});

// ---- Teams, metrics, members and rooms (crewboss 0.4) -------------------------------------

test('teamMetricOf and formatTeamMetric extract metric watch latest vs previous and handle missing values', () => {
  const teamWithWatch = teamObj('t1', 'Growth', {
    watches: [
      { id: 'w1', name: 'Health', metric: 0, last_output: 'ok', previous_output: 'ok' },
      { id: 'w2', name: 'Signups', metric: 1, last_output: '42\n', previous_output: '38', status: 'active' },
    ],
  });
  const metric = teamMetricOf(teamWithWatch);
  assert.equal(metric.id, 'w2');
  assert.equal(metric.name, 'Signups');
  assert.equal(metric.latest, '42');
  assert.equal(metric.previous, '38');
  assert.equal(formatTeamMetric(metric), 'Signups: 42 (prev 38)');

  assert.equal(formatTeamMetric(teamMetricOf(teamObj('t2', 'Ops', {
    watches: [{ id: 'w3', name: 'Errors', metric: 1, last_output: '0', previous_output: null }],
  }))), 'Errors: 0');
  assert.equal(formatTeamMetric(teamMetricOf(teamObj('t3', 'Empty', {
    watches: [{ id: 'w4', name: 'Latency', metric: 1, last_output: null, previous_output: null }],
  }))), 'Latency: —');
  assert.equal(teamMetricOf(teamObj('t4', 'NoMetric')), null);
  assert.equal(formatTeamMetric(null), '');
});

test('teamHudLabel returns team name when there is one team and "Teams" when none or several', () => {
  assert.equal(teamHudLabel([teamObj('t1', 'Platform')]), 'Platform');
  assert.equal(teamHudLabel([teamObj('t1', '  Platform  ')]), 'Platform');
  assert.equal(teamHudLabel([teamObj('t1', 'Platform'), teamObj('t2', 'Growth')]), 'Teams');
  assert.equal(teamHudLabel([]), 'Teams');
  assert.equal(teamHudLabel(null), 'Teams');
  assert.equal(teamHudLabel([teamObj('t1', '   ')]), 'Teams');
});

test('memberRunsFor and buildMemberState map running task/member/team/agent runs by member_id to working vs resting', () => {
  const ada = memberObj('m1', 'Ada', {
    lead: true,
    role: 'architect',
    last_run: { id: 4, kind: 'team', status: 'ok', summary: 'Reviewed daily brief', ended_at: iso(15 * MIN) },
  });
  const bob = memberObj('m2', 'Bob', { role: 'engineer' });
  const cara = memberObj('m3', 'Cara', { role: 'qa', paused_at: iso(60 * MIN) });
  const dan = memberObj('m4', 'Dan', { role: 'ops' });

  const runs = [
    run(10, { kind: 'team', name: 'Platform', team_id: 't1', member_id: 'm1', started_at: iso(4 * MIN) }),
    run(11, { kind: 'task', name: 'deps-audit', task_id: 'tk1', member_id: 'm2', started_at: iso(2 * MIN) }),
    run(12, { kind: 'agent', name: 'Dan', member_id: 'm4', task: 'Fix CI', status: 'ok', ended_at: iso(5 * MIN), summary: 'Fixed CI' }),
    run(13, { kind: 'member', name: 'Dan', member_id: 'm4', dry_run: 1, started_at: iso(1 * MIN) }),
  ];
  const recurring = [recurringTask('tk1', { title: 'Audit dependencies', member_id: 'm2' })];
  const oneOff = [
    { id: 'o1', title: 'Ship docs', status: 'open', member_id: 'm2', project: 'web' },
    { id: 'o2', title: 'Old task', status: 'done', member_id: 'm4', project: 'web' },
  ];
  const signals = new Map([[11, { kind: 'question', message: 'Upgrade major?', id: 50 }]]);

  assert.deepEqual(memberRunsFor('m1', runs).map((r) => r.id), [10]);
  assert.deepEqual(memberRunsFor('m2', runs).map((r) => r.id), [11]);
  assert.deepEqual(memberRunsFor('m4', runs), [], 'finished and dry runs do not make a member working');

  const sAda = buildMemberState(ada, { runs, recurringTasks: recurring, oneOffTasks: oneOff, signals });
  assert.equal(sAda.state, 'working');
  assert.equal(sAda.lead, true);
  assert.equal(sAda.role, 'architect');
  assert.equal(sAda.currentWork, 'Team round');
  assert.equal(sAda.lastRunSummary, 'Reviewed daily brief');

  const sBob = buildMemberState(bob, { runs, recurringTasks: recurring, oneOffTasks: oneOff, signals });
  assert.equal(sBob.state, 'working');
  assert.equal(sBob.currentWork, 'Audit dependencies');
  assert.equal(sBob.openTasksCount, 1);
  assert.equal(sBob.signal?.kind, 'question');

  const sCara = buildMemberState(cara, { runs, recurringTasks: recurring, oneOffTasks: oneOff });
  assert.equal(sCara.state, 'resting');
  assert.equal(sCara.paused, true);
  assert.equal(sCara.idle, false, 'paused members are not reported as idle');

  const sDan = buildMemberState(dan, { runs, recurringTasks: recurring, oneOffTasks: oneOff });
  assert.equal(sDan.state, 'resting');
  assert.equal(sDan.idle, true, 'active resting member with 0 open and 0 recurring tasks is idle');
  assert.equal(sDan.lastRunSummary, 'Fixed CI');
  assert.equal(memberLastRun(dan, runs)?.id, 12);
  assert.equal(memberLastRunSummary(dan, runs), 'Fixed CI');

  // Member run and agent run attributed to member_id also transition the member to working.
  const sDanMemberShift = buildMemberState(dan, { runs: [run(14, { kind: 'member', name: 'Dan', member_id: 'm4' })] });
  assert.equal(sDanMemberShift.state, 'working');
  assert.equal(sDanMemberShift.currentWork, 'Member shift');
  const sDanAgent = buildMemberState(dan, { runs: [run(15, { kind: 'agent', name: 'Dan', member_id: 'm4', task: 'Investigate leak' })] });
  assert.equal(sDanAgent.state, 'working');
  assert.equal(sDanAgent.currentWork, 'Investigate leak');
  assert.equal(describeRunWork(run(15, { kind: 'agent', name: 'Dan', task: 'Investigate leak' })), 'Investigate leak');
});

test('planTeamRooms maps teams to rooms with goal, metric, paused flag, lead-first members, and Workspace only when needed', () => {
  const lead = memberObj('m1', 'Zoe', { team_id: 't1', lead: true, role: 'lead' });
  const dev = memberObj('m2', 'Alex', { team_id: 't1', lead: false, role: 'dev' });
  const pausedMember = memberObj('m3', 'Sam', { team_id: 't2', lead: true, role: 'ops' });

  const teams = [
    teamObj('t2', 'Operations', {
      goal: 'Keep uptime at 99.9%',
      paused_at: iso(10 * MIN),
      lead: pausedMember,
      members: [pausedMember],
    }),
    teamObj('t1', 'Engineering', {
      goal: 'Ship v0.4 cleanly',
      lead,
      members: [dev, lead],
      watches: [{ id: 'w1', name: 'Open bugs', metric: 1, last_output: '3', previous_output: '7' }],
      proposals: [{ id: 1, member_id: 'm2', status: 'pending', text: 'Update role' }],
    }),
  ];
  const runs = [
    run(20, { kind: 'member', name: 'Alex', member_id: 'm2' }),
  ];
  const oneOffTasks = [
    { id: 'task1', title: 'Write tests', status: 'open', member_id: 'm2', project: 'core' },
  ];

  const { rooms, hidden } = planTeamRooms({ teams, runs, oneOffTasks });
  assert.equal(hidden, 0);
  assert.deepEqual(rooms.map((r) => r.name), ['Engineering', 'Operations'], 'sorted alphabetically; no Workspace room when no unassigned members or ad-hoc runs');

  const eng = rooms[0];
  assert.equal(eng.key, 'team:t1');
  assert.equal(eng.goal, 'Ship v0.4 cleanly');
  assert.equal(eng.paused, false);
  assert.equal(eng.metricText, 'Open bugs: 3 (prev 7)');
  assert.deepEqual(eng.members.map((m) => [m.name, m.lead, m.state]), [
    ['Zoe', true, 'resting'],
    ['Alex', false, 'working'],
  ], 'lead is ordered first inside the room');
  assert.equal(eng.workingCount, 1);
  assert.equal(eng.openTasksCount, 1);
  assert.equal(eng.pendingProposalsCount, 1);

  const ops = rooms[1];
  assert.equal(ops.paused, true);
  assert.equal(ops.members[0].paused, true, 'team pause propagates to members');
  assert.equal(ops.members[0].state, 'resting');

  // Adding an ad-hoc run (no member_id) or unassigned member creates the Workspace room last.
  const withAdHoc = planTeamRooms({
    teams,
    members: [memberObj('m9', 'Freelancer', { team_id: null, team_name: null })],
    runs: [...runs, run(21, { kind: 'agent', name: 'reviewer', member_id: null, repo: 'api' })],
  });
  assert.deepEqual(withAdHoc.rooms.map((r) => r.name), ['Engineering', 'Operations', 'Workspace']);
  const ws = withAdHoc.rooms[2];
  assert.equal(ws.isTeam, false);
  assert.equal(ws.members.length, 1);
  assert.equal(ws.adHocPeople.length, 1);
  assert.equal(ws.workingCount, 1);
});

test('planTeamRooms caps rooms keeping working rooms first, then active teams, then paused teams', () => {
  const teams = [
    teamObj('t1', 'Alpha', { paused_at: iso(MIN) }),
    teamObj('t2', 'Beta'),
    teamObj('t3', 'Gamma', { paused_at: iso(MIN) }),
    teamObj('t4', 'Delta', { members: [memberObj('m4', 'Dev', { team_id: 't4' })] }),
  ];
  const runs = [run(1, { kind: 'member', name: 'Dev', member_id: 'm4' })];
  const capped = planTeamRooms({ teams, runs, max: 2 });
  assert.equal(capped.hidden, 2);
  assert.deepEqual(capped.rooms.map((r) => r.name), ['Beta', 'Delta']);
});

test('restSlotPlacement provides distinct seated and standing rest-area positions and clamps indices', () => {
  const slots = Array.from({ length: MAX_REST_SLOTS }, (_, i) => restSlotPlacement(i));
  const coords = new Set(slots.map((s) => `${s.x},${s.z}`));
  assert.equal(coords.size, MAX_REST_SLOTS, 'every rest slot has a distinct floor position');
  assert.ok(slots.some((s) => s.pose === 'seated'));
  assert.ok(slots.some((s) => s.pose === 'standing'));
  assert.deepEqual(restSlotPlacement(-3), slots[0]);
  assert.deepEqual(restSlotPlacement(99), slots[MAX_REST_SLOTS - 1]);
});

test('splitTeamActivity partitions needsYou, proposals, inProgress (all run kinds), keepingAnEye, inactive and idleMembers', () => {
  const m1 = memberObj('m1', 'Ada', { lead: true });
  const m2 = memberObj('m2', 'Bob');
  const team = teamObj('t1', 'Platform', {
    members: [m1, m2],
    tasks: [
      recurringTask('eye-late', { next_check_at: new Date(NOW + 180 * MIN).toISOString(), member_id: 'm1' }),
      recurringTask('eye-soon', { next_check_at: new Date(NOW + 20 * MIN).toISOString(), member_id: 'm1' }),
      recurringTask('run-task', { member_id: 'm1' }),
      recurringTask('wait-1', { awaiting_reply: 1, next_check_at: null, member_id: 'm1' }),
      recurringTask('paused-1', { status: 'paused', member_id: 'm1' }),
      recurringTask('done-1', { status: 'done', member_id: 'm1' }),
    ],
    proposals: [
      { id: 1, member_id: 'm2', status: 'pending', text: 'New instructions' },
      { id: 2, member_id: 'm2', status: 'approved', text: 'Old' },
    ],
  });
  const runs = [
    run(100, { kind: 'team', name: 'Platform', team_id: 't1', member_id: 'm1', started_at: iso(5 * MIN) }),
    run(101, { kind: 'task', name: 'run-task', task_id: 'run-task', member_id: 'm1', started_at: iso(2 * MIN) }),
  ];
  const split = splitTeamActivity(team, { runs, oneOffTasks: [] });
  assert.deepEqual(split.keepingAnEye.map((t) => t.id), ['eye-soon', 'eye-late']);
  assert.deepEqual(split.needsYou.map((t) => t.id), ['wait-1']);
  assert.deepEqual(split.proposals.map((p) => p.id), [1]);
  assert.deepEqual(split.inProgress.map((item) => item.id), [100, 101]);
  assert.deepEqual(split.inactive.map((t) => t.id), ['paused-1', 'done-1']);
  assert.deepEqual(split.idleMembers.map((m) => m.id), ['m2'], 'Bob has no running run, no open tasks and no recurring tasks');
});

test('orderMessages, conversationMessageMeta and isTeamThinking handle team/member/task conversations', () => {
  const msgs = [
    { id: 3, at: iso(1 * MIN), direction: 'in', kind: 'message', text: 'Yes' },
    { id: 1, at: iso(10 * MIN), direction: 'out', kind: 'message', text: 'Started' },
    { id: 5, at: iso(5 * MIN), direction: 'out', kind: 'question', text: 'Second at same time' },
    { id: 2, at: iso(5 * MIN), direction: 'out', kind: 'message', text: 'First at same time' },
  ];
  const ordered = orderMessages(msgs);
  assert.deepEqual(ordered.map((m) => m.id), [1, 2, 5, 3]);
  assert.equal(msgs[0].id, 3, 'does not mutate input');
  assert.deepEqual(orderMessages(null), []);

  assert.deepEqual(conversationMessageMeta({ direction: 'in', kind: 'message' }, 'Ada'), {
    role: 'user', senderLabel: 'You', kind: 'message', kindLabel: null, kindMarker: '', badgeClass: '', itemClass: 'conv-msg user',
  });
  assert.deepEqual(conversationMessageMeta({ direction: 'out', kind: 'message' }, 'Ada'), {
    role: 'agent', senderLabel: 'Ada', kind: 'message', kindLabel: null, kindMarker: '', badgeClass: '', itemClass: 'conv-msg from-agent',
  });
  assert.deepEqual(conversationMessageMeta({ direction: 'out', kind: 'question', author: 'Lead' }, 'Ada'), {
    role: 'agent', senderLabel: 'Lead', kind: 'question', kindLabel: 'Question', kindMarker: '?', badgeClass: 'badge question', itemClass: 'conv-msg from-agent kind-question',
  });
  assert.deepEqual(conversationMessageMeta({ direction: 'out', kind: 'error' }, ''), {
    role: 'agent', senderLabel: 'Team', kind: 'error', kindLabel: 'Error', kindMarker: '!', badgeClass: 'badge error', itemClass: 'conv-msg from-agent kind-error',
  });

  const olderOut = { id: 9, at: iso(5 * MIN), direction: 'out', kind: 'message', text: 'Earlier reply' };
  const userSent = { id: 10, at: iso(1 * MIN), direction: 'in', kind: 'message', text: 'Status?' };
  const newerIn = { id: 11, at: iso(30_000), direction: 'in', kind: 'message', text: 'Follow-up' };
  const reply = { id: 12, at: iso(10_000), direction: 'out', kind: 'message', text: 'All green' };
  const pending = { afterId: 10, sentAt: userSent.at };

  assert.equal(isTeamThinking([olderOut, userSent], null), false);
  assert.equal(isTeamThinking([olderOut, userSent], pending), true);
  assert.equal(isTeamThinking([olderOut, userSent, newerIn], pending), true);
  assert.equal(isTeamThinking([olderOut, userSent, reply], pending), false);
  assert.equal(isTeamThinking([{ at: iso(2 * MIN), direction: 'out', text: 'old' }], { sentAt: iso(1 * MIN) }), true);
  assert.equal(isTeamThinking([{ at: iso(10_000), direction: 'out', text: 'new' }], { sentAt: iso(1 * MIN) }), false);
});

test('0.4 web assets have no legacy dot/duty/routine/finished_at endpoints or wording and keep clean CSS classes', () => {
  const files = ['../web/logic.js', '../web/app.js', '../web/office.js', '../web/app.css'];
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\/api\/(dots|duties|routines)\b/, `${rel} must not call pre-0.4 endpoints`);
    assert.doesNotMatch(src, /\bfinished_at\b/, `${rel} must use ended_at, not finished_at`);
    assert.doesNotMatch(src, /\b(duty|duties|dotHud|dotPulse|dotMarker|dotObj|from-dot)\b/i, `${rel} must not retain dot/duty wording`);
  }
  const css = readFileSync(new URL('../web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.office\s+\.hud\s+\.pip\s*\{/, 'HUD status indicator uses scoped .pip rule');
  assert.match(css, /\.conv-msg\.from-agent\b/, 'conversation outgoing bubble style matches .conv-msg.from-agent');
});

test('layoutZones tolerates floating-point exact row fit (e.g. 2 * 11.4 + 2.4 === 25.2)', () => {
  const two = layoutZones(
    [{ key: 'a', width: 11.4, depth: 5 }, { key: 'b', width: 11.4, depth: 5 }],
    { gap: 2.4, maxRowWidth: 11.4 * 2 + 2.4, startZ: 9 },
  );
  assert.equal(two.positions.get('a').z, 9);
  assert.equal(two.positions.get('b').z, 9, 'both rooms stay on the same row despite IEEE 754 rounding');
});

test('chooseGridColumns and layoutOfficeGrid pack 8 rooms into a compact 3-column desktop grid and 2-column portrait grid', () => {
  assert.equal(chooseGridColumns(1), 1);
  assert.equal(chooseGridColumns(2), 2);
  assert.equal(chooseGridColumns(3), 3);
  assert.equal(chooseGridColumns(8), 3);
  assert.equal(chooseGridColumns(9), 3);
  assert.equal(chooseGridColumns(10), 4);
  assert.equal(chooseGridColumns(8, { portrait: true }), 2);
  assert.equal(chooseGridColumns(1, { portrait: true }), 1);

  const eight = Array.from({ length: 8 }, (_, i) => ({ key: `t${i + 1}`, width: 8.8, depth: 4.8 }));
  const desktop = layoutOfficeGrid(eight, { gap: 1.2, rowGap: 1.4, startZ: 9.4 });
  assert.equal(desktop.columns, 3);
  assert.equal(desktop.rows, 3);
  // Row 0 has 3 rooms centred around 0; row 2 has 2 rooms centred around 0.
  assert.equal(desktop.positions.get('t1').row, 0);
  assert.equal(desktop.positions.get('t2').x, 0);
  assert.equal(desktop.positions.get('t3').row, 0);
  assert.equal(desktop.positions.get('t4').row, 1);
  assert.equal(desktop.positions.get('t7').row, 2);
  assert.ok(Math.abs(desktop.positions.get('t7').x + desktop.positions.get('t8').x) < 1e-9, 'last row is symmetric around x=0');
  assert.ok(Math.abs(desktop.width - (8.8 * 3 + 1.2 * 2)) < 1e-9);
  assert.ok(Math.abs(desktop.depth - (9.4 + 4.8 * 3 + 1.4 * 2)) < 1e-9);

  // Portrait stacks into 2 columns x 4 rows instead of an 8-row corridor.
  const portrait = layoutOfficeGrid(eight, { gap: 1.2, rowGap: 1.4, startZ: 9.4, portrait: true });
  assert.equal(portrait.columns, 2);
  assert.equal(portrait.rows, 4);
  assert.ok(portrait.width < desktop.width);

  // Tight building size adapts to the grid without huge empty margins.
  const bDesk = compactBuildingSize(desktop, { minW: 24, minD: 15, sideMargin: 1.8, frontMargin: 1.6 });
  assert.equal(bDesk.w, 33);
  assert.equal(bDesk.d, 29);
  const small = compactBuildingSize(layoutOfficeGrid(eight.slice(0, 2), { gap: 1.2, rowGap: 1.4, startZ: 9.4 }));
  assert.equal(small.w, 24);
  assert.equal(small.d, 16);
});

test('sharedLoungeLayout and sharedLoungeSlotPlacement keep resting members inside the shared lounge without overlapping the suite', () => {
  for (const roomW of [24, 33, 44]) {
    const lounge = sharedLoungeLayout(roomW);
    assert.ok(lounge.x - lounge.w / 2 >= -roomW / 2 + 1.5, `clear of left wall at w=${roomW}`);
    assert.ok(lounge.x + lounge.w / 2 <= roomW / 2 - SUITE_W - 0.5, `clear of executive suite at w=${roomW}`);
    assert.ok(lounge.w >= 6 && lounge.d >= 4);
    const slots = Array.from({ length: MAX_LOUNGE_SLOTS }, (_, i) => sharedLoungeSlotPlacement(i, lounge.w));
    const coords = new Set(slots.map((s) => `${s.x},${s.z}`));
    assert.equal(coords.size, MAX_LOUNGE_SLOTS, `all ${MAX_LOUNGE_SLOTS} lounge slots distinct at w=${roomW}`);
    for (const s of slots) {
      assert.ok(Math.abs(s.x) <= lounge.w / 2, `slot x=${s.x} inside lounge width ${lounge.w}`);
      assert.ok(Math.abs(s.z) <= lounge.d / 2, `slot z=${s.z} inside lounge depth ${lounge.d}`);
    }
  }
  assert.deepEqual(sharedLoungeSlotPlacement(-5, 13.5), sharedLoungeSlotPlacement(0, 13.5));
  assert.deepEqual(sharedLoungeSlotPlacement(99, 13.5), sharedLoungeSlotPlacement(MAX_LOUNGE_SLOTS - 1, 13.5));
});

test('parseMetricComparison extracts latest, previous and numeric trend direction', () => {
  assert.deepEqual(parseMetricComparison({ name: 'Visits/day', latest: '1,420', previous: '1,180' }), {
    name: 'Visits/day', latest: '1,420', previous: '1,180', trend: 'up',
  });
  assert.deepEqual(parseMetricComparison({ name: 'Active lots', latest: '615', previous: '640' }), {
    name: 'Active lots', latest: '615', previous: '640', trend: 'down',
  });
  assert.deepEqual(parseMetricComparison({ name: 'Guides', latest: '94', previous: '94' }), {
    name: 'Guides', latest: '94', previous: '94', trend: 'flat',
  });
  assert.deepEqual(parseMetricComparison({ name: 'Errors', latest: '0', previous: '' }), {
    name: 'Errors', latest: '0', previous: '', trend: null,
  });
  assert.equal(parseMetricComparison(null), null);
});
