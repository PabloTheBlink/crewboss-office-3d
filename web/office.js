/**
 * The office: crewboss's home page, a 3D view of its live team built with vendored Three.js r160.
 * One room per team (dimmed when paused), labelled with team name, goal and headline metric (latest
 * vs previous). Each member is a character inside its team's room (with the lead marked), seated and
 * typing at a desk while running a task/member/team/agent run and resting in the room's rest area
 * otherwise. Ad-hoc runs without a member appear in an independent Workspace area. Main sessions
 * with presence appear as CEOs in the executive office. Tasks are post-its on a whiteboard,
 * recurring tasks are on a wall calendar under a clock, reports are a filing cabinet, run history a
 * server rack and memory a bookshelf. Clicking an object opens its panel (built by app.js) beside
 * the scene; the HUD lists who is working and reaches every panel. Updates arrive over the shared
 * `/api/stream` SSE connection and update the scene in place (with a 5-minute safety refresh for
 * non-stream state such as presence, watches, and external edits). All text reaches the page as
 * canvas drawings or textContent, never as HTML. Pure decisions live in logic.js.
 */
import {
  BOARD_TOP, CEO_DESK_X, CEO_SLOT_Z, MAX_CEOS, MAX_LOUNGE_SLOTS, ROOM_MIN_D, ROOM_MIN_W, SUITE_D, SUITE_W,
  appearanceOf, assignSeats, briefPulse, ceoAgentSet, ceoHudLine, ceoLook, ceoPlacement, chooseGridColumns,
  compactBuildingSize, fitFontSize, fitPill, formatElapsed, formatTaskNextCheck, frameBox, hashOf,
  isTaskRunning, isTaskStale, layoutLabels, layoutOfficeGrid, nudgeClearOf, parseMetricComparison, parseTime,
  planTeamRooms, presentChildren, projectNameOf, projectNamesOf, selectCeos, sharedLoungeLayout,
  sharedLoungeSlotPlacement, signalPriority, signalsOf, sortRecurringTasks, taskStatusOf,
  viewAvoid, wallLayout, wholeBox, windowZs,
} from './logic.js';
import { mergeStreamRun, runEventFromStreamMessage } from './stream.js';

const THREE_URL = './vendor/three.module.js';
const ORBIT_URL = './vendor/OrbitControls.js';

/** Slow safety refresh (5 min) for views not covered by /api/stream (CEO presence, watch metrics, external edits). */
const SAFETY_REFRESH_MS = 5 * 60 * 1000;
const WALL_H = 6.2;
const BACK_Z = 0;
const MAX_ROOMS = 12;
const MAX_DESKS = 8;
const ROOM_W = 8.8;
const ROOM_HEAD = 1.2;
const ROOM_ROW_D = 3.1;
const GRID_START_Z = SUITE_D + 1.0;
const ROOM_SIGN = { w: ROOM_W - 0.45, h: 2.02, y: 2.02, tilt: -0.36 };
const HUD_KEY = 'crewboss.office.hud';
const CAMERA_FOV = 36;
/** Compact architectural 3/4 view (~41° elevation) so all rooms fill the screen and signs stay crisp. */
const VIEW_ANGLE = { elevation: 0.72, azimuth: 0.22, alignTop: false };
/** On a portrait phone lower elevation lets the 2-column grid fill the tall viewport cleanly below the top bar. */
const VIEW_ANGLE_PORTRAIT = { elevation: 0.62, azimuth: 0.05, alignTop: false };
const PLINTH_MARGIN = 0.9;
/** Height (person-local) of the gem that floats above the raised hand of an agent who signals. */
const MARK_Y = 2.95;
const BOARD = { x: 2, y: 3.9, w: 12, h: 2.75 }; // placeWall sets the real size (wallLayout)
const CALENDAR = { x: -12, y: 2.0, w: 5.6, h: 2.8 };
const POSTIT = 0.9;
const COLUMNS = [['open', 'Open'], ['in_progress', 'In progress'], ['done', 'Done']];
const PRIORITY_COLORS = { high: '#efb39c', medium: '#f1d89a', low: '#cfd8a8' };
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
/**
 * The scene is warm monochrome (cream, sand, oak, umber); only these status colours are saturated.
 * Indicator colours by run status.
 */
const STATUS_COLORS = { running: '#3b82f6', ok: '#22c55e', issues: '#f59e0b', error: '#ef4444', skipped: '#a8a095' };
const STATUS_TEXT = { running: 'working', ok: 'done', issues: 'issues', error: 'error', skipped: 'skipped' };
/** What an agent signals (run events), the status colour it borrows, and its accessible text ink on cream paper. */
const SIGNAL_STYLE = {
  question: { color: STATUS_COLORS.issues, ink: '#9a4f00', mark: '?', text: 'asks' },
  blocked: { color: STATUS_COLORS.error, ink: '#b91c1c', mark: '!', text: 'blocked' },
  note: { color: '#8a7a68', ink: '#6f6357', mark: '…', text: 'note' },
};
const PALETTE = {
  sky: '#efe7db', ink: '#2b241f', inkSoft: '#6f6357', paper: '#fbf7f0', line: '#d9cdbd',
};
const CARPETS = ['#dcc9ad', '#d2b59c', '#c9c2a6', '#cdb9a6', '#d8c19c', '#c5b9a9', '#d3ad97', '#c8bd9b'];
const CODE_COLORS = ['#fef08a', '#bae6fd', '#86efac', '#fed7aa', '#f8fafc'];

function truncate(text, max) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function localDateParam(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Seeded random numbers, so generated textures look the same on every load. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** True if WebGL works here; the probe context is released at once. */
function webglAvailable() {
  try {
    if (!window.WebGLRenderingContext) return false;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Wrap text into at most `maxLines` lines that fit `width` on a 2D canvas context. */
function wrapLines(ctx, text, width, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= width || !line) {
      line = next;
    } else {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    let last = lines[maxLines - 1];
    while (last && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines.map((l) => {
    let cut = l;
    while (cut.length > 1 && ctx.measureText(cut).width > width) cut = cut.slice(0, -1);
    return cut === l ? l : `${cut.slice(0, -1)}…`;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Mount the office in `container`. `ui` holds what app.js offers (api, el, toast, showError,
 * Unauthorized, menu, open, closePanel, setHost, onChange, fallback, withTimeout, loadTimeoutMs).
 * Resolves with {ok: true, stop} or, when 3D cannot run here (no WebGL, the local library fails or does not
 * answer in time, the scene cannot start), {ok: false, reason} so app.js shows the plain page.
 */
export async function mountOffice(container, ui) {
  if (!webglAvailable()) return { ok: false, reason: 'This browser or device cannot use WebGL.' };
  let THREE;
  let OrbitControls;
  try {
    [THREE, { OrbitControls }] = await ui.withTimeout(Promise.all([import(THREE_URL), import(ORBIT_URL)]),
      ui.loadTimeoutMs, 'loading Three.js');
  } catch (err) {
    return { ok: false, reason: `The 3D library did not load from ${THREE_URL} (${err.message}).` };
  }
  const root = ui.el('div', { class: 'office' });
  container.replaceChildren(root);
  try {
    return { ok: true, stop: createOffice(THREE, OrbitControls, root, ui) };
  } catch (err) {
    return { ok: false, reason: `The 3D office could not start (${err.message}).` };
  }
}

/**
 * Build the office and return its stop(). Everything that needs releasing registers a cleanup as
 * soon as it exists, so a failure halfway releases what was already created.
 */
function createOffice(THREE, OrbitControls, root, ui) {
  const cleanups = [];
  const release = () => {
    while (cleanups.length) {
      try {
        cleanups.pop()();
      } catch {
        // keep releasing the rest
      }
    }
  };
  try {
    return buildOffice(THREE, OrbitControls, root, ui, cleanups, release);
  } catch (err) {
    release();
    throw err;
  }
}

function buildOffice(THREE, OrbitControls, root, ui, cleanups, release) {
  const { api, el, showError, Unauthorized, stream } = ui;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const room = { w: ROOM_MIN_W, d: ROOM_MIN_D };

  // ---- Renderer, camera, controls -------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-label', 'Office: 3D view of teams, members, tasks, runs and presence');
  renderer.domElement.setAttribute('role', 'img');
  cleanups.push(() => {
    renderer.dispose();
    renderer.forceContextLoss();
  });

  const hud = el('div', { class: 'hud' });
  const hudStatus = el('div');
  const hudWorking = el('div', { class: 'working' });
  const hudCeos = el('div', { class: 'working ceos', hidden: true });
  const hudAttention = el('div', { class: 'working attention', hidden: true });
  const views = el('div', { class: 'views' },
    el('button', { type: 'button', text: 'Busy rooms', onclick: () => frameCamera('busy') }),
    el('button', { type: 'button', text: 'Whole office', onclick: () => frameCamera('all') }));
  const hudBody = el('div', { class: 'hud-body' }, hudStatus, hudCeos, hudAttention, el('h2', { text: 'Working now' }), hudWorking, views, ui.menu());
  const hudToggle = el('button', { type: 'button', class: 'hud-toggle', 'aria-controls': 'hud-body' });
  hudBody.id = 'hud-body';
  const setHudCollapsed = (collapsed, save = true) => {
    hud.classList.toggle('collapsed', collapsed);
    hudBody.hidden = collapsed;
    hudToggle.textContent = collapsed ? 'Show' : 'Hide';
    hudToggle.setAttribute('aria-expanded', String(!collapsed));
    if (save) {
      try {
        localStorage.setItem(HUD_KEY, collapsed ? '1' : '0');
      } catch {
        // storage unavailable: the state just is not remembered
      }
    }
    measureBlockers();
  };
  hudToggle.onclick = () => setHudCollapsed(!hud.classList.contains('collapsed'));
  hud.append(el('div', { class: 'hud-head' }, el('h1', { text: 'crewboss · office' }), hudToggle), hudBody);
  const tip = el('div', { class: 'office-tip', hidden: true, 'aria-hidden': 'true' });
  const panel = el('aside', { class: 'panel-side', hidden: true, 'aria-labelledby': 'panel-title' });
  root.replaceChildren(renderer.domElement, hud, tip, panel);
  ui.setHost({
    closable: true,
    show: (...content) => {
      panel.replaceChildren(...content);
      panel.hidden = false;
      panel.scrollTop = 0;
      measureBlockers();
    },
    close: () => { panel.hidden = true; measureBlockers(); },
  });

  /** Screen rectangles (relative to the canvas) that cover the scene: no 3D label is drawn under them. */
  let blockers = [];
  function measureBlockers() {
    const base = renderer.domElement.getBoundingClientRect();
    blockers = [hud, panel].filter((node) => !node.hidden).map((node) => {
      const r = node.getBoundingClientRect();
      return { x0: r.left - base.left - 6, y0: r.top - base.top - 6, x1: r.right - base.left + 6, y1: r.bottom - base.top + 6 };
    });
  }
  let hudSaved = null;
  try {
    hudSaved = localStorage.getItem(HUD_KEY);
  } catch {
    // storage unavailable: start expanded
  }
  // Without a saved choice, a phone starts with the HUD folded so the office is visible.
  setHudCollapsed(hudSaved === null ? (window.matchMedia?.('(max-width: 640px)').matches ?? false) : hudSaved === '1', false);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.sky);
  scene.fog = new THREE.Fog(PALETTE.sky, 115, 260);
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 400);
  camera.position.set(12, 26, 36);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 12);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 4;
  controls.maxDistance = 120;
  controls.maxPolarAngle = Math.PI * 0.46;
  controls.screenSpacePanning = false;
  controls.addEventListener('change', () => {
    const t = controls.target;
    t.x = Math.max(-room.w / 2, Math.min(room.w / 2, t.x));
    t.z = Math.max(0, Math.min(room.d, t.z));
    t.y = Math.max(0, Math.min(6, t.y));
  });
  controls.update();
  cleanups.push(() => controls.dispose());

  // ---- Shared resources (disposed at the end) -------------------------------------------
  const disposables = new Set();
  cleanups.push(() => {
    for (const thing of disposables) {
      thing.map?.dispose();
      thing.dispose();
    }
    disposables.clear();
  });
  const keep = (thing) => {
    disposables.add(thing);
    return thing;
  };
  /** Free a material that owns its texture (labels, post-its). */
  const freeMaterial = (material) => {
    material.map?.dispose();
    material.dispose();
    disposables.delete(material);
  };
  // Low-poly: flat-shaded facets, matte everywhere.
  const std = (color, extra = {}) => keep(new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...extra }));
  const mesh = (geometry, material, { shadow = true, receive = true } = {}) => {
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = shadow;
    m.receiveShadow = receive;
    return m;
  };
  /** Decoration that clicks pass through. */
  const decor = (m) => {
    m.raycast = () => {};
    return m;
  };
  const plants = []; // every plant, swayed gently by the animation loop

  /** A canvas texture; draw on `ctx`, then set `texture.needsUpdate = true`. */
  function canvasTexture(width, height, { repeat = false } = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(8, renderer.capabilities?.getMaxAnisotropy?.() || 4);
    if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    return { canvas, ctx: canvas.getContext('2d'), texture };
  }

  // ---- Generated textures ---------------------------------------------------------------------
  /** Narrow, long planks in a muted neutral wood; the texture covers 4 m, so a plank is ~0.17 m wide. */
  function woodFloorTexture() {
    const size = 1024;
    const c = canvasTexture(size, size, { repeat: true });
    const r = rng(7);
    const { ctx } = c;
    ctx.fillStyle = '#b39878';
    ctx.fillRect(0, 0, size, size);
    const rows = 16;
    const h = size / rows;
    for (let row = 0; row < rows; row += 1) {
      let x = -r() * 300;
      while (x < size) {
        const w = 300 + r() * 340;
        ctx.fillStyle = `hsl(${30 + r() * 6} ${26 + r() * 8}% ${66 + r() * 6}%)`;
        ctx.fillRect(x, row * h + 1.5, w - 3, h - 3);
        for (let k = 0; k < 3; k += 1) {
          const y = row * h + 4 + r() * (h - 8);
          ctx.strokeStyle = `rgba(120,85,50,${0.04 + r() * 0.05})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.bezierCurveTo(x + w * 0.3, y + r() * 3 - 1.5, x + w * 0.6, y + r() * 3 - 1.5, x + w, y);
          ctx.stroke();
        }
        x += w;
      }
    }
    c.texture.needsUpdate = true;
    return c.texture;
  }

  function paintTexture() {
    const c = canvasTexture(256, 256, { repeat: true });
    const r = rng(11);
    c.ctx.fillStyle = '#f1e8da';
    c.ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 900; i += 1) {
      c.ctx.fillStyle = `rgba(${r() > 0.5 ? '255,255,255' : '150,120,90'},0.035)`;
      c.ctx.fillRect(r() * 256, r() * 256, 2, 2);
    }
    c.texture.needsUpdate = true;
    return c.texture;
  }

  function carpetTexture() {
    const c = canvasTexture(128, 128, { repeat: true });
    const r = rng(23);
    c.ctx.fillStyle = '#f2f2f2';
    c.ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 1600; i += 1) {
      const v = 228 + Math.floor(r() * 27);
      c.ctx.fillStyle = `rgb(${v},${v},${v})`;
      c.ctx.fillRect(r() * 128, r() * 128, 2, 2);
    }
    c.texture.needsUpdate = true;
    return c.texture;
  }

  function deskWoodTexture() {
    const c = canvasTexture(256, 256, { repeat: true });
    const r = rng(31);
    c.ctx.fillStyle = '#dcbf98';
    c.ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 30; i += 1) {
      c.ctx.strokeStyle = `rgba(130,90,50,${0.05 + r() * 0.07})`;
      c.ctx.lineWidth = 1 + r() * 1.5;
      const y = r() * 256;
      c.ctx.beginPath();
      c.ctx.moveTo(0, y);
      c.ctx.bezierCurveTo(80, y + r() * 8 - 4, 170, y + r() * 8 - 4, 256, y);
      c.ctx.stroke();
    }
    c.texture.needsUpdate = true;
    return c.texture;
  }

  function skyTexture() {
    const c = canvasTexture(256, 384);
    const { ctx } = c;
    const g = ctx.createLinearGradient(0, 0, 0, 384);
    g.addColorStop(0, '#e9b994');
    g.addColorStop(0.65, '#f6dcc0');
    g.addColorStop(1, '#fbeedd');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 384);
    const r = rng(5);
    for (let i = 0; i < 7; i += 1) {
      const x = r() * 256;
      const y = 40 + r() * 190;
      for (let k = 0; k < 5; k += 1) {
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath();
        ctx.ellipse(x + k * 16 - 32, y + r() * 8, 26 + r() * 14, 10 + r() * 6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillStyle = '#c9b48f';
    ctx.beginPath();
    ctx.moveTo(0, 340);
    ctx.quadraticCurveTo(70, 300, 140, 335);
    ctx.quadraticCurveTo(200, 360, 256, 320);
    ctx.lineTo(256, 384);
    ctx.lineTo(0, 384);
    ctx.fill();
    c.texture.needsUpdate = true;
    return c.texture;
  }

  function beamTexture() {
    const c = canvasTexture(256, 64);
    const { ctx } = c;
    const g = ctx.createLinearGradient(0, 0, 256, 0);
    g.addColorStop(0, 'rgba(255,236,190,0.9)');
    g.addColorStop(1, 'rgba(255,236,190,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 64);
    ctx.globalCompositeOperation = 'destination-in';
    const v = ctx.createLinearGradient(0, 0, 0, 64);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(0.3, 'rgba(0,0,0,1)');
    v.addColorStop(0.7, 'rgba(0,0,0,1)');
    v.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, 256, 64);
    c.texture.needsUpdate = true;
    return c.texture;
  }

  function glowTexture() {
    const c = canvasTexture(128, 128);
    const g = c.ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,214,150,0.9)');
    g.addColorStop(1, 'rgba(255,214,150,0)');
    c.ctx.fillStyle = g;
    c.ctx.fillRect(0, 0, 128, 128);
    c.texture.needsUpdate = true;
    return c.texture;
  }

  /** Lines of luminous "code" on a brightly lit screen so working desks read instantly from across the office. */
  function codeTexture(seed) {
    const c = canvasTexture(256, 512, { repeat: true });
    const r = rng(seed);
    const { ctx } = c;
    ctx.fillStyle = '#1f445c';
    ctx.fillRect(0, 0, 256, 512);
    // Subtle luminous top header glow inside the monitor so active screens pop clearly against off monitors.
    const g = ctx.createLinearGradient(0, 0, 256, 0);
    g.addColorStop(0, 'rgba(186,230,253,0.16)');
    g.addColorStop(1, 'rgba(254,240,138,0.1)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 512);
    for (let y = 12; y < 512; y += 18) {
      let x = 12 + Math.floor(r() * 3) * 20;
      while (x < 236) {
        const w = 22 + r() * 64;
        ctx.fillStyle = CODE_COLORS[Math.floor(r() * CODE_COLORS.length)];
        ctx.globalAlpha = 0.95;
        ctx.fillRect(x, y, w, 9);
        x += w + 8;
        if (r() < 0.2) break;
      }
    }
    ctx.globalAlpha = 1;
    c.texture.repeat.set(1, 0.34);
    c.texture.needsUpdate = true;
    return c.texture;
  }

  // ---- Geometries and materials -------------------------------------------------------------
  function roundedSlab(w, d, h, r, bevel) {
    const shape = new THREE.Shape();
    const x = -w / 2;
    const y = -d / 2;
    shape.moveTo(x + r, y);
    shape.lineTo(x + w - r, y);
    shape.quadraticCurveTo(x + w, y, x + w, y + r);
    shape.lineTo(x + w, y + d - r);
    shape.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
    shape.lineTo(x + r, y + d);
    shape.quadraticCurveTo(x, y + d, x, y + d - r);
    shape.lineTo(x, y + r);
    shape.quadraticCurveTo(x, y, x + r, y);
    const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, bevel, 0);
    return g;
  }
  const unitBox = keep(new THREE.BoxGeometry(1, 1, 1));
  const geo = {
    unitBox,
    plane: keep(new THREE.PlaneGeometry(1, 1)),
    deskTop: keep(roundedSlab(1.8, 0.9, 0.04, 0.12, 0.012)),
    deskLeg: keep(new THREE.CylinderGeometry(0.022, 0.022, 0.74, 8)),
    bezel: keep(new THREE.BoxGeometry(1, 0.62, 0.05)),
    screen: keep(new THREE.PlaneGeometry(0.92, 0.54)),
    neck: keep(new THREE.BoxGeometry(0.06, 0.26, 0.04)),
    standBase: keep(new THREE.CylinderGeometry(0.2, 0.22, 0.02, 20)),
    keyboard: keep(new THREE.BoxGeometry(0.44, 0.02, 0.15)),
    mouse: keep(new THREE.CapsuleGeometry(0.025, 0.04, 3, 8)),
    mug: keep(new THREE.CylinderGeometry(0.04, 0.035, 0.09, 12)),
    mugHandle: keep(new THREE.TorusGeometry(0.025, 0.007, 6, 10)),
    seat: keep(new THREE.CylinderGeometry(0.27, 0.25, 0.07, 18)),
    chairBack: keep(roundedSlab(0.5, 0.06, 0.46, 0.08, 0.02)),
    chairPost: keep(new THREE.CylinderGeometry(0.03, 0.03, 0.3, 8)),
    chairBase: keep(new THREE.CylinderGeometry(0.25, 0.25, 0.04, 5)),
    torso: keep(new THREE.CapsuleGeometry(0.23, 0.36, 2, 8)),
    vest: keep(new THREE.CapsuleGeometry(0.245, 0.2, 2, 8)),
    neckP: keep(new THREE.CylinderGeometry(0.07, 0.08, 0.12, 7)),
    head: keep(new THREE.IcosahedronGeometry(0.2, 1)),
    hairCap: keep(new THREE.SphereGeometry(0.214, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.54)),
    hairLong: keep(new THREE.BoxGeometry(0.4, 0.44, 0.13)),
    hairBun: keep(new THREE.IcosahedronGeometry(0.09, 0)),
    hairCurl: keep(new THREE.IcosahedronGeometry(0.235, 1)),
    eye: keep(new THREE.SphereGeometry(0.026, 8, 6)),
    glass: keep(new THREE.TorusGeometry(0.045, 0.008, 6, 16)),
    band: keep(new THREE.TorusGeometry(0.205, 0.022, 8, 24)),
    upperArm: keep(new THREE.CapsuleGeometry(0.06, 0.2, 3, 8)),
    foreArm: keep(new THREE.CapsuleGeometry(0.052, 0.19, 3, 8)),
    hand: keep(new THREE.SphereGeometry(0.058, 10, 8)),
    upperLeg: keep(new THREE.CapsuleGeometry(0.1, 0.32, 3, 8)),
    lowerLeg: keep(new THREE.CapsuleGeometry(0.083, 0.24, 3, 8)),
    shoe: keep(new THREE.BoxGeometry(0.15, 0.08, 0.28)),
    jacket: keep(new THREE.CapsuleGeometry(0.248, 0.4, 4, 12)),
    tie: keep(new THREE.BoxGeometry(0.075, 0.34, 0.02)),
    halo: keep(new THREE.RingGeometry(0.55, 0.72, 40)),
    postit: keep(new THREE.PlaneGeometry(POSTIT, POSTIT)),
    indicator: keep(new THREE.SphereGeometry(0.13, 12, 8)),
    pot: keep(new THREE.CylinderGeometry(0.3, 0.22, 0.42, 8)),
    leaf: keep(new THREE.IcosahedronGeometry(0.2, 0)),
    mark: keep(new THREE.OctahedronGeometry(0.26, 0)),
    signalRing: keep(new THREE.RingGeometry(0.62, 0.84, 36)),
    mote: keep(new THREE.BufferGeometry()),
    lampPole: keep(new THREE.CylinderGeometry(0.025, 0.025, 1.5, 8)),
    lampBase: keep(new THREE.CylinderGeometry(0.22, 0.24, 0.04, 16)),
    lampShade: keep(new THREE.CylinderGeometry(0.16, 0.3, 0.34, 18, 1, true)),
    bulb: keep(new THREE.SphereGeometry(0.07, 8, 6)),
    window: keep(new THREE.PlaneGeometry(2.4, 2.8)),
    beam: keep(new THREE.PlaneGeometry(6.5, 2.4)),
    leadBadge: keep(new THREE.OctahedronGeometry(0.11, 0)),
    leadCollar: keep(new THREE.TorusGeometry(0.16, 0.025, 6, 16)),
  };
  const floorTex = woodFloorTexture();
  const mat = {
    floor: keep(new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.75, metalness: 0.0 })),
    wall: keep(new THREE.MeshStandardMaterial({ map: paintTexture(), roughness: 0.95 })),
    skirting: std('#e4d6c2'),
    deskTop: keep(new THREE.MeshStandardMaterial({ map: deskWoodTexture(), roughness: 0.7 })),
    metal: std('#b3a796', { metalness: 0.15, roughness: 0.6 }),
    dark: std('#3a322c', { roughness: 0.7 }),
    screenOff: std('#2e2723', { roughness: 0.4, metalness: 0.1 }),
    keyboard: std('#5a4f46'),
    mug: std('#f6efe4'),
    chair: std('#6e5d50'),
    pants: std('#4d4239'),
    shoe: std('#2f2823'),
    eye: std('#2b241f', { roughness: 0.5 }),
    frame: std('#c9b9a3'),
    pot: std('#c98d6c'),
    leaf: std('#8b9a66'),
    divider: std('#cdbba3'),
    trim: std('#9c7f62'),
    lampShade: keep(new THREE.MeshBasicMaterial({ color: '#f8e2bd', side: THREE.DoubleSide })),
    bulb: keep(new THREE.MeshBasicMaterial({ color: '#fff3d1' })),
    glass: keep(new THREE.MeshBasicMaterial({ map: skyTexture(), fog: false })),
    suiteFloor: std('#d9c8b0'),
    suiteRug: std('#a8664c'),
    suiteRugEdge: std('#d8b07c'),
    glassPane: keep(new THREE.MeshStandardMaterial({
      color: '#fff6ea', transparent: true, opacity: 0.22, roughness: 0.1, metalness: 0, depthWrite: false, side: THREE.DoubleSide,
    })),
    halo: keep(new THREE.MeshBasicMaterial({ color: '#f59e0b', transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide })),
    windowFrame: std('#f4ece0'),
    beam: keep(new THREE.MeshBasicMaterial({ map: beamTexture(), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false })),
    pool: keep(new THREE.MeshBasicMaterial({ map: glowTexture(), transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false })),
    screenGlow: keep(new THREE.MeshBasicMaterial({ color: '#bae6fd', transparent: true, opacity: 0.24, depthWrite: false })),
    screenLed: keep(new THREE.MeshBasicMaterial({ color: '#38bdf8', toneMapped: false })),
    mote: keep(new THREE.PointsMaterial({ color: '#fff1d6', size: 0.07, transparent: true, opacity: 0.7, depthWrite: false })),
    leadGold: std('#d4a02c', { roughness: 0.35, metalness: 0.35 }),
    leadRing: keep(new THREE.MeshBasicMaterial({ color: '#d4a02c', transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })),
    pausedDivider: std('#b8afa3', { roughness: 0.95 }),
    pausedTrim: std('#91887e', { roughness: 0.9 }),
    plinth: std('#d8c8b2', { roughness: 0.92 }),
    restMat: std('#dfd2be', { roughness: 0.95 }),
    restBorder: std('#c8b498', { roughness: 0.95 }),
    pausedRestMat: std('#b8b0a5', { roughness: 0.98 }),
    sofaFabric: std('#b79b80'),
    sofaCushion: std('#cbb49b'),
    sofaWood: std('#9d734e'),
    coffeeBar: std('#8c6748'),
    espresso: std('#453b34', { roughness: 0.45, metalness: 0.25 }),
  };
  const carpetMap = carpetTexture();
  const carpets = CARPETS.map((c) => keep(new THREE.MeshStandardMaterial({ color: c, map: carpetMap, roughness: 1 })));
  const pausedCarpet = keep(new THREE.MeshStandardMaterial({ color: '#c4bcb1', map: carpetMap, roughness: 1 }));
  const codeTextures = [41, 42, 43].map(codeTexture);
  const screensOn = codeTextures.map((map) => keep(new THREE.MeshBasicMaterial({ map, toneMapped: false })));

  const signalMaterials = Object.fromEntries(Object.entries(SIGNAL_STYLE)
    .map(([kind, style]) => [kind, keep(new THREE.MeshBasicMaterial({ color: style.color, toneMapped: false }))]));
  const signalHaloMaterials = Object.fromEntries(Object.entries(SIGNAL_STYLE)
    .map(([kind, style]) => [kind, keep(new THREE.MeshBasicMaterial({
      color: style.color, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    }))]));

  const colorCache = new Map();
  /** One shared material per colour (shirts, skin, hair). */
  const colorMaterial = (hex, extra = {}) => {
    const key = `${hex}|${extra.roughness ?? ''}`;
    if (!colorCache.has(key)) colorCache.set(key, std(hex, { roughness: 0.85, ...extra }));
    return colorCache.get(key);
  };
  const hsl = ({ h, s, l }) => `#${new THREE.Color().setHSL(h, s, l).getHexString()}`;

  // ---- Labels: billboards of constant size on screen ---------------------------------------------
  const LABEL_STYLES = { bubble: [540, 144], plate: [280, 72] };
  const BUBBLE_LIFT = 10; // pixels between the anchor and the tip of the bubble
  const BUBBLE_TAIL = 0.5; // centred tail above the head / raised hand
  const labels = new Set();

  /** A sprite label of `px` pixels high on screen at any zoom. Style: bubble or plate. */
  function addLabel(style, px, priority, maxDist, { enabled = true, avoidSigns = false } = {}) {
    const [cw, ch] = LABEL_STYLES[style];
    const c = canvasTexture(cw, ch);
    const material = keep(new THREE.SpriteMaterial({ map: c.texture, depthWrite: false, depthTest: false, transparent: true }));
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 10;
    const lift = style === 'bubble' ? BUBBLE_LIFT : 0;
    if (style !== 'plate') sprite.center.set(BUBBLE_TAIL, -lift / px);
    const entry = {
      sprite, px, priority, maxDist, aspect: cw / ch, anchored: style !== 'plate', lift, c, last: '', enabled, avoidSigns,
    };
    const redraw = (key, draw) => {
      if (key === entry.last) return;
      entry.last = key;
      c.ctx.clearRect(0, 0, cw, ch);
      draw(c.ctx);
      c.texture.needsUpdate = true;
    };
    // `loud`: the second line is a signal (question, blocked) and takes the accent border and dark ink.
    entry.setBubble = (line1, line2, accent, loud = false, line2Color = null) => redraw(`${line1}\n${line2}\n${accent}\n${loud}\n${line2Color ?? ''}`, (ctx) => {
      const cardH = 110;
      roundRect(ctx, 6, 6, cw - 12, cardH, 22);
      ctx.fillStyle = loud ? 'rgba(255,250,240,0.98)' : 'rgba(251,247,240,0.96)';
      ctx.fill();
      ctx.lineWidth = loud ? 5 : 3;
      ctx.strokeStyle = loud ? accent : 'rgba(43,36,31,0.2)';
      ctx.stroke();
      const tail = BUBBLE_TAIL * cw;
      ctx.beginPath();
      ctx.moveTo(tail - 16, cardH + 4);
      ctx.lineTo(tail + 16, cardH + 4);
      ctx.lineTo(tail, ch - 6);
      ctx.closePath();
      ctx.fillStyle = loud ? accent : 'rgba(251,247,240,0.96)';
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(38, 42, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.textBaseline = 'middle';
      ctx.fillStyle = PALETTE.ink;
      ctx.font = '600 38px system-ui, sans-serif';
      ctx.fillText(wrapLines(ctx, line1, cw - 86, 1)[0] ?? '', 62, 42);
      ctx.fillStyle = loud ? (line2Color ?? accent) : PALETTE.inkSoft;
      ctx.font = `${loud ? '700 ' : ''}30px system-ui, sans-serif`;
      ctx.fillText(wrapLines(ctx, line2, cw - 52, 1)[0] ?? '', 26, 86);
    });
    entry.setPlate = (title, subtitle) => redraw(`${title}|${subtitle}`, (ctx) => {
      roundRect(ctx, 4, 4, cw - 8, ch - 8, 16);
      ctx.fillStyle = 'rgba(251,247,240,0.93)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(43,36,31,0.18)';
      ctx.stroke();
      ctx.fillStyle = PALETTE.ink;
      ctx.save();
      ctx.translate(30, ch / 2);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-7, -7, 14, 14);
      ctx.restore();
      ctx.textBaseline = 'middle';
      ctx.font = '600 34px system-ui, sans-serif';
      ctx.fillText(wrapLines(ctx, title, cw - 68, 1)[0] ?? '', 50, ch / 2 + 1);
    });
    labels.add(entry);
    return entry;
  }
  function removeLabel(entry) {
    labels.delete(entry);
    entry.sprite.parent?.remove(entry.sprite);
    freeMaterial(entry.sprite.material);
  }

  const tmpVec = new THREE.Vector3();
  const projVec = new THREE.Vector3();
  const signCorner = new THREE.Vector3();
  /** Screen rectangles of every physical room sign, so bubbles never overlap a team name or metric. */
  function projectSignRects(vw, vh) {
    const rects = [];
    for (const roomObj of rooms.values()) {
      const m = roomObj.sign?.mesh;
      if (!m || !m.visible) continue;
      m.updateWorldMatrix(true, false);
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      let behind = false;
      for (const sx of [-0.5, 0.5]) {
        for (const sy of [-0.5, 0.5]) {
          signCorner.set(sx, sy, 0).applyMatrix4(m.matrixWorld).project(camera);
          if (signCorner.z > 1) behind = true;
          const px = ((signCorner.x + 1) / 2) * vw;
          const py = ((1 - signCorner.y) / 2) * vh;
          x0 = Math.min(x0, px);
          x1 = Math.max(x1, px);
          y0 = Math.min(y0, py);
          y1 = Math.max(y1, py);
        }
      }
      if (!behind && x1 > 0 && x0 < vw && y1 > 0 && y0 < vh) rects.push({ x0, y0, x1, y1 });
    }
    return rects;
  }
  /** Size every label for constant pixels on screen, clear of zone signs, then declutter overlaps. */
  function updateLabels() {
    const vw = renderer.domElement.clientWidth;
    const vh = renderer.domElement.clientHeight;
    if (!vw || !vh) return;
    const k = (2 * Math.tan((camera.fov * Math.PI) / 360)) / vh;
    const narrow = vw < 520;
    const signRects = projectSignRects(vw, vh);
    const items = [];
    for (const entry of labels) {
      const { sprite } = entry;
      if (!sprite.parent || !entry.enabled) {
        sprite.visible = false;
        continue;
      }
      sprite.getWorldPosition(tmpVec);
      const dist = tmpVec.distanceTo(camera.position);
      const px = narrow ? Math.round(entry.px * 0.84) : entry.px;
      const worldH = px * dist * k;
      sprite.scale.set(worldH * entry.aspect, worldH, 1);
      projVec.copy(tmpVec).project(camera);
      const w = px * entry.aspect;
      const h = px;
      const x = ((projVec.x + 1) / 2) * vw;
      const y = ((1 - projVec.y) / 2) * vh;
      if (dist > entry.maxDist || projVec.z > 1 || x < -w || x > vw + w || y < -h || y > vh + h) {
        sprite.visible = false;
        continue;
      }
      // Furniture plates are hidden if they would clip off the viewport edge (e.g. on narrow screens).
      if (!entry.anchored && (x - w / 2 < 4 || x + w / 2 > vw - 4 || y - h / 2 < 4 || y + h / 2 > vh - 4)) {
        sprite.visible = false;
        continue;
      }
      let cx = x;
      let cy = entry.anchored ? y - h / 2 - entry.lift : y;
      if (entry.anchored) {
        const minY = narrow ? 56 : 8;
        const nudged = nudgeClearOf(
          { x: cx, y: cy, w, h },
          entry.avoidSigns ? signRects : [],
          { gap: 8, minY, maxY: vh - 8, maxX: vw, pad: 8 },
        );
        cx = nudged.x;
        cy = nudged.y;
        sprite.center.set(0.5 - (cx - x) / w, 0.5 + (cy - y) / h);
      } else {
        sprite.center.set(0.5, 0.5);
      }
      items.push({ id: entry, x: cx, y: cy, w, h, priority: entry.priority });
    }
    const shown = layoutLabels(items, 4, blockers);
    for (const item of items) item.id.sprite.visible = shown.has(item.id);
  }

  // ---- Lighting ------------------------------------------------------------------------------
  // Soft, warm daylight: a broad sky/bounce fill, one sun for clean shadows, a cool-free front fill.
  scene.add(new THREE.HemisphereLight('#fff7ec', '#c7a888', 1.35));
  const sun = new THREE.DirectionalLight('#ffe9cf', 1.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight('#ffd9b0', 0.45);
  fill.position.set(-20, 14, 40);
  scene.add(fill);

  // ---- The room (floor, architectural plinth, walls, windows, light shafts) ---------------------------
  const floor = mesh(geo.plane, mat.floor, { shadow: false });
  floor.rotation.x = -Math.PI / 2;
  const plinth = mesh(unitBox, mat.plinth, { shadow: false, receive: false });
  const backWall = mesh(unitBox, mat.wall, { shadow: false });
  const leftWall = mesh(unitBox, mat.wall, { shadow: false });
  const rightWall = mesh(unitBox, mat.wall, { shadow: false });
  const skirtBack = mesh(unitBox, mat.skirting, { shadow: false });
  const skirtLeft = mesh(unitBox, mat.skirting, { shadow: false });
  const skirtRight = mesh(unitBox, mat.skirting, { shadow: false });
  const windows = new THREE.Group();
  scene.add(plinth, floor, backWall, leftWall, rightWall, skirtBack, skirtLeft, skirtRight, windows);
  let shelf = null; // the bookshelf on the left wall, moved with it
  let sharedLounge = null; // the shared common lounge beside the executive suite, positioned in layoutRoom
  let wallReady = false; // the things on the back wall exist (they are placed by placeWall)

  // The executive office: the back-right corner of the room, closed off by low glass partitions
  // (west and front; the back and right walls are the room's), with its own rug and a big desk, where
  // the CEOs (main sessions with a presence) sit or stand. Local coordinates: x east from the west
  // glass, z from the back wall; layoutRoom keeps it against the right wall (x = room.w / 2 - SUITE_W).
  const SUITE_GLASS_H = 2.8;
  const suite = new THREE.Group();
  const suiteScreens = []; // per slot: the monitor screen
  const suiteChairs = []; // per slot: the chair
  const suiteStations = []; // per slot: monitor, keyboard and chair (slots after the first only show with their CEO)
  scene.add(suite);
  {
    const part = (material, w, h, d, x, y, z, { shadow = false, ghost = false } = {}) => {
      const m = mesh(unitBox, material, { shadow, receive: !ghost });
      m.scale.set(w, h, d);
      m.position.set(x, y, z);
      if (ghost) m.raycast = () => {}; // clicks and hovers go through the glass
      suite.add(m);
      return m;
    };
    const floorPlane = mesh(geo.plane, mat.suiteFloor, { shadow: false });
    floorPlane.rotation.x = -Math.PI / 2;
    floorPlane.scale.set(SUITE_W, SUITE_D, 1);
    floorPlane.position.set(SUITE_W / 2, 0.012, SUITE_D / 2);
    suite.add(floorPlane);
    // Their own rug: warm terracotta with a muted gold border, so the executive suite reads at a glance.
    const rugEdge = mesh(geo.plane, mat.suiteRugEdge, { shadow: false });
    rugEdge.rotation.x = -Math.PI / 2;
    rugEdge.scale.set(SUITE_W - 1.1, SUITE_D - 1.1, 1);
    rugEdge.position.set(SUITE_W / 2, 0.018, SUITE_D / 2);
    suite.add(rugEdge);
    const rug = mesh(geo.plane, mat.suiteRug, { shadow: false });
    rug.rotation.x = -Math.PI / 2;
    rug.scale.set(SUITE_W - 1.45, SUITE_D - 1.45, 1);
    rug.position.set(SUITE_W / 2, 0.024, SUITE_D / 2);
    suite.add(rug);
    // Glass partitions above a knee wall with warm oak top rails: west (x = 0) and front (z = SUITE_D).
    part(mat.wall, 0.14, 0.72, SUITE_D, 0, 0.36, SUITE_D / 2);
    part(mat.wall, SUITE_W, 0.72, 0.14, SUITE_W / 2, 0.36, SUITE_D);
    part(mat.glassPane, 0.05, SUITE_GLASS_H - 0.72, SUITE_D, 0, 0.72 + (SUITE_GLASS_H - 0.72) / 2, SUITE_D / 2, { ghost: true });
    part(mat.glassPane, SUITE_W, SUITE_GLASS_H - 0.72, 0.05, SUITE_W / 2, 0.72 + (SUITE_GLASS_H - 0.72) / 2, SUITE_D, { ghost: true });
    for (const z of [0, SUITE_D / 2, SUITE_D]) part(mat.trim, 0.13, SUITE_GLASS_H, 0.13, 0, SUITE_GLASS_H / 2, z);
    for (const x of [SUITE_W / 3, (2 * SUITE_W) / 3, SUITE_W]) part(mat.trim, 0.13, SUITE_GLASS_H, 0.13, x, SUITE_GLASS_H / 2, SUITE_D);
    part(mat.trim, 0.16, 0.12, SUITE_D, 0, SUITE_GLASS_H - 0.06, SUITE_D / 2);
    part(mat.trim, SUITE_W, 0.12, 0.16, SUITE_W / 2, SUITE_GLASS_H - 0.06, SUITE_D);
    // Low executive credenza along the back wall and two visitor armchairs facing the big desk.
    const credenza = std('#8c684a');
    part(credenza, 3.6, 0.76, 0.62, 4.3, 0.38, 0.45, { shadow: true });
    part(mat.deskTop, 3.68, 0.05, 0.68, 4.3, 0.78, 0.45);
    const guestFabric = std('#9c8570');
    for (const gz of [SUITE_D / 2 - 1.35, SUITE_D / 2 + 1.35]) {
      part(guestFabric, 0.72, 0.36, 0.72, CEO_DESK_X - 2.15, 0.24, gz, { shadow: true });
      part(guestFabric, 0.16, 0.72, 0.72, CEO_DESK_X - 2.45, 0.44, gz, { shadow: true });
    }
    // The big executive desk, along z, with a leather blotter and a station for each of the MAX_CEOS slots.
    part(mat.deskTop, 1.65, 0.08, 6.2, CEO_DESK_X, 0.76, SUITE_D / 2, { shadow: true });
    part(mat.dark, 0.72, 0.015, 5.4, CEO_DESK_X + 0.12, 0.81, SUITE_D / 2);
    for (const [x, z] of [[-0.7, -2.85], [0.7, -2.85], [-0.7, 2.85], [0.7, 2.85]]) {
      part(mat.metal, 0.07, 0.74, 0.07, CEO_DESK_X + x, 0.37, SUITE_D / 2 + z, { shadow: true });
    }
    CEO_SLOT_Z.slice(0, MAX_CEOS).forEach((dz, slot) => {
      const station = new THREE.Group();
      station.position.set(CEO_DESK_X, 0, SUITE_D / 2 + dz);
      const stand = mesh(geo.standBase, mat.metal);
      stand.position.set(-0.15, 0.8, 0);
      const neck = mesh(geo.neck, mat.metal);
      neck.position.set(-0.15, 0.94, 0);
      const bezel = mesh(geo.bezel, mat.dark);
      bezel.rotation.y = Math.PI / 2;
      bezel.position.set(-0.15, 1.2, 0);
      const screen = new THREE.Mesh(geo.screen, mat.screenOff);
      screen.rotation.y = Math.PI / 2;
      screen.position.set(-0.12, 1.2, 0);
      const keyboard = mesh(geo.keyboard, mat.keyboard, { shadow: false });
      keyboard.rotation.y = Math.PI / 2;
      keyboard.position.set(0.45, 0.82, 0);
      const chair = new THREE.Group();
      const seat = mesh(geo.seat, mat.chair);
      seat.position.y = 0.44;
      const back = mesh(geo.chairBack, mat.chair);
      back.position.set(0, 0.5, 0.25);
      const post = mesh(geo.chairPost, mat.metal);
      post.position.y = 0.26;
      const star = mesh(geo.chairBase, mat.dark);
      star.position.y = 0.06;
      chair.add(seat, back, post, star);
      chair.rotation.y = Math.PI / 2; // its back to the east, the seat facing the desk
      chair.position.set(1.35, 0, 0);
      station.add(stand, neck, bezel, screen, keyboard, chair);
      station.visible = slot === 0;
      suite.add(station);
      suiteStations.push(station);
      suiteScreens.push(screen);
      suiteChairs.push(chair);
    });
    addPlant(suite, SUITE_W - 0.9, 0.95, 99);
    addPlant(suite, 1.0, SUITE_D - 0.9, 100);
    addLamp(suite, 1.0, 1.0);
  }

  function buildWindow(side, z) {
    const group = new THREE.Group();
    const glass = decor(new THREE.Mesh(geo.window, mat.glass));
    glass.position.z = 0.01;
    group.add(glass);
    const bar = (w, h, x, y) => {
      const b = mesh(unitBox, mat.windowFrame, { shadow: false });
      b.scale.set(w, h, 0.1);
      b.position.set(x, y, 0.06);
      group.add(b);
    };
    bar(2.6, 0.12, 0, 1.46);
    bar(2.6, 0.12, 0, -1.46);
    bar(0.12, 3, -1.25, 0);
    bar(0.12, 3, 1.25, 0);
    bar(0.07, 2.8, 0, 0);
    bar(2.4, 0.07, 0, 0.3);
    const sill = mesh(unitBox, mat.windowFrame, { shadow: false });
    sill.scale.set(2.9, 0.08, 0.3);
    sill.position.set(0, -1.52, 0.15);
    group.add(sill);
    group.position.set(side * (room.w / 2 - 0.02), 3.4, z);
    group.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
    group.userData.side = side;
    windows.add(group);
    const beamGroup = new THREE.Group();
    const beam = decor(new THREE.Mesh(geo.beam, mat.beam));
    beam.rotation.x = -Math.PI / 2;
    beam.position.set(geo.beam.parameters.width / 2, 0.03, 0);
    beamGroup.add(beam);
    beamGroup.position.set(side * (room.w / 2 - 0.05), 0, z);
    beamGroup.rotation.y = side < 0 ? -0.35 : Math.PI + 0.35;
    windows.add(beamGroup);
  }

  /** Set the size of the building and move every architectural element cleanly with it. */
  function layoutRoom(w, d) {
    if (w === room.w && d === room.d && windows.children.length) return;
    room.w = w;
    room.d = d;
    // Crisp architectural floorplate: oak parquet strictly inside the office walls over a warm plinth.
    floor.scale.set(w, d, 1);
    floor.position.set(0, 0, d / 2);
    floorTex.repeat.set(w / 4, d / 4);
    plinth.scale.set(w + PLINTH_MARGIN * 2, 0.24, d + PLINTH_MARGIN * 1.4);
    plinth.position.set(0, -0.125, d / 2 - 0.15);
    backWall.scale.set(w + 0.8, WALL_H, 0.4);
    backWall.position.set(0, WALL_H / 2, BACK_Z - 0.2);
    for (const [wall, side] of [[leftWall, -1], [rightWall, 1]]) {
      wall.scale.set(0.4, WALL_H, d + 0.4);
      wall.position.set(side * (w / 2 + 0.2), WALL_H / 2, d / 2 - 0.2);
    }
    suite.position.set(w / 2 - SUITE_W, 0, 0);
    skirtBack.scale.set(w, 0.28, 0.06);
    skirtBack.position.set(0, 0.14, BACK_Z + 0.03);
    for (const [skirt, side] of [[skirtLeft, -1], [skirtRight, 1]]) {
      skirt.scale.set(0.06, 0.28, d);
      skirt.position.set(side * (w / 2 - 0.03), 0.14, d / 2);
    }
    windows.clear();
    for (const z of windowZs(-1, d)) buildWindow(-1, z);
    for (const z of windowZs(1, d)) buildWindow(1, z);
    if (shelf) shelf.position.x = -w / 2 + 0.6;
    if (sharedLounge) sharedLounge.place(w);
    if (wallReady) placeWall(w);
    sun.position.set(-w / 2 + 4, 24, d * 0.65);
    sun.target.position.set(0, 0, d * 0.5);
    Object.assign(sun.shadow.camera, { left: -w * 0.72, right: w * 0.72, top: d * 0.85, bottom: -d * 0.75, near: 1, far: 90 });
    sun.shadow.camera.updateProjectionMatrix();
  }
  layoutRoom(ROOM_MIN_W, ROOM_MIN_D);

  // Dust motes drifting in the daylight: the room breathes even when nobody works. Positions are
  // in a unit box scaled to the room each frame.
  const MOTES = 140;
  const moteSeed = new Float32Array(MOTES * 3);
  const motePos = new Float32Array(MOTES * 3);
  {
    const r = rng(77);
    for (let i = 0; i < moteSeed.length; i += 1) moteSeed[i] = r();
  }
  geo.mote.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const motes = decor(new THREE.Points(geo.mote, mat.mote));
  motes.frustumCulled = false;
  scene.add(motes);
  function driftMotes(t) {
    for (let i = 0; i < MOTES; i += 1) {
      const [a, b, c] = [moteSeed[i * 3], moteSeed[i * 3 + 1], moteSeed[i * 3 + 2]];
      motePos[i * 3] = (a - 0.5) * room.w + Math.sin(t * 0.13 + c * 40) * 0.8;
      motePos[i * 3 + 1] = 0.6 + ((b + t * 0.006 * (0.5 + c)) % 1) * 5.5;
      motePos[i * 3 + 2] = c * room.d + Math.cos(t * 0.11 + a * 40) * 0.8;
    }
    geo.mote.attributes.position.needsUpdate = true;
  }
  driftMotes(0);

  // Whiteboard: frame, header texture with the columns, post-its in front. Everything on the back
  // wall sits flat against it (the wall surface is at z = 0): frame 0.06 deep, face and post-its just in front.
  const boardFrame = mesh(unitBox, mat.frame, { shadow: false });
  boardFrame.position.set(BOARD.x, BOARD.y, BACK_Z + 0.03);
  const boardHeader = canvasTexture(1100, 250);
  const boardFace = new THREE.Mesh(geo.plane, keep(new THREE.MeshStandardMaterial({ map: boardHeader.texture, roughness: 0.5 })));
  boardFace.position.set(BOARD.x, BOARD.y, BACK_Z + 0.065);
  boardFrame.userData.pick = { type: 'tasks' };
  boardFace.userData.pick = { type: 'tasks' };
  scene.add(boardFrame, boardFace);
  const postits = new Map();

  // Clock and recurring tasks calendar.
  const clock = new THREE.Group();
  clock.position.set(CALENDAR.x, CALENDAR.y + CALENDAR.h / 2 + 1.15, BACK_Z + 0.02);
  const clockFace = canvasTexture(256, 256);
  {
    const { ctx } = clockFace;
    ctx.fillStyle = PALETTE.paper;
    ctx.beginPath();
    ctx.arc(128, 128, 124, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = PALETTE.ink;
    ctx.stroke();
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2;
      ctx.fillStyle = PALETTE.ink;
      ctx.fillRect(128 + Math.sin(a) * 100 - 4, 128 - Math.cos(a) * 100 - 4, 8, 8);
    }
    clockFace.texture.needsUpdate = true;
  }
  const clockDisc = new THREE.Mesh(keep(new THREE.CircleGeometry(0.85, 32)),
    keep(new THREE.MeshStandardMaterial({ map: clockFace.texture, transparent: true })));
  clockDisc.position.z = 0.06;
  const handMaterial = std(PALETTE.ink);
  const hourHand = new THREE.Mesh(unitBox, handMaterial);
  hourHand.scale.set(0.07, 0.44, 0.02);
  const minuteHand = new THREE.Mesh(unitBox, handMaterial);
  minuteHand.scale.set(0.045, 0.66, 0.02);
  const hourPivot = new THREE.Group();
  const minutePivot = new THREE.Group();
  hourHand.position.y = 0.2;
  minuteHand.position.y = 0.32;
  hourPivot.add(hourHand);
  minutePivot.add(minuteHand);
  hourPivot.position.z = 0.09;
  minutePivot.position.z = 0.1;
  clock.add(clockDisc, hourPivot, minutePivot);
  clock.userData.pick = { type: 'recurring' };
  scene.add(clock);

  const calendarTexture = canvasTexture(900, 360);
  const calendar = mesh(geo.plane, keep(new THREE.MeshStandardMaterial({ map: calendarTexture.texture, roughness: 0.6 })), { shadow: false });
  calendar.scale.set(CALENDAR.w, CALENDAR.h, 1);
  calendar.position.set(CALENDAR.x, CALENDAR.y, BACK_Z + 0.03);
  calendar.userData.pick = { type: 'recurring' };
  scene.add(calendar);

  const box = (w, h, d, material, x, y, z) => {
    const m = mesh(unitBox, material);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    return m;
  };
  /** A piece of furniture against a wall that opens a panel, with a plate above it. */
  function furniture(pick, title, subtitle, x, z, rotationY, build, plateY = 3.4) {
    const group = new THREE.Group();
    build(group);
    group.position.set(x, 0, z);
    group.rotation.y = rotationY;
    group.userData.pick = { type: pick };
    const plate = addLabel('plate', 22, 30, 70);
    plate.setPlate(title, subtitle);
    plate.sprite.position.set(0, plateY, 0);
    group.add(plate.sprite);
    scene.add(group);
    return group;
  }
  // Reports: a filing cabinet with three drawers.
  const cabinet = furniture('reports', 'Reports', 'filing cabinet', 15, BACK_Z + 0.7, 0, (g) => {
    const steel = std('#a39684');
    const drawer = std('#c4b6a3');
    g.add(box(1.4, 2.4, 1.1, steel, 0, 1.2, 0));
    for (let i = 0; i < 3; i += 1) {
      g.add(box(1.2, 0.62, 0.05, drawer, 0, 0.5 + i * 0.75, 0.56));
      g.add(box(0.4, 0.06, 0.08, mat.metal, 0, 0.62 + i * 0.75, 0.62));
    }
  }, 3.0);
  // Run history: a server rack with blinking lights.
  const rackLights = [];
  const rack = furniture('runs', 'Runs', 'history of runs', 19.5, BACK_Z + 0.8, 0, (g) => {
    const unit = std('#4f453e');
    g.add(box(1.6, 3.2, 1.3, mat.dark, 0, 1.6, 0));
    const green = keep(new THREE.MeshBasicMaterial({ color: '#22c55e' }));
    const blue = keep(new THREE.MeshBasicMaterial({ color: '#3b82f6' }));
    for (let i = 0; i < 8; i += 1) {
      const light = new THREE.Mesh(geo.indicator, i % 3 ? green : blue);
      light.scale.setScalar(0.35);
      light.position.set(-0.5 + (i % 2) * 0.25, 0.5 + Math.floor(i / 2) * 0.7, 0.67);
      rackLights.push(light);
      g.add(light);
      g.add(box(1.3, 0.5, 0.04, unit, 0.1, 0.5 + Math.floor(i / 2) * 0.7, 0.66));
    }
  }, 3.95);
  // Memory: a bookshelf on the left wall.
  shelf = furniture('memory', 'Memory', 'shared & member notes', -room.w / 2 + 0.6, 8, Math.PI / 2, (g) => {
    const wood = std('#b08560');
    g.add(box(3.2, 0.1, 0.8, wood, 0, 0.05, 0), box(3.2, 0.1, 0.8, wood, 0, 2.6, 0));
    g.add(box(0.1, 2.6, 0.8, wood, -1.55, 1.3, 0), box(0.1, 2.6, 0.8, wood, 1.55, 1.3, 0));
    for (let shelfIndex = 0; shelfIndex < 3; shelfIndex += 1) {
      g.add(box(3.1, 0.06, 0.78, wood, 0, 0.85 * shelfIndex + 0.1, 0));
      for (let i = 0; i < 9; i += 1) {
        const k = (shelfIndex * 9 + i) * 7;
        const book = colorMaterial(`#${new THREE.Color().setHSL((0.02 + (k % 11) * 0.011), 0.28 + (k % 3) * 0.08, 0.48 + (k % 5) * 0.05).getHexString()}`);
        const h = 0.5 + ((i * 7 + shelfIndex) % 4) * 0.06;
        g.add(box(0.22, h, 0.55, book, -1.3 + i * 0.32, 0.85 * shelfIndex + 0.13 + h / 2, 0));
      }
    }
  });

  /** Place the wall furniture for a room `w` wide (wallLayout) and remember the board size. */
  let postitsPerRow = 5;
  function placeWall(w) {
    const avail = Math.max(10, w - SUITE_W);
    let boardX;
    let boardW;
    let boardH;
    let boardY;
    let calX;
    let calW;
    let cabX;
    let rackX;
    let perRow;
    if (avail < 18.5) {
      // Narrow portrait building: pack back-wall items tightly inside [-w/2, w/2 - SUITE_W] so nothing overflows the left wall.
      const margin = 0.45;
      const gap = 0.45;
      const cabW = 1.4;
      const rW = 1.6;
      calW = Math.min(4.0, Math.max(2.6, avail * 0.28));
      const fixed = margin * 2 + calW + cabW + rW + gap * 3;
      boardW = Math.max(3.6, avail - fixed);
      boardH = Math.min(2.6, Math.max(1.8, boardW / 3.2));
      boardY = WALL_H - 0.65 - boardH / 2;
      let x = -w / 2 + margin;
      calX = x + calW / 2;
      x += calW + gap;
      boardX = x + boardW / 2;
      x += boardW + gap;
      cabX = x + cabW / 2;
      x += cabW + gap;
      rackX = x + rW / 2;
      perRow = Math.max(1, Math.min(3, Math.floor((boardW / 3 - 0.25) / 1.05)));
    } else {
      const calWidth = avail < 21 ? 4.8 : 5.6;
      const gap = avail < 21 ? 0.65 : 0.85;
      const l = wallLayout(w, { reserveRight: SUITE_W, calendarW: calWidth, gap, margin: 0.6, maxBoard: 15 });
      boardX = l.board.x;
      boardW = l.board.w;
      boardH = l.board.h;
      boardY = Math.min(l.board.y, WALL_H - 0.55 - boardH / 2);
      calX = l.calendar.x;
      calW = l.calendar.w;
      cabX = l.cabinet.x;
      rackX = l.rack.x;
      perRow = l.perRow;
    }
    BOARD.x = boardX;
    BOARD.w = boardW;
    BOARD.h = boardH;
    BOARD.y = boardY;
    postitsPerRow = perRow;
    boardFrame.scale.set(BOARD.w + 0.3, BOARD.h + 0.3, 0.06);
    boardFrame.position.set(BOARD.x, BOARD.y, BACK_Z + 0.03);
    boardFace.scale.set(BOARD.w, BOARD.h, 1);
    boardFace.position.set(BOARD.x, BOARD.y, BACK_Z + 0.065);
    CALENDAR.x = calX;
    CALENDAR.w = calW;
    calendar.scale.set(CALENDAR.w, CALENDAR.h, 1);
    calendar.position.x = CALENDAR.x;
    clock.position.x = CALENDAR.x;
    cabinet.position.x = cabX;
    rack.position.x = rackX;
  }
  wallReady = true;
  placeWall(room.w);

  // ---- Team rooms, desks, shared common lounge and characters --------------------------------
  const rooms = new Map(); // room key -> {key, id, isTeam, name, group, rug, carpetMat, dividers, trims, lamp, sign, desks, seats, depth, paused, data}
  const memberChars = new Map(); // member id -> character object
  const adHocPeople = new Map(); // run id -> character object (for runs without a member_id)
  let loungeSeats = new Map(); // member id -> shared lounge slot index

  function makeDesk(index) {
    const group = new THREE.Group();
    const col = index % 2;
    const row = Math.floor(index / 2);
    group.position.set(col ? 2.05 : -2.05, 0, ROOM_HEAD + 0.85 + row * ROOM_ROW_D);
    const top = mesh(geo.deskTop, mat.deskTop);
    top.position.y = 0.74;
    group.add(top);
    for (const [x, z] of [[-0.84, -0.38], [0.84, -0.38], [-0.84, 0.38], [0.84, 0.38]]) {
      const leg = mesh(geo.deskLeg, mat.metal);
      leg.position.set(x, 0.37, z);
      group.add(leg);
    }
    const base = mesh(geo.standBase, mat.metal);
    base.position.set(0, 0.8, -0.2);
    const neck = mesh(geo.neck, mat.metal);
    neck.position.set(0, 0.94, -0.2);
    const bezel = mesh(geo.bezel, mat.dark);
    bezel.position.set(0, 1.2, -0.2);
    const screen = new THREE.Mesh(geo.screen, mat.screenOff);
    screen.position.set(0, 1.2, -0.17);
    const screenGlow = decor(new THREE.Mesh(geo.plane, mat.screenGlow));
    screenGlow.rotation.x = -Math.PI / 2;
    screenGlow.scale.set(1.05, 0.56, 1);
    screenGlow.position.set(0, 0.798, 0.14);
    screenGlow.visible = false;
    const screenLed = decor(new THREE.Mesh(geo.indicator, mat.screenLed));
    screenLed.scale.setScalar(0.32);
    screenLed.position.set(0.42, 0.94, -0.165);
    screenLed.visible = false;
    const keyboard = mesh(geo.keyboard, mat.keyboard, { shadow: false });
    keyboard.position.set(0, 0.8, 0.2);
    const mouse = mesh(geo.mouse, mat.keyboard, { shadow: false });
    mouse.rotation.x = Math.PI / 2;
    mouse.position.set(0.4, 0.795, 0.2);
    const mug = mesh(geo.mug, mat.mug, { shadow: false });
    mug.position.set(-0.65, 0.84, 0.05);
    const handle = mesh(geo.mugHandle, mat.mug, { shadow: false });
    handle.position.set(-0.61, 0.84, 0.05);
    group.add(base, neck, bezel, screen, screenGlow, screenLed, keyboard, mouse, mug, handle);
    const chair = new THREE.Group();
    const seat = mesh(geo.seat, mat.chair);
    seat.position.y = 0.44;
    const back = mesh(geo.chairBack, mat.chair);
    back.position.set(0, 0.5, 0.25);
    const post = mesh(geo.chairPost, mat.metal);
    post.position.y = 0.26;
    const star = mesh(geo.chairBase, mat.dark);
    star.position.y = 0.06;
    chair.add(seat, back, post, star);
    chair.position.set(0, 0, 1.0);
    group.add(chair);
    return { group, screen, screenGlow, screenLed, chair, index, col, occupantKey: null };
  }

  function setDeskScreen(desk, working, variant) {
    desk.screen.material = working ? screensOn[variant % screensOn.length] : mat.screenOff;
    if (desk.screenGlow) desk.screenGlow.visible = Boolean(working);
    if (desk.screenLed) desk.screenLed.visible = Boolean(working);
  }
  function setDeskChair(desk, state) {
    // Seated: tucked neatly for the larger character; empty: slightly angled out.
    if (state === 'working') desk.chair.position.set(0, 0, 0.86);
    else desk.chair.position.set(0, 0, 1.06);
    desk.chair.rotation.y = state === 'working' ? 0 : 0.25;
  }

  function addPlant(group, x, z, seed) {
    const plant = new THREE.Group();
    const pot = mesh(geo.pot, mat.pot);
    pot.position.y = 0.21;
    plant.add(pot);
    const r = rng(seed);
    for (let i = 0; i < 7; i += 1) {
      const leaf = mesh(geo.leaf, mat.leaf, { receive: false });
      const a = (i / 7) * Math.PI * 2 + r();
      leaf.scale.set(0.5, 2.2 + r() * 0.9, 0.35);
      leaf.position.set(Math.cos(a) * 0.14, 0.75, Math.sin(a) * 0.14);
      leaf.rotation.set(Math.sin(a) * 0.5, a, -Math.cos(a) * 0.5);
      plant.add(leaf);
    }
    plant.position.set(x, 0, z);
    plant.userData.phase = r() * 6;
    group.add(plant);
    plants.push(plant);
  }

  function addLamp(group, x, z) {
    const lamp = new THREE.Group();
    const base = mesh(geo.lampBase, mat.dark, { receive: false });
    base.position.y = 0.02;
    const pole = mesh(geo.lampPole, mat.metal, { receive: false });
    pole.position.y = 0.78;
    const shade = decor(new THREE.Mesh(geo.lampShade, mat.lampShade));
    shade.position.y = 1.6;
    const bulb = decor(new THREE.Mesh(geo.bulb, mat.bulb));
    bulb.position.y = 1.55;
    const pool = decor(new THREE.Mesh(geo.plane, mat.pool));
    pool.scale.set(5.5, 5.5, 1);
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = 0.04;
    lamp.add(base, pole, shade, bulb, pool);
    lamp.position.set(x, 0, z);
    group.add(lamp);
    return { lamp, bulb, pool };
  }

  /**
   * The team room's angled sign above the back divider, legible at full-office distance:
   * - Band 1: Large bold team name + compact status pill (PAUSED / N working / M resting) + attention badge
   * - Band 2: Highlighted metric bar (latest vs previous with trend) or team summary when no metric is set
   * - Band 3: Single-line truncated goal
   * Paused teams use muted warm-stone tones while keeping crisp contrast.
   */
  function makeRoomSign(pick) {
    const CW = 1400;
    const CH = 380;
    const c = canvasTexture(CW, CH);
    const material = keep(new THREE.MeshBasicMaterial({ map: c.texture, toneMapped: false }));
    const signGroup = new THREE.Group();
    signGroup.position.set(0, ROOM_SIGN.y, 0.36);
    signGroup.rotation.x = ROOM_SIGN.tilt;

    // Warm oak backing board so the tilted sign reads as real architectural signage from any angle.
    const backing = mesh(unitBox, mat.trim, { shadow: false });
    backing.scale.set(ROOM_SIGN.w + 0.1, ROOM_SIGN.h + 0.1, 0.07);
    backing.position.set(0, 0, -0.04);
    const plane = new THREE.Mesh(geo.plane, material);
    plane.scale.set(ROOM_SIGN.w, ROOM_SIGN.h, 1);
    plane.position.set(0, 0, 0.005);
    if (pick) {
      plane.userData.pick = pick;
      backing.userData.pick = pick;
    } else {
      plane.raycast = () => {};
      backing.raycast = () => {};
    }
    signGroup.add(backing, plane);

    let last = '';
    const { ctx } = c;
    const measure = (text, size, weight = 'bold') => {
      ctx.font = `${weight} ${size}px system-ui, -apple-system, sans-serif`;
      return ctx.measureText(text).width;
    };
    return {
      group: signGroup,
      mesh: plane,
      backing,
      setSign(roomData) {
        const {
          name, goal, paused, workingCount, members, metric, metricText, openTasksCount, waitingCount, pendingProposalsCount, lead, isTeam,
        } = roomData;
        const memberCount = members.length;
        const key = `${name}|${goal}|${paused}|${workingCount}|${memberCount}|${metricText}|${openTasksCount}|${waitingCount}|${pendingProposalsCount}|${lead?.name ?? ''}`;
        if (key === last) return;
        last = key;

        const paper = paused ? '#eae4dc' : '#fffcf7';
        const ink = paused ? '#564e46' : '#201915';
        const inkSoft = paused ? '#6d645b' : '#584d43';
        const border = paused ? '#bfb6aa' : '#d5c7b4';
        const pillText = paused
          ? 'PAUSED'
          : workingCount > 0
            ? `${workingCount} working`
            : memberCount > 0
              ? `${memberCount} resting`
              : 'quiet';
        const pillAccent = paused
          ? '#7c7369'
          : workingCount > 0
            ? '#2563eb'
            : '#8d8172';

        ctx.clearRect(0, 0, CW, CH);
        roundRect(ctx, 8, 8, CW - 16, CH - 16, 30);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.lineWidth = 7;
        ctx.strokeStyle = border;
        ctx.stroke();

        // Subtle top accent bar along the upper edge for instant active vs paused scanning.
        ctx.save();
        roundRect(ctx, 8, 8, CW - 16, CH - 16, 30);
        ctx.clip();
        ctx.fillStyle = paused ? '#a9a095' : (workingCount > 0 ? '#2563eb' : '#a8664c');
        ctx.fillRect(8, 8, CW - 16, 14);
        ctx.restore();

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';

        // Band 1: Status pill (right), attention pill (optional), large bold team name (left).
        const pill = fitPill(measure(pillText, 48), { pad: 28 });
        let rightCursor = CW - 38;
        const pillX = rightCursor - pill.width;
        roundRect(ctx, pillX, 42, pill.width, 76, 38);
        ctx.fillStyle = pillAccent;
        ctx.fill();
        ctx.font = '700 48px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(pillText, pillX + pill.textX, 81);
        rightCursor = pillX - 16;

        const attentionCount = (waitingCount || 0) + (pendingProposalsCount || 0);
        if (attentionCount > 0 && !paused) {
          const attText = waitingCount ? `? ${waitingCount}` : `${pendingProposalsCount} prop`;
          const att = fitPill(measure(attText, 42), { pad: 22 });
          const attX = rightCursor - att.width;
          roundRect(ctx, attX, 46, att.width, 68, 34);
          ctx.fillStyle = '#d97706';
          ctx.fill();
          ctx.font = '700 42px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = '#ffffff';
          ctx.fillText(attText, attX + att.textX, 81);
          rightCursor = attX - 16;
        }

        const nameMax = Math.max(260, rightCursor - 48);
        const { px: namePx } = fitFontSize((t, size) => measure(t, size, '800'), name, nameMax, 94, 56);
        ctx.font = `800 ${namePx}px system-ui, -apple-system, sans-serif`;
        ctx.fillStyle = ink;
        ctx.fillText(wrapLines(ctx, name, nameMax, 1)[0] ?? '', 40, 82);

        // Band 2: Highlighted metric comparison strip (latest vs previous) or concise summary.
        const stripX = 36;
        const stripY = 142;
        const stripW = CW - 72;
        const stripH = 122;
        roundRect(ctx, stripX, stripY, stripW, stripH, 18);
        ctx.fillStyle = paused ? '#dfd8ce' : '#f4e8dc';
        ctx.fill();
        ctx.fillStyle = paused ? '#8b8278' : '#a8664c';
        roundRect(ctx, stripX, stripY, 14, stripH, 7);
        ctx.fill();

        const comp = parseMetricComparison(metric);
        if (comp) {
          const cy = stripY + stripH / 2 + 1;
          let x = stripX + 34;
          const labelMax = 420;
          ctx.font = '600 44px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = paused ? '#665e55' : '#6f5140';
          const labelText = wrapLines(ctx, comp.name, labelMax, 1)[0] ?? comp.name;
          ctx.fillText(labelText, x, cy);
          x += ctx.measureText(labelText).width + 26;

          // Headline current value: large and unmistakable.
          const prevStr = comp.previous ? `${comp.trend === 'up' ? '▲ ' : comp.trend === 'down' ? '▼ ' : ''}vs ${comp.previous}` : '';
          const prevW = prevStr ? measure(prevStr, 46, '700') + 26 : 0;
          const valMax = Math.max(180, stripX + stripW - 28 - x - prevW);
          const { px: valPx } = fitFontSize((t, size) => measure(t, size, '800'), comp.latest, valMax, 72, 46);
          ctx.font = `800 ${valPx}px system-ui, -apple-system, sans-serif`;
          ctx.fillStyle = ink;
          const valText = wrapLines(ctx, comp.latest, valMax, 1)[0] ?? comp.latest;
          ctx.fillText(valText, x, cy);
          x += ctx.measureText(valText).width + 24;

          if (prevStr) {
            ctx.font = '700 46px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = paused
              ? '#6d645b'
              : comp.trend === 'up'
                ? '#1f7a3e'
                : comp.trend === 'down'
                  ? '#b45309'
                  : '#65594e';
            ctx.fillText(wrapLines(ctx, prevStr, Math.max(120, stripX + stripW - 24 - x), 1)[0] ?? '', x, cy + 2);
          }
        } else {
          const parts = [];
          if (lead?.name) parts.push(`Lead: ${lead.name}`);
          if (memberCount) parts.push(`${memberCount} member${memberCount === 1 ? '' : 's'}`);
          if (openTasksCount) parts.push(`${openTasksCount} open`);
          const foot = parts.join('  ·  ') || 'No members yet';
          ctx.font = '600 48px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = inkSoft;
          ctx.fillText(wrapLines(ctx, foot, stripW - 56, 1)[0] ?? '', stripX + 34, stripY + stripH / 2 + 1);
        }

        // Band 3: Single-line truncated team goal with generous right padding.
        const goalLine = goal || (isTeam ? 'No goal set' : 'Ad-hoc runs & independent members');
        ctx.font = goal ? '500 42px system-ui, -apple-system, sans-serif' : 'italic 40px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = goal ? inkSoft : (paused ? '#7a7168' : '#7b6e61');
        ctx.fillText(wrapLines(ctx, goalLine, CW - 116, 1)[0] ?? '', 40, 320);

        c.texture.needsUpdate = true;
      },
    };
  }

  /**
   * Build the single shared common rest lounge beside the executive suite:
   * two cozy sofas, coffee tables with mugs, flanking armchairs, front poufs, coffee bar counter,
   * lamps and plants — dynamically sized to fit the building width with room for up to 16 resting members.
   */
  function makeSharedLounge() {
    const group = new THREE.Group();
    const rugBorder = mesh(geo.plane, mat.restBorder, { shadow: false });
    rugBorder.rotation.x = -Math.PI / 2;
    rugBorder.position.y = 0.012;
    const rug = mesh(geo.plane, mat.restMat, { shadow: false });
    rug.rotation.x = -Math.PI / 2;
    rug.position.y = 0.018;
    group.add(rugBorder, rug);

    const furnitureGroup = new THREE.Group();
    group.add(furnitureGroup);

    const addSofa = (cx, cz, seats = 3, rotY = 0) => {
      const sofa = new THREE.Group();
      const totalW = seats * 1.05 + 0.24;
      sofa.add(
        box(totalW, 0.42, 0.9, mat.sofaFabric, 0, 0.21, 0),
        box(totalW, 0.76, 0.22, mat.sofaFabric, 0, 0.56, -0.36),
        box(0.2, 0.58, 0.9, mat.sofaFabric, -totalW / 2 + 0.08, 0.42, 0),
        box(0.2, 0.58, 0.9, mat.sofaFabric, totalW / 2 - 0.08, 0.42, 0),
      );
      for (let i = 0; i < seats; i += 1) {
        const sx = (i - (seats - 1) / 2) * 1.05;
        sofa.add(box(0.98, 0.1, 0.74, mat.sofaCushion, sx, 0.45, 0.04));
      }
      sofa.position.set(cx, 0, cz);
      sofa.rotation.y = rotY;
      furnitureGroup.add(sofa);
    };
    const addArmchair = (ax, az, rotY) => {
      const armChair = new THREE.Group();
      armChair.position.set(ax, 0, az);
      armChair.rotation.y = rotY;
      armChair.add(
        box(0.98, 0.42, 0.86, mat.sofaFabric, 0, 0.21, 0),
        box(0.98, 0.74, 0.2, mat.sofaFabric, 0, 0.56, -0.35),
        box(0.18, 0.54, 0.86, mat.sofaFabric, -0.49, 0.4, 0),
        box(0.18, 0.54, 0.86, mat.sofaFabric, 0.49, 0.4, 0),
        box(0.76, 0.1, 0.68, mat.sofaCushion, 0, 0.45, 0.04),
      );
      furnitureGroup.add(armChair);
    };

    // Conversational L-shaped lounge cluster: back 3-seat sofa + left 2-seat sofa + right armchairs + corner chair.
    addSofa(0.2, -1.52, 3, 0);
    addSofa(-2.65, 0.35, 2, Math.PI / 2);
    addArmchair(3.2, -0.35, -Math.PI * 0.45);
    addArmchair(3.2, 1.05, -Math.PI * 0.58);
    addArmchair(4.65, -1.12, -Math.PI * 0.28);

    // Central wooden coffee table with mugs & tray between the sofas and armchairs.
    furnitureGroup.add(
      box(2.25, 0.07, 1.15, mat.sofaWood, 0.3, 0.38, 0.25),
      box(0.07, 0.35, 0.07, mat.sofaWood, -0.7, 0.175, -0.22),
      box(0.07, 0.35, 0.07, mat.sofaWood, 1.3, 0.175, -0.22),
      box(0.07, 0.35, 0.07, mat.sofaWood, -0.7, 0.175, 0.72),
      box(0.07, 0.35, 0.07, mat.sofaWood, 1.3, 0.175, 0.72),
    );
    for (const [cx, cz] of [[-0.25, 0.1], [0.55, 0.42], [0.95, 0.02]]) {
      const cup = mesh(geo.mug, mat.mug, { shadow: false });
      cup.position.set(cx, 0.46, cz);
      furnitureGroup.add(cup);
    }

    // Two front poufs facing back toward the coffee table (slots 7 and 8).
    furnitureGroup.add(
      box(0.84, 0.42, 0.84, mat.sofaCushion, -0.6, 0.21, 1.68),
      box(0.84, 0.42, 0.84, mat.sofaCushion, 1.15, 0.21, 1.68),
    );

    // Coffee bar counter on the left edge of the lounge with espresso machine & mugs.
    furnitureGroup.add(
      box(0.75, 0.88, 2.2, mat.coffeeBar, -5.55, 0.44, -0.1),
      box(0.82, 0.06, 2.28, mat.deskTop, -5.55, 0.91, -0.1),
      box(0.42, 0.44, 0.52, mat.espresso, -5.55, 1.15, -0.6),
    );
    for (const mz of [0.25, 0.5, 0.72]) {
      const m = mesh(geo.mug, mat.mug, { shadow: false });
      m.position.set(-5.48, 0.99, mz);
      furnitureGroup.add(m);
    }

    addPlant(furnitureGroup, -5.4, 1.65, 301);
    addPlant(furnitureGroup, 5.5, -1.65, 302);
    addLamp(furnitureGroup, 5.4, 1.55);

    // Let hover/click pass through lounge furniture so resting members are easy to pick.
    group.traverse((m) => { m.raycast = () => {}; });

    const plate = addLabel('plate', 24, 28, 85);
    plate.setPlate('Lounge', 'rest area');
    plate.sprite.position.set(0, 2.55, -1.9);
    group.add(plate.sprite);

    const peopleGroup = new THREE.Group();
    group.add(peopleGroup);

    scene.add(group);
    let current = sharedLoungeLayout(room.w);
    const place = (w) => {
      current = sharedLoungeLayout(w);
      group.position.set(current.x, 0, current.z);
      rugBorder.scale.set(current.w, current.d, 1);
      rug.scale.set(current.w - 0.32, current.d - 0.32, 1);
      const sx = Math.min(1, Math.max(0.55, (current.w - 1.2) / 11.4));
      furnitureGroup.scale.set(sx, 1, 1);
    };
    place(room.w);
    return {
      group,
      peopleGroup,
      plate,
      place,
      get layout() { return current; },
    };
  }
  sharedLounge = makeSharedLounge();

  function makeTeamRoom(roomData) {
    const { key, name, id, isTeam } = roomData;
    const group = new THREE.Group();
    const carpetMat = carpets[hashOf(key) % carpets.length];
    const rug = mesh(geo.plane, carpetMat, { shadow: false });
    rug.rotation.x = -Math.PI / 2;
    if (isTeam) rug.userData.pick = { type: 'team', id };
    group.add(rug);

    // Compact low partition walls framing the team's room so rooms stay distinct without blocking views.
    const backDiv = mesh(unitBox, mat.divider);
    backDiv.scale.set(ROOM_W - 0.4, 1.15, 0.1);
    backDiv.position.set(0, 0.575, 0.28);
    const backTrim = mesh(unitBox, mat.trim, { shadow: false });
    backTrim.scale.set(ROOM_W - 0.32, 0.06, 0.14);
    backTrim.position.set(0, 1.15, 0.28);
    const sideLeft = mesh(unitBox, mat.divider);
    sideLeft.scale.set(0.09, 0.95, 1.6);
    sideLeft.position.set(-ROOM_W / 2 + 0.24, 0.475, 1.05);
    const sideLeftTrim = mesh(unitBox, mat.trim, { shadow: false });
    sideLeftTrim.scale.set(0.13, 0.05, 1.65);
    sideLeftTrim.position.set(-ROOM_W / 2 + 0.24, 0.95, 1.05);
    const sideRight = mesh(unitBox, mat.divider);
    sideRight.scale.set(0.09, 0.95, 1.6);
    sideRight.position.set(ROOM_W / 2 - 0.24, 0.475, 1.05);
    const sideRightTrim = mesh(unitBox, mat.trim, { shadow: false });
    sideRightTrim.scale.set(0.13, 0.05, 1.65);
    sideRightTrim.position.set(ROOM_W / 2 - 0.24, 0.95, 1.05);
    if (isTeam) {
      for (const m of [backDiv, backTrim, sideLeft, sideRight]) m.userData.pick = { type: 'team', id };
    }
    group.add(backDiv, backTrim, sideLeft, sideLeftTrim, sideRight, sideRightTrim);

    addPlant(group, -ROOM_W / 2 + 0.65, 0.85, hashOf(key));
    const lamp = addLamp(group, ROOM_W / 2 - 0.65, 0.85);
    const sign = makeRoomSign(isTeam ? { type: 'team', id } : null);
    group.add(sign.group);

    scene.add(group);
    return {
      key,
      id,
      isTeam,
      name,
      group,
      rug,
      carpetMat,
      dividers: [backDiv, sideLeft, sideRight],
      trims: [backTrim, sideLeftTrim, sideRightTrim],
      lamp,
      sign,
      desks: [],
      seats: new Map(),
      depth: 0,
      paused: false,
      data: roomData,
    };
  }

  function setRoomPaused(roomObj, paused) {
    roomObj.paused = Boolean(paused);
    roomObj.rug.material = paused ? pausedCarpet : roomObj.carpetMat;
    for (const d of roomObj.dividers) d.material = paused ? mat.pausedDivider : mat.divider;
    for (const t of roomObj.trims) t.material = paused ? mat.pausedTrim : mat.trim;
    roomObj.sign.backing.material = paused ? mat.pausedTrim : mat.trim;
    roomObj.lamp.bulb.visible = !paused;
    roomObj.lamp.pool.visible = !paused;
  }

  /** Give the room `count` desks (two columns, compact rows) and fit the rug tightly around them. */
  function sizeRoom(roomObj, count) {
    while (roomObj.desks.length < count) {
      const desk = makeDesk(roomObj.desks.length);
      roomObj.group.add(desk.group);
      roomObj.desks.push(desk);
    }
    while (roomObj.desks.length > count) {
      const desk = roomObj.desks.pop();
      roomObj.group.remove(desk.group);
    }
    const desksEndZ = ROOM_HEAD + (count / 2) * ROOM_ROW_D + 0.45;
    roomObj.depth = desksEndZ;
    roomObj.rug.scale.set(ROOM_W - 0.16, roomObj.depth, 1);
    roomObj.rug.position.set(0, 0.01, roomObj.depth / 2);
  }

  function removeRoom(roomObj) {
    for (const [id, char] of [...memberChars]) if (char.roomKey === roomObj.key) removeMemberChar(id);
    for (const [id, person] of [...adHocPeople]) if (person.roomKey === roomObj.key) removeAdHocPerson(id);
    for (let i = plants.length - 1; i >= 0; i -= 1) {
      if (plants[i].parent === roomObj.group) plants.splice(i, 1);
    }
    freeMaterial(roomObj.sign.mesh.material);
    scene.remove(roomObj.group);
    rooms.delete(roomObj.key);
  }

  // ---- People ---------------------------------------------------------------------------------
  /**
   * The body of a person (agent or CEO) from a look (see appearanceOf and ceoLook): {group, body,
   * headPivot, arms, legs}. `seed` varies the little details. A look with a `jacket` is a suit: jacket,
   * trousers, white shirt and tie. The figure stands at the origin, facing -z.
   */
  function makeFigure(look, seed) {
    const shirt = colorMaterial(hsl(look.shirt));
    const suit = look.jacket ? colorMaterial(look.jacket, { roughness: 0.7 }) : null;
    const skin = colorMaterial(look.skin, { roughness: 0.65 });
    const hair = colorMaterial(look.hairColor, { roughness: 0.9 });
    const group = new THREE.Group();
    const model = new THREE.Group();
    // Generous character scale so people read clearly at full-office zoom; CEO slightly taller.
    model.scale.setScalar(suit ? 1.15 : 1.08);
    const body = new THREE.Group();
    model.add(body);
    group.add(model);

    const torso = mesh(geo.torso, shirt);
    torso.position.y = 1.29;
    body.add(torso);
    if (look.vest) {
      const vest = mesh(geo.vest, colorMaterial(hsl(look.vest)));
      vest.position.y = 1.32;
      body.add(vest);
    }
    let leadCrest = null;
    if (look.lead && !suit) {
      // Prominent gold collar, floating diamond crest and floor halo so every team lead stands out.
      const collar = mesh(geo.leadCollar, mat.leadGold, { shadow: false, receive: false });
      collar.rotation.x = Math.PI / 2;
      collar.scale.setScalar(1.18);
      collar.position.y = 1.66;
      body.add(collar);
      leadCrest = decor(new THREE.Mesh(geo.leadBadge, mat.leadGold));
      leadCrest.scale.setScalar(1.45);
      leadCrest.position.set(0, 2.48, 0);
      body.add(leadCrest);
      const leadRing = decor(new THREE.Mesh(geo.halo, mat.leadRing));
      leadRing.rotation.x = -Math.PI / 2;
      leadRing.scale.setScalar(0.9);
      leadRing.position.set(0, 0.032, 0.06);
      group.add(leadRing);
    }
    if (suit) {
      const jacket = mesh(geo.jacket, suit);
      jacket.position.y = 1.29;
      body.add(jacket);
      const front = mesh(unitBox, shirt, { shadow: false });
      front.scale.set(0.17, 0.26, 0.02);
      front.position.set(0, 1.52, -0.25);
      const tie = mesh(geo.tie, colorMaterial(look.tie ?? '#b91c1c', { roughness: 0.6 }), { shadow: false });
      tie.position.set(0, 1.4, -0.258);
      body.add(front, tie);
    }
    const neck = mesh(geo.neckP, skin, { shadow: false });
    neck.position.y = 1.72;
    body.add(neck);

    // The head turns (nods, looks around) on its own pivot. The face looks towards -z.
    const headPivot = new THREE.Group();
    headPivot.position.y = 1.92;
    const head = mesh(geo.head, skin);
    headPivot.add(head);
    for (const x of [-0.07, 0.07]) {
      const eye = mesh(geo.eye, mat.eye, { shadow: false, receive: false });
      eye.position.set(x, 0.02, -0.18);
      headPivot.add(eye);
    }
    const addHair = (geometry, x, y, z, rotX = 0) => {
      const h = mesh(geometry, hair, { receive: false });
      h.position.set(x, y, z);
      h.rotation.x = rotX;
      headPivot.add(h);
      return h;
    };
    if (look.hairStyle === 'short') addHair(geo.hairCap, 0, 0.005, 0.01, 0.35);
    if (look.hairStyle === 'long') {
      addHair(geo.hairCap, 0, 0.005, 0.01, 0.35);
      addHair(geo.hairLong, 0, -0.1, 0.13);
    }
    if (look.hairStyle === 'bun') {
      addHair(geo.hairCap, 0, 0.005, 0.01, 0.35);
      addHair(geo.hairBun, 0, 0.2, 0.1);
    }
    if (look.hairStyle === 'curly') addHair(geo.hairCurl, 0, 0.05, 0.03).scale.set(1, 0.7, 1);
    if (look.accessory === 'glasses') {
      for (const x of [-0.075, 0.075]) {
        const lens = mesh(geo.glass, mat.dark, { shadow: false, receive: false });
        lens.position.set(x, 0.03, -0.19);
        headPivot.add(lens);
      }
    }
    if (look.accessory === 'headband') {
      const band = mesh(geo.band, colorMaterial(hsl({ h: (hashOf(seed) % 360) / 360, s: 0.8, l: 0.55 })), { shadow: false });
      band.rotation.x = Math.PI / 2;
      band.position.y = 0.07;
      headPivot.add(band);
    }
    body.add(headPivot);

    // Arms hang from the shoulders: shoulder pivot -> elbow pivot -> forearm and hand.
    const arms = [-1, 1].map((side) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.31, 1.55, 0);
      const upper = mesh(geo.upperArm, suit ?? shirt);
      upper.position.y = -0.16;
      const elbow = new THREE.Group();
      elbow.position.y = -0.32;
      const fore = mesh(geo.foreArm, suit ?? skin);
      fore.position.y = -0.15;
      const hand = mesh(geo.hand, skin, { shadow: false });
      hand.position.y = -0.31;
      elbow.add(fore, hand);
      shoulder.add(upper, elbow);
      body.add(shoulder);
      return { shoulder, elbow };
    });
    // Legs: hip pivot -> knee pivot.
    const legs = [-1, 1].map((side) => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.11, 0.93, 0);
      const upper = mesh(geo.upperLeg, suit ?? mat.pants);
      upper.position.y = -0.26;
      const knee = new THREE.Group();
      knee.position.y = -0.52;
      const lower = mesh(geo.lowerLeg, suit ?? mat.pants);
      lower.position.y = -0.205;
      const shoe = mesh(geo.shoe, mat.shoe, { shadow: false });
      shoe.position.set(0, -0.4, -0.05);
      knee.add(lower, shoe);
      hip.add(upper, knee);
      body.add(hip);
      return { hip, knee };
    });

    return { group, body, headPivot, arms, legs, leadCrest };
  }

  /** The ring on the floor that marks the agents (and the CEO) a hover points at; the animation loop pulses it. */
  function makeHalo() {
    const halo = new THREE.Mesh(geo.halo, mat.halo);
    halo.rotation.x = -Math.PI / 2;
    halo.position.set(0, 0.05, 0.08);
    halo.visible = false;
    halo.raycast = () => {};
    return halo;
  }

  let hoveredCharKey = null; // 'member:<id>' or 'run:<id>'
  function getCharByHoverKey(key) {
    if (!key) return null;
    if (key.startsWith('member:')) return memberChars.get(key.slice(7)) ?? null;
    if (key.startsWith('run:')) return adHocPeople.get(Number(key.slice(4))) ?? adHocPeople.get(key.slice(4)) ?? null;
    return null;
  }
  function syncCharLabel(char) {
    const active = Boolean(char.signal);
    const hovered = char.hoverKey === hoveredCharKey;
    char.label.enabled = active || hovered;
    char.label.priority = active ? signalPriority(char.signal) : (hovered ? 110 : 20);
  }
  function setHoveredChar(hoverKey) {
    if (hoverKey === hoveredCharKey) return;
    const prev = getCharByHoverKey(hoveredCharKey);
    hoveredCharKey = hoverKey;
    if (prev) syncCharLabel(prev);
    const next = getCharByHoverKey(hoverKey);
    if (next) syncCharLabel(next);
  }

  function attachCharDecor(figure, pick) {
    const { group } = figure;
    const halo = makeHalo();
    group.add(halo);
    const signalHalo = decor(new THREE.Mesh(geo.signalRing, signalHaloMaterials.question));
    signalHalo.rotation.x = -Math.PI / 2;
    signalHalo.position.set(0, 0.045, 0.08);
    signalHalo.visible = false;
    group.add(signalHalo);
    const label = addLabel('bubble', 44, 20, 110, { enabled: false, avoidSigns: true });
    label.sprite.position.set(0, 2.05, 0);
    group.add(label.sprite);
    const mark = decor(new THREE.Mesh(geo.mark, signalMaterials.question));
    mark.visible = false;
    mark.position.set(0.42, MARK_Y, 0);
    group.add(mark);
    group.userData.pick = pick;
    return { halo, signalHalo, label, mark };
  }

  function makeMemberChar(memberState) {
    const figure = makeFigure(appearanceOf({ name: memberState.name, lead: memberState.lead }), memberState.id);
    const uiDecor = attachCharDecor(figure, { type: 'member', id: memberState.id });
    return {
      kind: 'member',
      id: memberState.id,
      hoverKey: `member:${memberState.id}`,
      lead: memberState.lead,
      ...figure,
      ...uiDecor,
      signal: null,
      m: memberState,
      state: null,
      restPose: null,
      desk: null,
      restSlot: null,
      roomKey: '',
      roomName: '',
      phase: (hashOf(memberState.id) % 100) / 16,
      variant: hashOf(memberState.id),
    };
  }

  function makeAdHocPerson(p) {
    const { run } = p;
    const figure = makeFigure(appearanceOf(run, p.n, p.count), run.id);
    const uiDecor = attachCharDecor(figure, { type: 'run', id: run.id });
    return {
      kind: 'run',
      id: run.id,
      hoverKey: `run:${run.id}`,
      ...figure,
      ...uiDecor,
      signal: null,
      run,
      p,
      state: null,
      desk: null,
      roomKey: '',
      roomName: '',
      phase: (hashOf(run.id) % 100) / 16,
      variant: hashOf(run.id),
    };
  }

  /** Show (or clear) what a character is signalling: the gem, floor ring, raised hand and bubble priority. */
  function setSignal(char, signal) {
    char.signal = signal ?? null;
    const urgent = Boolean(signal) && signal.kind !== 'note';
    char.mark.visible = Boolean(signal);
    char.signalHalo.visible = urgent;
    if (signal) {
      char.mark.material = signalMaterials[signal.kind];
      char.signalHalo.material = signalHaloMaterials[signal.kind];
    }
    syncCharLabel(char);
    if ((reducedMotion || urgent) && char.state === 'working') {
      char.body.position.y = urgent ? -0.34 : -0.4;
      char.arms[1].shoulder.rotation.x = urgent ? 3.05 : 0.5;
      char.arms[1].shoulder.rotation.z = urgent ? 0.62 : 0;
      char.arms[1].elbow.rotation.x = urgent ? 0.04 : 1.0;
      char.arms[1].elbow.rotation.z = 0;
    }
  }

  function releaseDesk(char) {
    if (!char.desk) return;
    if (char.desk.occupantKey === char.hoverKey) {
      char.desk.occupantKey = null;
      setDeskScreen(char.desk, false, 0);
      setDeskChair(char.desk, null);
    }
    char.desk = null;
  }

  function removeMemberChar(memberId) {
    const char = memberChars.get(memberId);
    if (!char) return;
    char.group.parent?.remove(char.group);
    removeLabel(char.label);
    releaseDesk(char);
    memberChars.delete(memberId);
  }

  function removeAdHocPerson(runId) {
    const person = adHocPeople.get(runId);
    if (!person) return;
    person.group.parent?.remove(person.group);
    removeLabel(person.label);
    releaseDesk(person);
    adHocPeople.delete(runId);
  }

  /** Seated at a desk, typing. */
  function poseWorking(char) {
    const { desk } = char;
    char.body.position.y = -0.4;
    for (const leg of char.legs) {
      leg.hip.rotation.x = Math.PI / 2;
      leg.knee.rotation.x = -Math.PI / 2;
    }
    for (const arm of char.arms) {
      arm.shoulder.rotation.x = 0.5;
      arm.shoulder.rotation.z = 0;
      arm.elbow.rotation.x = 1.0;
      arm.elbow.rotation.z = 0;
    }
    char.group.position.set(0, 0, 0.78);
    char.group.rotation.y = 0;
    char.body.rotation.set(0, 0, 0);
    char.headPivot.rotation.set(0, 0, 0);
    if (desk) {
      setDeskScreen(desk, true, char.variant);
      setDeskChair(desk, 'working');
    }
  }

  /** Resting in the shared common lounge: seated comfortably on a sofa/chair or standing casually. */
  function poseResting(char, slotIndex) {
    const at = sharedLoungeSlotPlacement(slotIndex, sharedLounge.layout.w);
    char.restPose = at.pose;
    char.loungeWidth = sharedLounge.layout.w;
    char.group.position.set(at.x, 0, at.z);
    char.group.rotation.y = at.rotY;
    const seated = at.pose === 'seated';
    char.body.position.y = seated ? -0.42 : 0;
    for (const leg of char.legs) {
      leg.hip.rotation.x = seated ? Math.PI / 2 : 0;
      leg.knee.rotation.x = seated ? -Math.PI / 2 : 0;
    }
    for (const arm of char.arms) {
      arm.shoulder.rotation.x = seated ? 0.25 : 0.06;
      arm.shoulder.rotation.z = 0;
      arm.elbow.rotation.x = seated ? 0.55 : 0.16;
      arm.elbow.rotation.z = 0;
    }
    char.body.rotation.set(0, 0, 0);
    char.headPivot.rotation.set(0, 0, 0);
  }

  /** Label texts that change with time (elapsed); cheap, called every second. */
  function refreshMemberText(char, now) {
    const { m } = char;
    const title = `${m.lead ? '★ ' : ''}${m.name}${m.role ? ` · ${m.role}` : ''}`;
    const style = char.signal ? SIGNAL_STYLE[char.signal.kind] : null;
    const urgent = Boolean(style) && char.signal.kind !== 'note';
    if (style) {
      char.label.setBubble(title, `${style.mark} ${char.signal.message}`, style.color, urgent, style.ink);
    } else if (m.state === 'working' && m.activeRun) {
      const elapsed = formatElapsed(now - parseTime(m.activeRun.started_at));
      const detail = m.currentWork ? `${elapsed} · ${m.currentWork}` : `${elapsed} · working`;
      char.label.setBubble(title, detail, STATUS_COLORS.running);
    } else if (m.paused) {
      char.label.setBubble(title, 'paused · resting', STATUS_COLORS.skipped);
    } else {
      const restLine = m.openTasksCount
        ? `resting · ${m.openTasksCount} open task${m.openTasksCount === 1 ? '' : 's'}`
        : 'resting';
      char.label.setBubble(title, restLine, '#8b9a66');
    }
  }

  function refreshAdHocText(person, now) {
    const { run } = person;
    const where = run.repo || person.roomName;
    const style = person.signal ? SIGNAL_STYLE[person.signal.kind] : null;
    const urgent = Boolean(style) && person.signal.kind !== 'note';
    person.label.setBubble(`${person.p.label} · ${where}`, style
      ? `${style.mark} ${person.signal.message}`
      : `${formatElapsed(now - parseTime(run.started_at))} · working`, style ? style.color : STATUS_COLORS.running,
    urgent, style?.ink ?? null);
  }

  // ---- CEOs: the main sessions with a presence, in the executive office --------------------------
  const ceos = new Map(); // session -> figure
  const ceoPresence = new Map(); // session -> the presence as the API gave it (agents, events)
  let ceoSeats = new Map(); // session -> slot, stable while the session stays
  let ceoList = []; // selectCeos(...).ceos
  let ceoHidden = 0;
  let highlighted = null; // session whose agents are marked
  const suitePlate = addLabel('plate', 30, 30, 70);
  suitePlate.sprite.position.set(SUITE_W / 2, 3.5, SUITE_D / 2);
  suite.add(suitePlate.sprite);
  suitePlate.setPlate('Direction', 'nobody in');

  /** Seated and typing at the big desk (busy) or standing by the glass, still (idle). */
  function poseCeo(f) {
    const seated = f.c.state === 'busy';
    const at = ceoPlacement(f.c.state, f.slot);
    f.group.position.set(at.x, 0, at.z);
    f.group.rotation.y = at.rotY;
    f.body.position.y = seated ? -0.42 : 0;
    for (const leg of f.legs) {
      leg.hip.rotation.x = seated ? Math.PI / 2 : 0;
      leg.knee.rotation.x = seated ? -Math.PI / 2 : 0;
    }
    for (const arm of f.arms) {
      arm.shoulder.rotation.x = seated ? 0.5 : 0.04;
      arm.elbow.rotation.x = seated ? 1.0 : 0.12;
    }
    f.body.rotation.set(0, 0, 0);
    f.headPivot.rotation.set(0, 0, 0);
    suiteScreens[f.slot].material = seated ? screensOn[f.variant % screensOn.length] : mat.screenOff;
    suiteChairs[f.slot].position.x = seated ? 1.05 : 1.45;
  }

  function makeCeo(c, slot) {
    const figure = makeFigure(ceoLook(c.session), c.session);
    const halo = makeHalo();
    figure.group.add(halo);
    const label = addLabel('bubble', 36, 55, 140);
    label.sprite.position.y = 1.95;
    figure.group.add(label.sprite);
    figure.group.userData.pick = { type: 'ceo', id: c.session };
    suite.add(figure.group);
    return { ...figure, halo, label, c, slot, state: null, phase: (hashOf(c.session) % 100) / 16, variant: hashOf(c.session) };
  }

  function removeCeo(session) {
    const f = ceos.get(session);
    if (!f) return;
    f.group.parent?.remove(f.group);
    removeLabel(f.label);
    suiteScreens[f.slot].material = mat.screenOff;
    ceos.delete(session);
  }

  function refreshCeoText(f) {
    f.label.setBubble(`CEO · ${f.c.label}`, `${f.c.state} · ${f.c.text}`, f.c.state === 'busy' ? STATUS_COLORS.running : STATUS_COLORS.skipped);
  }

  /** Draw one CEO per live presence (at most MAX_CEOS); the slot of each stays while it stays. */
  function applyCeos() {
    const selected = selectCeos(state.presence, { max: MAX_CEOS });
    ceoList = selected.ceos;
    ceoHidden = selected.hidden;
    ceoPresence.clear();
    for (const entry of state.presence) ceoPresence.set(entry.session, entry);
    const sessions = ceoList.map((c) => c.session);
    for (const session of [...ceos.keys()]) if (!sessions.includes(session)) removeCeo(session);
    ceoSeats = assignSeats(ceoSeats, sessions, 1).seats;
    for (const c of ceoList) {
      const slot = ceoSeats.get(c.session);
      let f = ceos.get(c.session);
      if (f && f.slot !== slot) {
        removeCeo(c.session);
        f = null;
      }
      if (!f) {
        f = makeCeo(c, slot);
        ceos.set(c.session, f);
      }
      f.c = c;
      if (f.state !== c.state) {
        f.state = c.state;
        poseCeo(f);
      }
      refreshCeoText(f);
    }
    suiteStations.forEach((station, slot) => {
      station.visible = slot === 0 || [...ceos.values()].some((f) => f.slot === slot);
    });
    suitePlate.enabled = !ceoList.length;
    suitePlate.setPlate('Direction', ceoList.length
      ? `${ceoList.length} CEO${ceoList.length === 1 ? '' : 's'}${ceoHidden ? ` (+${ceoHidden})` : ''} in`
      : 'nobody in');
    setHighlight(highlighted);
  }

  /** Mark the agents a CEO directs (and the CEO) with a ring on the floor; null clears it. */
  function setHighlight(session) {
    highlighted = session && ceos.has(session) ? session : null;
    const ids = ceoAgentSet(ceoList, highlighted);
    for (const person of adHocPeople.values()) person.halo.visible = ids.has(person.id);
    for (const char of memberChars.values()) {
      char.halo.visible = Boolean(char.m?.activeRun && ids.has(char.m.activeRun.id));
    }
    for (const [name, f] of ceos) f.halo.visible = name === highlighted;
  }

  // ---- Post-its -----------------------------------------------------------------------------
  function drawPostit(postit, task) {
    const { ctx, texture } = postit.canvas;
    ctx.fillStyle = PRIORITY_COLORS[task.priority] ?? PRIORITY_COLORS.medium;
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, 0, 256, 26);
    if (isTaskStale(task)) {
      ctx.strokeStyle = '#4b5563';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(232, 14, 8, 0, Math.PI * 2);
      ctx.moveTo(232, 14);
      ctx.lineTo(232, 9);
      ctx.moveTo(232, 14);
      ctx.lineTo(236, 16);
      ctx.stroke();
    }
    ctx.fillStyle = '#1f2328';
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    wrapLines(ctx, task.title, 228, 5).forEach((line, i) => ctx.fillText(line, 14, 38 + i * 34));
    ctx.font = '22px system-ui, sans-serif';
    ctx.fillStyle = '#4b5563';
    ctx.fillText(wrapLines(ctx, `${task.project}${task.member_name ? ` · ${task.member_name}` : ''}`, 228, 1)[0] ?? '', 14, 222);
    texture.needsUpdate = true;
  }

  function drawBoardHeader(counts) {
    const { ctx, texture } = boardHeader;
    ctx.fillStyle = PALETTE.paper;
    ctx.fillRect(0, 0, 1100, 250);
    const colW = 1100 / COLUMNS.length;
    ctx.strokeStyle = PALETTE.line;
    ctx.lineWidth = 3;
    COLUMNS.forEach(([status, title], i) => {
      if (i) {
        ctx.beginPath();
        ctx.moveTo(i * colW, 8);
        ctx.lineTo(i * colW, 242);
        ctx.stroke();
      }
      ctx.fillStyle = PALETTE.ink;
      ctx.font = 'bold 22px system-ui, sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(`${title} (${counts[status] ?? 0})`, i * colW + 14, 10);
    });
    texture.needsUpdate = true;
  }

  function updatePostits(tasks, projectNames) {
    const byStatus = Object.fromEntries(COLUMNS.map(([s]) => [s, []]));
    for (const task of tasks) (byStatus[task.status] ?? byStatus.open).push(task);
    const counts = Object.fromEntries(Object.entries(byStatus).map(([s, list]) => [s, list.length]));
    drawBoardHeader(counts);
    const shown = new Map();
    const colW = BOARD.w / COLUMNS.length;
    const maxRows = Math.max(1, Math.min(3, Math.floor((BOARD.h - 0.55) / 1.15)));
    COLUMNS.forEach(([status], col) => {
      const list = byStatus[status].slice().sort((a, b) => (status === 'done'
        ? String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))
        : (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1)
          || String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))));
      list.slice(0, postitsPerRow * maxRows).forEach((task, i) => {
        const x = BOARD.x - BOARD.w / 2 + col * colW + 0.75 + (i % postitsPerRow) * 1.1;
        const y = BOARD.y + BOARD.h / 2 - 1.05 - Math.floor(i / postitsPerRow) * 1.15;
        shown.set(String(task.id), { task, x, y });
      });
    });
    for (const [id, postit] of postits) {
      if (!shown.has(id)) {
        scene.remove(postit.mesh);
        freeMaterial(postit.mesh.material);
        postits.delete(id);
      }
    }
    for (const [id, { task, x, y }] of shown) {
      let postit = postits.get(id);
      if (!postit) {
        const canvas = canvasTexture(256, 256);
        const material = keep(new THREE.MeshStandardMaterial({ map: canvas.texture, roughness: 0.9 }));
        postit = { mesh: new THREE.Mesh(geo.postit, material), canvas, key: '' };
        postit.mesh.rotation.z = (((hashOf(id) % 100) / 100) - 0.5) * 0.12;
        postit.mesh.userData.pick = { type: 'task', id: task.id };
        scene.add(postit.mesh);
        postits.set(id, postit);
      }
      const project = projectNameOf(task.project, projectNames, task.project_name);
      const key = `${task.title}|${task.priority}|${project}|${task.member_name ?? ''}|${isTaskStale(task)}`;
      if (key !== postit.key) {
        postit.key = key;
        drawPostit(postit, { ...task, project });
      }
      const stale = isTaskStale(task);
      postit.mesh.material.transparent = stale;
      postit.mesh.material.opacity = stale ? 0.58 : 1;
      postit.mesh.position.set(x, y, BACK_Z + 0.08);
    }
  }

  // ---- Recurring tasks calendar -----------------------------------------------------------
  let calendarKey = '';
  function updateCalendar(recurringTasks, runs = []) {
    const active = sortRecurringTasks(recurringTasks).filter((t) => t.status !== 'retired');
    const now = Date.now();
    const key = JSON.stringify(active.map((t) => [t.id, t.title, t.status, t.awaiting_reply, isTaskRunning(t, runs), t.next_check_at ?? t.next_run, t.last_run?.status]));
    if (key === calendarKey) return;
    calendarKey = key;
    const { ctx, texture } = calendarTexture;
    ctx.fillStyle = PALETTE.paper;
    ctx.fillRect(0, 0, 900, 360);
    ctx.fillStyle = '#a8664c';
    ctx.fillRect(0, 0, 900, 56);
    ctx.fillStyle = PALETTE.paper;
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('Recurring tasks · next runs', 20, 28);
    ctx.textBaseline = 'top';
    if (!active.length) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '26px system-ui, sans-serif';
      ctx.fillText('No recurring tasks configured.', 20, 80);
    }
    active.slice(0, 6).forEach((t, i) => {
      const y = 72 + i * 46;
      const running = isTaskRunning(t, runs);
      const status = taskStatusOf(t);
      ctx.fillStyle = status.waiting
        ? STATUS_COLORS.issues
        : running
          ? STATUS_COLORS.running
          : status.key === 'paused'
            ? STATUS_COLORS.skipped
            : (STATUS_COLORS[t.last_run?.status] ?? '#8b9a66');
      ctx.beginPath();
      ctx.arc(30, y + 15, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = PALETTE.ink;
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(wrapLines(ctx, t.title || t.name || t.id, 420, 1)[0] ?? '', 52, y);
      ctx.font = '24px system-ui, sans-serif';
      ctx.fillStyle = PALETTE.inkSoft;
      const when = formatTaskNextCheck(t, now, runs);
      const who = t.member_name ? `${t.member_name} · ${when}` : when;
      ctx.fillText(wrapLines(ctx, who, 400, 1)[0] ?? '', 485, y + 2);
    });
    if (active.length > 6) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '22px system-ui, sans-serif';
      ctx.fillText(`+${active.length - 6} more (click)`, 20, 334);
    }
    texture.needsUpdate = true;
  }

  // ---- Camera: framing and flights ------------------------------------------------------------
  let fly = null;
  let userMoved = false;
  const frames = { busy: null, busyPortrait: null, all: null };
  let framedKey = '';

  function flyTo(position, target, instant = false) {
    if (instant || reducedMotion) {
      camera.position.set(position.x, position.y, position.z);
      controls.target.set(target.x, target.y, target.z);
      controls.update();
      fly = null;
      return;
    }
    fly = {
      start: performance.now(), duration: 700,
      p0: camera.position.clone(), t0: controls.target.clone(),
      p1: new THREE.Vector3(position.x, position.y, position.z), t1: new THREE.Vector3(target.x, target.y, target.z),
    };
  }

  function frameCamera(kind, instant = false) {
    const portrait = camera.aspect < 0.9;
    let box = (portrait && kind === 'busy' ? frames.busyPortrait : frames[kind]) ?? frames.all;
    if (!box) return;
    // The HUD (top-left) and the side panel (right) cover part of the view: keep content clear of them
    // while letting the foreground fill the space below a partial-height HUD.
    measureBlockers();
    const avoid = viewAvoid(blockers, renderer.domElement.clientWidth, renderer.domElement.clientHeight);
    const f = frameBox(box, {
      ...(portrait ? VIEW_ANGLE_PORTRAIT : VIEW_ANGLE),
      fov: camera.fov,
      aspect: camera.aspect,
      insetLeft: avoid.left,
      insetRight: avoid.right,
      overlays: portrait ? [] : avoid.overlays,
      pad: portrait ? 0.03 : 0.02,
      margin: portrait ? 0.15 : 0.2,
    });
    if (portrait) {
      // Nudge camera/target slightly toward the back so the office sits centered cleanly below the collapsed top HUD bar.
      f.position.z -= 1.0;
      f.target.z -= 1.0;
    }
    flyTo(f.position, f.target, instant);
  }

  function focusTeamRoom(id) {
    const roomObj = rooms.get(`team:${id}`);
    if (!roomObj) {
      ui.open('team', id);
      return;
    }
    const { x, z: zz } = roomObj.group.position;
    const box = {
      minX: x - ROOM_W / 2,
      maxX: x + ROOM_W / 2,
      minZ: zz,
      maxZ: zz + roomObj.depth,
      height: 3.6,
    };
    const portrait = camera.aspect < 0.9;
    ui.open('team', id);
    // Reserve space for the side panel (which opens on desktop right) so the zoomed room stays centred in the free view.
    const vw = renderer.domElement.clientWidth;
    const vh = renderer.domElement.clientHeight;
    measureBlockers();
    const avoid = viewAvoid(blockers, vw, vh);
    const panelRight = !portrait && vw > 640 ? Math.min(0.45, Math.max(avoid.right, Math.min(440, vw) / Math.max(1, vw))) : avoid.right;
    const f = frameBox(box, {
      elevation: portrait ? 0.72 : 0.62,
      azimuth: portrait ? 0.05 : 0.16,
      fov: camera.fov,
      aspect: camera.aspect,
      insetLeft: avoid.left,
      insetRight: panelRight,
      overlays: portrait ? [] : avoid.overlays,
      pad: 0.05,
      margin: 0.7,
    });
    userMoved = true;
    flyTo(f.position, f.target);
  }

  function focusMember(id) {
    const char = memberChars.get(id);
    if (!char) return;
    scene.updateMatrixWorld(true);
    const at = new THREE.Vector3();
    char.group.getWorldPosition(at);
    at.y = 1.4;
    flyTo({ x: at.x + 1.5, y: at.y + 4.4, z: at.z + 7.2 }, at);
    ui.open('member', id);
  }

  function focusAdHoc(id) {
    const person = adHocPeople.get(id);
    if (!person) return;
    scene.updateMatrixWorld(true);
    const at = new THREE.Vector3();
    person.group.getWorldPosition(at);
    at.y = 1.4;
    flyTo({ x: at.x + 1.5, y: at.y + 4.4, z: at.z + 7.2 }, at);
    ui.open('run', id);
  }

  function focusCeo(session) {
    const f = ceos.get(session);
    if (!f) return;
    scene.updateMatrixWorld(true);
    const at = new THREE.Vector3();
    f.group.getWorldPosition(at);
    at.y = 1.4;
    flyTo({ x: at.x - 5.5, y: at.y + 4.2, z: at.z + 7.2 }, at);
    ui.open('ceo', session);
  }

  // ---- Applying data -----------------------------------------------------------------------
  const state = {
    teams: [], members: [], tasks: [], recurringTasks: [], runs: [], projects: [], presence: [], events: [],
    tasksError: null, teamsError: null,
    updated: null, error: null, hiddenRooms: 0,
  };
  const MAX_EVENTS = 400; // the latest run events kept for signalsOf

  function applyData() {
    const { teams, members, tasks, recurringTasks, runs } = state;
    const now = Date.now();
    const signals = signalsOf(state.events, now);
    const projectNames = projectNamesOf(state.projects);

    // One room per team (dimmed if paused), plus an optional independent Workspace area when needed.
    const plan = planTeamRooms({
      teams,
      members,
      runs,
      recurringTasks,
      oneOffTasks: tasks,
      signals,
      max: MAX_ROOMS,
    });
    state.hiddenRooms = plan.hidden;
    const kept = plan.rooms;
    const keptKeys = new Set(kept.map((r) => r.key));
    for (const roomObj of [...rooms.values()]) if (!keptKeys.has(roomObj.key)) removeRoom(roomObj);
    for (const r of kept) if (!rooms.has(r.key)) rooms.set(r.key, makeTeamRoom(r));

    const targetMembers = new Map(); // member id -> {m, roomObj, mode: 'working'|'resting', deskIndex?, restIndex?}
    const targetAdHoc = new Map(); // run id -> {p, roomObj, deskIndex}
    const allResting = []; // { m, roomObj } across all teams -> placed in the shared common lounge

    for (const r of kept) {
      const roomObj = rooms.get(r.key);
      roomObj.data = r;
      roomObj.name = r.name;
      setRoomPaused(roomObj, r.paused);

      // Desk occupants: working members first, then any ad-hoc running runs in this room.
      const workingList = r.workingMembers.slice(0, MAX_DESKS);
      const remainingDesks = Math.max(0, MAX_DESKS - workingList.length);
      const adHocList = r.adHocPeople.slice(0, remainingDesks);
      const deskOccupantKeys = [
        ...workingList.map((m) => `member:${m.id}`),
        ...adHocList.map((p) => `run:${p.run.id}`),
      ];
      const { seats, count } = assignSeats(roomObj.seats, deskOccupantKeys, 2);
      roomObj.seats = seats;
      sizeRoom(roomObj, count);

      for (const m of workingList) {
        targetMembers.set(m.id, { m, roomObj, mode: 'working', deskIndex: seats.get(`member:${m.id}`) });
      }
      for (const m of r.restingMembers) {
        allResting.push({ m, roomObj });
      }
      for (const p of adHocList) {
        targetAdHoc.set(p.run.id, { p, roomObj, deskIndex: seats.get(`run:${p.run.id}`) });
      }
      roomObj.sign.setSign(r);
    }

    // Compact grid layout first so the building & shared lounge know their final width before seating resting members.
    const portrait = camera.aspect < 0.9;
    const cols = chooseGridColumns(kept.length, { portrait });
    const roomGap = portrait ? 1.0 : 1.3;
    const rowGap = portrait ? 1.7 : 2.05;
    const placed = layoutOfficeGrid(
      kept.map((r) => ({ key: r.key, width: ROOM_W, depth: rooms.get(r.key).depth })),
      { columns: cols, gap: roomGap, rowGap, startZ: GRID_START_Z, portrait },
    );
    const minBuildingW = portrait ? 22 : 28;
    const size = compactBuildingSize(placed, { minW: minBuildingW, minD: 15, sideMargin: portrait ? 1.3 : 1.8, frontMargin: 1.5 });
    layoutRoom(size.w, size.d);
    for (const r of kept) {
      const roomObj = rooms.get(r.key);
      const at = placed.positions.get(r.key);
      roomObj.group.position.set(at.x, 0, at.z);
    }

    // Shared common lounge occupants: all resting members from every team (stable slots, capped at MAX_LOUNGE_SLOTS).
    const restingCapped = allResting.slice(0, MAX_LOUNGE_SLOTS);
    const { seats: nextLoungeSeats } = assignSeats(loungeSeats, restingCapped.map(({ m }) => m.id), 1);
    loungeSeats = nextLoungeSeats;
    for (const { m, roomObj } of restingCapped) {
      targetMembers.set(m.id, { m, roomObj, mode: 'resting', restIndex: loungeSeats.get(m.id) });
    }
    sharedLounge.plate.setPlate('Lounge', allResting.length ? `${allResting.length} resting` : 'common area');

    // Remove members that disappeared or whose lead status changed (rebuild figure with/without lead crest).
    for (const [id, char] of [...memberChars]) {
      const target = targetMembers.get(id);
      if (!target || char.lead !== target.m.lead) removeMemberChar(id);
    }
    // Remove ad-hoc people that finished or moved.
    for (const [id, person] of [...adHocPeople]) {
      const target = targetAdHoc.get(id);
      if (!target || person.roomKey !== target.roomObj.key || person.desk !== target.roomObj.desks[target.deskIndex]) {
        removeAdHocPerson(id);
      }
    }

    // Place / update member characters (working at desks or resting in the shared common lounge).
    for (const [id, { m, roomObj, mode, deskIndex, restIndex }] of targetMembers) {
      let char = memberChars.get(id);
      if (!char) {
        char = makeMemberChar(m);
        memberChars.set(id, char);
      }
      char.m = m;
      char.roomKey = roomObj.key;
      char.roomName = roomObj.name;
      if (mode === 'working') {
        const desk = roomObj.desks[deskIndex];
        if (!desk) continue;
        if (char.desk !== desk || char.state !== 'working') {
          releaseDesk(char);
          char.desk = desk;
          char.restSlot = null;
          desk.occupantKey = char.hoverKey;
          desk.group.add(char.group);
          char.state = 'working';
          poseWorking(char);
        }
      } else {
        const needsRepose = char.state !== 'resting'
          || char.restSlot !== restIndex
          || char.group.parent !== sharedLounge.peopleGroup
          || char.loungeWidth !== sharedLounge.layout.w;
        if (needsRepose) {
          releaseDesk(char);
          char.restSlot = restIndex;
          sharedLounge.peopleGroup.add(char.group);
          char.state = 'resting';
          poseResting(char, restIndex);
        }
      }
      setSignal(char, m.signal);
      refreshMemberText(char, now);
    }

    // Place / update ad-hoc running agents.
    for (const [id, { p, roomObj, deskIndex }] of targetAdHoc) {
      let person = adHocPeople.get(id);
      if (!person) {
        const desk = roomObj.desks[deskIndex];
        if (!desk) continue;
        person = makeAdHocPerson(p);
        person.roomKey = roomObj.key;
        person.desk = desk;
        desk.occupantKey = person.hoverKey;
        desk.group.add(person.group);
        adHocPeople.set(id, person);
      }
      person.p = p;
      person.run = p.run;
      person.roomName = roomObj.name;
      if (person.state !== 'working') {
        person.state = 'working';
        poseWorking(person);
      }
      setSignal(person, signals.get(id));
      refreshAdHocText(person, now);
    }
    updateFrames(kept);

    updatePostits(tasks, projectNames);
    updateCalendar(recurringTasks, runs);
    applyCeos();
    updateHud();
  }

  /** The boxes the camera can frame: the whole compact office (initial view) and the busy rooms. */
  function updateFrames(kept) {
    const roomBox = (r) => {
      const roomObj = rooms.get(r.key);
      const { x, z: zz } = roomObj.group.position;
      return {
        minX: x - ROOM_W / 2,
        maxX: x + ROOM_W / 2,
        minZ: zz,
        maxZ: zz + roomObj.depth,
        height: 3.5,
      };
    };
    const unionOf = (boxes) => ({
      minX: Math.min(...boxes.map((b) => b.minX)),
      maxX: Math.max(...boxes.map((b) => b.maxX)),
      minZ: Math.min(...boxes.map((b) => b.minZ)),
      maxZ: Math.max(...boxes.map((b) => b.maxZ)),
      height: 3.6,
    });
    const busy = kept.filter((r) => r.workingCount > 0);
    const activeRooms = busy.length ? busy : kept.filter((r) => !r.paused);
    if (activeRooms.length) {
      const roomBoxes = activeRooms.map(roomBox);
      frames.busy = roomBoxes;
      frames.busyPortrait = [unionOf(roomBoxes)];
    } else {
      frames.busy = null;
      frames.busyPortrait = null;
    }
    // Frame the full compact office tightly: rooms + shared lounge + CEO suite + back wall.
    const allBoxes = kept.length
      ? [
        ...kept.map(roomBox),
        {
          minX: sharedLounge.layout.x - sharedLounge.layout.w / 2,
          maxX: sharedLounge.layout.x + sharedLounge.layout.w / 2,
          minZ: sharedLounge.layout.z - sharedLounge.layout.d / 2,
          maxZ: sharedLounge.layout.z + sharedLounge.layout.d / 2,
          height: 2.6,
        },
        { minX: room.w / 2 - SUITE_W, maxX: room.w / 2, minZ: BACK_Z, maxZ: SUITE_D, height: 3.4 },
        { minX: -room.w / 2, maxX: room.w / 2, minZ: BACK_Z, maxZ: 0.8, height: WALL_H },
      ]
      : wholeBox(room, { wallH: WALL_H });
    frames.all = allBoxes;
    const view = 'all';
    const key = `${view}|${camera.aspect < 0.9 ? 'P' : 'L'}|${JSON.stringify(frames[view])}`;
    if (key !== framedKey && (!framedKey || !userMoved)) {
      frameCamera(view, !framedKey);
      framedKey = key;
    }
  }

  // ---- HUD ---------------------------------------------------------------------------------
  const timeSpans = new Map(); // hoverKey -> { span, startedAt }

  function updateHud() {
    const workingEntries = [
      ...[...memberChars.values()]
        .filter((c) => c.state === 'working' && c.m.activeRun)
        .map((c) => ({
          hoverKey: c.hoverKey,
          startedAt: c.m.activeRun.started_at,
          label: `${c.m.lead ? '★ ' : ''}${c.m.name} · ${c.roomName}`,
          signal: c.signal,
          onClick: () => focusMember(c.id),
        })),
      ...[...adHocPeople.values()]
        .map((p) => ({
          hoverKey: p.hoverKey,
          startedAt: p.run.started_at,
          label: `${p.p.label} · ${p.run.repo || p.roomName}`,
          signal: p.signal,
          onClick: () => focusAdHoc(p.id),
        })),
    ].sort((a, b) => parseTime(a.startedAt) - parseTime(b.startedAt));

    const open = state.tasks.filter((t) => t.status !== 'done' && t.status !== 'retired').length;
    const stale = state.tasks.filter((t) => isTaskStale(t)).length;
    const running = state.runs.filter((r) => r.status === 'running' && !r.dry_run).length;
    const activeRecurring = state.recurringTasks.filter((t) => t.status !== 'done' && t.status !== 'retired');
    const waitingTasks = activeRecurring.filter((t) => taskStatusOf(t).waiting);
    const pendingProposals = state.teams.flatMap((t) => (Array.isArray(t.proposals) ? t.proposals : [])
      .filter((p) => p && (!p.status || p.status === 'pending'))
      .map((p) => ({ ...p, teamId: t.id, teamName: t.name })));

    const legend = Object.entries(STATUS_COLORS).filter(([s]) => s !== 'skipped').map(([status, color]) => {
      const pip = el('span', { class: 'pip', 'aria-hidden': 'true' });
      pip.style.background = color;
      return el('span', {}, pip, STATUS_TEXT[status]);
    });
    hudStatus.replaceChildren(...presentChildren([
      el('div', {
        text: `${running} working · ${state.teams.length} team${state.teams.length === 1 ? '' : 's'} · ${open} open task${open === 1 ? '' : 's'} · ${stale} stale · ${activeRecurring.length} recurring`,
      }),
      state.hiddenRooms ? el('div', { text: `${state.hiddenRooms} more room(s) not shown` }) : null,
      state.tasksError ? el('div', { text: `Tasks: ${state.tasksError}` }) : null,
      state.teamsError ? el('div', { text: `Teams: ${state.teamsError}` }) : null,
      el('div', { text: state.error ? `Update failed: ${state.error}` : `Updated ${state.updated ? state.updated.toLocaleTimeString() : '…'}` }),
      el('div', { class: 'legend' }, legend),
      el('div', { class: 'hint', text: 'Drag to orbit · scroll to zoom · hover or click any room, member or item.' }),
    ]));

    const attentionItems = [
      ...waitingTasks.map((t) => {
        const pip = el('span', { class: 'pip', 'aria-hidden': 'true' });
        pip.style.background = STATUS_COLORS.issues;
        const mark = el('span', { class: 'signal', text: '?', title: 'Waiting for reply' });
        mark.style.color = STATUS_COLORS.issues;
        return el('button', {
          type: 'button',
          class: 'who',
          onclick: () => ui.open('task', t.id),
        }, pip, el('span', { text: `Task · ${truncate(t.title || t.name || t.id, 24)}` }), mark);
      }),
      ...pendingProposals.map((p) => {
        const pip = el('span', { class: 'pip', 'aria-hidden': 'true' });
        pip.style.background = STATUS_COLORS.issues;
        const mark = el('span', { class: 'time', text: 'proposal' });
        return el('button', {
          type: 'button',
          class: 'who',
          onclick: () => ui.open('team', p.teamId),
        }, pip, el('span', { text: `${truncate(p.member_name || p.teamName, 24)}` }), mark);
      }),
    ];
    hudAttention.hidden = !attentionItems.length;
    hudAttention.replaceChildren(...presentChildren(attentionItems));

    hudCeos.hidden = !ceoList.length;
    hudCeos.replaceChildren(...presentChildren([
      ...ceoList.map((c) => {
        const pip = el('span', { class: 'pip', 'aria-hidden': 'true' });
        pip.style.background = c.state === 'busy' ? STATUS_COLORS.running : STATUS_COLORS.skipped;
        return el('button', {
          type: 'button',
          class: 'who ceo',
          onclick: () => focusCeo(c.session),
          onmouseenter: () => setHighlight(c.session),
          onmouseleave: () => setHighlight(null),
          onfocus: () => setHighlight(c.session),
          onblur: () => setHighlight(null),
        }, pip, el('span', { text: ceoHudLine(c) }));
      }),
      ceoHidden ? el('div', { class: 'muted', text: `+${ceoHidden} more session(s) not drawn` }) : null,
    ]));

    timeSpans.clear();
    const now = Date.now();
    hudWorking.replaceChildren(...presentChildren(workingEntries.length
      ? workingEntries.map((entry) => {
        const pip = el('span', { class: 'pip', 'aria-hidden': 'true' });
        pip.style.background = STATUS_COLORS.running;
        const time = el('span', { class: 'time', text: formatElapsed(now - parseTime(entry.startedAt)) });
        timeSpans.set(entry.hoverKey, { span: time, startedAt: entry.startedAt });
        const style = entry.signal ? SIGNAL_STYLE[entry.signal.kind] : null;
        let mark = null;
        if (style) {
          mark = el('span', { class: 'signal', text: style.mark, title: `${style.text}: ${entry.signal.message}` });
          mark.style.color = style.color;
          pip.style.background = style.color;
        }
        return el('button', {
          type: 'button',
          class: 'who',
          onclick: entry.onClick,
          onmouseenter: () => setHoveredChar(entry.hoverKey),
          onmouseleave: () => setHoveredChar(null),
          onfocus: () => setHoveredChar(entry.hoverKey),
          onblur: () => setHoveredChar(null),
        },
        pip, el('span', { text: entry.label }), mark, time);
      })
      : [el('div', { class: 'muted', text: 'Nobody is working.' })]));
  }

  /** Once a second: elapsed times in the bubbles/list and local expiry of brief note signals. */
  function tick() {
    if (document.hidden) return;
    const now = Date.now();
    let hasNote = false;
    for (const char of memberChars.values()) {
      if (char.signal?.kind === 'note') hasNote = true;
      if (char.state === 'working') refreshMemberText(char, now);
    }
    for (const person of adHocPeople.values()) {
      if (person.signal?.kind === 'note') hasNote = true;
      refreshAdHocText(person, now);
    }
    if (hasNote) {
      const signals = signalsOf(state.events, now);
      for (const char of memberChars.values()) {
        if (char.signal?.kind === 'note' && char.m?.activeRun && !signals.get(char.m.activeRun.id)) {
          setSignal(char, null);
          refreshMemberText(char, now);
        }
      }
      for (const person of adHocPeople.values()) {
        if (person.signal?.kind === 'note' && !signals.get(person.run.id)) {
          setSignal(person, null);
          refreshAdHocText(person, now);
        }
      }
    }
    for (const { span, startedAt } of timeSpans.values()) {
      span.textContent = formatElapsed(now - parseTime(startedAt));
    }
  }
  const tickTimer = setInterval(() => {
    tick();
    measureBlockers();
  }, 1000);
  cleanups.push(() => clearInterval(tickTimer));

  // ---- Stream-driven updates + 5-minute safety refresh -------------------------------------
  let stopped = false;
  let safetyTimer = null;
  let refreshing = false;
  const pending = {
    all: false,
    runs: false,
    tasks: false,
    recurring: false,
    presence: false,
    teamIds: new Set(),
  };

  function scheduleSafetyRefresh() {
    clearTimeout(safetyTimer);
    safetyTimer = null;
    if (stopped || document.hidden) return;
    safetyTimer = setTimeout(() => {
      safetyTimer = null;
      if (stopped || document.hidden) return;
      requestFullRefresh();
    }, SAFETY_REFRESH_MS);
  }

  function hasPendingRefresh() {
    return pending.all || pending.runs || pending.tasks || pending.recurring
      || pending.presence || pending.teamIds.size > 0;
  }

  function takePending() {
    const batch = {
      all: pending.all,
      runs: pending.runs,
      tasks: pending.tasks,
      recurring: pending.recurring,
      presence: pending.presence,
      teamIds: [...pending.teamIds],
    };
    pending.all = false;
    pending.runs = false;
    pending.tasks = false;
    pending.recurring = false;
    pending.presence = false;
    pending.teamIds.clear();
    return batch;
  }

  async function loadAll() {
    const since = state.events.length ? state.events[state.events.length - 1].id : 0;
    const [teams, members, tasks, recurringTasks, runs, projects, presence, events] = await Promise.all([
      api('GET', '/teams').then(async (list) => {
        state.teamsError = null;
        const arr = Array.isArray(list) ? list : [];
        ui.setTeamsState?.(arr);
        const views = await Promise.all(arr.slice(0, 20).map((t) => api('GET', `/teams/${encodeURIComponent(t.id)}`).catch(() => t)));
        const viewMap = new Map(views.map((v) => [v.id, v]));
        return arr.map((t) => viewMap.get(t.id) ?? t);
      }).catch((err) => {
        if (err instanceof Unauthorized) throw err;
        state.teamsError = err.message;
        return state.teams;
      }),
      api('GET', '/members').catch((err) => {
        if (err instanceof Unauthorized) throw err;
        return state.members;
      }),
      api('GET', `/tasks?done_since=${localDateParam()}`).then((list) => {
        state.tasksError = null;
        return Array.isArray(list) ? list : [];
      }).catch((err) => {
        if (err instanceof Unauthorized) throw err;
        state.tasksError = err.message;
        return [];
      }),
      api('GET', '/tasks?recurring=true').then((list) => (Array.isArray(list) ? list : [])).catch((err) => {
        if (err instanceof Unauthorized) throw err;
        return state.recurringTasks;
      }),
      api('GET', '/runs?limit=100'),
      api('GET', '/projects'),
      api('GET', '/presence').catch((err) => {
        if (err instanceof Unauthorized) throw err;
        return []; // the office works without CEOs
      }),
      api('GET', `/events?since=${since}&limit=200`).catch((err) => {
        if (err instanceof Unauthorized) throw err;
        return []; // without events, nobody signals
      }),
    ]);
    if (stopped) return;
    const seen = new Set(state.events.map((e) => e.id));
    const added = (Array.isArray(events) ? events : []).filter((e) => !seen.has(e.id));
    const allEvents = [...state.events, ...added].slice(-MAX_EVENTS);
    Object.assign(state, {
      teams, members, tasks, recurringTasks, runs, projects, presence, events: allEvents,
      updated: new Date(), error: null,
    });
    applyData();
  }

  async function loadSlices(batch) {
    const work = [];
    if (batch.runs) {
      work.push(api('GET', '/runs?limit=100').then((runs) => {
        if (Array.isArray(runs)) state.runs = runs;
      }));
    }
    if (batch.tasks) {
      work.push(api('GET', `/tasks?done_since=${localDateParam()}`).then((list) => {
        state.tasksError = null;
        state.tasks = Array.isArray(list) ? list : [];
      }).catch((err) => {
        if (err instanceof Unauthorized) throw err;
        state.tasksError = err.message;
      }));
    }
    if (batch.recurring) {
      work.push(api('GET', '/tasks?recurring=true').then((list) => {
        if (Array.isArray(list)) state.recurringTasks = list;
      }).catch((err) => {
        if (err instanceof Unauthorized) throw err;
      }));
    }
    if (batch.presence) {
      work.push(api('GET', '/presence').then((list) => {
        state.presence = Array.isArray(list) ? list : [];
      }).catch((err) => {
        if (err instanceof Unauthorized) throw err;
      }));
    }
    for (const teamId of batch.teamIds) {
      work.push(api('GET', `/teams/${encodeURIComponent(teamId)}`).then((detail) => {
        const idx = state.teams.findIndex((t) => String(t.id) === String(teamId));
        if (idx >= 0) {
          const next = state.teams.slice();
          next[idx] = detail;
          state.teams = next;
        }
      }).catch((err) => {
        if (err instanceof Unauthorized) throw err;
      }));
    }
    await Promise.all(work);
    if (stopped) return;
    state.updated = new Date();
    state.error = null;
    applyData();
  }

  async function flushRefresh() {
    if (refreshing || stopped || document.hidden) return;
    if (!hasPendingRefresh()) return;
    refreshing = true;
    try {
      while (!stopped && !document.hidden && hasPendingRefresh()) {
        const batch = takePending();
        if (batch.all) {
          await loadAll();
          scheduleSafetyRefresh();
        } else {
          await loadSlices(batch);
        }
      }
    } catch (err) {
      if (err instanceof Unauthorized) {
        stop();
        showError(err);
        return;
      }
      state.error = err.message;
      updateHud();
    } finally {
      refreshing = false;
    }
  }

  function requestFullRefresh() {
    pending.all = true;
    flushRefresh();
  }

  function teamIdForRun(ev) {
    if (ev?.team_id) return String(ev.team_id);
    if (ev?.member_id) {
      const m = state.members.find((entry) => String(entry.id) === String(ev.member_id));
      if (m?.team_id) return String(m.team_id);
    }
    if (ev?.task_id) {
      const t = state.recurringTasks.find((entry) => String(entry.id) === String(ev.task_id));
      if (t?.team_id) return String(t.team_id);
    }
    return null;
  }

  if (stream) {
    cleanups.push(stream.subscribe('run', (ev) => {
      if (stopped || !ev) return;
      state.runs = mergeStreamRun(state.runs, ev);
      state.updated = new Date();
      applyData();

      pending.runs = true;
      if (ev.kind === 'agent') pending.presence = true;
      if (ev.kind === 'member' || ev.phase === 'finished') pending.tasks = true;
      if (ev.kind === 'task' || ev.task_id) pending.recurring = true;
      if (ev.phase === 'finished') {
        const tid = teamIdForRun(ev);
        if (tid) pending.teamIds.add(tid);
        else if (ev.kind === 'team') pending.all = true;
      }
      flushRefresh();
    }));

    cleanups.push(stream.subscribe('message', (ev) => {
      if (stopped || !ev) return;
      if (ev.owner_kind === 'run') {
        const item = runEventFromStreamMessage(ev);
        if (!item || state.events.some((e) => e.id === item.id)) return;
        state.events = [...state.events, item].slice(-MAX_EVENTS);
        state.updated = new Date();
        applyData();
        return;
      }
      if (ev.owner_kind === 'task') {
        pending.recurring = true;
        const t = state.recurringTasks.find((entry) => String(entry.id) === String(ev.owner_id));
        if (t?.team_id) pending.teamIds.add(String(t.team_id));
        flushRefresh();
      }
    }));

    cleanups.push(stream.onResume(() => {
      if (!stopped) requestFullRefresh();
    }));
  }

  // ---- Picking and hover ---------------------------------------------------------------------
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downAt = null;

  function pickAt(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    for (const hit of raycaster.intersectObjects(scene.children, true)) {
      let hidden = false;
      let pick = null;
      for (let obj = hit.object; obj; obj = obj.parent) {
        if (!obj.visible) hidden = true;
        if (!pick && obj.userData.pick) pick = obj.userData.pick;
      }
      if (!hidden && pick) return pick;
    }
    return null;
  }

  function placeTip(event) {
    tip.hidden = false;
    const rect = root.getBoundingClientRect();
    const x = Math.min(event.clientX - rect.left + 16, rect.width - tip.offsetWidth - 8);
    const y = Math.min(event.clientY - rect.top + 16, rect.height - tip.offsetHeight - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function showMemberTip(char, event) {
    const { m } = char;
    const started = m.activeRun ? parseTime(m.activeRun.started_at) : Number.NaN;
    const statusLine = m.state === 'working' && m.activeRun
      ? `Working (${formatElapsed(Date.now() - started)}) · ${m.activeRun.kind}: ${truncate(m.currentWork || m.activeRun.name, 140)}`
      : m.paused
        ? 'Paused · resting'
        : `Resting${m.openTasksCount ? ` · ${m.openTasksCount} open task${m.openTasksCount === 1 ? '' : 's'}` : ''}`;
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: `${m.lead ? '★ ' : ''}${m.name}${m.lead ? ' (Lead)' : ''} · ${char.roomName}` }),
      el('div', { class: 'tip-muted', text: `Role: ${m.role || 'none'}` }),
      el('div', { text: statusLine }),
      m.activeRun?.tool ? el('div', { class: 'tip-muted', text: `${m.activeRun.tool}:${m.activeRun.model}` }) : null,
      m.lastRunSummary
        ? el('div', { class: 'tip-muted', text: `Last run: ${truncate(m.lastRunSummary, 160)}` })
        : el('div', { class: 'tip-muted', text: 'Last run: none yet' }),
      el('div', { class: 'tip-muted', text: 'Click for member details & messages.' }),
    ]));
    placeTip(event);
  }

  function showAdHocTip(person, event) {
    const { run } = person;
    const started = parseTime(run.started_at);
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: `${person.p.label} (${run.kind}) · ${run.repo || person.roomName}` }),
      run.task ? el('div', { text: truncate(run.task, 240) }) : null,
      el('div', { class: 'tip-muted', text: `${STATUS_TEXT[run.status] ?? run.status}${Number.isNaN(started) ? '' : ` · started ${new Date(started).toLocaleTimeString()}`}` }),
      run.tool ? el('div', { class: 'tip-muted', text: `${run.tool}:${run.model}` }) : null,
    ]));
    placeTip(event);
  }

  function showTeamTip(roomObj, event) {
    const r = roomObj.data;
    if (!r) { tip.hidden = true; return; }
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: `${r.name}${r.paused ? ' (Paused)' : ''}` }),
      r.goal ? el('div', { text: truncate(r.goal, 180) }) : null,
      r.metricText ? el('div', { text: r.metricText }) : null,
      el('div', {
        class: 'tip-muted',
        text: `${r.workingCount} working · ${r.restingMembers.length} resting${r.openTasksCount ? ` · ${r.openTasksCount} open tasks` : ''}`,
      }),
      el('div', { class: 'tip-muted', text: 'Click to open team activity.' }),
    ]));
    placeTip(event);
  }

  function showCeoTip(f, event) {
    const entry = ceoPresence.get(f.c.session);
    const agents = (entry?.agents ?? []).slice(0, 5);
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: `CEO · ${f.c.label}` }),
      el('div', { text: `${f.c.state === 'busy' ? 'busy' : 'idle'} · ${f.c.text}` }),
      ...agents.map((run) => el('div', { class: 'tip-muted', text: `${run.name}${run.repo ? `@${run.repo}` : ''}` })),
      (entry?.agents?.length ?? 0) > agents.length ? el('div', { class: 'tip-muted', text: `+${entry.agents.length - agents.length} more` }) : null,
      f.c.cwd ? el('div', { class: 'tip-muted', text: f.c.cwd }) : null,
      el('div', { class: 'tip-muted', text: 'Click for its agents and events.' }),
    ]));
    placeTip(event);
  }

  const onPointerDown = (event) => {
    downAt = [event.clientX, event.clientY];
    userMoved = true;
    fly = null;
  };
  const onPointerUp = (event) => {
    if (!downAt || Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 6) return;
    downAt = null;
    cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    tip.hidden = true;
    const pick = pickAt(event);
    if (!pick) return;
    if (pick.type === 'team') focusTeamRoom(pick.id);
    else if (pick.type === 'member') focusMember(pick.id);
    else if (pick.type === 'run') focusAdHoc(pick.id);
    else if (pick.type === 'ceo') focusCeo(pick.id);
    else ui.open(pick.type, ...(pick.id === undefined ? [] : [pick.id]));
  };
  const onWheel = () => {
    userMoved = true;
    fly = null;
  };
  let hoverFrame = 0;
  const onPointerMove = (event) => {
    if (event.buttons) {
      tip.hidden = true;
      return;
    }
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const pick = pickAt(event);
      renderer.domElement.style.cursor = pick ? 'pointer' : 'grab';
      const memberChar = pick?.type === 'member' ? memberChars.get(pick.id) : null;
      const adHoc = pick?.type === 'run' ? adHocPeople.get(pick.id) : null;
      const teamRoom = pick?.type === 'team' ? rooms.get(`team:${pick.id}`) : null;
      const ceo = pick?.type === 'ceo' ? ceos.get(pick.id) : null;
      if (memberChar) showMemberTip(memberChar, event);
      else if (adHoc) showAdHocTip(adHoc, event);
      else if (ceo) showCeoTip(ceo, event);
      else if (teamRoom) showTeamTip(teamRoom, event);
      else tip.hidden = true;
      setHoveredChar(memberChar ? memberChar.hoverKey : (adHoc ? adHoc.hoverKey : null));
      const marked = ceo ? ceo.c.session : null;
      if (marked !== highlighted) setHighlight(marked);
    });
  };
  const onPointerLeave = () => {
    tip.hidden = true;
    setHoveredChar(null);
    setHighlight(null);
  };
  const onKey = (event) => {
    if (event.key !== 'Escape' || panel.hidden) return;
    const target = event.target;
    if (target instanceof Element && (target.closest('input, textarea, select') || target.isContentEditable)) return;
    ui.closePanel();
  };
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerleave', onPointerLeave);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: true });
  document.addEventListener('keydown', onKey);
  cleanups.push(() => {
    cancelAnimationFrame(hoverFrame);
    document.removeEventListener('keydown', onKey);
  });

  // ---- Size, animation, visibility ------------------------------------------------------------
  let lastPortrait = null;
  function resize() {
    const top = root.getBoundingClientRect().top + window.scrollY;
    const available = Math.max(0, Math.floor(window.innerHeight - top));
    if (available > 0) root.style.height = `${available}px`;
    const width = root.clientWidth;
    const height = root.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    measureBlockers();
    const isPortrait = camera.aspect < 0.9;
    if (lastPortrait !== null && isPortrait !== lastPortrait && state.updated) {
      applyData();
    }
    lastPortrait = isPortrait;
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(root);
  window.addEventListener('resize', resize);
  cleanups.push(() => {
    window.removeEventListener('resize', resize);
    resizeObserver.disconnect();
  });
  resize();

  /**
   * A wall on the camera's side of the room is hidden (with its windows), like a cut-away dollhouse:
   * only walls the camera has orbited behind cut away, so normal front views keep the corner intact.
   */
  function cutAway() {
    const left = camera.position.x > -room.w / 2 + 0.5;
    const right = camera.position.x < room.w / 2 - 0.5;
    const back = camera.position.z > BACK_Z + 0.5;
    leftWall.visible = skirtLeft.visible = left;
    rightWall.visible = skirtRight.visible = right;
    backWall.visible = skirtBack.visible = back;
    for (const child of windows.children) {
      if (child.userData.side) child.visible = child.userData.side < 0 ? left : right;
    }
  }

  const timer = new THREE.Clock();
  let frame = 0;
  function animate() {
    frame = requestAnimationFrame(animate);
    const dt = Math.min(timer.getDelta(), 0.1);
    const t = timer.elapsedTime;
    const now = new Date();
    const minutes = now.getMinutes() + now.getSeconds() / 60;
    minutePivot.rotation.z = -(minutes / 60) * Math.PI * 2;
    hourPivot.rotation.z = -(((now.getHours() % 12) + minutes / 60) / 12) * Math.PI * 2;
    cutAway();
    if (fly) {
      const k = Math.min(1, (performance.now() - fly.start) / fly.duration);
      const e = 1 - (1 - k) ** 3;
      camera.position.lerpVectors(fly.p0, fly.p1, e);
      controls.target.lerpVectors(fly.t0, fly.t1, e);
      if (k >= 1) fly = null;
    }
    if (!reducedMotion) {
      const animateWorking = (char) => {
        const ph = char.phase;
        const [left, right] = char.arms;
        if (char.signal && char.signal.kind !== 'note') {
          char.body.position.y = -0.34;
          left.shoulder.rotation.x = 0.5;
          left.elbow.rotation.x = 1.0;
          right.shoulder.rotation.x = 3.05;
          right.shoulder.rotation.z = 0.62 + Math.sin(t * 6 + ph) * 0.22;
          right.elbow.rotation.x = 0.04;
          right.elbow.rotation.z = Math.sin(t * 6 + ph - 0.5) * 0.25;
          char.headPivot.rotation.x = -0.18;
          char.headPivot.rotation.y = Math.sin(t * 1.1 + ph) * 0.45;
          char.body.rotation.x = -0.06;
        } else {
          const stretch = briefPulse((t + ph * 7) % 31, 26, 3);
          char.body.position.y = -0.4;
          right.shoulder.rotation.z = 0;
          right.elbow.rotation.z = 0;
          left.shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph) * 0.04 * (1 - stretch) - stretch * 3.2;
          right.shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph + 2) * 0.04 * (1 - stretch) - stretch * 3.2;
          left.elbow.rotation.x = (1.0 + Math.sin(t * 17 + ph) * 0.14) * (1 - stretch * 0.7);
          right.elbow.rotation.x = (1.0 + Math.sin(t * 15 + ph + 1) * 0.14) * (1 - stretch * 0.7);
          char.headPivot.rotation.x = 0.12 + Math.sin(t * 1.3 + ph) * 0.05 - stretch * 0.4;
          char.headPivot.rotation.y = Math.sin(t * 0.7 + ph) * 0.12;
          char.body.rotation.x = 0.08 + Math.sin(t * 2 + ph) * 0.015 - stretch * 0.2;
        }
        if (char.mark.visible) {
          char.mark.position.y = MARK_Y + Math.sin(t * 2.8 + ph) * 0.1;
          char.mark.rotation.y = t * 1.8;
        }
        if (char.signalHalo.visible) {
          const pulse = 1 + Math.sin(t * 4.5 + ph) * 0.1;
          char.signalHalo.scale.setScalar(pulse);
        }
        if (char.leadCrest) {
          char.leadCrest.rotation.y = t * 1.1 + ph;
          char.leadCrest.position.y = 2.48 + Math.sin(t * 2 + ph) * 0.05;
        }
      };
      for (const char of memberChars.values()) {
        if (char.state === 'working') {
          animateWorking(char);
        } else {
          // Resting in the shared lounge: calm breathing and gentle look-around.
          const ph = char.phase;
          char.headPivot.rotation.y = Math.sin(t * 0.35 + ph) * 0.32;
          char.headPivot.rotation.x = Math.sin(t * 0.5 + ph) * 0.04;
          char.body.rotation.x = Math.sin(t * 1.1 + ph) * 0.014;
          if (char.leadCrest) {
            char.leadCrest.rotation.y = t * 0.8 + ph;
            char.leadCrest.position.y = 2.48 + Math.sin(t * 1.8 + ph) * 0.04;
          }
        }
      }
      for (const person of adHocPeople.values()) animateWorking(person);
      for (const plant of plants) {
        plant.rotation.z = Math.sin(t * 0.7 + plant.userData.phase) * 0.025;
        plant.rotation.x = Math.sin(t * 0.5 + plant.userData.phase * 2) * 0.02;
      }
      driftMotes(t);
      for (const f of ceos.values()) {
        const ph = f.phase;
        if (f.c.state === 'busy') {
          f.arms[0].shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph) * 0.04;
          f.arms[1].shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph + 2) * 0.04;
          f.arms[0].elbow.rotation.x = 1.0 + Math.sin(t * 17 + ph) * 0.14;
          f.arms[1].elbow.rotation.x = 1.0 + Math.sin(t * 15 + ph + 1) * 0.14;
          f.headPivot.rotation.x = 0.04 + Math.sin(t * 1.1 + ph) * 0.04;
          f.headPivot.rotation.y = Math.sin(t * 0.45 + ph) * 0.5;
          f.body.rotation.x = 0.05 + Math.sin(t * 2 + ph) * 0.015;
        } else {
          f.headPivot.rotation.y = Math.sin(t * 0.3 + ph) * 0.3;
          f.body.rotation.x = Math.sin(t * 1.2 + ph) * 0.012;
        }
      }
      mat.halo.opacity = 0.5 + Math.sin(t * 5) * 0.25;
      for (const texture of codeTextures) texture.offset.y -= dt * 0.06;
      rackLights.forEach((light, i) => { light.visible = Math.sin(t * (2 + i * 0.7) + i) > -0.6; });
    }
    controls.update();
    updateLabels();
    renderer.render(scene, camera);
  }

  function startLoop() {
    if (!frame && !stopped) {
      timer.getDelta();
      animate();
    }
  }
  function stopLoop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  const onVisibility = () => {
    if (document.hidden) {
      stopLoop();
      clearTimeout(safetyTimer);
      safetyTimer = null;
    } else {
      startLoop();
      scheduleSafetyRefresh();
      if (!stream) requestFullRefresh();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  cleanups.push(() => {
    stopped = true;
    stopLoop();
    clearTimeout(safetyTimer);
    document.removeEventListener('visibilitychange', onVisibility);
  });

  function stop() {
    release();
  }

  // If the GPU drops the context, stop and show the plain page.
  const onContextLost = (event) => {
    event.preventDefault();
    if (stopped) return;
    stop();
    ui.fallback('The 3D view lost its graphics context.');
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  // Removed first on stop (cleanups run in reverse), before forceContextLoss fires the event.
  cleanups.push(() => renderer.domElement.removeEventListener('webglcontextlost', onContextLost));

  cleanups.push(ui.onChange(() => requestFullRefresh()));
  drawBoardHeader({});
  updateCalendar([]);
  updateHud();
  if (!document.hidden) {
    startLoop();
    requestFullRefresh();
  }
  return stop;
}
