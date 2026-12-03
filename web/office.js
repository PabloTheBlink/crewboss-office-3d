/**
 * The office: crewboss's home page, a 3D view of its live state built with vendored Three.js r160.
 * One zone per project or repository, with as many desks as people
 * in it; every agent or routine run in progress is its own person, sitting and typing, and is gone
 * as soon as it ends (finished runs are only in the Runs panel; dry runs are never people). Desks
 * stay empty when nobody works. Tasks are post-its on a whiteboard, routines are on a wall
 * calendar under a clock, reports are a filing cabinet, the run history a server rack and the
 * memory a bookshelf. Clicking an object opens its panel (built by app.js) beside the scene; the HUD
 * lists who is working and reaches every panel. The API is polled every few seconds and the scene
 * is updated in place. All text reaches the page as canvas drawings or textContent, never as HTML.
 * The pure decisions (who is drawn, numbering, desks, layout, labels, framing) are in logic.js.
 */
import {
  BOARD_TOP, CEO_DESK_X, CEO_SLOT_Z, MAX_CEOS, MAX_DUTY_MARKERS, ROOM_MIN_D, ROOM_MIN_W, SUITE_D, SUITE_W, ZONES_START_Z, assignSeats, appearanceOf,
  ceoAgentSet, ceoHudLine, ceoLook, ceoPlacement, dotPulseState, dutyLastRunSummary, dutyStatusOf, fitFontSize, fitPill, formatDutyNextCheck, formatElapsed, frameBox, hashOf,
  briefPulse, initialView, isDotsApiMissing, isDutiesApiMissing, isHomeDuty, isTaskStale, layoutLabels, layoutZones, nudgeClearOf, parseTime, planZones, presentChildren, projectNameOf, projectNamesOf, roomSize, selectCeos, selectPeople, selectSceneDuties,
  signalPriority, signalsOf, sortDuties, viewAvoid, wallLayout, wholeBox, windowZs, zoneNameOf,
} from './logic.js';

const THREE_URL = './vendor/three.module.js';
const ORBIT_URL = './vendor/OrbitControls.js';

const POLL_MS = 5000;
const WALL_H = 8;
const BACK_Z = 0;
const MAX_ZONES = 12;
const MAX_DESKS = 8;
const ZONE_W = 10;
const ZONE_HEAD = 1.4;
const ZONE_ROW_D = 3.6;
const ZONE_SIGN = { w: ZONE_W - 1.8, h: 1.2, y: 1.1 };
const HUD_KEY = 'crewboss.office.hud';
/** The framed views look at the room three-quarters on, from the front-right and above so the CEO office sits close and the back wall stays clear of the HUD. */
const VIEW_ANGLE = { elevation: 0.66, azimuth: 0.08, alignTop: false };
/** On a portrait screen the camera turns so the long side of the room runs up the screen. */
const VIEW_ANGLE_PORTRAIT = { elevation: 0.95, azimuth: 0, alignTop: true };
const FLOOR_APRON = 60;
/** Height (person-local) of the gem that floats above the raised hand of an agent who signals. */
const MARK_Y = 2.42;
const BOARD = { x: 2, y: BOARD_TOP - 2.15, w: 18.8, h: 4.3 }; // placeWall sets the real size (wallLayout)
const CALENDAR = { x: -17, y: 2.5, w: 9, h: 3.6 };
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
const CODE_COLORS = ['#f2c48d', '#e7a98d', '#d8d0a8', '#c9b8a6', '#9fb7a4'];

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
  const { api, el, showError, Unauthorized } = ui;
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
  renderer.domElement.setAttribute('aria-label', 'Office: 3D view of agents, tasks, routines, duties and dots');
  renderer.domElement.setAttribute('role', 'img');
  cleanups.push(() => {
    renderer.dispose();
    renderer.forceContextLoss();
  });

  const hud = el('div', { class: 'hud' });
  const hudStatus = el('div');
  const hudWorking = el('div', { class: 'working' });
  const hudCeos = el('div', { class: 'working ceos', hidden: true });
  const hudDots = el('div', { class: 'working dots', hidden: true });
  const hudDuties = el('div', { class: 'working duties', hidden: true });
  const views = el('div', { class: 'views' },
    el('button', { type: 'button', text: 'Busy zones', onclick: () => frameCamera('busy') }),
    el('button', { type: 'button', text: 'Whole office', onclick: () => frameCamera('all') }));
  const hudBody = el('div', { class: 'hud-body' }, hudStatus, hudCeos, hudDots, hudDuties, el('h2', { text: 'Working now' }), hudWorking, views, ui.menu());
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
  scene.fog = new THREE.Fog(PALETTE.sky, 70, 160);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 400);
  camera.position.set(0, 24, 30);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 8);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 4;
  controls.maxDistance = 120;
  controls.maxPolarAngle = Math.PI * 0.47;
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
    texture.anisotropy = 4;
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

  /** Lines of "code" that tile vertically; scrolled on the screens of whoever is working. */
  function codeTexture(seed) {
    const c = canvasTexture(256, 512, { repeat: true });
    const r = rng(seed);
    const { ctx } = c;
    ctx.fillStyle = '#2a221d';
    ctx.fillRect(0, 0, 256, 512);
    for (let y = 12; y < 512; y += 18) {
      let x = 12 + Math.floor(r() * 3) * 22;
      while (x < 230) {
        const w = 18 + r() * 60;
        ctx.fillStyle = CODE_COLORS[Math.floor(r() * CODE_COLORS.length)];
        ctx.globalAlpha = 0.85;
        ctx.fillRect(x, y, w, 8);
        x += w + 8;
        if (r() < 0.22) break;
      }
    }
    ctx.globalAlpha = 1;
    c.texture.repeat.set(1, 0.3);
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
    dotPedestalBase: keep(new THREE.CylinderGeometry(0.32, 0.38, 0.14, 20)),
    dotPedestalStem: keep(new THREE.CylinderGeometry(0.08, 0.11, 0.72, 16)),
    dotPedestalDish: keep(new THREE.CylinderGeometry(0.36, 0.24, 0.08, 20)),
    dotOrb: keep(new THREE.IcosahedronGeometry(0.28, 2)),
    dotOrbit: keep(new THREE.TorusGeometry(0.42, 0.024, 8, 28)),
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
    mote: keep(new THREE.PointsMaterial({ color: '#fff1d6', size: 0.07, transparent: true, opacity: 0.7, depthWrite: false })),
  };
  const carpetMap = carpetTexture();
  const carpets = CARPETS.map((c) => keep(new THREE.MeshStandardMaterial({ color: c, map: carpetMap, roughness: 1 })));
  const codeTextures = [41, 42, 43].map(codeTexture);
  const screensOn = codeTextures.map((map) => keep(new THREE.MeshBasicMaterial({ map })));

  const signalMaterials = Object.fromEntries(Object.entries(SIGNAL_STYLE)
    .map(([kind, style]) => [kind, keep(new THREE.MeshBasicMaterial({ color: style.color, toneMapped: false }))]));
  const signalHaloMaterials = Object.fromEntries(Object.entries(SIGNAL_STYLE)
    .map(([kind, style]) => [kind, keep(new THREE.MeshBasicMaterial({
      color: style.color, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    }))]));
  const dutyToneMaterials = {
    waiting: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.issues, toneMapped: false })),
    running: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.running, toneMapped: false })),
    active: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.ok, toneMapped: false })),
  };
  const dutyRingMaterials = {
    waiting: keep(new THREE.MeshBasicMaterial({
      color: STATUS_COLORS.issues, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    })),
    running: keep(new THREE.MeshBasicMaterial({
      color: STATUS_COLORS.running, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    })),
  };
  const dotToneMaterials = {
    waiting: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.issues, toneMapped: false })),
    running: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.running, toneMapped: false })),
    active: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.ok, toneMapped: false })),
    idle: std('#d8b07c', { roughness: 0.45, metalness: 0.15 }),
  };
  const dotOrbitMaterials = {
    waiting: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.issues, transparent: true, opacity: 0.8, toneMapped: false })),
    running: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.running, transparent: true, opacity: 0.8, toneMapped: false })),
    active: keep(new THREE.MeshBasicMaterial({ color: STATUS_COLORS.ok, transparent: true, opacity: 0.55, toneMapped: false })),
    idle: std('#b89b72', { roughness: 0.5 }),
  };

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
  /** Screen rectangles of every physical zone sign, so bubbles never overlap a zone name or count. */
  function projectSignRects(vw, vh) {
    const rects = [];
    for (const zone of zones.values()) {
      const m = zone.sign?.mesh;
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

  // ---- The room (floor, walls, windows, light shafts) -----------------------------------------------
  const floor = mesh(geo.plane, mat.floor, { shadow: false });
  floor.rotation.x = -Math.PI / 2;
  const backWall = mesh(unitBox, mat.wall, { shadow: false });
  const leftWall = mesh(unitBox, mat.wall, { shadow: false });
  const rightWall = mesh(unitBox, mat.wall, { shadow: false });
  const skirtBack = mesh(unitBox, mat.skirting, { shadow: false });
  const skirtLeft = mesh(unitBox, mat.skirting, { shadow: false });
  const skirtRight = mesh(unitBox, mat.skirting, { shadow: false });
  const windows = new THREE.Group();
  scene.add(floor, backWall, leftWall, rightWall, skirtBack, skirtLeft, skirtRight, windows);
  let shelf = null; // the bookshelf on the left wall, moved with it
  let dutyDesk = null; // the duties console on the left wall, moved with it
  let lounge = null; // the break corner, beside the zones (applyData places it)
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

  // Dot marker: a single sculpted pedestal + floating orb inside the Direction area.
  // Pulses while the dot is answering or any of its responsibilities is running or waiting for reply.
  const dotPlate = addLabel('plate', 22, 35, 70, { enabled: false });
  dotPlate.setPlate('Dots', 'ready');
  const dotMarker = {
    group: new THREE.Group(),
    orb: null,
    orbit: null,
    ring: null,
    pulse: dotPulseState([]),
  };
  {
    const wood = std('#6e533d', { roughness: 0.72 });
    const base = mesh(geo.dotPedestalBase, wood);
    base.position.y = 0.07;
    const stem = mesh(geo.dotPedestalStem, mat.metal);
    stem.position.y = 0.5;
    const dish = mesh(geo.dotPedestalDish, wood);
    dish.position.y = 0.88;
    const orb = mesh(geo.dotOrb, dotToneMaterials.idle, { shadow: true, receive: false });
    orb.position.y = 1.38;
    const orbit = decor(new THREE.Mesh(geo.dotOrbit, dotOrbitMaterials.idle));
    orbit.position.y = 1.38;
    orbit.rotation.x = Math.PI * 0.36;
    const ring = decor(new THREE.Mesh(geo.signalRing, dutyRingMaterials.running));
    ring.rotation.x = -Math.PI / 2;
    ring.scale.setScalar(0.55);
    ring.position.y = 0.93;
    ring.visible = false;
    dotPlate.sprite.position.set(0, 2.28, 0);
    dotMarker.orb = orb;
    dotMarker.orbit = orbit;
    dotMarker.ring = ring;
    dotMarker.group.add(base, stem, dish, orb, orbit, ring, dotPlate.sprite);
    dotMarker.group.position.set(2.8, 0, SUITE_D - 1.2);
    dotMarker.group.userData.pick = { type: 'dots' };
    dotMarker.group.visible = false;
    suite.add(dotMarker.group);
  }
  function updateDotMarker() {
    if (!state.dotsSupported) {
      dotMarker.pulse = dotPulseState([]);
      dotMarker.group.visible = false;
      dotPlate.enabled = false;
      return;
    }
    const pulse = dotPulseState(state.dots, { duties: state.duties, homeDuties: state.dotHomeDuties });
    dotMarker.pulse = pulse;
    dotMarker.group.visible = pulse.visible;
    dotPlate.enabled = pulse.visible;
    if (!pulse.visible) return;
    dotMarker.group.userData.pick = pulse.targetDotId ? { type: 'dot', id: pulse.targetDotId } : { type: 'dots' };
    dotMarker.orb.material = dotToneMaterials[pulse.tone] ?? dotToneMaterials.idle;
    dotMarker.orbit.material = dotOrbitMaterials[pulse.tone] ?? dotOrbitMaterials.idle;
    dotMarker.ring.visible = pulse.pulsing;
    if (pulse.pulsing) {
      dotMarker.ring.material = pulse.tone === 'waiting' ? dutyRingMaterials.waiting : dutyRingMaterials.running;
    }
    if (!pulse.pulsing || reducedMotion) {
      dotMarker.orb.position.y = 1.36;
      dotMarker.orb.scale.setScalar(1);
      dotMarker.orbit.position.y = 1.36;
      dotMarker.ring.scale.setScalar(0.55);
    }
    dotPlate.setPlate(pulse.label, pulse.subtitle);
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
    group.position.set(side * (room.w / 2 - 0.02), 4.1, z);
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

  /** Set the size of the room (see roomSize in logic.js) and move everything that depends on it. */
  function layoutRoom(w, d) {
    if (w === room.w && d === room.d && windows.children.length) return;
    room.w = w;
    room.d = d;
    // The floor runs on past the open front and sides of the room, so a framed view never shows its edge.
    floor.scale.set(w + 2 * FLOOR_APRON, d + FLOOR_APRON, 1);
    floor.position.set(0, 0, (d + FLOOR_APRON) / 2);
    floorTex.repeat.set((w + 2 * FLOOR_APRON) / 4, (d + FLOOR_APRON) / 4);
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
    if (dutyDesk) dutyDesk.position.x = -w / 2 + 0.9;
    if (wallReady) placeWall(w);
    sun.position.set(-w / 2 + 4, 26, d * 0.6);
    sun.target.position.set(0, 0, d * 0.45);
    Object.assign(sun.shadow.camera, { left: -w * 0.7, right: w / 2 + 2, top: d * 0.8, bottom: -d * 0.8, near: 1, far: 90 });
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

  // Clock and routine calendar.
  const clock = new THREE.Group();
  clock.position.set(CALENDAR.x, CALENDAR.y + CALENDAR.h / 2 + 1.5, BACK_Z + 0.02);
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
  const clockDisc = new THREE.Mesh(keep(new THREE.CircleGeometry(1.1, 32)),
    keep(new THREE.MeshStandardMaterial({ map: clockFace.texture, transparent: true })));
  clockDisc.position.z = 0.06;
  const handMaterial = std(PALETTE.ink);
  const hourHand = new THREE.Mesh(unitBox, handMaterial);
  hourHand.scale.set(0.08, 0.55, 0.02);
  const minuteHand = new THREE.Mesh(unitBox, handMaterial);
  minuteHand.scale.set(0.05, 0.85, 0.02);
  const hourPivot = new THREE.Group();
  const minutePivot = new THREE.Group();
  hourHand.position.y = 0.25;
  minuteHand.position.y = 0.4;
  hourPivot.add(hourHand);
  minutePivot.add(minuteHand);
  hourPivot.position.z = 0.09;
  minutePivot.position.z = 0.1;
  clock.add(clockDisc, hourPivot, minutePivot);
  clock.userData.pick = { type: 'routines' };
  scene.add(clock);

  const calendarTexture = canvasTexture(900, 360);
  const calendar = mesh(geo.plane, keep(new THREE.MeshStandardMaterial({ map: calendarTexture.texture, roughness: 0.6 })), { shadow: false });
  calendar.scale.set(CALENDAR.w, CALENDAR.h, 1);
  calendar.position.set(CALENDAR.x, CALENDAR.y, BACK_Z + 0.03);
  calendar.userData.pick = { type: 'routines' };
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
  const rack = furniture('runs', 'Runs', 'history of agents and routines', 19.5, BACK_Z + 0.8, 0, (g) => {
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
  shelf = furniture('memory', 'Memory', 'notes for the agents', -room.w / 2 + 0.6, 11, Math.PI / 2, (g) => {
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

  // Duties: a modest side console along the left wall, holding one small marker per active duty.
  const dutyPlate = addLabel('plate', 22, 30, 70);
  dutyPlate.setPlate('Duties', 'ongoing goals');
  const dutyMarkersGroup = new THREE.Group();
  const dutyMarkers = new Map(); // duty id -> {group, beacon, ring, item, phase}
  {
    dutyDesk = new THREE.Group();
    const wood = std('#b08560');
    dutyDesk.add(
      box(4.4, 0.06, 0.9, mat.deskTop, 0, 0.78, 0),
      box(4.4, 0.12, 0.06, wood, 0, 0.87, -0.42),
    );
    for (const [lx, lz] of [[-2.05, -0.36], [2.05, -0.36], [-2.05, 0.36], [2.05, 0.36]]) {
      const leg = mesh(geo.deskLeg, mat.metal);
      leg.position.set(lx, 0.39, lz);
      dutyDesk.add(leg);
    }
    dutyDesk.position.set(-room.w / 2 + 0.9, 0, 5.4);
    dutyDesk.rotation.y = Math.PI / 2;
    dutyDesk.userData.pick = { type: 'duties' };
    dutyPlate.sprite.position.set(0, 2.55, 0);
    dutyDesk.add(dutyPlate.sprite, dutyMarkersGroup);
    scene.add(dutyDesk);
  }
  const dutyPlinthMat = std('#b08560');
  const dutyCardMat = std('#fbf7f0', { roughness: 0.9 });
  function makeDutyMarker(item) {
    const group = new THREE.Group();
    const plinth = box(0.32, 0.05, 0.28, dutyPlinthMat, 0, 0.025, 0);
    const card = box(0.28, 0.2, 0.03, dutyCardMat, 0, 0.14, -0.05);
    card.rotation.x = -0.22;
    const stripe = box(0.2, 0.025, 0.034, mat.dark, 0, 0.16, -0.05);
    stripe.rotation.x = -0.22;
    const beacon = new THREE.Mesh(geo.mark, dutyToneMaterials[item.tone] ?? dutyToneMaterials.active);
    beacon.scale.setScalar(0.36);
    beacon.position.set(0, 0.42, 0);
    const ring = decor(new THREE.Mesh(geo.signalRing, dutyRingMaterials.waiting));
    ring.rotation.x = -Math.PI / 2;
    ring.scale.setScalar(0.26);
    ring.position.set(0, 0.055, 0);
    ring.visible = false;
    group.add(plinth, card, stripe, beacon, ring);
    group.userData.pick = { type: 'duty', id: item.id };
    return { group, beacon, ring, item, phase: (hashOf(item.id) % 100) / 16 };
  }
  function updateDutyMarkers() {
    const supported = state.dutiesSupported;
    dutyDesk.visible = supported;
    dutyPlate.enabled = supported;
    if (!supported) return;
    const { items, hidden } = selectSceneDuties(state.duties, { max: MAX_DUTY_MARKERS });
    const keptIds = new Set(items.map((item) => item.id));
    for (const [id, marker] of [...dutyMarkers]) {
      if (!keptIds.has(id)) {
        dutyMarkersGroup.remove(marker.group);
        dutyMarkers.delete(id);
      }
    }
    const step = 0.5;
    const startX = -((items.length - 1) * step) / 2;
    items.forEach((item, index) => {
      let marker = dutyMarkers.get(item.id);
      if (!marker) {
        marker = makeDutyMarker(item);
        dutyMarkersGroup.add(marker.group);
        dutyMarkers.set(item.id, marker);
      }
      marker.item = item;
      marker.group.position.set(startX + index * step, 0.81, 0.04);
      marker.beacon.material = dutyToneMaterials[item.tone] ?? dutyToneMaterials.active;
      marker.beacon.position.y = item.pulsing ? 0.44 : 0.38;
      marker.ring.visible = item.pulsing;
      if (item.pulsing) marker.ring.material = dutyRingMaterials[item.tone] ?? dutyRingMaterials.waiting;
      if (reducedMotion) {
        marker.ring.scale.setScalar(0.26);
        marker.beacon.rotation.y = 0;
      }
    });
    const waitingCount = items.filter((item) => item.status.waiting).length;
    dutyPlate.setPlate('Duties', waitingCount
      ? `${waitingCount} waiting`
      : items.length
        ? `${items.length} active${hidden ? ` (+${hidden})` : ''}`
        : 'ongoing goals');
  }

  // A break bay: rectangular rug matching the zone grid, sofa, armchair, coffee table, coffee counter and plant. Pure decoration.
  lounge = new THREE.Group();
  {
    const fabric = std('#b7a089');
    const cushion = std('#c9b49c');
    const wood = std('#a77d58');
    const rug = mesh(geo.plane, std('#dccab0'), { shadow: false });
    rug.rotation.x = -Math.PI / 2;
    rug.scale.set(9.4, 5.2, 1);
    rug.position.y = 0.012;
    lounge.add(rug);
    // Sofa on the back-left of the rug.
    lounge.add(box(3.4, 0.45, 1.0, fabric, -0.9, 0.225, -1.15), box(3.4, 0.75, 0.3, fabric, -0.9, 0.6, -1.6));
    lounge.add(box(0.3, 0.6, 1.0, fabric, -2.55, 0.45, -1.15), box(0.3, 0.6, 1.0, fabric, 0.75, 0.45, -1.15));
    lounge.add(box(1.48, 0.12, 0.85, cushion, -1.68, 0.5, -1.1), box(1.48, 0.12, 0.85, cushion, -0.12, 0.5, -1.1));
    // Coffee table with mug in front of the sofa.
    lounge.add(box(1.9, 0.08, 0.95, wood, -0.9, 0.42, 0.7),
      box(0.08, 0.38, 0.08, wood, -1.75, 0.19, 0.32), box(0.08, 0.38, 0.08, wood, -0.05, 0.19, 0.32),
      box(0.08, 0.38, 0.08, wood, -1.75, 0.19, 1.08), box(0.08, 0.38, 0.08, wood, -0.05, 0.19, 1.08));
    const cup = mesh(geo.mug, mat.mug, { shadow: false });
    cup.position.set(-0.5, 0.51, 0.65);
    lounge.add(cup);
    // Side armchair facing the coffee table, balancing the right half of the bay.
    const chair = new THREE.Group();
    chair.position.set(2.4, 0, 0.75);
    chair.rotation.y = -Math.PI / 2;
    chair.add(
      box(1.15, 0.42, 0.95, fabric, 0, 0.21, 0),
      box(1.15, 0.72, 0.26, fabric, 0, 0.57, -0.4),
      box(0.22, 0.58, 0.95, fabric, -0.58, 0.43, 0),
      box(0.22, 0.58, 0.95, fabric, 0.58, 0.43, 0),
      box(0.95, 0.12, 0.8, cushion, 0, 0.47, 0.05),
    );
    lounge.add(chair);
    // Counter with the coffee machine, tucked neatly onto the back-right of the rug.
    lounge.add(box(1.6, 0.9, 0.68, std('#d8c7af'), 2.65, 0.45, -1.2), box(0.45, 0.55, 0.4, mat.dark, 2.55, 1.18, -1.25));
    const counterCup = mesh(geo.mug, mat.mug, { shadow: false });
    counterCup.position.set(3.05, 0.99, -1.15);
    lounge.add(counterCup);
    addPlant(lounge, -3.75, 0.85, 61);
    lounge.traverse((m) => { m.raycast = () => {}; });
    scene.add(lounge);
  }

  /** Place the wall furniture for a room `w` wide (wallLayout) and remember the board size. */
  let postitsPerRow = 6;
  function placeWall(w) {
    const l = wallLayout(w, { reserveRight: SUITE_W, calendarW: 7.2, gap: 1.0 });
    BOARD.x = l.board.x;
    BOARD.w = l.board.w;
    BOARD.h = l.board.h;
    BOARD.y = l.board.y;
    postitsPerRow = l.perRow;
    boardFrame.scale.set(BOARD.w + 0.3, BOARD.h + 0.3, 0.06);
    boardFrame.position.set(BOARD.x, BOARD.y, BACK_Z + 0.03);
    boardFace.scale.set(BOARD.w, BOARD.h, 1);
    boardFace.position.set(BOARD.x, BOARD.y, BACK_Z + 0.065);
    CALENDAR.x = l.calendar.x;
    CALENDAR.w = l.calendar.w;
    calendar.scale.set(CALENDAR.w, CALENDAR.h, 1);
    calendar.position.x = CALENDAR.x;
    clock.position.x = CALENDAR.x;
    cabinet.position.x = l.cabinet.x;
    rack.position.x = l.rack.x;
  }
  wallReady = true;
  placeWall(room.w);

  // ---- Zones, desks and people ------------------------------------------------------------
  const zones = new Map(); // key -> {key, name, order, group, rug, sign, desks, seats, depth}
  const people = new Map(); // run id -> person

  function makeDesk(index) {
    const group = new THREE.Group();
    const col = index % 2;
    const row = Math.floor(index / 2);
    group.position.set(col ? 2.3 : -2.3, 0, ZONE_HEAD + 0.9 + row * ZONE_ROW_D);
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
    const keyboard = mesh(geo.keyboard, mat.keyboard, { shadow: false });
    keyboard.position.set(0, 0.8, 0.2);
    const mouse = mesh(geo.mouse, mat.keyboard, { shadow: false });
    mouse.rotation.x = Math.PI / 2;
    mouse.position.set(0.4, 0.795, 0.2);
    const mug = mesh(geo.mug, mat.mug, { shadow: false });
    mug.position.set(-0.65, 0.84, 0.05);
    const handle = mesh(geo.mugHandle, mat.mug, { shadow: false });
    handle.position.set(-0.61, 0.84, 0.05);
    group.add(base, neck, bezel, screen, keyboard, mouse, mug, handle);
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
    return { group, screen, chair, index, col, runId: null };
  }

  function setDeskScreen(desk, working, variant) {
    desk.screen.material = working ? screensOn[variant % screensOn.length] : mat.screenOff;
  }
  function setDeskChair(desk, state) {
    // Seated: tucked in. Empty: slightly out.
    if (state === 'working') desk.chair.position.set(0, 0, 0.8);
    else desk.chair.position.set(0, 0, 1.0);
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
  }

  /**
   * The zone's sign: a physical plate on the front of the back screen (a plane, not a billboard),
   * readable up close. The name is the big text; only the "N working" pill is coloured.
   */
  function makeZoneSign() {
    const c = canvasTexture(1640, 240);
    const material = keep(new THREE.MeshBasicMaterial({ map: c.texture, toneMapped: false }));
    const plane = new THREE.Mesh(geo.plane, material);
    plane.scale.set(ZONE_SIGN.w, ZONE_SIGN.h, 1);
    plane.position.set(0, ZONE_SIGN.y, 0.35 + 0.05 + 0.012);
    plane.raycast = () => {};
    let last = '';
    const { ctx } = c;
    const measure = (text, size, weight = 'bold') => {
      ctx.font = `${weight} ${size}px system-ui, sans-serif`;
      return ctx.measureText(text).width;
    };
    return {
      mesh: plane,
      setSign(name, working, open) {
        const key = `${name}|${working}|${open}`;
        if (key === last) return;
        last = key;
        const accent = working ? STATUS_COLORS.running : '#b3a693';
        ctx.clearRect(0, 0, 1640, 240);
        roundRect(ctx, 6, 6, 1628, 228, 36);
        ctx.fillStyle = PALETTE.paper;
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = PALETTE.line;
        ctx.stroke();
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        // Right side: the pill sized to its text, then the open count; the name gets what is left.
        const pillText = `${working} working`;
        const pill = fitPill(measure(pillText, 80), { pad: 36 });
        const openText = `${open} open`;
        const openW = measure(openText, 56, 'normal');
        const right = 1640 - 48;
        const pillX = right - pill.width;
        const openX = pillX - 36 - openW;
        const nameMax = openX - 48 - 56;
        const { px } = fitFontSize((t, size) => measure(t, size), name, nameMax, 130, 56);
        ctx.font = `bold ${px}px system-ui, sans-serif`;
        ctx.fillStyle = PALETTE.ink;
        ctx.fillText(wrapLines(ctx, name, nameMax, 1)[0] ?? '', 56, 124);
        ctx.font = '56px system-ui, sans-serif';
        ctx.fillStyle = PALETTE.inkSoft;
        ctx.fillText(openText, openX, 126);
        roundRect(ctx, pillX, 60, pill.width, 120, 60);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.font = 'bold 80px system-ui, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(pillText, pillX + pill.textX, 124);
        c.texture.needsUpdate = true;
      },
    };
  }

  function makeZone(key, name) {
    const group = new THREE.Group();
    const rug = mesh(geo.plane, carpets[hashOf(key) % carpets.length], { shadow: false });
    rug.rotation.x = -Math.PI / 2;
    group.add(rug);
    // A low screen at the back of the zone separates it from the next one.
    const divider = mesh(unitBox, mat.divider);
    divider.scale.set(ZONE_W - 1.2, 1.8, 0.1);
    divider.position.set(0, 0.9, 0.35);
    const trim = mesh(unitBox, mat.trim, { shadow: false });
    trim.scale.set(ZONE_W - 1.1, 0.06, 0.14);
    trim.position.set(0, 1.8, 0.35);
    group.add(divider, trim);
    addPlant(group, -ZONE_W / 2 + 0.7, 0.9, hashOf(key));
    addLamp(group, ZONE_W / 2 - 0.7, 0.9);
    const sign = makeZoneSign();
    group.add(sign.mesh);
    scene.add(group);
    return { key, name, group, rug, sign, desks: [], seats: new Map(), depth: 0 };
  }

  /** Give the zone `count` desks (two columns, rows towards the front) and size its rug. */
  function sizeZone(zone, count) {
    while (zone.desks.length < count) {
      const desk = makeDesk(zone.desks.length);
      zone.group.add(desk.group);
      zone.desks.push(desk);
    }
    while (zone.desks.length > count) {
      const desk = zone.desks.pop();
      zone.group.remove(desk.group);
    }
    zone.depth = ZONE_HEAD + (count / 2) * ZONE_ROW_D + 0.6;
    zone.rug.scale.set(ZONE_W - 0.2, zone.depth, 1);
    zone.rug.position.set(0, 0.01, zone.depth / 2);
  }

  function removeZone(zone) {
    for (const [id, person] of [...people]) if (person.zoneKey === zone.key) removePerson(id);
    for (let i = plants.length - 1; i >= 0; i -= 1) if (plants[i].parent === zone.group) plants.splice(i, 1);
    freeMaterial(zone.sign.mesh.material);
    scene.remove(zone.group);
    zones.delete(zone.key);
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
    model.scale.setScalar(0.85);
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

    return { group, body, headPivot, arms, legs };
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

  let hoveredPersonId = null;
  function syncPersonLabel(person) {
    const active = Boolean(person.signal);
    const hovered = person.id === hoveredPersonId;
    person.label.enabled = active || hovered;
    person.label.priority = active ? signalPriority(person.signal) : (hovered ? 110 : 20);
  }
  function setHoveredPerson(id) {
    if (id === hoveredPersonId) return;
    const prev = hoveredPersonId !== null ? people.get(hoveredPersonId) : null;
    hoveredPersonId = id;
    if (prev) syncPersonLabel(prev);
    const next = id !== null ? people.get(id) : null;
    if (next) syncPersonLabel(next);
  }

  function makePerson(p) {
    const { run } = p;
    const figure = makeFigure(appearanceOf(run, p.n, p.count), run.id);
    const { group } = figure;
    const halo = makeHalo();
    group.add(halo);
    const signalHalo = decor(new THREE.Mesh(geo.signalRing, signalHaloMaterials.question));
    signalHalo.rotation.x = -Math.PI / 2;
    signalHalo.position.set(0, 0.045, 0.08);
    signalHalo.visible = false;
    group.add(signalHalo);
    // Compact bubble over the head: shown on hover or while signalling (question, blocked, note); always clear of zone signs.
    const label = addLabel('bubble', 44, 20, 110, { enabled: false, avoidSigns: true });
    label.sprite.position.set(0, 2.0, 0);
    group.add(label.sprite);
    // A floating gem above the raised hand while the agent asks, is blocked or leaves a note (run events).
    const mark = decor(new THREE.Mesh(geo.mark, signalMaterials.question));
    mark.visible = false;
    mark.position.set(0.42, MARK_Y, 0);
    group.add(mark);
    group.userData.pick = { type: 'run', id: run.id };
    return {
      id: run.id, ...figure, label, halo, signalHalo, mark, signal: null, run, p, state: null, desk: null, zoneKey: '', zoneName: '',
      phase: (hashOf(run.id) % 100) / 16, variant: hashOf(run.id),
    };
  }

  /** Show (or clear) what a person is signalling: the gem, floor ring, raised hand and bubble priority. */
  function setSignal(person, signal) {
    person.signal = signal ?? null;
    const urgent = Boolean(signal) && signal.kind !== 'note';
    person.mark.visible = Boolean(signal);
    person.signalHalo.visible = urgent;
    if (signal) {
      person.mark.material = signalMaterials[signal.kind];
      person.signalHalo.material = signalHaloMaterials[signal.kind];
    }
    syncPersonLabel(person);
    if (reducedMotion || urgent) {
      // Set the raised hand immediately (the animation loop waves it smoothly when motion is enabled).
      person.body.position.y = urgent ? -0.28 : -0.34;
      person.arms[1].shoulder.rotation.x = urgent ? 3.05 : 0.5;
      person.arms[1].shoulder.rotation.z = urgent ? 0.62 : 0;
      person.arms[1].elbow.rotation.x = urgent ? 0.04 : 1.0;
      person.arms[1].elbow.rotation.z = 0;
    }
  }

  function removePerson(runId) {
    const person = people.get(runId);
    if (!person) return;
    person.group.parent?.remove(person.group);
    removeLabel(person.label);
    if (person.desk) {
      person.desk.runId = null;
      setDeskScreen(person.desk, false, 0);
      setDeskChair(person.desk, null);
    }
    people.delete(runId);
  }

  /** Everybody drawn is working: seated at the desk, typing (the animation loop moves the limbs). */
  function poseFor(person) {
    const { desk } = person;
    person.body.position.y = -0.34;
    for (const leg of person.legs) {
      leg.hip.rotation.x = Math.PI / 2;
      leg.knee.rotation.x = -Math.PI / 2;
    }
    for (const arm of person.arms) {
      arm.shoulder.rotation.x = 0.5;
      arm.elbow.rotation.x = 1.0;
    }
    person.group.position.set(0, 0, 0.72);
    person.group.rotation.y = 0;
    person.body.rotation.set(0, 0, 0);
    person.headPivot.rotation.set(0, 0, 0);
    setDeskScreen(desk, true, person.variant);
    setDeskChair(desk, 'working');
  }

  /** Label texts that change with time (elapsed, "n min ago"); cheap, called every second. */
  function refreshPersonText(person, now) {
    const { run } = person;
    const where = run.repo || person.zoneName;
    const style = person.signal ? SIGNAL_STYLE[person.signal.kind] : null;
    const urgent = Boolean(style) && person.signal.kind !== 'note';
    person.label.setBubble(`${person.p.label} · ${where}`, style
      ? `${style.mark} ${person.signal.message}`
      : `${formatElapsed(now - parseTime(run.started_at))} · working`, style ? style.color : STATUS_COLORS.running,
    urgent, style?.ink ?? null);
  }

  function updatePerson(person, p, zone, now) {
    person.p = p;
    person.run = p.run;
    person.zoneName = zone.name;
    if (person.state !== p.state) poseFor(person);
    person.state = p.state;
    refreshPersonText(person, now);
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
    f.body.position.y = seated ? -0.34 : 0;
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
    for (const person of people.values()) person.halo.visible = ids.has(person.id);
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
    ctx.fillText(wrapLines(ctx, `${task.project}${task.assignee ? ` · ${task.assignee}` : ''}`, 228, 1)[0] ?? '', 14, 222);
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
    COLUMNS.forEach(([status], col) => {
      const list = byStatus[status].slice().sort((a, b) => (status === 'done'
        ? String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))
        : (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1)
          || String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))));
      list.slice(0, postitsPerRow * 3).forEach((task, i) => {
        const x = BOARD.x - BOARD.w / 2 + col * colW + 0.75 + (i % postitsPerRow) * 1.1;
        const y = BOARD.y + BOARD.h / 2 - 1.15 - Math.floor(i / postitsPerRow) * 1.2;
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
      const key = `${task.title}|${task.priority}|${project}|${task.assignee}|${isTaskStale(task)}`;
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

  // ---- Routines calendar ------------------------------------------------------------------
  let calendarKey = '';
  function updateCalendar(routines) {
    const key = JSON.stringify(routines.map((r) => [r.name, r.enabled, r.running, r.next_run, r.last?.status]));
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
    ctx.fillText('Routines · next runs', 20, 28);
    ctx.textBaseline = 'top';
    const sorted = routines.slice().sort((a, b) => String(a.next_run ?? '~').localeCompare(String(b.next_run ?? '~')));
    if (!sorted.length) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '26px system-ui, sans-serif';
      ctx.fillText('No routines in the configuration.', 20, 80);
    }
    sorted.slice(0, 6).forEach((r, i) => {
      const y = 72 + i * 46;
      ctx.fillStyle = r.running ? STATUS_COLORS.running : (STATUS_COLORS[r.last?.status] ?? '#d1d5db');
      ctx.beginPath();
      ctx.arc(30, y + 15, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = PALETTE.ink;
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(wrapLines(ctx, r.name, 380, 1)[0] ?? '', 52, y);
      ctx.font = '24px system-ui, sans-serif';
      ctx.fillStyle = PALETTE.inkSoft;
      const when = r.running ? 'running now' : !r.enabled ? 'disabled' : r.next_run ? new Date(r.next_run).toLocaleString([], {
        weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      }) : r.schedule;
      ctx.fillText(wrapLines(ctx, when, 430, 1)[0] ?? '', 450, y + 2);
    });
    if (sorted.length > 6) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '22px system-ui, sans-serif';
      ctx.fillText(`+${sorted.length - 6} more (click)`, 20, 334);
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
      margin: 0.2,
    });
    flyTo(f.position, f.target, instant);
  }

  function focusPerson(id) {
    const person = people.get(id);
    if (!person) return;
    scene.updateMatrixWorld(true);
    const at = new THREE.Vector3();
    person.group.getWorldPosition(at);
    at.y = 1.2;
    flyTo({ x: at.x, y: at.y + 3.2, z: at.z + 6.5 }, at);
    ui.open('run', id);
  }

  function focusCeo(session) {
    const f = ceos.get(session);
    if (!f) return;
    scene.updateMatrixWorld(true);
    const at = new THREE.Vector3();
    f.group.getWorldPosition(at);
    at.y = 1.2;
    flyTo({ x: at.x - 5.5, y: at.y + 3.4, z: at.z + 6.5 }, at);
    ui.open('ceo', session);
  }

  // ---- Applying data -----------------------------------------------------------------------
  const state = {
    tasks: [], runs: [], routines: [], duties: [], dots: [], dotHomeDuties: new Map(), projects: [], presence: [], events: [],
    tasksError: null, dutiesError: null, dotsError: null,
    dutiesSupported: ui.isDutiesSupported ? ui.isDutiesSupported() : true,
    dotsSupported: ui.isDotsSupported ? ui.isDotsSupported() : true,
    updated: null, error: null, hiddenZones: 0,
  };
  const MAX_EVENTS = 400; // the latest run events kept for signalsOf

  function applyData() {
    const { tasks, runs, routines } = state;
    const now = Date.now();
    const signals = signalsOf(state.events, now);
    // Zones: one per repository in the run history and per routine project (planZones), in a stable
    // order, whether anybody works there or not. Tasks only add to the open count of the sign.
    const projectNames = projectNamesOf(state.projects);
    const plan = planZones({ runs, routines, sticky: [...zones.values()].map((z) => z.name), max: MAX_ZONES, projectNames });
    state.hiddenZones = plan.hidden;
    const info = new Map(plan.zones.map((z) => [z.key, { key: z.key, name: z.name, working: 0, open: 0, people: [] }]));
    for (const task of tasks) {
      const z = info.get(projectNameOf(task.project, projectNames, task.project_name).toLowerCase());
      if (z && task.status !== 'done') z.open += 1;
    }
    const routineProject = new Map(routines.map((r) => [r.name, projectNameOf(r.project, projectNames, r.project_name)]));
    for (const p of selectPeople(runs)) {
      const z = info.get(zoneNameOf(p.run, routineProject, projectNames).toLowerCase());
      if (!z) continue;
      z.people.push(p);
      if (p.state === 'working') z.working += 1;
    }
    const kept = [...info.values()];
    const keptKeys = new Set(kept.map((z) => z.key));
    for (const zone of [...zones.values()]) if (!keptKeys.has(zone.key)) removeZone(zone);
    for (const z of kept) if (!zones.has(z.key)) zones.set(z.key, makeZone(z.key, z.name));

    // Desks: everybody drawn has their own, kept between updates; the zone grows with its people.
    const shown = new Map(); // run id -> {p, zone}
    for (const z of kept) {
      const zone = zones.get(z.key);
      const seated = z.people.slice(0, MAX_DESKS);
      const { seats, count } = assignSeats(zone.seats, seated.map((p) => p.run.id));
      zone.seats = seats;
      sizeZone(zone, Math.max(count, zone.desks.length)); // a zone never shrinks: nothing moves when somebody leaves
      for (const p of seated) shown.set(p.run.id, { p, zone });
      zone.sign.setSign(z.name, z.working, z.open);
    }
    for (const [id, person] of [...people]) {
      const target = shown.get(id);
      if (!target || person.zoneKey !== target.zone.key || person.desk !== target.zone.desks[target.zone.seats.get(id)]) removePerson(id);
    }
    for (const [id, { p, zone }] of shown) {
      let person = people.get(id);
      if (!person) {
        const desk = zone.desks[zone.seats.get(id)];
        if (!desk) continue;
        person = makePerson(p);
        person.zoneKey = zone.key;
        person.desk = desk;
        desk.runId = id;
        desk.group.add(person.group);
        people.set(id, person);
      }
      updatePerson(person, p, zone, now);
      setSignal(person, signals.get(id));
      refreshPersonText(person, now);
    }

    // Layout: zones in rows, the room grows to fit them.
    // Two zones per row (one on a portrait screen): a deeper, narrower floor fills a screen better
    // than one long row.
    const perRow = camera.aspect < 0.9 ? 1 : 2;
    const zoneGap = perRow > 1 ? 2.4 : 1.5;
    const rowWidth = ZONE_W * perRow + (perRow - 1) * zoneGap;
    const placed = layoutZones(kept.map((z) => ({ key: z.key, width: ZONE_W, depth: zones.get(z.key).depth })),
      { startZ: ZONES_START_Z, gap: zoneGap, maxRowWidth: rowWidth });
    const size = roomSize(placed);
    layoutRoom(size.w, size.d);
    // On landscape screens align the zone block under the whiteboard-to-CEO-office focal span so no
    // empty corridor opens under the executive office.
    const focalCenter = (BOARD.x - BOARD.w / 2 + size.w / 2) / 2 + 0.1;
    const maxShift = Math.max(0, size.w / 2 - rowWidth / 2 - 1.5);
    const zoneShiftX = perRow > 1 ? Math.max(-maxShift, Math.min(maxShift, focalCenter)) : 0;
    const oddLastRow = perRow > 1 && kept.length > 0 && kept.length % perRow === 1;
    kept.forEach((z, idx) => {
      const zone = zones.get(z.key);
      const at = placed.positions.get(z.key);
      // When an odd last row has a companion break bay, align the lone zone to column 1 so the grid stays square.
      const x = oddLastRow && idx === kept.length - 1 ? -rowWidth / 2 + ZONE_W / 2 : at.x;
      zone.group.position.set(x + zoneShiftX, 0, at.z);
    });
    // Place the break bay in column 2 beside an odd last row on desktop so it integrates cleanly into
    // the 2-column grid (directly under the second column); hidden on even grids and on portrait.
    lounge.visible = oddLastRow;
    if (lounge.visible) {
      const lastZone = kept[kept.length - 1];
      const lastPos = placed.positions.get(lastZone.key);
      const lastDepth = zones.get(lastZone.key).depth;
      lounge.position.set(zoneShiftX + rowWidth / 2 - ZONE_W / 2, 0, lastPos.z + lastDepth / 2);
    }
    updateFrames(kept);

    updatePostits(tasks, projectNames);
    updateCalendar(routines);
    updateDutyMarkers();
    updateDotMarker();
    applyCeos();
    updateHud();
  }

  /** The boxes the camera can frame: the zones with people (or all zones), and the whole room. */
  function updateFrames(kept) {
    const zoneBox = (z) => {
      const zone = zones.get(z.key);
      const { x, z: zz } = zone.group.position;
      return {
        minX: x - ZONE_W / 2,
        maxX: x + ZONE_W / 2,
        minZ: zz,
        maxZ: zz + zone.depth,
        height: 2.6,
      };
    };
    const unionOf = (boxes) => ({
      minX: Math.min(...boxes.map((b) => b.minX)),
      maxX: Math.max(...boxes.map((b) => b.maxX)),
      minZ: Math.min(...boxes.map((b) => b.minZ)),
      maxZ: Math.max(...boxes.map((b) => b.maxZ)),
      height: 3.4,
    });
    const busy = kept.filter((z) => z.people.length);
    if (busy.length) {
      // Pass each busy zone, the back wall (board to rack) and the CEO suite separately so empty
      // floor in front of the whiteboard never pushes the camera back.
      const zoneBoxes = busy.map(zoneBox);
      const extras = [
        { minX: BOARD.x - BOARD.w / 2, maxX: room.w / 2 - SUITE_W, minZ: BACK_Z, maxZ: 1.2, height: BOARD_TOP },
        { minX: room.w / 2 - SUITE_W, maxX: room.w / 2, minZ: BACK_Z, maxZ: SUITE_D, height: 4.5 },
      ];
      if (lounge.visible) {
        extras.push({
          minX: lounge.position.x - 4.7, maxX: lounge.position.x + 4.7, minZ: lounge.position.z - 2.6, maxZ: lounge.position.z + 2.6, height: 1.4,
        });
      }
      frames.busy = [...zoneBoxes, ...extras];
      const u = unionOf(zoneBoxes);
      frames.busyPortrait = [u, { minX: u.minX, maxX: u.maxX, minZ: BACK_Z, maxZ: BACK_Z, height: WALL_H }];
    } else {
      frames.busy = null;
      frames.busyPortrait = null;
    }
    // The whole room: floor and the three walls (8 high, 0.4 thick); the executive office is inside it.
    frames.all = wholeBox(room, { wallH: WALL_H });
    // At load: the zones with people, or the whole room if nobody works. Later, only while nobody has
    // moved the camera and what it shows (the view or its box) changes.
    const view = frames.busy ? initialView(busy.length) : 'all';
    const key = `${view}${JSON.stringify(frames[view])}`;
    if (key !== framedKey && (!framedKey || !userMoved)) {
      frameCamera(view, !framedKey);
      framedKey = key;
    }
  }

  // ---- HUD ---------------------------------------------------------------------------------
  const timeSpans = new Map(); // run id -> span with the elapsed time in the "working now" list

  function updateHud() {
    const working = [...people.values()].filter((person) => person.state === 'working')
      .sort((a, b) => parseTime(a.run.started_at) - parseTime(b.run.started_at));
    const open = state.tasks.filter((t) => t.status !== 'done').length;
    const stale = state.tasks.filter((t) => isTaskStale(t)).length;
    const running = state.runs.filter((r) => r.status === 'running' && !r.dry_run).length;
    const sceneDuties = state.dutiesSupported ? selectSceneDuties(state.duties, { max: state.duties.length || MAX_DUTY_MARKERS }).items : [];
    const activeDuties = sceneDuties.length;
    const waitingDuties = sceneDuties.filter((item) => item.status.waiting);
    const attentionDuties = sceneDuties.filter((item) => item.pulsing);
    const dutyPart = state.dutiesSupported
      ? ` · ${activeDuties} active dut${activeDuties === 1 ? 'y' : 'ies'}${waitingDuties.length ? ` (${waitingDuties.length} waiting)` : ''}`
      : '';
    const legend = Object.entries(STATUS_COLORS).filter(([s]) => s !== 'skipped').map(([status, color]) => {
      const dot = el('span', { class: 'dot', 'aria-hidden': 'true' });
      dot.style.background = color;
      return el('span', {}, dot, STATUS_TEXT[status]);
    });
    hudStatus.replaceChildren(...presentChildren([
      el('div', { text: `${running} working · ${open} open task${open === 1 ? '' : 's'} · ${stale} stale · ${state.routines.length} routine${state.routines.length === 1 ? '' : 's'}${dutyPart}` }),
      state.hiddenZones ? el('div', { text: `${state.hiddenZones} more project(s) not shown` }) : null,
      state.tasksError ? el('div', { text: `Tasks: ${state.tasksError}` }) : null,
      state.dutiesError ? el('div', { text: `Duties: ${state.dutiesError}` }) : null,
      state.dotsError ? el('div', { text: `Dots: ${state.dotsError}` }) : null,
      el('div', { text: state.error ? `Update failed: ${state.error}` : `Updated ${state.updated ? state.updated.toLocaleTimeString() : '…'}` }),
      el('div', { class: 'legend' }, legend),
      el('div', { class: 'hint', text: 'Drag to orbit · scroll to zoom · hover or click any item.' }),
    ]));
    const pulse = dotMarker.pulse;
    hudDots.hidden = !(state.dotsSupported && pulse.visible && pulse.pulsing);
    hudDots.replaceChildren(...presentChildren(hudDots.hidden ? [] : [
      (() => {
        const dot = el('span', { class: 'dot', 'aria-hidden': 'true' });
        dot.style.background = pulse.tone === 'waiting' ? STATUS_COLORS.issues : STATUS_COLORS.running;
        const mark = pulse.tone === 'waiting'
          ? el('span', { class: 'signal', text: '?', title: pulse.subtitle })
          : el('span', { class: 'time', text: pulse.subtitle });
        if (pulse.tone === 'waiting') mark.style.color = STATUS_COLORS.issues;
        return el('button', {
          type: 'button',
          class: 'who',
          onclick: () => (pulse.targetDotId ? ui.open('dot', pulse.targetDotId) : ui.open('dots')),
        }, dot, el('span', { text: truncate(pulse.label, 26) }), mark);
      })(),
    ]));
    hudDuties.hidden = !attentionDuties.length;
    hudDuties.replaceChildren(...presentChildren(attentionDuties.map((item) => {
      const dot = el('span', { class: 'dot', 'aria-hidden': 'true' });
      dot.style.background = item.tone === 'waiting' ? STATUS_COLORS.issues : STATUS_COLORS.running;
      const mark = item.tone === 'waiting'
        ? el('span', { class: 'signal', text: '?', title: 'Waiting for reply' })
        : el('span', { class: 'time', text: 'running' });
      if (item.tone === 'waiting') mark.style.color = STATUS_COLORS.issues;
      return el('button', {
        type: 'button',
        class: 'who',
        onclick: () => ui.open('duty', item.id),
      }, dot, el('span', { text: `Duty · ${truncate(item.title, 26)}` }), mark);
    })));
    hudCeos.hidden = !ceoList.length;
    hudCeos.replaceChildren(...presentChildren([
      ...ceoList.map((c) => {
        const dot = el('span', { class: 'dot', 'aria-hidden': 'true' });
        dot.style.background = c.state === 'busy' ? STATUS_COLORS.running : STATUS_COLORS.skipped;
        return el('button', {
          type: 'button',
          class: 'who ceo',
          onclick: () => focusCeo(c.session),
          onmouseenter: () => setHighlight(c.session),
          onmouseleave: () => setHighlight(null),
          onfocus: () => setHighlight(c.session),
          onblur: () => setHighlight(null),
        }, dot, el('span', { text: ceoHudLine(c) }));
      }),
      ceoHidden ? el('div', { class: 'muted', text: `+${ceoHidden} more session(s) not drawn` }) : null,
    ]));
    timeSpans.clear();
    const now = Date.now();
    hudWorking.replaceChildren(...presentChildren(working.length
      ? working.map((person) => {
        const dot = el('span', { class: 'dot', 'aria-hidden': 'true' });
        dot.style.background = STATUS_COLORS.running;
        const time = el('span', { class: 'time', text: formatElapsed(now - parseTime(person.run.started_at)) });
        timeSpans.set(person.id, time);
        const style = person.signal ? SIGNAL_STYLE[person.signal.kind] : null;
        let mark = null;
        if (style) {
          mark = el('span', { class: 'signal', text: style.mark, title: `${style.text}: ${person.signal.message}` });
          mark.style.color = style.color;
          dot.style.background = style.color;
        }
        return el('button', {
          type: 'button',
          class: 'who',
          onclick: () => focusPerson(person.id),
          onmouseenter: () => setHoveredPerson(person.id),
          onmouseleave: () => setHoveredPerson(null),
          onfocus: () => setHoveredPerson(person.id),
          onblur: () => setHoveredPerson(null),
        },
        dot, el('span', { text: `${person.p.label} · ${person.run.repo || person.zoneName}` }), mark, time);
      })
      : [el('div', { class: 'muted', text: 'Nobody is working.' })]));
  }

  /** Once a second: elapsed times in the bubbles and in the list. */
  function tick() {
    if (document.hidden) return;
    const now = Date.now();
    for (const person of people.values()) refreshPersonText(person, now);
    for (const [id, span] of timeSpans) {
      const person = people.get(id);
      if (person) span.textContent = formatElapsed(now - parseTime(person.run.started_at));
    }
  }
  const tickTimer = setInterval(() => {
    tick();
    measureBlockers();
  }, 1000);
  cleanups.push(() => clearInterval(tickTimer));

  // ---- Polling -----------------------------------------------------------------------------
  let stopped = false;
  let pollTimer = null;
  let polling = false;
  let again = false;

  async function poll() {
    if (polling) {
      again = true;
      return;
    }
    clearTimeout(pollTimer);
    pollTimer = null;
    if (stopped || document.hidden) return;
    polling = true;
    again = false;
    try {
      const since = state.events.length ? state.events[state.events.length - 1].id : 0;
      const [tasks, runs, routines, projects, presence, events, duties, dotData] = await Promise.all([
        api('GET', `/tasks?done_since=${localDateParam()}`).then((list) => {
          state.tasksError = null;
          return list;
        }).catch((err) => {
          if (err instanceof Unauthorized) throw err;
          state.tasksError = err.message;
          return [];
        }),
        api('GET', '/runs?limit=100'),
        api('GET', '/routines'),
        api('GET', '/projects'),
        api('GET', '/presence').catch((err) => {
          if (err instanceof Unauthorized) throw err;
          return []; // the office works without CEOs
        }),
        api('GET', `/events?since=${since}&limit=200`).catch((err) => {
          if (err instanceof Unauthorized) throw err;
          return []; // without events, nobody signals
        }),
        state.dutiesSupported
          ? api('GET', '/duties').then(async (list) => {
            state.dutiesError = null;
            const arr = (Array.isArray(list) ? list : []).filter((d) => d && !isHomeDuty(d));
            const active = sortDuties(arr).filter((d) => d?.status === 'active').slice(0, MAX_DUTY_MARKERS);
            if (!active.length) return arr;
            const details = new Map();
            await Promise.all(active.map(async (d) => {
              try {
                details.set(d.id, await api('GET', `/duties/${encodeURIComponent(d.id)}`));
              } catch {
                // keep the list entry if one detail lookup fails
              }
            }));
            return arr.map((d) => {
              const full = details.get(d.id);
              return full ? { ...d, runs: full.runs, messages: full.messages } : d;
            });
          }).catch((err) => {
            if (err instanceof Unauthorized) throw err;
            if (isDutiesApiMissing(err)) {
              state.dutiesSupported = false;
              state.dutiesError = null;
              ui.setDutiesSupported?.(false);
              return [];
            }
            state.dutiesError = err.message;
            return state.duties;
          })
          : Promise.resolve([]),
        state.dotsSupported
          ? api('GET', '/dots').then(async (list) => {
            state.dotsError = null;
            const arr = Array.isArray(list) ? list : [];
            ui.setDotsState?.(true, arr);
            const homeDuties = new Map();
            const targets = arr.slice(0, 5);
            const views = new Map();
            await Promise.all(targets.map(async (d) => {
              const [view, home] = await Promise.all([
                api('GET', `/dots/${encodeURIComponent(d.id)}`).catch(() => null),
                d.home_duty_id ? api('GET', `/duties/${encodeURIComponent(d.home_duty_id)}`).catch(() => null) : Promise.resolve(null),
              ]);
              if (view) views.set(d.id, view);
              if (home) homeDuties.set(d.id, home);
            }));
            const enriched = arr.map((d) => views.get(d.id) ?? d);
            return { dots: enriched, homeDuties };
          }).catch((err) => {
            if (err instanceof Unauthorized) throw err;
            if (isDotsApiMissing(err)) {
              state.dotsSupported = false;
              state.dotsError = null;
              ui.setDotsState?.(false, []);
              return { dots: [], homeDuties: new Map() };
            }
            state.dotsError = err.message;
            return { dots: state.dots, homeDuties: state.dotHomeDuties };
          })
          : Promise.resolve({ dots: [], homeDuties: new Map() }),
      ]);
      if (stopped) return;
      const allEvents = [...state.events, ...(Array.isArray(events) ? events : [])].slice(-MAX_EVENTS);
      Object.assign(state, {
        tasks, runs, routines, duties, dots: dotData.dots, dotHomeDuties: dotData.homeDuties,
        projects, presence, events: allEvents, updated: new Date(), error: null,
      });
      applyData();
    } catch (err) {
      if (err instanceof Unauthorized) {
        stop();
        showError(err);
        return;
      }
      state.error = err.message;
      updateHud();
    } finally {
      polling = false;
    }
    if (stopped || document.hidden) return;
    if (again) poll();
    else pollTimer = setTimeout(poll, POLL_MS);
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

  function showTip(person, event) {
    const { run } = person;
    const started = parseTime(run.started_at);
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: `${person.p.label} (${run.kind}) · ${run.repo || person.zoneName}` }),
      run.task ? el('div', { text: truncate(run.task, 240) }) : null,
      run.summary && person.state !== 'working' ? el('div', { text: truncate(run.summary, 160) }) : null,
      el('div', { class: 'tip-muted', text: `${STATUS_TEXT[run.status] ?? run.status}${Number.isNaN(started) ? '' : ` · started ${new Date(started).toLocaleTimeString()}`}` }),
      run.tool ? el('div', { class: 'tip-muted', text: `${run.tool}:${run.model}` }) : null,
    ]));
    tip.hidden = false;
    const rect = root.getBoundingClientRect();
    const x = Math.min(event.clientX - rect.left + 16, rect.width - tip.offsetWidth - 8);
    const y = Math.min(event.clientY - rect.top + 16, rect.height - tip.offsetHeight - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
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
    tip.hidden = false;
    const rect = root.getBoundingClientRect();
    const x = Math.min(event.clientX - rect.left + 16, rect.width - tip.offsetWidth - 8);
    const y = Math.min(event.clientY - rect.top + 16, rect.height - tip.offsetHeight - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function showDutyTip(marker, event) {
    const { item } = marker;
    const { duty } = item;
    const info = dutyStatusOf(duty);
    const summary = dutyLastRunSummary(duty);
    const nextText = formatDutyNextCheck(duty, Date.now());
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: truncate(item.title, 80) }),
      el('div', { text: `${info.label}${item.running ? ' · running now' : ''} · ${duty.mode} mode` }),
      el('div', { class: 'tip-muted', text: `Next check: ${nextText}` }),
      summary ? el('div', { class: 'tip-muted', text: truncate(summary, 140) }) : null,
      el('div', { class: 'tip-muted', text: 'Click to open duty.' }),
    ]));
    tip.hidden = false;
    const rect = root.getBoundingClientRect();
    const x = Math.min(event.clientX - rect.left + 16, rect.width - tip.offsetWidth - 8);
    const y = Math.min(event.clientY - rect.top + 16, rect.height - tip.offsetHeight - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function showDotTip(event) {
    const pulse = dotMarker.pulse;
    if (!pulse.visible) {
      tip.hidden = true;
      return;
    }
    const parts = [];
    if (pulse.answering) parts.push('answering now');
    if (pulse.waitingCount) parts.push(`${pulse.waitingCount} needs you`);
    if (pulse.runningCount) parts.push(`${pulse.runningCount} in progress`);
    if (!parts.length) parts.push(pulse.activeCount ? `${pulse.activeCount} active` : 'ready');
    tip.replaceChildren(...presentChildren([
      el('div', { class: 'tip-title', text: pulse.label }),
      el('div', { text: parts.join(' · ') }),
      el('div', { class: 'tip-muted', text: 'Click to open.' }),
    ]));
    tip.hidden = false;
    const rect = root.getBoundingClientRect();
    const x = Math.min(event.clientX - rect.left + 16, rect.width - tip.offsetWidth - 8);
    const y = Math.min(event.clientY - rect.top + 16, rect.height - tip.offsetHeight - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  const onPointerDown = (event) => {
    downAt = [event.clientX, event.clientY];
    userMoved = true;
    fly = null;
  };
  const onPointerUp = (event) => {
    if (!downAt || Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 6) return;
    downAt = null;
    const pick = pickAt(event);
    if (pick) ui.open(pick.type, ...(pick.id === undefined ? [] : [pick.id]));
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
      const person = pick?.type === 'run' ? people.get(pick.id) : null;
      const ceo = pick?.type === 'ceo' ? ceos.get(pick.id) : null;
      const dutyMarker = pick?.type === 'duty' ? dutyMarkers.get(pick.id) : null;
      const isDotPick = pick?.type === 'dot' || pick?.type === 'dots';
      if (person) showTip(person, event);
      else if (ceo) showCeoTip(ceo, event);
      else if (dutyMarker) showDutyTip(dutyMarker, event);
      else if (isDotPick) showDotTip(event);
      else tip.hidden = true;
      setHoveredPerson(person ? person.id : null);
      const marked = ceo ? ceo.c.session : null;
      if (marked !== highlighted) setHighlight(marked);
    });
  };
  const onPointerLeave = () => {
    tip.hidden = true;
    setHoveredPerson(null);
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
  function resize() {
    const top = root.getBoundingClientRect().top + window.scrollY;
    root.style.height = `${Math.max(360, window.innerHeight - top)}px`;
    const width = root.clientWidth;
    const height = root.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    measureBlockers();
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
      for (const person of people.values()) {
        const ph = person.phase;
        const [left, right] = person.arms;
        if (person.signal && person.signal.kind !== 'note') {
          // Asking or blocked: right arm stretched high and outward, waving to catch attention.
          person.body.position.y = -0.28;
          left.shoulder.rotation.x = 0.5;
          left.elbow.rotation.x = 1.0;
          right.shoulder.rotation.x = 3.05;
          right.shoulder.rotation.z = 0.62 + Math.sin(t * 6 + ph) * 0.22;
          right.elbow.rotation.x = 0.04;
          right.elbow.rotation.z = Math.sin(t * 6 + ph - 0.5) * 0.25;
          person.headPivot.rotation.x = -0.18;
          person.headPivot.rotation.y = Math.sin(t * 1.1 + ph) * 0.45;
          person.body.rotation.x = -0.06;
        } else {
          // Typing: forearms tap, the head follows the screen, the body breathes. Now and then (every
          // ~30 s, for 3 s) a stretch: leaning back with the arms up.
          const stretch = briefPulse((t + ph * 7) % 31, 26, 3);
          person.body.position.y = -0.34;
          right.shoulder.rotation.z = 0;
          right.elbow.rotation.z = 0;
          left.shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph) * 0.04 * (1 - stretch) - stretch * 3.2;
          right.shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph + 2) * 0.04 * (1 - stretch) - stretch * 3.2;
          left.elbow.rotation.x = (1.0 + Math.sin(t * 17 + ph) * 0.14) * (1 - stretch * 0.7);
          right.elbow.rotation.x = (1.0 + Math.sin(t * 15 + ph + 1) * 0.14) * (1 - stretch * 0.7);
          person.headPivot.rotation.x = 0.12 + Math.sin(t * 1.3 + ph) * 0.05 - stretch * 0.4;
          person.headPivot.rotation.y = Math.sin(t * 0.7 + ph) * 0.12;
          person.body.rotation.x = 0.08 + Math.sin(t * 2 + ph) * 0.015 - stretch * 0.2;
        }
        if (person.mark.visible) {
          person.mark.position.y = MARK_Y + Math.sin(t * 2.8 + ph) * 0.1;
          person.mark.rotation.y = t * 1.8;
        }
        if (person.signalHalo.visible) {
          const pulse = 1 + Math.sin(t * 4.5 + ph) * 0.1;
          person.signalHalo.scale.setScalar(pulse);
        }
      }
      for (const plant of plants) {
        plant.rotation.z = Math.sin(t * 0.7 + plant.userData.phase) * 0.025;
        plant.rotation.x = Math.sin(t * 0.5 + plant.userData.phase * 2) * 0.02;
      }
      driftMotes(t);
      for (const f of ceos.values()) {
        const ph = f.phase;
        if (f.c.state === 'busy') {
          // Typing, and looking out over the office from time to time.
          f.arms[0].shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph) * 0.04;
          f.arms[1].shoulder.rotation.x = 0.5 + Math.sin(t * 9 + ph + 2) * 0.04;
          f.arms[0].elbow.rotation.x = 1.0 + Math.sin(t * 17 + ph) * 0.14;
          f.arms[1].elbow.rotation.x = 1.0 + Math.sin(t * 15 + ph + 1) * 0.14;
          f.headPivot.rotation.x = 0.04 + Math.sin(t * 1.1 + ph) * 0.04;
          f.headPivot.rotation.y = Math.sin(t * 0.45 + ph) * 0.5;
          f.body.rotation.x = 0.05 + Math.sin(t * 2 + ph) * 0.015;
        } else {
          // Standing by the window: breathing, a slow look around.
          f.headPivot.rotation.y = Math.sin(t * 0.3 + ph) * 0.3;
          f.body.rotation.x = Math.sin(t * 1.2 + ph) * 0.012;
        }
      }
      mat.halo.opacity = 0.5 + Math.sin(t * 5) * 0.25;
      for (const marker of dutyMarkers.values()) {
        if (!marker.item.pulsing) continue;
        const ph = marker.phase;
        marker.beacon.position.y = 0.44 + Math.sin(t * 3.2 + ph) * 0.055;
        marker.beacon.rotation.y = t * 1.5;
        marker.ring.scale.setScalar(0.26 * (1 + Math.sin(t * 4.2 + ph) * 0.16));
      }
      if (dotMarker.group.visible) {
        if (dotMarker.pulse.pulsing) {
          const y = 1.38 + Math.sin(t * 3.4) * 0.08;
          dotMarker.orb.position.y = y;
          dotMarker.orb.scale.setScalar(1 + Math.sin(t * 4.4) * 0.08);
          dotMarker.orbit.position.y = y;
          dotMarker.orbit.rotation.z = t * 1.4;
          dotMarker.ring.scale.setScalar(0.55 * (1 + Math.sin(t * 4.2) * 0.18));
        } else {
          dotMarker.orbit.rotation.z = t * 0.3;
        }
      }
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
      clearTimeout(pollTimer);
      pollTimer = null;
    } else {
      startLoop();
      poll();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  cleanups.push(() => {
    stopped = true;
    stopLoop();
    clearTimeout(pollTimer);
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

  cleanups.push(ui.onChange(() => poll()));
  drawBoardHeader({});
  updateCalendar([]);
  updateDutyMarkers();
  updateDotMarker();
  updateHud();
  if (!document.hidden) startLoop();
  poll();
  return stop;
}
