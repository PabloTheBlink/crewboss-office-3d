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
 * Look of a person. Everything that identifies the persona (shirt, skin, hairstyle) comes from
 * its name and is the same in all its runs; when the persona has several runs, each one differs by
 * accessory and hair colour (by its number `n`). Routines wear a vest over a plain shirt.
 */
export function appearanceOf(run, n = 1, count = 1) {
  const h = hashOf(run.name);
  const several = count > 1;
  const look = {
    skin: SKIN_TONES[(h >>> 4) % SKIN_TONES.length],
    hairStyle: HAIR_STYLES[(h >>> 8) % HAIR_STYLES.length],
    hairColor: HAIR_COLORS[((h >>> 12) + (several ? n - 1 : 0)) % HAIR_COLORS.length],
    accessory: several ? ACCESSORIES[(n - 1) % ACCESSORIES.length] : 'none',
    shirt: { ...SHIRTS[h % SHIRTS.length] },
    vest: null,
  };
  if (run.kind === 'routine') {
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
    if (row.items.length && row.width + need > maxRowWidth) {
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

/** What the camera shows at load and while nothing moved it: the busy zones if someone works, else the whole room. */
export function initialView(workingPeople) {
  return workingPeople > 0 ? 'busy' : 'all';
}

/** Zone name of a run: a routine's project, else the repository of the run; `workspace` when unknown. */
export function zoneNameOf(run, routineProject = new Map(), projectNames = new Map()) {
  const id = run.kind === 'routine' ? (routineProject.get(run.name) ?? run.repo) : run.repo;
  return projectNameOf(id, projectNames);
}

/**
 * Which zones the office has: one per project of the routines and per repository in the run history
 * (any status), plus the `sticky` names (zones already built), so the set only grows while the page
 * lives. Sorted alphabetically (by lowercase key) so nothing moves between polls. Over `max`, the
 * zones with someone working are kept first, then the others in alphabetical order.
 * Returns {zones: [{key, name}], hidden}.
 */
export function planZones({ runs = [], routines = [], sticky = [], max = 12, projectNames = new Map() } = {}) {
  const routineProject = new Map(routines.map((r) => [r.name, projectNameOf(r.project, projectNames, r.project_name)]));
  const names = new Map();
  const working = new Set();
  const add = (name) => {
    const label = String(name || 'workspace');
    const key = label.toLowerCase();
    if (!names.has(key)) names.set(key, label);
    return key;
  };
  for (const name of sticky) add(name);
  for (const routine of routines) add(projectNameOf(routine.project, projectNames, routine.project_name));
  for (const run of runs) {
    const key = add(zoneNameOf(run, routineProject, projectNames));
    if (classifyRun(run) === 'working') working.add(key);
  }
  const keys = [...names.keys()].sort((a, b) => a.localeCompare(b));
  let chosen = keys;
  if (keys.length > max) {
    chosen = [...keys.filter((k) => working.has(k)), ...keys.filter((k) => !working.has(k))]
      .slice(0, Math.max(max, 0))
      .sort((a, b) => a.localeCompare(b));
  }
  return { zones: chosen.map((key) => ({ key, name: names.get(key) })), hidden: keys.length - chosen.length };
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

// ---- Duties: ongoing goals (GET /api/duties) --------------------------------------------------

export const MAX_DUTY_MARKERS = 8;

const DUTY_STATUS_RANK = { waiting: 0, active: 1, paused: 2, done: 3 };

function isApiEndpointMissing(err) {
  if (typeof err === 'number') return err === 404 || err === 501;
  if (!err || typeof err !== 'object') return false;
  if (Number.isFinite(err.status)) return err.status === 404 || err.status === 501;
  return typeof err.message === 'string' && /\((404|501)\)|\bnot found\b|\bnot implemented\b/i.test(err.message);
}

/** Whether an error from GET /api/duties means the server is an older crewboss without duties (404 / 501). */
export function isDutiesApiMissing(err) {
  return isApiEndpointMissing(err);
}

/** Whether an error from GET /api/dots means the server is an older crewboss without dots (404 / 501). */
export function isDotsApiMissing(err) {
  return isApiEndpointMissing(err);
}

/** Whether a duty is a dot's hidden home conversation duty. */
export function isHomeDuty(duty) {
  return Boolean(duty && typeof duty === 'object' && duty.role === 'home');
}

/** Whether a duty currently has a run in progress. */
export function isDutyRunning(duty) {
  if (!duty || typeof duty !== 'object') return false;
  if (duty.running === true) return true;
  if (duty.last_run?.status === 'running') return true;
  return Array.isArray(duty.runs) && duty.runs.some((r) => r?.status === 'running');
}

/**
 * Display status and badge class for a duty. An active duty with `awaiting_reply` maps to
 * `waiting` ("Waiting for reply"); paused and done keep their own status.
 */
export function dutyStatusOf(duty) {
  if (!duty || typeof duty !== 'object') {
    return { key: 'active', label: 'Active', badge: 'active', waiting: false };
  }
  if (duty.status === 'done') return { key: 'done', label: 'Done', badge: 'done', waiting: false };
  if (duty.status === 'paused') return { key: 'paused', label: 'Paused', badge: 'paused', waiting: false };
  if (duty.awaiting_reply) return { key: 'waiting', label: 'Waiting for reply', badge: 'waiting', waiting: true };
  if (duty.status === 'active' || !duty.status) {
    return { key: 'active', label: 'Active', badge: 'active', waiting: false };
  }
  return { key: String(duty.status), label: String(duty.status), badge: 'skipped', waiting: false };
}

/** Last run summary text from a duty (from inline fields or recent runs), or empty string. */
export function dutyLastRunSummary(duty) {
  if (!duty || typeof duty !== 'object') return '';
  if (typeof duty.last_run_summary === 'string' && duty.last_run_summary.trim()) return duty.last_run_summary.trim();
  if (typeof duty.last_run?.summary === 'string' && duty.last_run.summary.trim()) return duty.last_run.summary.trim();
  if (Array.isArray(duty.runs)) {
    for (const r of duty.runs) {
      if (typeof r?.summary === 'string' && r.summary.trim()) return r.summary.trim();
    }
  }
  return '';
}

/**
 * Sort duties for display: waiting-for-reply first (longest waiting first), then active
 * (soonest next check first), then paused, then done (most recently updated first).
 * Deterministic tie-breaking by id; does not mutate the input array.
 */
export function sortDuties(duties) {
  if (!Array.isArray(duties)) return [];
  const timeOr = (value, fallback) => {
    const t = parseTime(value);
    return Number.isFinite(t) ? t : fallback;
  };
  return duties
    .filter((d) => d && typeof d === 'object')
    .slice()
    .sort((a, b) => {
      const sa = dutyStatusOf(a).key;
      const sb = dutyStatusOf(b).key;
      const ra = DUTY_STATUS_RANK[sa] ?? 4;
      const rb = DUTY_STATUS_RANK[sb] ?? 4;
      if (ra !== rb) return ra - rb;
      if (sa === 'waiting') {
        const diff = timeOr(a.updated_at ?? a.created_at, Infinity) - timeOr(b.updated_at ?? b.created_at, Infinity);
        if (diff) return diff;
      } else if (sa === 'active') {
        const diff = timeOr(a.next_check_at, Infinity) - timeOr(b.next_check_at, Infinity);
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

/** Human-readable next check text for a duty, accounting for running, waiting, paused and done states. */
export function formatDutyNextCheck(duty, now = Date.now()) {
  if (!duty || typeof duty !== 'object') return '—';
  if (isDutyRunning(duty)) return 'running now';
  const status = dutyStatusOf(duty);
  if (status.waiting) return 'waiting for reply';
  if (status.key === 'paused') return 'paused';
  if (status.key === 'done') return 'done';
  return formatRelativeNext(duty.next_check_at, now);
}

/** Order duty conversation messages oldest -> newest (by timestamp, ties by id). */
export function orderDutyMessages(messages) {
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
 * Presentation metadata for a duty message: role ('user'|'duty'), sender label, kind marker
 * for question/error, badge class and item CSS class.
 */
export function dutyMessageMeta(message) {
  const role = message?.direction === 'in' ? 'user' : 'duty';
  const senderLabel = role === 'user' ? 'You' : 'Duty';
  const rawKind = message?.kind;
  const kind = rawKind === 'question' || rawKind === 'error' ? rawKind : 'message';
  const kindLabel = kind === 'question' ? 'Question' : kind === 'error' ? 'Error' : null;
  const kindMarker = kind === 'question' ? '?' : kind === 'error' ? '!' : '';
  const badgeClass = kind === 'question' ? 'badge question' : kind === 'error' ? 'badge error' : '';
  const itemClass = `duty-msg ${role}${kind !== 'message' ? ` kind-${kind}` : ''}`;
  return { role, senderLabel, kind, kindLabel, kindMarker, badgeClass, itemClass };
}

/**
 * Active duties shown as markers on the office's duties console: waiting-for-reply first,
 * then running/active, capped at `max`. Paused and done duties stay in the panel only.
 */
export function selectSceneDuties(duties, { max = MAX_DUTY_MARKERS } = {}) {
  const active = sortDuties(duties).filter((d) => {
    if (isHomeDuty(d)) return false;
    const k = dutyStatusOf(d).key;
    return k === 'waiting' || k === 'active';
  });
  const cap = Math.max(0, max);
  const items = active.slice(0, cap).map((duty) => {
    const status = dutyStatusOf(duty);
    const running = isDutyRunning(duty);
    const tone = status.waiting ? 'waiting' : running ? 'running' : 'active';
    return {
      id: duty.id,
      title: String(duty.title || duty.goal || duty.id || 'Duty'),
      status,
      running,
      pulsing: status.waiting || running,
      tone,
      duty,
    };
  });
  return { items, hidden: Math.max(0, active.length - items.length) };
}

// ---- Dots: personal assistants (GET /api/dots) ------------------------------------------------

/** HUD button label for dots: the dot's name when there is one dot, "Dots" when several (or none). */
export function dotHudLabel(dots) {
  const valid = Array.isArray(dots) ? dots.filter((d) => d && typeof d === 'object') : [];
  if (valid.length === 1) {
    const name = typeof valid[0].name === 'string' ? valid[0].name.trim() : '';
    if (name) return name;
  }
  return 'Dots';
}

/**
 * Group duties by owning dot: [{dotId, name, duties}].
 * Excludes hidden home duties (`role === 'home'`). Known dots keep their list order, unknown
 * dot IDs follow alphabetically, and unowned duties sit last under "No dot". Within each group,
 * duties are sorted with `sortDuties`. Empty groups are omitted.
 */
export function groupDutiesByDot(duties, dots = []) {
  const visible = (Array.isArray(duties) ? duties : []).filter((d) => d && typeof d === 'object' && !isHomeDuty(d));
  const dotOrder = new Map();
  const dotNames = new Map();
  if (Array.isArray(dots)) {
    dots.forEach((dot, idx) => {
      if (!dot || typeof dot !== 'object' || dot.id === undefined || dot.id === null) return;
      const id = String(dot.id);
      if (!dotOrder.has(id)) {
        dotOrder.set(id, idx);
        dotNames.set(id, String(dot.name || '').trim() || `Dot ${id}`);
      }
    });
  }
  const buckets = new Map();
  const unowned = [];
  for (const d of visible) {
    const rawId = d.dot_id !== undefined && d.dot_id !== null ? String(d.dot_id).trim() : '';
    if (!rawId) {
      unowned.push(d);
    } else {
      if (!buckets.has(rawId)) buckets.set(rawId, []);
      buckets.get(rawId).push(d);
    }
  }
  const groups = [];
  const knownIds = [...buckets.keys()].filter((id) => dotOrder.has(id)).sort((a, b) => dotOrder.get(a) - dotOrder.get(b));
  const unknownIds = [...buckets.keys()].filter((id) => !dotOrder.has(id)).sort((a, b) => {
    const na = String(buckets.get(a)[0]?.dot_name || `Dot ${a}`);
    const nb = String(buckets.get(b)[0]?.dot_name || `Dot ${b}`);
    return na.localeCompare(nb) || a.localeCompare(b);
  });
  for (const id of [...knownIds, ...unknownIds]) {
    const list = buckets.get(id);
    const name = dotNames.get(id) ?? (String(list[0]?.dot_name || '').trim() || `Dot ${id}`);
    groups.push({ dotId: id, name, duties: sortDuties(list) });
  }
  if (unowned.length) {
    groups.push({ dotId: null, name: 'No dot', duties: sortDuties(unowned) });
  }
  return groups;
}

/**
 * Split a dot's responsibilities into its activity-view sections:
 * - `needsYou`: active responsibilities waiting for reply
 * - `inProgress`: responsibilities currently running, plus the dot's own turn when running
 * - `keepingAnEye`: active responsibilities neither running nor waiting for reply
 * - `inactive`: paused or done responsibilities
 * Hidden home duties (`role === 'home'`) are ignored in `responsibilities`.
 */
export function splitDotResponsibilities(responsibilities, { homeDuty = null, homeRunning = false, dotName = 'Dot' } = {}) {
  const list = (Array.isArray(responsibilities) ? responsibilities : []).filter((d) => d && typeof d === 'object' && !isHomeDuty(d));
  const needsYou = [];
  const runningDuties = [];
  const keepingAnEye = [];
  const inactive = [];

  for (const d of list) {
    const status = dutyStatusOf(d);
    if (status.key === 'paused' || status.key === 'done') {
      inactive.push(d);
    } else if (isDutyRunning(d)) {
      runningDuties.push(d);
    } else if (status.waiting) {
      needsYou.push(d);
    } else {
      keepingAnEye.push(d);
    }
  }

  const ownTurnRunning = Boolean(homeRunning) || isDutyRunning(homeDuty);
  const inProgress = [];
  if (ownTurnRunning) {
    const label = String(dotName || '').trim() || 'Dot';
    inProgress.push({
      isDotTurn: true,
      id: homeDuty?.id ?? 'dot-turn',
      title: `${label} (answering)`,
      status: 'active',
      running: true,
    });
  }
  inProgress.push(...sortDuties(runningDuties));

  return {
    keepingAnEye: sortDuties(keepingAnEye),
    inProgress,
    needsYou: sortDuties(needsYou),
    inactive: sortDuties(inactive),
  };
}

/**
 * Presentation metadata for a dot conversation message: role ('user'|'dot'), sender label,
 * kind marker for question/error, badge class and item CSS class.
 */
export function dotMessageMeta(message, dotName = 'Dot') {
  const role = message?.direction === 'in' ? 'user' : 'dot';
  const senderLabel = role === 'user' ? 'You' : (String(dotName || '').trim() || 'Dot');
  const rawKind = message?.kind;
  const kind = rawKind === 'question' || rawKind === 'error' ? rawKind : 'message';
  const kindLabel = kind === 'question' ? 'Question' : kind === 'error' ? 'Error' : null;
  const kindMarker = kind === 'question' ? '?' : kind === 'error' ? '!' : '';
  const badgeClass = kind === 'question' ? 'badge question' : kind === 'error' ? 'badge error' : '';
  const roleClass = role === 'dot' ? 'from-dot' : role;
  const itemClass = `duty-msg ${roleClass}${kind !== 'message' ? ` kind-${kind}` : ''}`;
  return { role, senderLabel, kind, kindLabel, kindMarker, badgeClass, itemClass };
}

/**
 * Whether a dot is still "thinking…" after a user message was sent.
 * Stays true until an outgoing (`direction === 'out'`) message arrives that is newer than
 * `pending` (by numeric `id > pending.afterId`, or by timestamp `at > pending.sentAt`).
 */
export function isDotThinking(messages, pending) {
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

/**
 * Scene marker state for dots: a single marker in the office that pulses while any dot is
 * answering or any of its responsibilities is running or waiting for reply.
 */
export function dotPulseState(dots, { duties = [], homeDuties = new Map() } = {}) {
  const validDots = Array.isArray(dots) ? dots.filter((d) => d && typeof d === 'object') : [];
  if (!validDots.length) {
    return {
      visible: false,
      pulsing: false,
      tone: 'idle',
      answering: false,
      runningCount: 0,
      waitingCount: 0,
      activeCount: 0,
      label: 'Dots',
      subtitle: '',
      targetDotId: null,
    };
  }

  const allDuties = Array.isArray(duties) ? duties.filter((d) => d && typeof d === 'object') : [];
  let answering = false;
  let runningCount = 0;
  let waitingCount = 0;
  let activeCount = 0;

  for (const dot of validDots) {
    const homeFromMap = homeDuties instanceof Map
      ? (homeDuties.get(dot.id) ?? (dot.home_duty_id ? homeDuties.get(dot.home_duty_id) : null))
      : null;
    const homeFromDuties = dot.home_duty_id ? allDuties.find((d) => d.id === dot.home_duty_id) : null;
    if (dot.home_running === true || isDutyRunning(dot.home_duty) || isDutyRunning(homeFromMap) || isDutyRunning(homeFromDuties)) {
      answering = true;
    }

    const resps = Array.isArray(dot.responsibilities)
      ? dot.responsibilities.filter((r) => r && typeof r === 'object' && !isHomeDuty(r))
      : allDuties.filter((d) => d.dot_id === dot.id && !isHomeDuty(d));

    for (const r of resps) {
      const status = dutyStatusOf(r);
      if (status.key === 'paused' || status.key === 'done') continue;
      activeCount += 1;
      if (isDutyRunning(r)) runningCount += 1;
      if (status.waiting) waitingCount += 1;
    }
  }

  const pulsing = answering || runningCount > 0 || waitingCount > 0;
  const tone = waitingCount > 0
    ? 'waiting'
    : (answering || runningCount > 0)
      ? 'running'
      : activeCount > 0
        ? 'active'
        : 'idle';

  const subtitle = waitingCount > 0
    ? `${waitingCount} needs you`
    : answering
      ? 'answering…'
      : runningCount > 0
        ? `${runningCount} in progress`
        : activeCount > 0
          ? `${activeCount} active`
          : 'ready';

  return {
    visible: true,
    pulsing,
    tone,
    answering,
    runningCount,
    waitingCount,
    activeCount,
    label: dotHudLabel(validDots),
    subtitle,
    targetDotId: validDots.length === 1 ? validDots[0].id : null,
  };
}
