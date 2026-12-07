/**
 * Pure logic of the web UI (no DOM, no Three.js), shared by app.js and office.js and tested from
 * Node: which runs are drawn as people, `#n` numbering per persona, appearance,
 * desk assignment, zone layout, label declutter and camera framing.
 */

/** A stable small number for a string (colours, appearance). */
export function hashOf(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return h >>> 0;
}

/** Children of an element: flattened, without null, undefined or false (they would print as text). */
export function presentChildren(children) {
  return [children].flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false);
}

/** Milliseconds of an ISO date, or NaN. */
export function parseTime(value) {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/** Whether an in-progress task has had no update for more than two days. */
export function isTaskStale(task, now = Date.now()) {
  if (task?.status !== 'in_progress' || !task.updated_at) return false;
  const updated = parseTime(task.updated_at);
  return Number.isFinite(updated) && now - updated > 2 * 24 * 60 * 60 * 1000;
}

/** Map project IDs to display names from the projects endpoint. */
export function projectNamesOf(projects = []) {
  return new Map(projects.map((project) => [String(project.id), String(project.name)]));
}

/** Display a project name supplied by a record or projects lookup, falling back to its ID. */
export function projectNameOf(projectId, projectNames = new Map(), suppliedName = '') {
  return String(suppliedName || projectNames.get(String(projectId)) || projectId || 'workspace');
}

/**
 * What a run is in the office: 'working' (status running) or 'hidden'. Only running runs are
 * people; finished, dry and skipped runs are never drawn (the Runs panel keeps them).
 */
export function classifyRun(run) {
  return run && !run.dry_run && run.status === 'running' ? 'working' : 'hidden';
}

const personaKey = (run) => `${run.kind}\u0000${run.name}`;

/** Order of start: oldest first; ties by id. */
function byStart(a, b) {
  const ta = parseTime(a.started_at);
  const tb = parseTime(b.started_at);
  if (ta !== tb && !Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  return Number(a.id) - Number(b.id);
}

/**
 * Number the runs of the same persona by order of start: Map id -> {n, count, label}. The label is
 * `dev #2` when the persona has several runs and just `dev` when it has one.
 */
export function numberRuns(runs) {
  const groups = new Map();
  for (const run of runs) {
    const key = personaKey(run);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  const result = new Map();
  for (const list of groups.values()) {
    list.sort(byStart).forEach((run, i) => {
      result.set(run.id, { n: i + 1, count: list.length, label: list.length > 1 ? `${run.name} #${i + 1}` : run.name });
    });
  }
  return result;
}

/**
 * The runs drawn as people: [{run, state: 'working', n, count, label}], oldest start first. One
 * person per running run; numbering counts only those.
 */
export function selectPeople(runs) {
  const visible = runs.filter((run) => classifyRun(run) === 'working');
  const numbers = numberRuns(visible);
  return visible
    .map((run) => ({ run, state: 'working', ...numbers.get(run.id) }))
    .sort((a, b) => byStart(a.run, b.run));
}

/**
 * Pairs of desk neighbours in the same zone (desks 0-1, 2-3, ...), so they can glance at each other
 * now and then; an odd person out has no pair. `people` are {zoneKey, desk: {index}}.
 */
export function sharedZonePairs(people) {
  const byZone = new Map();
  for (const person of people) {
    if (!byZone.has(person.zoneKey)) byZone.set(person.zoneKey, []);
    byZone.get(person.zoneKey).push(person);
  }
  const pairs = [];
  for (const occupants of byZone.values()) {
    occupants.sort((a, b) => a.desk.index - b.desk.index);
    for (let i = 1; i < occupants.length; i += 2) pairs.push([occupants[i - 1], occupants[i]]);
  }
  return pairs;
}

/** A short bump from 0 to 1 and back over `duration` seconds after `start` (0 outside it): reactions. */
export function briefPulse(t, start, duration) {
  const progress = (t - start) / duration;
  return progress > 0 && progress < 1 ? Math.sin(Math.PI * progress) : 0;
}

export const HAIR_COLORS = ['#2b1d14', '#5a3a22', '#a9743c', '#d9b36a', '#7b2d1e', '#3a2f2a', '#b8afa6'];
export const SKIN_TONES = ['#f3d2b3', '#e5b88e', '#c8956b', '#a06b45', '#7a4b2f'];
export const HAIR_STYLES = ['short', 'long', 'bun', 'bald', 'curly'];
export const ACCESSORIES = ['none', 'glasses', 'headband'];
/**
 * Shirts, in the muted warm palette of the office (clay, mustard, olive, sage, dusty blue, plum,
 * sand, umber), as {h, s, l}: they tell personas apart without competing with the status colours.
 */
export const SHIRTS = [
  { h: 14 / 360, s: 0.46, l: 0.54 },
  { h: 38 / 360, s: 0.52, l: 0.56 },
  { h: 62 / 360, s: 0.22, l: 0.46 },
  { h: 96 / 360, s: 0.16, l: 0.6 },
  { h: 208 / 360, s: 0.2, l: 0.56 },
  { h: 326 / 360, s: 0.16, l: 0.5 },
  { h: 30 / 360, s: 0.3, l: 0.7 },
  { h: 22 / 360, s: 0.24, l: 0.36 },
];

/**
 * Look of a person (member or ad-hoc run). Everything that identifies them (shirt, skin, hairstyle)
 * comes from their name and stays consistent; when an ad-hoc persona has several concurrent runs,
 * each differs by accessory and hair colour (by `n`). Task runs wear a vest over a plain shirt,
 * and team leads carry `lead: true` so the 3D scene marks them clearly.
 */
export function appearanceOf(entity, n = 1, count = 1) {
  const name = entity?.name ?? '';
  const h = hashOf(name);
  const several = count > 1;
  const look = {
    skin: SKIN_TONES[(h >>> 4) % SKIN_TONES.length],
    hairStyle: HAIR_STYLES[(h >>> 8) % HAIR_STYLES.length],
    hairColor: HAIR_COLORS[((h >>> 12) + (several ? n - 1 : 0)) % HAIR_COLORS.length],
    accessory: several ? ACCESSORIES[(n - 1) % ACCESSORIES.length] : 'none',
    shirt: { ...SHIRTS[h % SHIRTS.length] },
    vest: null,
    lead: Boolean(entity?.lead),
  };
  if (entity?.kind === 'task') {
    look.shirt = { h: 0, s: 0, l: 0.93 };
    look.vest = { ...SHIRTS[h % SHIRTS.length] };
  }
  return look;
}

/** mm:ss from milliseconds (minutes keep counting past 59). */
export function formatElapsed(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '--:--';
  const total = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** "just now", "4 min ago". */
export function formatAgo(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  return minutes < 1 ? 'just now' : `${minutes} min ago`;
}

/**
 * Which labels stay visible. `items` are rectangles in screen pixels {id, x, y, w, h, priority}
 * (x, y: centre); the higher priority wins and a label that overlaps a kept one is hidden.
 * Returns the Set of ids to show.
 */
export function layoutLabels(items, gap = 4, blockers = []) {
  const shown = new Set();
  const kept = [];
  const order = items.map((item, i) => [item, i]).sort((a, b) => (b[0].priority - a[0].priority) || (a[1] - b[1]));
  for (const [item] of order) {
    // `blockers` are screen rectangles {x0, y0, x1, y1} (HUD, side panel): nothing is drawn under them.
    const covered = blockers.some((b) => item.x + item.w / 2 > b.x0 && item.x - item.w / 2 < b.x1
      && item.y + item.h / 2 > b.y0 && item.y - item.h / 2 < b.y1);
    if (covered) continue;
    const clash = kept.some((o) => Math.abs(o.x - item.x) < (o.w + item.w) / 2 + gap
      && Math.abs(o.y - item.y) < (o.h + item.h) / 2 + gap);
    if (clash) continue;
    kept.push(item);
    shown.add(item.id);
  }
  return shown;
}

/**
 * Desk of each person, stable between updates: `previous` is Map id -> desk index, `ids` the people
 * that must sit now. Whoever already had a desk keeps it; the others take the lowest free one.
 * `count` is how many desks the zone needs (at least `min`, always even: two columns).
 */
export function assignSeats(previous, ids, min = 2) {
  const seats = new Map();
  const used = new Set();
  for (const id of ids) {
    const old = previous.get(id);
    if (old !== undefined && !used.has(old)) {
      seats.set(id, old);
      used.add(old);
    }
  }
  for (const id of ids) {
    if (seats.has(id)) continue;
    let seat = 0;
    while (used.has(seat)) seat += 1;
    seats.set(id, seat);
    used.add(seat);
  }
  const highest = used.size ? Math.max(...used) + 1 : 0;
  const count = Math.max(min, highest + (highest % 2));
  return { seats, count };
}

/**
 * Place zones (each {key, width, depth}) in rows no wider than `maxRowWidth`, each row centred on
 * x = 0. Returns {positions: Map key -> {x (centre), z (back edge)}, width, depth}: the extent of
 * everything placed (depth is the z of the front edge of the last row).
 */
export function layoutZones(zones, { maxRowWidth = 44, gap = 1.5, rowGap = 1.5, startZ = 4 } = {}) {
  const rows = [];
  let row = { items: [], width: 0, depth: 0 };
  for (const zone of zones) {
    const need = zone.width + (row.items.length ? gap : 0);
    if (row.items.length && row.width + need > maxRowWidth + 1e-9) {
      rows.push(row);
      row = { items: [], width: 0, depth: 0 };
    }
    row.width += zone.width + (row.items.length ? gap : 0);
    row.depth = Math.max(row.depth, zone.depth);
    row.items.push(zone);
  }
  if (row.items.length) rows.push(row);
  const positions = new Map();
  let z = startZ;
  let width = 0;
  for (const r of rows) {
    let x = -r.width / 2;
    for (const zone of r.items) {
      positions.set(zone.key, { x: x + zone.width / 2, z });
      x += zone.width + gap;
    }
    width = Math.max(width, r.width);
    z += r.depth + rowGap;
  }
  return { positions, width, depth: rows.length ? z - rowGap : startZ };
}

/**
 * Choose a compact number of grid columns for `count` team rooms:
 * - Portrait screens: 1 column for 1 room, 2 columns otherwise (avoids a single endless corridor).
 * - Landscape screens: 1..2 rooms side by side, 3..9 rooms in 3 compact columns, 10+ in 4 columns.
 */
export function chooseGridColumns(count, { portrait = false } = {}) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 1) return 1;
  if (portrait) return 2;
  if (n <= 2) return 2;
  if (n <= 9) return 3;
  return 4;
}

/**
 * Lay out rooms in an explicit compact grid of `columns` columns (centred per row around x = 0),
 * with short corridors (`gap`, `rowGap`) starting at `startZ`.
 * Returns `{ positions: Map(key -> { x, z, row, col }), width, depth, columns, rows }`.
 */
export function layoutOfficeGrid(zones, {
  columns, gap = 1.2, rowGap = 1.4, startZ = 9.4, portrait = false,
} = {}) {
  const list = Array.isArray(zones) ? zones : [];
  const cols = Math.max(1, Math.floor(columns ?? chooseGridColumns(list.length, { portrait })));
  const rows = [];
  for (let i = 0; i < list.length; i += cols) {
    const items = list.slice(i, i + cols);
    const rowW = items.reduce((sum, item, idx) => sum + item.width + (idx ? gap : 0), 0);
    const rowD = items.reduce((max, item) => Math.max(max, item.depth), 0);
    rows.push({ items, width: rowW, depth: rowD });
  }
  const positions = new Map();
  let z = startZ;
  let width = 0;
  rows.forEach((r, rowIdx) => {
    let x = -r.width / 2;
    r.items.forEach((zone, colIdx) => {
      positions.set(zone.key, { x: x + zone.width / 2, z, row: rowIdx, col: colIdx });
      x += zone.width + gap;
    });
    width = Math.max(width, r.width);
    z += r.depth + rowGap;
  });
  return {
    positions,
    width,
    depth: rows.length ? z - rowGap : startZ,
    columns: cols,
    rows: rows.length,
  };
}

/**
 * Tight building footprint around the laid-out team grid: no oversized empty margins or unused floor.
 */
export function compactBuildingSize(extent, {
  minW = 24, minD = 15, sideMargin = 1.8, frontMargin = 1.6,
} = {}) {
  return {
    w: Math.max(minW, Math.ceil((extent?.width ?? 0) + sideMargin * 2)),
    d: Math.max(minD, Math.ceil((extent?.depth ?? 0) + frontMargin)),
  };
}

/**
 * Placement of the shared common lounge in the back strip beside the executive suite:
 * uses the space in front of the whiteboard so there is no dead floor between the back wall and the team grid.
 */
export function sharedLoungeLayout(roomW, {
  suiteW = SUITE_W, startZ = 2.3, endZ = 8.1, leftMargin = 2.1, rightGap = 1.1, maxW = 14.5,
} = {}) {
  const leftEdge = -roomW / 2 + leftMargin;
  const rightEdge = roomW / 2 - suiteW - rightGap;
  const availW = Math.max(6, rightEdge - leftEdge);
  const w = Math.min(maxW, availW);
  const x = (leftEdge + rightEdge) / 2;
  const d = Math.max(4, endZ - startZ);
  const z = (startZ + endZ) / 2;
  return { x, z, w, d };
}

/** Shared common lounge slots: up to 16 resting members arranged in a conversational cluster around the central coffee table & espresso bar. */
export const MAX_LOUNGE_SLOTS = 16;
const SHARED_LOUNGE_SLOTS = [
  // Back 3-seat sofa facing forward
  { x: -0.9, z: -1.45, rotY: Math.PI, pose: 'seated' },
  { x: 0.2, z: -1.45, rotY: Math.PI, pose: 'seated' },
  { x: 1.3, z: -1.45, rotY: Math.PI, pose: 'seated' },
  // Left 2-seat sofa facing east toward the central coffee table
  { x: -2.55, z: -0.2, rotY: -Math.PI * 0.5, pose: 'seated' },
  { x: -2.55, z: 0.95, rotY: -Math.PI * 0.5, pose: 'seated' },
  // Two right armchairs facing west toward the central coffee table
  { x: 3.1, z: -0.35, rotY: Math.PI * 0.55, pose: 'seated' },
  { x: 3.1, z: 1.05, rotY: Math.PI * 0.42, pose: 'seated' },
  // Two front poufs facing back toward the group
  { x: -0.6, z: 1.68, rotY: 0.12, pose: 'seated' },
  { x: 1.15, z: 1.68, rotY: -0.12, pose: 'seated' },
  // Corner lounge chair
  { x: 4.55, z: -1.05, rotY: Math.PI * 0.72, pose: 'seated' },
  // Standing conversational spots around the espresso bar & lounge perimeter
  { x: -4.45, z: -0.8, rotY: -Math.PI * 0.4, pose: 'standing' },
  { x: -4.2, z: 0.85, rotY: -Math.PI * 0.35, pose: 'standing' },
  { x: -1.75, z: 1.85, rotY: -0.3, pose: 'standing' },
  { x: 2.25, z: 1.85, rotY: 0.3, pose: 'standing' },
  { x: 4.5, z: 0.45, rotY: Math.PI * 0.5, pose: 'standing' },
  { x: -3.5, z: -1.6, rotY: -Math.PI * 0.7, pose: 'standing' },
];

/** Local position, facing angle and pose for slot `index` inside the shared common lounge, scaled to fit `loungeWidth`. */
export function sharedLoungeSlotPlacement(index, loungeWidth = 13.5) {
  const slot = SHARED_LOUNGE_SLOTS[Math.min(Math.max(Math.floor(index) || 0, 0), SHARED_LOUNGE_SLOTS.length - 1)];
  const scaleX = Math.min(1, Math.max(0.55, (loungeWidth - 1.2) / 11.4));
  return {
    x: Number((slot.x * scaleX).toFixed(3)),
    z: slot.z,
    rotY: slot.rotY,
    pose: slot.pose,
  };
}

const BOX_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

/**
 * Camera that frames a box on the floor ({minX, maxX, minZ, maxZ, height}, or an array of them) seen from the front and
 * above. `fov` is the vertical field of view in degrees. Returns {target, position, distance}.
 * The camera looks along a fixed direction (`elevation` above the floor, turned `azimuth` radians
 * from the front: negative looks from the front-left); it is as close as it can be with every
 * corner of the box (grown by `margin`) inside the free part of the view, which is centred on the
 * overlays' free area (`insetLeft`/`insetRight` are the fractions covered on each side; `overlays`
 * are partial-height corner rects `{side: 'left'|'right', x0, x1, y0, y1}` in NDC so content below
 * a top-left HUD can still use the full width) and on the box as it appears on screen, so the room
 * fills what is left of the window. With `alignTop`, the box touches the top of the free area
 * instead of being centred: the spare height goes to the floor in front of it, never to the
 * background above the walls.
 */
export function frameBox(box, {
  fov = 45, aspect = 1.6, elevation = 0.66, azimuth = 0, margin = 0.3, insetLeft = 0, insetRight = 0, pad = 0.03,
  alignTop = false, overlays = [],
} = {}) {
  // Several boxes (an array) are framed together: only their own corners count, not their union's.
  const boxes = Array.isArray(box) ? box : [box];
  const height = Math.max(...boxes.map((b) => b.height ?? 3));
  const tanV = Math.tan((fov * Math.PI) / 360);
  const tanH = tanV * Math.max(0.2, aspect);
  const cx = (Math.min(...boxes.map((b) => b.minX)) + Math.max(...boxes.map((b) => b.maxX))) / 2;
  const cz = (Math.min(...boxes.map((b) => b.minZ)) + Math.max(...boxes.map((b) => b.maxZ))) / 2;
  const cy = Math.min(1.2, height / 3);
  // Free part of the view in normalised coordinates (-1 left edge, 1 right edge), without the overlays.
  const xMin = -1 + 2 * insetLeft + pad;
  const xMax = Math.max(xMin + 0.1, 1 - 2 * insetRight - pad);
  const yMin = -1 + pad;
  const yMax = 1 - pad;
  const sin = Math.sin(elevation);
  const cos = Math.cos(elevation);
  const sa = Math.sin(azimuth);
  const ca = Math.cos(azimuth);
  // Camera frame: it sits at target + distance * back, looks along -back; right and up span the screen.
  const back = [sa * cos, sin, ca * cos];
  const right = [ca, 0, -sa];
  const upv = [-sa * sin, cos, -ca * sin];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const boxCorners = boxes.map((b) => {
    const pts = [];
    for (const x of [b.minX - margin, b.maxX + margin]) {
      for (const z of [b.minZ - margin, b.maxZ + margin]) {
        for (const y of [0, b.height ?? 3]) pts.push([x, y, z]);
      }
    }
    return pts;
  });
  // How far the projected boxes must move horizontally (right > 0, left < 0) to clear partial-height overlays.
  const overlayPush = (projBoxes) => {
    let pushRight = 0;
    let pushLeft = 0;
    for (const ov of overlays) {
      const oy0 = ov.y0 - pad;
      const oy1 = ov.y1 + pad;
      const checkX = (minX, maxX) => {
        if (ov.side === 'right') {
          const ox0 = ov.x0 - pad;
          if (maxX > ox0) pushLeft = Math.max(pushLeft, maxX - ox0);
        } else {
          const ox1 = ov.x1 + pad;
          if (minX < ox1) pushRight = Math.max(pushRight, ox1 - minX);
        }
      };
      for (const pts of projBoxes) {
        for (const [sx, sy] of pts) {
          if (sy >= oy0 && sy <= oy1) checkX(sx, sx);
        }
        for (const [ia, ib] of BOX_EDGES) {
          const [ax, ay] = pts[ia];
          const [bx, by] = pts[ib];
          if (Math.max(ay, by) < oy0 || Math.min(ay, by) > oy1) continue;
          const dy = by - ay;
          if (Math.abs(dy) < 1e-9) {
            checkX(Math.min(ax, bx), Math.max(ax, bx));
          } else {
            let t0 = (oy0 - ay) / dy;
            let t1 = (oy1 - ay) / dy;
            if (t0 > t1) [t0, t1] = [t1, t0];
            t0 = Math.max(0, t0);
            t1 = Math.min(1, t1);
            if (t0 <= t1) {
              const xa = ax + t0 * (bx - ax);
              const xb = ax + t1 * (bx - ax);
              checkX(Math.min(xa, xb), Math.max(xa, xb));
            }
          }
        }
      }
    }
    return { pushRight, pushLeft };
  };
  // Where the corners fall on screen for a camera at `p`; null if one is behind it.
  const project = (p) => {
    const out = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, depth: 0, boxes: [] };
    let count = 0;
    for (const pts of boxCorners) {
      const projPts = [];
      for (const [x, y, z] of pts) {
        const d = [x - p.x, y - p.y, z - p.z];
        const along = -dot(d, back); // along the view direction
        if (along < 0.1) return null;
        const sx = dot(d, right) / along / tanH;
        const sy = dot(d, upv) / along / tanV;
        out.x0 = Math.min(out.x0, sx);
        out.x1 = Math.max(out.x1, sx);
        out.y0 = Math.min(out.y0, sy);
        out.y1 = Math.max(out.y1, sy);
        out.depth += along;
        count += 1;
        projPts.push([sx, sy]);
      }
      out.boxes.push(projPts);
    }
    out.depth /= count;
    return out;
  };
  // For a distance, slide the camera sideways and up/down (keeping its direction) until the corners
  // are centred in the free area (and clear of partial overlays); returns the camera position if they fit, else null.
  const place = (distance) => {
    const p = { x: cx + distance * back[0], y: cy + distance * back[1], z: cz + distance * back[2] };
    const steps = overlays.length ? 16 : 12;
    for (let i = 0; i < steps; i += 1) {
      const view = project(p);
      if (!view) return null;
      let dr;
      if (overlays.length) {
        const { pushRight, pushLeft } = overlayPush(view.boxes);
        const centerShift = (xMin + xMax) / 2 - (view.x0 + view.x1) / 2;
        const minShift = Math.max(xMin - view.x0, pushRight);
        const maxShift = Math.min(xMax - view.x1, -pushLeft);
        const shiftX = minShift <= maxShift
          ? Math.max(minShift, Math.min(maxShift, centerShift))
          : (minShift + maxShift) / 2;
        dr = -shiftX * view.depth * tanH;
      } else {
        dr = ((view.x0 + view.x1) / 2 - (xMin + xMax) / 2) * view.depth * tanH;
      }
      const du = (alignTop ? view.y1 - yMax : (view.y0 + view.y1) / 2 - (yMin + yMax) / 2) * view.depth * tanV;
      p.x += dr * right[0] + du * upv[0];
      p.y += dr * right[1] + du * upv[1];
      p.z += dr * right[2] + du * upv[2];
    }
    const view = project(p);
    if (!view) return null;
    if (overlays.length) {
      const { pushRight, pushLeft } = overlayPush(view.boxes);
      return view.x0 >= xMin - 1e-3 && view.x1 <= xMax + 1e-3
        && view.y0 >= yMin - 1e-3 && view.y1 <= yMax + 1e-3
        && pushRight <= 1e-3 && pushLeft <= 1e-3 ? p : null;
    }
    return view.x1 - view.x0 <= xMax - xMin && view.y1 - view.y0 <= yMax - yMin ? p : null;
  };
  let lo = 0.5;
  let hi = 2000;
  for (let i = 0; i < 50; i += 1) {
    const mid = (lo + hi) / 2;
    if (place(mid)) hi = mid;
    else lo = mid;
  }
  const position = place(hi) ?? { x: cx + hi * back[0], y: cy + hi * back[1], z: cz + hi * back[2] };
  // The target is where the view axis meets the floor (y = 0), so orbit controls that keep their
  // target on the floor do not tilt the view.
  const reach = back[1] > 1e-6 ? position.y / back[1] : hi;
  const target = { x: position.x - reach * back[0], y: position.y - reach * back[1], z: position.z - reach * back[2] };
  return { target, distance: hi, position };
}

/**
 * Fractions of the view width covered by overlays on each side: `rects` are {x0, x1} in pixels
 * relative to the view of width `width`; one in the left half counts as left, the rest as right.
 * A rect wider than half the view is a bar across it (the HUD on a phone), not a side: it is ignored.
 * Each side is capped at `max`.
 */
export function viewInsets(rects, width, max = 0.45) {
  let left = 0;
  let right = 0;
  if (width > 0) {
    for (const r of rects) {
      if (r.x1 - r.x0 > width / 2) continue;
      if ((r.x0 + r.x1) / 2 < width / 2) left = Math.max(left, r.x1 / width);
      else right = Math.max(right, (width - r.x0) / width);
    }
  }
  return { left: Math.min(max, Math.max(0, left)), right: Math.min(max, Math.max(0, right)) };
}

/**
 * Like viewInsets, but keeps partial-height corner overlays (e.g. a top-left HUD that leaves the
 * bottom half open) as 2D NDC rects in `overlays` instead of reserving a full-height strip.
 * Full-height side panels (>= 75 % of `height`) still go into `left` / `right`.
 */
export function viewAvoid(rects, width, height, max = 0.45) {
  let left = 0;
  let right = 0;
  const overlays = [];
  if (width > 0 && height > 0) {
    for (const r of rects) {
      if (r.x1 - r.x0 > width / 2) continue;
      const isLeft = (r.x0 + r.x1) / 2 < width / 2;
      const fullHeight = !Number.isFinite(r.y0) || !Number.isFinite(r.y1) || (r.y1 - r.y0) >= height * 0.75;
      if (fullHeight) {
        if (isLeft) left = Math.max(left, r.x1 / width);
        else right = Math.max(right, (width - r.x0) / width);
      } else {
        const y0 = 1 - 2 * Math.min(1, Math.max(0, r.y1 / height));
        const y1 = 1 - 2 * Math.min(1, Math.max(0, r.y0 / height));
        if (isLeft) {
          const frac = Math.min(max, Math.max(0, r.x1 / width));
          overlays.push({ side: 'left', x0: -1, x1: -1 + 2 * frac, y0, y1 });
        } else {
          const frac = Math.min(max, Math.max(0, (width - r.x0) / width));
          overlays.push({ side: 'right', x0: 1 - 2 * frac, x1: 1, y0, y1 });
        }
      }
    }
  }
  return { left: Math.min(max, Math.max(0, left)), right: Math.min(max, Math.max(0, right)), overlays };
}

/** Event kinds an agent sends that the office shows over its head. */
export const SIGNAL_KINDS = ['question', 'blocked', 'note'];

/** Label priority for a person: pending questions and blockers beat every other label. */
export function signalPriority(signal) {
  if (!signal) return 20;
  return signal.kind === 'note' ? 80 : 120;
}

/**
 * Move a screen-space label `{x, y, w, h}` vertically so it never overlaps any rectangle in `avoid`
 * (each `{x0, y0, x1, y1}` — e.g. projected zone signs). Prefers lifting just above the obstacle;
 * falls back to placing below if lifting goes past `minY`. Clamps x inside `[pad, maxX - pad]`.
 */
export function nudgeClearOf(item, avoid = [], { gap = 6, minY = 8, maxY = Infinity, maxX = Infinity, pad = 8 } = {}) {
  const halfW = item.w / 2;
  const halfH = item.h / 2;
  let x = item.x;
  if (Number.isFinite(maxX) && maxX > item.w + pad * 2) {
    x = Math.max(pad + halfW, Math.min(maxX - pad - halfW, x));
  }
  const hits = (cx, cy) => avoid.filter((r) => cx + halfW + gap > r.x0 && cx - halfW - gap < r.x1
    && cy + halfH + gap > r.y0 && cy - halfH - gap < r.y1);
  if (!hits(x, item.y).length) return { x, y: item.y };

  // Try lifting above every obstacle it runs into, iteratively.
  let up = item.y;
  for (let i = 0; i < 6; i += 1) {
    const clash = hits(x, up);
    if (!clash.length) break;
    up = Math.min(...clash.map((r) => r.y0)) - gap - halfH;
  }
  const upOk = up - halfH >= minY && !hits(x, up).length;

  // Also try dropping below, in case lifting would leave the viewport.
  let down = item.y;
  for (let i = 0; i < 6; i += 1) {
    const clash = hits(x, down);
    if (!clash.length) break;
    down = Math.max(...clash.map((r) => r.y1)) + gap + halfH;
  }
  const downOk = down + halfH <= maxY && !hits(x, down).length;

  if (upOk) return { x, y: up };
  if (downOk) return { x, y: down };
  return { x, y: Math.max(minY + halfH, Math.min(maxY - halfH, up)) };
}

/**
 * What each working agent is signalling, from run events ({id, run_id, at, direction, kind, message}):
 * Map run id -> {kind, message, id}. A question or a blocked notice stays until somebody answers the
 * run (an `in` event after it); a note shows for `noteMs` after it was sent. The latest question or
 * blocked notice wins.
 */
export function signalsOf(events, now, { noteMs = 20000 } = {}) {
  const signals = new Map();
  const sorted = (Array.isArray(events) ? events : []).slice().sort((a, b) => a.id - b.id);
  for (const event of sorted) {
    if (event.direction === 'in') {
      signals.delete(event.run_id);
      continue;
    }
    if (event.direction !== 'out' || !SIGNAL_KINDS.includes(event.kind)) continue;
    if (event.kind === 'note') {
      // A note is brief and never hides a question or a blocked notice still waiting for an answer.
      const pending = signals.get(event.run_id);
      if (!(now - parseTime(event.at) < noteMs) || (pending && pending.kind !== 'note')) continue;
    }
    signals.set(event.run_id, { kind: event.kind, message: String(event.message ?? ''), id: event.id });
  }
  return signals;
}

/** What the camera shows at load and while nothing moved it: the busy rooms if someone works, else the whole office. */
export function initialView(workingPeople) {
  return workingPeople > 0 ? 'busy' : 'all';
}

/** Smallest room: the wall furniture (calendar, whiteboard, cabinet, rack) and the executive office in the back corner need about this width. */
export const ROOM_MIN_W = 46;
export const ROOM_MIN_D = 16;

/**
 * Size of the room for the placed zones (`extent` = {width, depth} from layoutZones): zones plus a
 * margin on each side and in front, never smaller than the minimum.
 */
export function roomSize(extent, { minW = ROOM_MIN_W, minD = ROOM_MIN_D, sideMargin = 4, frontMargin = 3 } = {}) {
  return {
    w: Math.max(minW, Math.ceil((extent?.width ?? 0) + sideMargin * 2)),
    d: Math.max(minD, Math.ceil((extent?.depth ?? 0) + frontMargin)),
  };
}

/** The whiteboard keeps the proportions of its header texture, and hangs with its top edge this high (the wall is 8). */
export const BOARD_ASPECT = 4.4;
export const BOARD_TOP = 5.6;

/**
 * Where the things on the back wall go for a room `w` wide, left to right: calendar, whiteboard,
 * filing cabinet and server rack, as one group centred on the wall. The whiteboard takes what is
 * left (up to `maxBoard`); `perRow` is how many post-its (step 1.1) fit in each of its 3 columns
 * (at most 6, so a column holds at most 18). `reserveRight` is the width of the back-right corner kept
 * free (the executive office): the group is laid out for the rest and sits against the left side.
 */
export function wallLayout(w, {
  calendarW = 9, cabinetW = 1.4, rackW = 1.6, gap = 1.2, margin = 0.8, maxBoard = 19, reserveRight = 0,
} = {}) {
  const shift = -reserveRight / 2;
  w -= reserveRight;
  const fixed = margin * 2 + calendarW + cabinetW + rackW + gap * 3;
  const boardW = Math.max(8, Math.min(maxBoard, w - fixed));
  const total = fixed + boardW;
  let x = -total / 2 + margin;
  const calendarX = x + calendarW / 2;
  x += calendarW + gap;
  const boardX = x + boardW / 2;
  x += boardW + gap;
  const cabinetX = x + cabinetW / 2;
  x += cabinetW + gap;
  const rackX = x + rackW / 2;
  const colW = boardW / 3;
  const boardH = boardW / BOARD_ASPECT;
  return {
    calendar: { x: calendarX + shift, w: calendarW },
    board: { x: boardX + shift, w: boardW, h: boardH, y: BOARD_TOP - boardH / 2 },
    cabinet: { x: cabinetX + shift },
    rack: { x: rackX + shift },
    perRow: Math.max(1, Math.min(6, Math.floor((colW - 0.5) / 1.1))),
  };
}

/**
 * A pill (rounded background) around a text that measures `textWidth`: padding on both sides, never
 * narrower than `minWidth`. Returns {width, textX}: the pill width and where the text starts inside it.
 */
export function fitPill(textWidth, { pad = 24, minWidth = 0 } = {}) {
  const width = Math.max(minWidth, Math.ceil(textWidth + pad * 2));
  return { width, textX: Math.round((width - textWidth) / 2) };
}

/**
 * Largest font size from `startPx` down to `minPx` (steps of 2) at which `text` fits `maxWidth`;
 * `measure(text, px)` gives the width. Returns {px, fits}.
 */
export function fitFontSize(measure, text, maxWidth, startPx, minPx) {
  let px = startPx;
  while (px > minPx && measure(text, px) > maxWidth) px -= 2;
  px = Math.max(px, minPx);
  return { px, fits: measure(text, px) <= maxWidth };
}

// ---- The CEOs: main Claude Code sessions with a presence (GET /api/presence) -------------------

/**
 * The executive office: a glass-walled corner of the room (back right), on its own rug, with a big
 * desk. Its size in metres. The zones start in front of it (ZONES_START_Z) so nothing overlaps.
 */
export const SUITE_W = 10;
export const SUITE_D = 8.5;
export const ZONES_START_Z = SUITE_D + 1.5;
/** How many CEOs the office draws (slots at the big desk); the rest are only counted. */
export const MAX_CEOS = 3;
/** Offsets along the desk (z, from the middle of the suite) of each slot: the first CEO sits in the middle. */
export const CEO_SLOT_Z = [0, 1.9, -1.9];
/** Suite-local x (from its west glass) of the big desk's centre; a seated CEO sits east of it and faces the office (west). */
export const CEO_DESK_X = SUITE_W - 2.3;
export const CEO_JACKETS = ['#3b302a', '#4a3b33', '#2f2a27', '#54463c', '#3d3a33', '#463a3f'];
export const CEO_TIES = ['#b5523b', '#c08a3e', '#7d5a6e', '#5f7a64', '#9c4a3a'];

/** "directing 3 agents", "directing 1 agent", "no agents running". */
export function directingText(count) {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (!n) return 'no agents running';
  return `directing ${n} agent${n === 1 ? '' : 's'}`;
}

/**
 * The CEOs to draw from the presences the API gives: [{session, state: 'busy'|'idle', cwd, startedAt,
 * count, agentIds, text}], oldest first (ties by name), at most `max`; `hidden` counts the others.
 * Entries without a session name are ignored, a repeated session counts once, and any state but
 * `busy` is `idle`. `count` is the number of agents the session is directing (agent_count, else its list).
 */
export function selectCeos(presences, { max = MAX_CEOS } = {}) {
  const seen = new Map();
  for (const entry of Array.isArray(presences) ? presences : []) {
    const session = typeof entry?.session === 'string' ? entry.session.trim() : '';
    if (!session || seen.has(session)) continue;
    const agentIds = (Array.isArray(entry.agents) ? entry.agents : []).map((a) => a?.id).filter((id) => id !== undefined && id !== null);
    const count = Number.isFinite(entry.agent_count) ? entry.agent_count : agentIds.length;
    seen.set(session, {
      session,
      label: ceoLabelOf(entry),
      state: entry.state === 'busy' ? 'busy' : 'idle',
      cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
      startedAt: entry.started_at ?? null,
      count,
      agentIds,
      text: directingText(count),
    });
  }
  const sorted = [...seen.values()].sort((a, b) => byStart({ started_at: a.startedAt, id: 0 }, { started_at: b.startedAt, id: 0 })
    || a.session.localeCompare(b.session));
  return { ceos: sorted.slice(0, Math.max(0, max)), hidden: Math.max(0, sorted.length - Math.max(0, max)) };
}

/**
 * Where a CEO is in the suite (suite-local x, z and the rotation that makes them face the office,
 * towards -x): busy, seated at the big desk, active; idle, standing by the glass, still. `slot` picks
 * the place along the desk (CEO_SLOT_Z), so a CEO never moves when another one comes or goes.
 */
export function ceoPlacement(state, slot = 0) {
  const z = SUITE_D / 2 + CEO_SLOT_Z[Math.min(Math.max(Math.floor(slot) || 0, 0), MAX_CEOS - 1)];
  return state === 'busy'
    ? { pose: 'seated', x: CEO_DESK_X + 0.97, z, rotY: Math.PI / 2 }
    : { pose: 'standing', x: 1.1, z, rotY: Math.PI / 2 };
}

/**
 * Look of a CEO: the hair, skin and glasses come from the session name (like any person) but they
 * always wear a white shirt under a jacket and a tie, which no agent does.
 */
export function ceoLook(session) {
  const h = hashOf(`ceo:${session}`);
  return {
    ...appearanceOf({ name: session, kind: 'agent' }, 1, 1),
    accessory: (h >>> 3) % 2 ? 'glasses' : 'none',
    shirt: { h: 0, s: 0, l: 0.96 },
    jacket: CEO_JACKETS[(h >>> 6) % CEO_JACKETS.length],
    tie: CEO_TIES[(h >>> 10) % CEO_TIES.length],
  };
}

/**
 * The box "Whole office" frames for a room: floor and walls (the executive office is inside the room).
 * The zones' minX, minZ, maxZ and height never depend on it.
 */
export function wholeBox(room, { wallH = 8 } = {}) {
  return { minX: -room.w / 2 - 0.4, maxX: room.w / 2 + 0.4, minZ: -0.4, maxZ: room.d, height: wallH };
}

/** z of the windows of one side wall (-1 left, 1 right) of a room `d` deep (the right ones are behind the executive office at the back). */
export function windowZs(side, d) {
  const zs = [];
  for (let z = side < 0 ? 12 : 6; z < d - 2; z += 8) zs.push(z);
  return zs;
}

/** The name a CEO is shown with: its label, never the socket path of its session. */
export function ceoLabelOf(entry) {
  const label = typeof entry?.label === 'string' ? entry.label.trim() : '';
  if (label) return label;
  const session = typeof entry?.session === 'string' ? entry.session.trim() : '';
  if (!session.startsWith('uds:')) return session;
  const id = session.slice(4).split('/').pop().replace(/\.[^.]*$/, '');
  return id ? `session·${id.slice(-6)}` : 'session';
}

/** The HUD line of a CEO: "CEO · Workspace·61164 · busy · directing 2 agents". */
export function ceoHudLine(ceo) {
  return `CEO · ${ceo.label ?? ceo.session} · ${ceo.state} · ${ceo.text}`;
}

/** Run ids of the agents of the CEO named `session` (an empty Set for an unknown one or null). */
export function ceoAgentSet(ceos, session) {
  return new Set(ceos.find((c) => c.session === session)?.agentIds ?? []);
}

// ---- Tasks (unified one-off & recurring tasks, GET /api/tasks) --------------------------------

const RECURRING_STATUS_RANK = { waiting: 0, open: 1, in_progress: 1, paused: 2, done: 3, retired: 4 };

/** Whether a task row is a recurring task (`recurrence` is set). */
export function isRecurringTask(task) {
  return Boolean(task && typeof task === 'object' && task.recurrence);
}

/** Whether a recurring task currently has a run in progress. */
export function isTaskRunning(task, runs = []) {
  if (!task || typeof task !== 'object') return false;
  if (task.running === true) return true;
  if (task.last_run?.status === 'running') return true;
  if (Array.isArray(task.runs) && task.runs.some((r) => r?.status === 'running')) return true;
  if (Array.isArray(runs) && task.id !== undefined && task.id !== null) {
    return runs.some((r) => classifyRun(r) === 'working' && r.kind === 'task' && r.task_id === task.id);
  }
  return false;
}

/**
 * Display status and badge class for a recurring task. An open recurring task with `awaiting_reply`
 * maps to `waiting` ("Waiting for reply"); paused, done and retired keep their own status.
 */
export function taskStatusOf(task) {
  if (!task || typeof task !== 'object') {
    return { key: 'open', label: 'Active', badge: 'active', waiting: false };
  }
  if (task.status === 'done') return { key: 'done', label: 'Done', badge: 'done', waiting: false };
  if (task.status === 'retired') return { key: 'retired', label: 'Retired', badge: 'skipped', waiting: false };
  if (task.status === 'paused') return { key: 'paused', label: 'Paused', badge: 'paused', waiting: false };
  if (task.awaiting_reply) return { key: 'waiting', label: 'Waiting for reply', badge: 'waiting', waiting: true };
  if (task.status === 'in_progress') return { key: 'in_progress', label: 'In progress', badge: 'in_progress', waiting: false };
  if (task.status === 'open' || task.status === 'active' || !task.status) {
    return { key: 'open', label: 'Active', badge: 'active', waiting: false };
  }
  return { key: String(task.status), label: String(task.status), badge: 'skipped', waiting: false };
}

/** Last run summary text from a task (from inline fields or recent runs), or empty string. */
export function taskLastRunSummary(task) {
  if (!task || typeof task !== 'object') return '';
  if (typeof task.last_run_summary === 'string' && task.last_run_summary.trim()) return task.last_run_summary.trim();
  if (typeof task.last_run?.summary === 'string' && task.last_run.summary.trim()) return task.last_run.summary.trim();
  if (Array.isArray(task.runs)) {
    for (const r of task.runs) {
      if (typeof r?.summary === 'string' && r.summary.trim()) return r.summary.trim();
    }
  }
  return '';
}

/**
 * Sort recurring tasks for display: waiting-for-reply first (longest waiting first), then active
 * (soonest next check first), then paused, done and retired (most recently updated first).
 * Deterministic tie-breaking by id; does not mutate the input array.
 */
export function sortRecurringTasks(tasks) {
  if (!Array.isArray(tasks)) return [];
  const timeOr = (value, fallback) => {
    const t = parseTime(value);
    return Number.isFinite(t) ? t : fallback;
  };
  return tasks
    .filter((t) => t && typeof t === 'object')
    .slice()
    .sort((a, b) => {
      const sa = taskStatusOf(a).key;
      const sb = taskStatusOf(b).key;
      const ra = RECURRING_STATUS_RANK[sa] ?? 5;
      const rb = RECURRING_STATUS_RANK[sb] ?? 5;
      if (ra !== rb) return ra - rb;
      if (sa === 'waiting') {
        const diff = timeOr(a.updated_at ?? a.created_at, Infinity) - timeOr(b.updated_at ?? b.created_at, Infinity);
        if (diff) return diff;
      } else if (sa === 'open' || sa === 'in_progress') {
        const diff = timeOr(a.next_check_at ?? a.next_run, Infinity) - timeOr(b.next_check_at ?? b.next_run, Infinity);
        if (diff) return diff;
        const created = timeOr(a.created_at, Infinity) - timeOr(b.created_at, Infinity);
        if (created) return created;
      } else {
        const diff = timeOr(b.updated_at ?? b.created_at, -Infinity) - timeOr(a.updated_at ?? a.created_at, -Infinity);
        if (diff) return diff;
      }
      return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });
}

/**
 * Relative time until a future ISO timestamp (e.g. "due now", "in <1 min", "in 15 min",
 * "in 2 h", "in 3 d"). Invalid or missing values give "—".
 */
export function formatRelativeNext(value, now = Date.now()) {
  const target = typeof value === 'number' ? value : parseTime(value);
  if (!Number.isFinite(target) || !Number.isFinite(now)) return '—';
  const diff = target - now;
  if (diff <= 0) return 'due now';
  if (diff < 60_000) return 'in <1 min';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(diff / 3_600_000);
  if (hours < 24) return `in ${hours} h`;
  const days = Math.round(diff / 86_400_000);
  return `in ${days} d`;
}

/** Human-readable next check text for a recurring task. */
export function formatTaskNextCheck(task, now = Date.now(), runs = []) {
  if (!task || typeof task !== 'object') return '—';
  if (isTaskRunning(task, runs)) return 'running now';
  const status = taskStatusOf(task);
  if (status.waiting) return 'waiting for reply';
  if (status.key === 'paused') return 'paused';
  if (status.key === 'done') return 'done';
  if (status.key === 'retired') return 'retired';
  return formatRelativeNext(task.next_check_at ?? task.next_run, now);
}

/** Human-readable recurrence cadence for a recurring task. */
export function formatTaskCadence(task) {
  if (!task || typeof task !== 'object') return '';
  if (task.schedule) return String(task.schedule);
  if (task.every_minutes) return `every ${task.every_minutes} min`;
  if (task.recurrence === 'adaptive' || task.recurrence) return 'adaptive';
  return '';
}

// ---- Conversations (teams, members, recurring tasks) ------------------------------------------

/** Order conversation messages oldest -> newest (by timestamp, ties by id). */
export function orderMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && typeof m === 'object')
    .slice()
    .sort((a, b) => {
      const ta = parseTime(a.at);
      const tb = parseTime(b.at);
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
}

/**
 * Presentation metadata for a team/member/task conversation message: role ('user'|'agent'),
 * sender label, kind marker for question/error, badge class and item CSS class.
 */
export function conversationMessageMeta(message, fallbackSender = 'Team') {
  const role = message?.direction === 'in' ? 'user' : 'agent';
  const author = typeof message?.author === 'string' ? message.author.trim() : '';
  const senderLabel = role === 'user'
    ? (author && author.toLowerCase() !== 'user' && author.toLowerCase() !== 'web' ? author : 'You')
    : (author || String(fallbackSender || '').trim() || 'Team');
  const rawKind = message?.kind;
  const kind = rawKind === 'question' || rawKind === 'error' ? rawKind : 'message';
  const kindLabel = kind === 'question' ? 'Question' : kind === 'error' ? 'Error' : null;
  const kindMarker = kind === 'question' ? '?' : kind === 'error' ? '!' : '';
  const badgeClass = kind === 'question' ? 'badge question' : kind === 'error' ? 'badge error' : '';
  const roleClass = role === 'agent' ? 'from-agent' : 'user';
  const itemClass = `conv-msg ${roleClass}${kind !== 'message' ? ` kind-${kind}` : ''}`;
  return { role, senderLabel, kind, kindLabel, kindMarker, badgeClass, itemClass };
}

/**
 * Whether a team or member is still "thinking…" after a user message was sent.
 * Stays true until an outgoing (`direction === 'out'`) message arrives that is newer than
 * `pending` (by numeric `id > pending.afterId`, or by timestamp `at > pending.sentAt`).
 */
export function isTeamThinking(messages, pending) {
  if (!pending || typeof pending !== 'object') return false;
  const hasAfterId = pending.afterId !== null && pending.afterId !== undefined && Number.isFinite(Number(pending.afterId));
  const afterId = hasAfterId ? Number(pending.afterId) : null;
  const sentAtMs = typeof pending.sentAt === 'number' ? pending.sentAt : parseTime(pending.sentAt);
  const hasSentAt = Number.isFinite(sentAtMs);
  if (!hasAfterId && !hasSentAt) return false;

  const list = Array.isArray(messages) ? messages : [];
  for (const m of list) {
    if (!m || typeof m !== 'object' || m.direction !== 'out') continue;
    if (hasAfterId && m.id !== null && m.id !== undefined && Number.isFinite(Number(m.id))) {
      if (Number(m.id) > afterId) return false;
      continue;
    }
    if (hasSentAt) {
      const t = parseTime(m.at);
      if (Number.isFinite(t) && t > sentAtMs) return false;
    }
  }
  return true;
}

// ---- Teams, metrics, members and office rooms (crewboss 0.4) ----------------------------------

function cleanSingleLine(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

/** Extract a team's headline metric from its `metric` field or its metric watch (`watch.metric === 1|true`). */
export function teamMetricOf(team) {
  if (!team || typeof team !== 'object') return null;
  const watch = Array.isArray(team.watches)
    ? team.watches.find((w) => w && typeof w === 'object' && Boolean(w.metric))
    : null;
  const src = watch ?? (team.metric && typeof team.metric === 'object' ? team.metric : null);
  if (!src) return null;
  const latest = cleanSingleLine(src.last_output ?? src.latest);
  const previous = cleanSingleLine(src.previous_output ?? src.previous);
  return {
    id: src.id ?? null,
    name: cleanSingleLine(src.name) || 'Metric',
    latest,
    previous,
    status: src.status ?? 'active',
    lastChangeAt: src.last_change_at ?? null,
    lastError: src.last_error ?? null,
  };
}

/** Format a team metric as a single readable line comparing latest vs previous. */
export function formatTeamMetric(metric) {
  if (!metric || typeof metric !== 'object') return '';
  const name = cleanSingleLine(metric.name) || 'Metric';
  const latest = cleanSingleLine(metric.latest);
  const previous = cleanSingleLine(metric.previous);
  if (latest && previous) return `${name}: ${latest} (prev ${previous})`;
  if (latest) return `${name}: ${latest}`;
  if (previous) return `${name}: — (prev ${previous})`;
  return `${name}: —`;
}

function parseMetricNumber(text) {
  if (!text) return Number.NaN;
  const cleaned = String(text).replace(/,/g, '');
  const match = cleaned.match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : Number.NaN;
}

/**
 * Structured metric comparison for prominent room signage:
 * extracts `{ name, latest, previous, trend: 'up' | 'down' | 'flat' | null }`.
 */
export function parseMetricComparison(metric) {
  if (!metric || typeof metric !== 'object') return null;
  const name = cleanSingleLine(metric.name) || 'Metric';
  const latest = cleanSingleLine(metric.latest);
  const previous = cleanSingleLine(metric.previous);
  const nLatest = parseMetricNumber(latest);
  const nPrev = parseMetricNumber(previous);
  let trend = null;
  if (Number.isFinite(nLatest) && Number.isFinite(nPrev)) {
    if (nLatest > nPrev) trend = 'up';
    else if (nLatest < nPrev) trend = 'down';
    else trend = 'flat';
  }
  return { name, latest: latest || '—', previous, trend };
}

/** HUD button label for teams: the team's name when there is one team, "Teams" when several (or none). */
export function teamHudLabel(teams) {
  const valid = Array.isArray(teams) ? teams.filter((t) => t && typeof t === 'object') : [];
  if (valid.length === 1) {
    const name = typeof valid[0].name === 'string' ? valid[0].name.trim() : '';
    if (name) return name;
  }
  return 'Teams';
}

/** Running non-dry runs belonging to `memberId` (`kind` in task|member|team|agent), oldest start first. */
export function memberRunsFor(memberId, runs = []) {
  if (memberId === null || memberId === undefined) return [];
  const key = String(memberId);
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => classifyRun(r) === 'working' && r.member_id !== null && r.member_id !== undefined && String(r.member_id) === key)
    .sort(byStart);
}

/** Concise description of a running run for member tooltips, bubbles, and panels. */
export function describeRunWork(run, { recurringTasks = [] } = {}) {
  if (!run || typeof run !== 'object') return '';
  if (run.kind === 'task') {
    const match = run.task_id && Array.isArray(recurringTasks)
      ? recurringTasks.find((t) => t && t.id === run.task_id)
      : null;
    return cleanSingleLine(match?.title || run.name || 'Recurring task');
  }
  if (run.kind === 'team') return cleanSingleLine(run.task) || 'Team round';
  if (run.kind === 'member') return cleanSingleLine(run.task) || 'Member shift';
  if (run.kind === 'agent') return cleanSingleLine(run.task || run.name) || 'Agent run';
  return cleanSingleLine(run.name || run.kind);
}

/** Latest finished run for a member (preferring `member.last_run`, falling back to `member.runs` or `runs`). */
export function memberLastRun(member, runs = []) {
  if (!member || typeof member !== 'object') return null;
  if (member.last_run && typeof member.last_run === 'object') return member.last_run;
  if (Array.isArray(member.runs)) {
    const finished = member.runs.find((r) => r && r.ended_at);
    if (finished) return finished;
  }
  if (Array.isArray(runs) && member.id !== undefined && member.id !== null) {
    const key = String(member.id);
    const finished = runs
      .filter((r) => r && r.member_id !== null && r.member_id !== undefined && String(r.member_id) === key && r.ended_at)
      .sort((a, b) => parseTime(b.ended_at) - parseTime(a.ended_at) || Number(b.id) - Number(a.id));
    if (finished.length) return finished[0];
  }
  return null;
}

/** Summary text of a member's last finished run, or empty string. */
export function memberLastRunSummary(member, runs = []) {
  const last = memberLastRun(member, runs);
  if (typeof last?.summary === 'string' && last.summary.trim()) return last.summary.trim();
  return '';
}

/**
 * Map a crewboss 0.4 member + live runs/tasks/signals into its office character state:
 * - `state`: 'working' when the member has any running run (`task|member|team|agent` with its `member_id`),
 *   'resting' otherwise.
 * - `lead`: whether this member leads its team.
 * - `paused`: whether the member or its team is paused.
 * - `currentWork`, `lastRun`, `lastRunSummary`, `openTasksCount`, `recurringTasksCount`, `waitingCount`, `signal`, `idle`.
 */
export function buildMemberState(member, {
  runs = [], recurringTasks = [], oneOffTasks = [], signals = new Map(), teamPaused = false,
} = {}) {
  const id = member?.id ?? '';
  const activeRuns = memberRunsFor(id, runs);
  const activeRun = activeRuns[0] ?? null;
  const paused = Boolean(member?.paused_at || teamPaused);
  const state = activeRun ? 'working' : 'resting';
  const currentWork = activeRun ? describeRunWork(activeRun, { recurringTasks }) : '';
  const openTasks = Array.isArray(member?.open_tasks)
    ? member.open_tasks.filter((t) => t && t.status !== 'done' && t.status !== 'retired')
    : (Array.isArray(oneOffTasks) ? oneOffTasks : []).filter((t) => t && !isRecurringTask(t)
      && t.member_id !== null && t.member_id !== undefined && String(t.member_id) === String(id)
      && t.status !== 'done' && t.status !== 'retired');
  const memberRecurring = (Array.isArray(recurringTasks) ? recurringTasks : []).filter((t) => t && isRecurringTask(t)
    && t.member_id !== null && t.member_id !== undefined && String(t.member_id) === String(id)
    && t.status !== 'done' && t.status !== 'retired');
  const waitingCount = memberRecurring.filter((t) => taskStatusOf(t).waiting).length;
  const lastRun = memberLastRun(member, runs);
  const lastRunSummary = typeof lastRun?.summary === 'string' ? lastRun.summary.trim() : '';
  let signal = null;
  if (signals instanceof Map) {
    for (const r of activeRuns) {
      const s = signals.get(r.id);
      if (s && (!signal || signalPriority(s) > signalPriority(signal))) signal = s;
    }
  }
  const idle = !activeRun && !paused && openTasks.length === 0 && memberRecurring.length === 0;
  return {
    id,
    name: String(member?.name || id || 'Member'),
    role: cleanSingleLine(member?.role) || '',
    teamId: member?.team_id ?? null,
    teamName: cleanSingleLine(member?.team_name),
    lead: Boolean(member?.lead),
    paused,
    state,
    activeRun,
    activeRuns,
    currentWork,
    lastRun,
    lastRunSummary,
    openTasksCount: openTasks.length,
    recurringTasksCount: memberRecurring.length,
    waitingCount,
    signal,
    idle,
    member,
  };
}

/** Rest-area slots inside a team room: up to 8 resting characters (sofa seats, armchairs, coffee table spots). */
export const MAX_REST_SLOTS = 8;
const REST_SLOTS = [
  { x: -2.0, z: -0.55, rotY: Math.PI, pose: 'seated' },
  { x: -1.0, z: -0.55, rotY: Math.PI, pose: 'seated' },
  { x: 0.0, z: -0.55, rotY: Math.PI, pose: 'seated' },
  { x: 2.35, z: 0.15, rotY: Math.PI * 0.55, pose: 'seated' },
  { x: -3.25, z: 0.25, rotY: -Math.PI * 0.55, pose: 'seated' },
  { x: 1.5, z: 0.85, rotY: 0.35, pose: 'standing' },
  { x: -1.8, z: 0.9, rotY: -0.35, pose: 'standing' },
  { x: 3.3, z: -0.55, rotY: Math.PI * 0.75, pose: 'standing' },
];

/** Local position, facing angle and pose ('seated'|'standing') for resting slot `index` inside a room's rest area. */
export function restSlotPlacement(index) {
  const slot = REST_SLOTS[Math.min(Math.max(Math.floor(index) || 0, 0), REST_SLOTS.length - 1)];
  return { ...slot };
}

/**
 * Plan the 3D office rooms from crewboss 0.4 API state:
 * - One room per team, labelled with team name, goal, and metric (latest vs previous); paused teams flagged.
 * - Each team member becomes a character inside its team's room (`working` or `resting`), lead first.
 * - Unassigned members or ad-hoc running runs without a `member_id` appear in an independent `Workspace` area
 *   (only included when needed).
 * - Rooms stay stably ordered by lowercase name (ties by id), with `Workspace` last. Over `max`, rooms with
 *   working members win, then active teams, then paused teams.
 * Returns `{ rooms, hidden }`.
 */
export function planTeamRooms({
  teams = [], members = [], runs = [], recurringTasks = [], oneOffTasks = [], signals = new Map(), max = 12,
} = {}) {
  const validTeams = (Array.isArray(teams) ? teams : []).filter((t) => t && typeof t === 'object' && t.id !== undefined && t.id !== null);
  const validRuns = Array.isArray(runs) ? runs : [];
  const validOneOff = (Array.isArray(oneOffTasks) ? oneOffTasks : []).filter((t) => t && typeof t === 'object' && !isRecurringTask(t));

  // Merge recurring tasks from top-level list and team views, deduplicated by id.
  const recurringById = new Map();
  for (const t of Array.isArray(recurringTasks) ? recurringTasks : []) {
    if (t && typeof t === 'object' && t.id !== undefined && t.id !== null) recurringById.set(String(t.id), t);
  }
  for (const team of validTeams) {
    for (const t of Array.isArray(team.tasks) ? team.tasks : []) {
      if (t && typeof t === 'object' && t.id !== undefined && t.id !== null) {
        recurringById.set(String(t.id), { ...recurringById.get(String(t.id)), ...t });
      }
    }
  }
  const allRecurring = [...recurringById.values()];

  // Merge members from /api/members and team views (preserving `last_run` from team views).
  const membersById = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    if (m && typeof m === 'object' && m.id !== undefined && m.id !== null) {
      membersById.set(String(m.id), m);
    }
  }
  for (const team of validTeams) {
    for (const m of Array.isArray(team.members) ? team.members : []) {
      if (m && typeof m === 'object' && m.id !== undefined && m.id !== null) {
        const prev = membersById.get(String(m.id));
        membersById.set(String(m.id), { ...prev, ...m, team_id: m.team_id ?? team.id, team_name: m.team_name ?? team.name });
      }
    }
  }
  const allMembers = [...membersById.values()];
  const knownMemberIds = new Set(allMembers.map((m) => String(m.id)));

  const sortMemberStates = (list) => list.slice().sort((a, b) => (b.lead - a.lead)
    || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    || String(a.id).localeCompare(String(b.id)));

  const teamRooms = [];
  const teamIds = new Set();
  for (const team of validTeams) {
    const tid = String(team.id);
    if (teamIds.has(tid)) continue;
    teamIds.add(tid);
    const paused = Boolean(team.paused_at);
    const rawMembers = allMembers.filter((m) => m.team_id !== null && m.team_id !== undefined && String(m.team_id) === tid);
    const memberStates = sortMemberStates(rawMembers.map((m) => buildMemberState(m, {
      runs: validRuns,
      recurringTasks: allRecurring,
      oneOffTasks: validOneOff,
      signals,
      teamPaused: paused,
    })));
    const memberIdSet = new Set(memberStates.map((m) => String(m.id)));
    const teamRecurring = allRecurring.filter((t) => (t.team_id !== null && t.team_id !== undefined && String(t.team_id) === tid)
      || (t.member_id !== null && t.member_id !== undefined && memberIdSet.has(String(t.member_id))));
    const openTasksCount = memberStates.reduce((acc, m) => acc + m.openTasksCount, 0);
    const waitingCount = teamRecurring.filter((t) => taskStatusOf(t).waiting).length;
    const pendingProposalsCount = Array.isArray(team.proposals)
      ? team.proposals.filter((p) => p && (!p.status || p.status === 'pending')).length
      : 0;
    const metric = teamMetricOf(team);
    const adHocRuns = validRuns.filter((r) => classifyRun(r) === 'working'
      && r.team_id !== null && r.team_id !== undefined && String(r.team_id) === tid
      && (!r.member_id || !knownMemberIds.has(String(r.member_id))));
    const adHocPeople = selectPeople(adHocRuns);
    const workingMembers = memberStates.filter((m) => m.state === 'working');
    const restingMembers = memberStates.filter((m) => m.state === 'resting');
    const idleMembers = Array.isArray(team.idle_members)
      ? team.idle_members
      : memberStates.filter((m) => m.idle);
    teamRooms.push({
      key: `team:${tid}`,
      id: team.id,
      isTeam: true,
      name: String(team.name || tid),
      goal: cleanSingleLine(team.goal),
      paused,
      lead: team.lead ?? memberStates.find((m) => m.lead)?.member ?? null,
      metric,
      metricText: formatTeamMetric(metric),
      members: memberStates,
      workingMembers,
      restingMembers,
      idleMembers,
      adHocPeople,
      workingCount: workingMembers.length + adHocPeople.length,
      openTasksCount,
      waitingCount,
      pendingProposalsCount,
      team,
    });
  }

  teamRooms.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    || String(a.id).localeCompare(String(b.id)));

  // Independent room for members without a team or ad-hoc running runs without a known member/team.
  const unassignedRaw = allMembers.filter((m) => m.team_id === null || m.team_id === undefined || !teamIds.has(String(m.team_id)));
  const unassignedMembers = sortMemberStates(unassignedRaw.map((m) => buildMemberState(m, {
    runs: validRuns,
    recurringTasks: allRecurring,
    oneOffTasks: validOneOff,
    signals,
    teamPaused: false,
  })));
  const independentAdHocRuns = validRuns.filter((r) => classifyRun(r) === 'working'
    && (!r.member_id || !knownMemberIds.has(String(r.member_id)))
    && (!r.team_id || !teamIds.has(String(r.team_id))));
  const independentAdHoc = selectPeople(independentAdHocRuns);
  if (unassignedMembers.length || independentAdHoc.length) {
    const workingMembers = unassignedMembers.filter((m) => m.state === 'working');
    const restingMembers = unassignedMembers.filter((m) => m.state === 'resting');
    teamRooms.push({
      key: 'workspace',
      id: null,
      isTeam: false,
      name: 'Workspace',
      goal: unassignedMembers.length ? 'Independent members & ad-hoc runs' : 'Ad-hoc agent runs',
      paused: false,
      lead: null,
      metric: null,
      metricText: '',
      members: unassignedMembers,
      workingMembers,
      restingMembers,
      idleMembers: unassignedMembers.filter((m) => m.idle),
      adHocPeople: independentAdHoc,
      workingCount: workingMembers.length + independentAdHoc.length,
      openTasksCount: unassignedMembers.reduce((acc, m) => acc + m.openTasksCount, 0),
      waitingCount: unassignedMembers.reduce((acc, m) => acc + m.waitingCount, 0),
      pendingProposalsCount: 0,
      team: null,
    });
  }

  const cap = Math.max(0, max);
  if (teamRooms.length <= cap) {
    return { rooms: teamRooms, hidden: 0 };
  }
  const ranked = [
    ...teamRooms.filter((r) => r.workingCount > 0),
    ...teamRooms.filter((r) => r.workingCount === 0 && !r.paused),
    ...teamRooms.filter((r) => r.workingCount === 0 && r.paused),
  ];
  const keptSet = new Set(ranked.slice(0, cap).map((r) => r.key));
  return {
    rooms: teamRooms.filter((r) => keptSet.has(r.key)),
    hidden: teamRooms.length - keptSet.size,
  };
}

/**
 * Group recurring tasks by team: `[{ teamId, name, tasks }]`.
 * Known teams keep their list order, unknown teams follow alphabetically, and unassigned tasks
 * sit last under "No team". Within each group, tasks are sorted with `sortRecurringTasks`.
 */
export function groupRecurringTasksByTeam(tasks, teams = []) {
  const list = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t === 'object');
  const teamOrder = new Map();
  const teamNames = new Map();
  if (Array.isArray(teams)) {
    teams.forEach((team, idx) => {
      if (!team || typeof team !== 'object' || team.id === undefined || team.id === null) return;
      const id = String(team.id);
      if (!teamOrder.has(id)) {
        teamOrder.set(id, idx);
        teamNames.set(id, String(team.name || '').trim() || `Team ${id}`);
      }
    });
  }
  const buckets = new Map();
  const unowned = [];
  for (const t of list) {
    const rawId = t.team_id !== undefined && t.team_id !== null ? String(t.team_id).trim() : '';
    if (!rawId) {
      unowned.push(t);
    } else {
      if (!buckets.has(rawId)) buckets.set(rawId, []);
      buckets.get(rawId).push(t);
    }
  }
  const groups = [];
  const knownIds = [...buckets.keys()].filter((id) => teamOrder.has(id)).sort((a, b) => teamOrder.get(a) - teamOrder.get(b));
  const unknownIds = [...buckets.keys()].filter((id) => !teamOrder.has(id)).sort((a, b) => {
    const na = String(buckets.get(a)[0]?.team_name || `Team ${a}`);
    const nb = String(buckets.get(b)[0]?.team_name || `Team ${b}`);
    return na.localeCompare(nb) || a.localeCompare(b);
  });
  for (const id of [...knownIds, ...unknownIds]) {
    const bucket = buckets.get(id);
    const name = teamNames.get(id) ?? (String(bucket[0]?.team_name || '').trim() || `Team ${id}`);
    groups.push({ teamId: id, name, tasks: sortRecurringTasks(bucket) });
  }
  if (unowned.length) {
    groups.push({ teamId: null, name: 'No team', tasks: sortRecurringTasks(unowned) });
  }
  return groups;
}

/**
 * Split a team's live activity into sections for the Team Activity View:
 * - `needsYou`: recurring tasks awaiting reply
 * - `proposals`: pending role improvement proposals
 * - `inProgress`: running runs belonging to this team or its members (`team`, `member`, `task`, `agent`)
 * - `keepingAnEye`: active recurring tasks neither running nor waiting for reply
 * - `inactive`: paused, done, or retired recurring tasks
 * - `idleMembers`: non-paused team members with no running run and no open tasks
 */
export function splitTeamActivity(team, { runs = [], oneOffTasks = [] } = {}) {
  const validRuns = Array.isArray(runs) ? runs : [];
  const teamId = team?.id !== undefined && team?.id !== null ? String(team.id) : null;
  const members = Array.isArray(team?.members) ? team.members : [];
  const memberIds = new Set(members.map((m) => String(m.id)));
  const teamTasks = (Array.isArray(team?.tasks) ? team.tasks : []).filter((t) => t && typeof t === 'object');

  const needsYou = [];
  const runningTaskIds = new Set();
  const keepingAnEye = [];
  const inactive = [];

  for (const t of teamTasks) {
    const status = taskStatusOf(t);
    if (status.key === 'paused' || status.key === 'done' || status.key === 'retired') {
      inactive.push(t);
    } else if (isTaskRunning(t, validRuns)) {
      runningTaskIds.add(String(t.id));
    } else if (status.waiting) {
      needsYou.push(t);
    } else {
      keepingAnEye.push(t);
    }
  }

  const runningRuns = validRuns
    .filter((r) => classifyRun(r) === 'working' && (
      (teamId !== null && r.team_id !== null && r.team_id !== undefined && String(r.team_id) === teamId)
      || (r.member_id !== null && r.member_id !== undefined && memberIds.has(String(r.member_id)))
      || (r.kind === 'task' && r.task_id !== null && r.task_id !== undefined && runningTaskIds.has(String(r.task_id)))
    ))
    .sort(byStart);

  const coveredTaskIds = new Set(runningRuns.filter((r) => r.kind === 'task' && r.task_id).map((r) => String(r.task_id)));
  const inProgress = [
    ...runningRuns.map((run) => ({
      isRun: true,
      id: run.id,
      kind: run.kind,
      title: describeRunWork(run, { recurringTasks: teamTasks }),
      memberId: run.member_id ?? null,
      taskId: run.task_id ?? null,
      run,
    })),
    ...sortRecurringTasks(teamTasks.filter((t) => runningTaskIds.has(String(t.id)) && !coveredTaskIds.has(String(t.id)))),
  ];

  const proposals = (Array.isArray(team?.proposals) ? team.proposals : [])
    .filter((p) => p && typeof p === 'object' && (!p.status || p.status === 'pending'));

  const memberStates = members.map((m) => buildMemberState(m, {
    runs: validRuns,
    recurringTasks: teamTasks,
    oneOffTasks,
    teamPaused: Boolean(team?.paused_at),
  }));
  const idleMembers = Array.isArray(team?.idle_members)
    ? team.idle_members
    : memberStates.filter((m) => m.idle);

  return {
    needsYou: sortRecurringTasks(needsYou),
    proposals,
    inProgress,
    keepingAnEye: sortRecurringTasks(keepingAnEye),
    inactive: sortRecurringTasks(inactive),
    idleMembers,
  };
}
