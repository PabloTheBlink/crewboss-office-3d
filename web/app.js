/**
 * crewboss web UI. The page is a 3D office (office.js); every feature lives in panels that this
 * file builds: tasks, routines, runs, reports and memory. The office shows them in a side panel
 * when you click its objects or the menu. Without WebGL (or if Three.js cannot load) the same
 * panels are shown as a plain page, so crewboss is never unusable.
 */
import {
  dutyLastRunSummary, dutyMessageMeta, dutyStatusOf, formatDutyNextCheck, isDutiesApiMissing,
  isDutyRunning, orderDutyMessages, parseTime, presentChildren, projectNameOf, projectNamesOf, sortDuties,
} from './logic.js';

const main = document.getElementById('main');
const statusBox = document.getElementById('status');

const STATUS_LABELS = { open: 'Open', in_progress: 'In progress', done: 'Done' };
const PRIORITIES = ['high', 'medium', 'low'];
/** The menu: panels reachable from the office HUD and the plain page. */
const MENU = [
  ['tasks', 'Tasks'], ['newTask', 'New task'], ['routines', 'Routines'], ['duties', 'Duties'],
  ['runs', 'Runs'], ['reports', 'Reports'], ['memory', 'Memory'],
];
let uid = 0;
let dutiesSupported = true;
const dutyMenuButtons = new Set();

class Unauthorized extends Error {}
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Create an element: el('button', {class: 'x', onclick: fn, text: 'Hi'}, child...). */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of presentChildren(children)) {
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** A labelled form field. */
function field(labelText, control, { grow = false } = {}) {
  const id = control.id || `f${(uid += 1)}`;
  control.id = id;
  return el('div', { class: grow ? 'field grow' : 'field' }, el('label', { for: id, text: labelText }), control);
}

function options(values, selected, labels = {}) {
  return values.map((v) => el('option', { value: v, selected: v === selected, text: labels[v] ?? v }));
}

function badge(value) {
  return el('span', { class: `badge ${value}`, text: STATUS_LABELS[value] ?? value });
}

function toast(message, { error = false } = {}) {
  statusBox.textContent = message;
  statusBox.className = `toast visible${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { statusBox.className = 'toast'; }, 4000);
}

async function api(method, path, body) {
  const init = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
  if (method !== 'GET') {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  const res = await fetch(`/api${path}`, init);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Unauthorized();
  if (!res.ok) throw new ApiError(data.error || `request failed (${res.status})`, res.status);
  return data;
}

async function projectsMap() {
  return projectNamesOf(await api('GET', '/projects'));
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function formatDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

let stopOffice = null;

function showError(err) {
  if (err instanceof Unauthorized) {
    if (stopOffice) stopOffice();
    stopOffice = null;
    document.body.classList.remove('office-mode');
    main.replaceChildren(el('div', { class: 'notice' },
      el('h1', { text: 'Not signed in' }),
      el('p', { text: 'Open the link printed by "crewboss serve" in your terminal. It contains the access token.' })));
    return;
  }
  toast(err.message, { error: true });
}

// ---- Panel host ---------------------------------------------------------------------------
// The office sets a host that shows panels beside the scene; the plain page shows them inline.

let host = null;
let current = null; // [name, ...args] of the panel on screen
const changeListeners = new Set();

/** Tell the office (or anyone listening) that data changed, so it polls now. */
function changed() {
  for (const fn of changeListeners) fn();
}

function show(title, ...content) {
  document.title = `${title} · crewboss`;
  host.show(el('div', { class: 'dialog-head' },
    el('h2', { id: 'panel-title', text: title }),
    el('div', { class: 'actions' },
      el('button', { type: 'button', onclick: () => current && render(...current), text: 'Refresh' }),
      host.closable ? el('button', { type: 'button', onclick: closePanel, text: 'Close' }) : null)),
  ...content);
}

// Each panel has an address in the hash, so links and the Back button work:
// #tasks?project=P&status=S, #newTask?project=P, #task/ID, #routines, #duties?status=S, #duty/ID,
// #runs?kind=K, #run/ID, #reports, #report/ID, #ceo/SESSION, #memory?q=Q&scope=S.
// No hash: no panel (the plain page shows tasks).
const QUERY_ARGS = { tasks: ['project', 'status'], newTask: ['project'], duties: ['status'], runs: ['kind'], memory: ['q', 'scope'] };
const ID_PANELS = ['task', 'run', 'report', 'ceo', 'duty'];
const ARG_DEFAULTS = { status: 'all' };

function toHash(name, args) {
  if (ID_PANELS.includes(name)) return `#${name}/${encodeURIComponent(args[0])}`;
  const query = new URLSearchParams();
  (QUERY_ARGS[name] ?? []).forEach((key, i) => {
    if (args[i] && args[i] !== ARG_DEFAULTS[key]) query.set(key, args[i]);
  });
  return `#${name}${query.toString() ? `?${query}` : ''}`;
}

/** [name, ...args] from a hash, or null when it names no panel. */
function fromHash(hash) {
  const text = hash.replace(/^#/, '');
  const [path, search = ''] = text.split('?');
  const slash = path.indexOf('/');
  if (slash > 0) {
    const name = path.slice(0, slash);
    if (!ID_PANELS.includes(name)) return null;
    try {
      return [name, decodeURIComponent(path.slice(slash + 1))];
    } catch {
      return null;
    }
  }
  if (!PANELS[path]) return null;
  const query = new URLSearchParams(search);
  return [path, ...(QUERY_ARGS[path] ?? []).map((key) => query.get(key) ?? ARG_DEFAULTS[key] ?? '')];
}

function closePanel() {
  current = null;
  renderSeq += 1;
  document.title = 'crewboss';
  if (location.hash) history.pushState(null, '', location.pathname);
  host.close();
}

let renderSeq = 0;

/** Quietly hide or show the Duties entry when talking to an older crewboss without /api/duties. */
function setDutiesSupported(available) {
  dutiesSupported = Boolean(available);
  for (const btn of [...dutyMenuButtons]) {
    if (!btn.isConnected) {
      dutyMenuButtons.delete(btn);
      continue;
    }
    btn.hidden = !dutiesSupported;
  }
  if (!dutiesSupported && (current?.[0] === 'duties' || current?.[0] === 'duty')) {
    if (host?.closable) closePanel();
    else render('tasks');
  }
}

/** Draw a panel; a response that arrives after a newer panel was asked for is dropped. */
async function render(name, ...args) {
  if ((name === 'duties' || name === 'duty') && !dutiesSupported) {
    if (host?.closable) closePanel();
    else if (host) render('tasks');
    return;
  }
  const panel = PANELS[name];
  if (!panel || !host) return;
  current = [name, ...args];
  renderSeq += 1;
  const seq = renderSeq;
  try {
    const [title, ...content] = await panel(...args);
    if (seq === renderSeq) show(title, ...content);
  } catch (err) {
    if (seq !== renderSeq) return;
    if (name === 'duties' && isDutiesApiMissing(err)) {
      setDutiesSupported(false);
      return;
    }
    showError(err);
  }
}

/** Open a panel by name (tasks, newTask, task, routines, duties, duty, runs, run, reports, report, memory) and put it in the hash. */
async function open(name, ...args) {
  if ((name === 'duties' || name === 'duty') && !dutiesSupported) return;
  if (!PANELS[name]) return;
  const hash = toHash(name, args);
  if (location.hash !== hash) history.pushState(null, '', hash);
  await render(name, ...args);
}

/** Show the panel named by the hash (Back/Forward, links, first load). */
function route() {
  if (!host) return;
  const target = fromHash(location.hash);
  if (target) render(...target);
  else if (host.closable) {
    current = null;
    renderSeq += 1;
    document.title = 'crewboss';
    host.close();
  } else render('tasks');
}
window.addEventListener('popstate', route);

// ---- Tasks --------------------------------------------------------------------------------

async function showTasks(project = '', status = 'all') {
  const query = new URLSearchParams({ status });
  if (project) query.set('project', project);
  const [tasks, projectNames] = await Promise.all([api('GET', `/tasks?${query}`), projectsMap()]);

  const filter = el('input', { type: 'search', value: project, placeholder: 'All projects' });
  const statusSelect = el('select', {}, options(['all', ...Object.keys(STATUS_LABELS)], status, { all: 'All', ...STATUS_LABELS }));
  const filterForm = el('form', { class: 'toolbar', onsubmit: (e) => {
    e.preventDefault();
    open('tasks', filter.value.trim(), statusSelect.value);
  } }, field('Project', filter, { grow: true }), field('Status', statusSelect), el('button', { type: 'submit', text: 'Filter' }));

  const columns = Object.keys(STATUS_LABELS).filter((s) => status === 'all' || s === status).map((s) => {
    const items = tasks.filter((t) => t.status === s);
    return el('section', { class: 'column', 'aria-labelledby': `col-${s}` },
      el('h3', { id: `col-${s}` }, STATUS_LABELS[s], ' ', el('span', { class: 'muted', text: String(items.length) })),
      items.length
        ? el('ul', { class: 'cards' }, items.map((task) => el('li', {}, taskCard(task, projectNames))))
        : el('p', { class: 'muted', text: 'No tasks.' }));
  });

  return ['Tasks',
    el('div', { class: 'actions start' }, el('button', { type: 'button', class: 'primary', onclick: () => open('newTask', project), text: 'New task' })),
    filterForm,
    el('div', { class: 'stack' }, columns)];
}

function taskCard(task, projectNames) {
  return el('button', { type: 'button', class: 'card', onclick: () => open('task', task.id) },
    el('span', { class: 'title', text: task.title }),
    el('span', { class: 'meta' },
      el('span', { text: projectNameOf(task.project, projectNames, task.project_name) }),
      task.priority ? badge(task.priority) : null,
      el('span', { text: task.assignee || 'unassigned' })));
}

async function showNewTask(project = '') {
  const inputs = {
    project: el('input', { required: true, value: project, autocomplete: 'off' }),
    title: el('input', { required: true, autocomplete: 'off' }),
    priority: el('select', {}, options(PRIORITIES, 'medium')),
    assignee: el('input', { autocomplete: 'off' }),
    notes: el('textarea'),
  };
  const form = el('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('POST', '/tasks', {
        project: inputs.project.value, title: inputs.title.value, priority: inputs.priority.value,
        assignee: inputs.assignee.value, notes: inputs.notes.value,
      });
      toast(`Task ${id} created`);
      changed();
      await open('task', id);
    } catch (err) { showError(err); }
  } },
  el('div', { class: 'row' }, field('Project', inputs.project), field('Title', inputs.title)),
  el('div', { class: 'row' }, field('Priority', inputs.priority), field('Assignee', inputs.assignee)),
  field('Notes', inputs.notes),
  el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'primary', text: 'Create task' })));
  return ['New task', form];
}

async function showTask(id) {
  const [task, projectNames] = await Promise.all([api('GET', `/tasks/${encodeURIComponent(id)}`), projectsMap()]);
  const projectName = projectNameOf(task.project, projectNames, task.project_name);
  const save = async (changes, message) => {
    try {
      await api('PATCH', `/tasks/${encodeURIComponent(id)}`, changes);
      toast(message);
      changed();
      await open('task', id);
    } catch (err) { showError(err); }
  };
  const inputs = {
    title: el('input', { required: true, value: task.title }),
    status: el('select', {}, options(Object.keys(STATUS_LABELS), task.status, STATUS_LABELS)),
    priority: el('select', {}, options(PRIORITIES, task.priority)),
    assignee: el('input', { value: task.assignee }),
    notes: el('textarea', { text: task.notes }),
  };
  const edit = el('form', { class: 'form', onsubmit: (e) => {
    e.preventDefault();
    save(Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value])), 'Task saved');
  } },
  field('Title', inputs.title),
  el('div', { class: 'row' }, field('Status', inputs.status), field('Priority', inputs.priority), field('Assignee', inputs.assignee)),
  field('Notes', inputs.notes),
  el('div', { class: 'actions' },
    task.status !== 'done' ? el('button', { type: 'button', onclick: () => save({ status: 'done' }, 'Task done'), text: 'Mark done' }) : null,
    el('button', { type: 'submit', class: 'primary', text: 'Save' })));

  const comment = el('textarea', { required: true });
  const commentForm = el('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    try {
      await api('POST', `/tasks/${encodeURIComponent(id)}/comments`, { body: comment.value });
      toast('Comment added');
      await open('task', id);
    } catch (err) { showError(err); }
  } }, field('New comment', comment), el('div', { class: 'actions' }, el('button', { type: 'submit', text: 'Comment' })));

  const comments = task.comments ?? [];
  return [`${task.id} · ${task.title}`,
    el('p', { class: 'meta' }, badge(task.status), el('span', { text: `Project ${projectName}` }), el('span', { text: `Created ${formatTime(task.created_at)}` })),
    edit,
    el('h3', { text: 'Comments' }),
    comments.length
      ? el('ul', { class: 'comments' }, comments.map((c) => el('li', {},
        el('div', { class: 'meta' }, el('strong', { text: c.author || 'anonymous' }), el('span', { text: formatTime(c.created_at) })),
        el('p', { text: c.body }))))
      : el('p', { class: 'muted', text: 'No comments yet.' }),
    commentForm,
    el('p', {}, el('button', { type: 'button', onclick: () => open('tasks', task.project), text: `All tasks of ${projectName}` }))];
}

// ---- Routines -----------------------------------------------------------------------------

async function showRoutines() {
  const [routines, projectNames] = await Promise.all([api('GET', '/routines'), projectsMap()]);
  if (!routines.length) {
    return ['Routines', el('p', { class: 'muted', text: 'No routines in the configuration.' })];
  }
  return ['Routines', el('ul', { class: 'list' }, routines.map((r) => {
    const button = el('button', { type: 'button', class: 'primary', disabled: r.running, text: r.running ? 'Running…' : 'Run now' });
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = 'Starting…';
      try {
        await api('POST', `/routines/${encodeURIComponent(r.name)}/run`);
        toast(`${r.name} started`);
        setTimeout(() => {
          changed();
          if (current?.[0] === 'routines') open('routines');
        }, 1500);
      } catch (err) {
        showError(err);
        button.disabled = false;
        button.textContent = 'Run now';
      }
    });
    const last = r.last;
    return el('li', { class: 'item' },
      el('div', { class: 'head' }, el('strong', { text: r.name }), button),
      el('div', { class: 'meta' },
        el('span', { text: r.enabled ? 'enabled' : 'disabled' }),
        el('span', { text: r.schedule }),
        el('span', { text: `next run ${r.next_run ? formatTime(r.next_run) : '—'}` }),
        el('span', { text: r.choice }),
        el('span', { text: `${r.mode} mode` }),
        el('span', { text: `project ${projectNameOf(r.project, projectNames, r.project_name)}` })),
      last
        ? el('div', { class: 'meta' }, el('span', { text: 'Last run:' }), badge(last.status), el('span', { text: formatTime(last.started_at) }),
          el('span', { text: formatDuration(last.duration_ms) }), last.summary ? el('span', { text: last.summary }) : null,
          el('button', { type: 'button', onclick: () => open('run', last.id), text: 'Details' }))
        : el('p', { class: 'muted', text: 'Never run.' }));
  }))];
}

// ---- Duties -------------------------------------------------------------------------------

const DUTY_POLL_MS = 5000;
const DUTY_STATUS_FILTER = { all: 'All', active: 'Active', paused: 'Paused', done: 'Done' };

function dutyBadge(duty) {
  const info = dutyStatusOf(duty);
  return el('span', { class: `badge ${info.badge}`, text: info.label });
}

/** Enrich listed duties with their latest run summary and running state when not already present. */
async function enrichDuties(duties) {
  const list = Array.isArray(duties) ? duties : [];
  const targets = list.filter((d) => !Array.isArray(d.runs) && !d.last_run_summary && (d.last_run_at || d.status === 'active')).slice(0, 20);
  if (!targets.length) return list;
  const details = new Map();
  await Promise.all(targets.map(async (d) => {
    try {
      const full = await api('GET', `/duties/${encodeURIComponent(d.id)}`);
      details.set(d.id, full);
    } catch {
      // keep the summary row even if one detail lookup fails
    }
  }));
  return list.map((d) => {
    const full = details.get(d.id);
    return full ? { ...d, runs: full.runs, messages: full.messages } : d;
  });
}

function dutyCard(duty, projectNames, now) {
  const info = dutyStatusOf(duty);
  const running = isDutyRunning(duty);
  const summary = dutyLastRunSummary(duty);
  const nextText = formatDutyNextCheck(duty, now);
  return el('button', {
    type: 'button',
    class: `card duty-card${info.waiting ? ' duty-waiting' : ''}`,
    onclick: () => open('duty', duty.id),
  },
  el('span', { class: 'head-line' },
    el('span', { class: 'title', text: duty.title }),
    el('span', { class: 'badge-group' },
      dutyBadge(duty),
      running ? el('span', { class: 'badge running', text: 'Running' }) : null)),
  el('span', { class: 'meta' },
    el('span', { class: 'duty-mode', text: `${duty.mode} mode` }),
    el('span', { text: `Next check: ${nextText}` }),
    duty.project ? el('span', { text: `Project ${projectNameOf(duty.project, projectNames)}` }) : null,
    duty.persona ? el('span', { text: `Persona ${duty.persona}` }) : null),
  running
    ? el('span', { class: 'duty-summary', text: summary ? `Run in progress… Last: ${summary}` : 'Run in progress…' })
    : summary
      ? el('span', { class: 'duty-summary muted', text: summary })
      : el('span', { class: 'duty-summary muted', text: duty.last_run_at ? `Last run ${formatTime(duty.last_run_at)}` : 'Never run.' }));
}

async function showDuties(status = 'all') {
  const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
  const [rawDuties, projectNames] = await Promise.all([
    api('GET', `/duties${query}`),
    projectsMap().catch(() => new Map()),
  ]);
  const initialDuties = await enrichDuties(rawDuties);

  const formError = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const setFormError = (msg) => {
    formError.textContent = msg || '';
    formError.hidden = !msg;
  };
  const goalInput = el('textarea', { required: true, rows: 3, placeholder: 'Describe the ongoing goal…' });
  const titleInput = el('input', { autocomplete: 'off', placeholder: 'Optional short title (derived from goal if blank)' });
  const modeSelect = el('select', {}, options(['read', 'write'], 'read', {
    read: 'Read (investigate & propose)',
    write: 'Write (may make changes)',
  }));
  const submitBtn = el('button', { type: 'submit', class: 'primary', text: 'Create duty' });
  const createForm = el('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      setFormError('');
      const goal = goalInput.value.trim();
      const title = titleInput.value.trim();
      if (!goal) {
        setFormError('Goal is required.');
        goalInput.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating…';
      try {
        const body = { goal, mode: modeSelect.value };
        if (title) body.title = title;
        const created = await api('POST', '/duties', body);
        toast(`Duty "${created.title}" created`);
        changed();
        await open('duty', created.id);
      } catch (err) {
        setFormError(err.message);
        showError(err);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create duty';
      }
    },
  },
  formError,
  field('Goal', goalInput),
  el('div', { class: 'row' }, field('Title (optional)', titleInput), field('Mode', modeSelect)),
  el('div', { class: 'actions' }, submitBtn));

  const statusSelect = el('select', { onchange: () => open('duties', statusSelect.value) },
    options(Object.keys(DUTY_STATUS_FILTER), status || 'all', DUTY_STATUS_FILTER));

  const pollError = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const listWrap = el('div', { class: 'stack' });
  const renderList = (duties) => {
    const now = Date.now();
    const sorted = sortDuties(duties);
    listWrap.replaceChildren(sorted.length
      ? el('ul', { class: 'list' }, sorted.map((d) => el('li', {}, dutyCard(d, projectNames, now))))
      : el('p', { class: 'muted', text: status && status !== 'all' ? `No ${status} duties.` : 'No duties yet.' }));
  };
  renderList(initialDuties);

  const poll = setInterval(async () => {
    if (!listWrap.isConnected) {
      clearInterval(poll);
      return;
    }
    if (document.hidden) return;
    try {
      const fresh = await enrichDuties(await api('GET', `/duties${query}`));
      if (!listWrap.isConnected) return;
      pollError.hidden = true;
      pollError.textContent = '';
      renderList(fresh);
    } catch (err) {
      if (err instanceof Unauthorized) {
        clearInterval(poll);
        showError(err);
        return;
      }
      if (isDutiesApiMissing(err)) {
        clearInterval(poll);
        setDutiesSupported(false);
        return;
      }
      pollError.textContent = `Could not refresh duties: ${err.message}`;
      pollError.hidden = false;
    }
  }, DUTY_POLL_MS);

  return ['Duties',
    el('details', { class: 'panel' }, el('summary', { text: 'New duty' }), createForm),
    el('div', { class: 'toolbar' }, field('Status', statusSelect)),
    pollError,
    listWrap];
}

function dutyMessageItem(msg) {
  const meta = dutyMessageMeta(msg);
  return el('li', { class: meta.itemClass },
    el('div', { class: 'meta' },
      el('strong', { text: meta.senderLabel }),
      meta.kindLabel ? el('span', { class: meta.badgeClass, text: `${meta.kindMarker} ${meta.kindLabel}` }) : null,
      el('span', { text: formatTime(msg.at) }),
      meta.role === 'user' ? el('span', { class: 'muted', text: msg.read_at ? 'read' : 'unread' }) : null),
    el('p', { class: 'duty-msg-text', text: msg.text }));
}

function dutyRunItem(run) {
  const started = parseTime(run.started_at);
  const finished = parseTime(run.finished_at);
  const duration = Number.isFinite(started) && Number.isFinite(finished) ? formatDuration(finished - started) : null;
  const actions = Array.isArray(run.actions) ? run.actions.filter(Boolean) : [];
  return el('li', { class: 'item' },
    el('div', { class: 'head' },
      el('div', { class: 'meta' },
        badge(run.status),
        el('span', { text: formatTime(run.started_at) }),
        duration ? el('span', { text: duration }) : null)),
    el('p', {
      class: run.summary ? '' : 'muted',
      text: run.summary || (run.status === 'running' ? 'Run in progress…' : 'No summary.'),
    }),
    actions.length
      ? el('ul', { class: 'duty-actions-list' }, actions.map((action) => el('li', { text: action })))
      : null);
}

async function showDuty(id) {
  const encoded = encodeURIComponent(id);
  const [initialDuty, initialMessages, projectNames] = await Promise.all([
    api('GET', `/duties/${encoded}`),
    api('GET', `/duties/${encoded}/messages?limit=200`).catch(() => null),
    projectsMap().catch(() => new Map()),
  ]);

  let duty = initialDuty;
  let messages = Array.isArray(initialMessages) ? initialMessages : (initialDuty.messages ?? []);

  const rootWrap = el('div', { class: 'stack' });
  const errorBanner = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const setError = (msg) => {
    errorBanner.textContent = msg || '';
    errorBanner.hidden = !msg;
  };

  const statusWrap = el('div', { class: 'stack-tight' });
  const toggleBtn = el('button', { type: 'button' });
  const runBtn = el('button', { type: 'button', class: 'primary' });
  const deleteBtn = el('button', { type: 'button', class: 'danger', text: 'Delete' });
  const cancelDeleteBtn = el('button', { type: 'button', text: 'Cancel' });
  const confirmDeleteBtn = el('button', { type: 'button', class: 'danger', text: 'Confirm delete' });
  const confirmBar = el('div', { class: 'confirm-bar', role: 'region', 'aria-label': 'Confirm delete', hidden: true },
    el('span', { text: 'Delete this duty and all its runs and messages?' }),
    el('div', { class: 'actions' }, cancelDeleteBtn, confirmDeleteBtn));

  const settingsWrap = el('div');
  const messagesWrap = el('div');
  const runsWrap = el('div');

  const syncView = () => {
    const now = Date.now();
    const info = dutyStatusOf(duty);
    const running = isDutyRunning(duty);
    const nextText = formatDutyNextCheck(duty, now);

    statusWrap.replaceChildren(...presentChildren([
      el('p', { class: 'meta' },
        dutyBadge(duty),
        running ? el('span', { class: 'badge running', text: 'Running' }) : null,
        el('span', { text: `${duty.mode} mode` }),
        el('span', { text: `Next check: ${nextText}`, title: duty.next_check_at ? formatTime(duty.next_check_at) : '' }),
        el('span', { text: `ID ${duty.id}` })),
      info.waiting
        ? el('div', { class: 'duty-callout', role: 'status' },
          'Waiting for your reply. Scheduled checks resume as soon as you answer below.')
        : null,
    ]));

    toggleBtn.textContent = duty.status === 'active' ? 'Pause' : 'Resume';
    toggleBtn.disabled = false;
    runBtn.disabled = running;
    runBtn.textContent = running ? 'Running…' : 'Run now';

    const settings = [
      ['Mode', duty.mode],
      ['Size', duty.size || 'automatic'],
      ['Persona', duty.persona || 'none'],
      ['Project', duty.project ? projectNameOf(duty.project, projectNames) : 'none'],
      ['Assignee', duty.assignee || 'none'],
      ['Next check', duty.next_check_at && !info.waiting && duty.status === 'active'
        ? `${nextText} (${formatTime(duty.next_check_at)})`
        : nextText],
      ['Last run', duty.last_run_at ? formatTime(duty.last_run_at) : 'never'],
      ['Created', formatTime(duty.created_at)],
    ];
    settingsWrap.replaceChildren(el('dl', { class: 'duty-settings' },
      settings.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: String(v) })])));

    const ordered = orderDutyMessages(messages);
    messagesWrap.replaceChildren(ordered.length
      ? el('ul', { class: 'list duty-messages' }, ordered.map(dutyMessageItem))
      : el('p', { class: 'muted', text: 'No messages yet.' }));

    const runs = Array.isArray(duty.runs) ? duty.runs : [];
    runsWrap.replaceChildren(runs.length
      ? el('ul', { class: 'list' }, runs.map(dutyRunItem))
      : el('p', { class: 'muted', text: 'No runs yet.' }));
  };

  const refreshDuty = async ({ silent = false } = {}) => {
    try {
      const [nextDuty, nextMessages] = await Promise.all([
        api('GET', `/duties/${encoded}`),
        api('GET', `/duties/${encoded}/messages?limit=200`).catch(() => null),
      ]);
      if (!rootWrap.isConnected) return;
      duty = nextDuty;
      messages = Array.isArray(nextMessages) ? nextMessages : (nextDuty.messages ?? []);
      setError('');
      syncView();
    } catch (err) {
      if (err instanceof Unauthorized) {
        showError(err);
        return;
      }
      if (!silent) {
        setError(err.message);
        showError(err);
      } else if (err.status === 404) {
        setError('This duty no longer exists.');
      }
    }
  };

  toggleBtn.addEventListener('click', async () => {
    const action = duty.status === 'active' ? 'pause' : 'resume';
    setError('');
    toggleBtn.disabled = true;
    toggleBtn.textContent = action === 'pause' ? 'Pausing…' : 'Resuming…';
    try {
      const updated = await api('POST', `/duties/${encoded}/${action}`, {});
      duty = { ...duty, ...updated };
      syncView();
      toast(action === 'pause' ? 'Duty paused' : 'Duty resumed');
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  runBtn.addEventListener('click', async () => {
    setError('');
    runBtn.disabled = true;
    runBtn.textContent = 'Starting…';
    try {
      await api('POST', `/duties/${encoded}/run`, {});
      toast('Duty run started');
      changed();
      setTimeout(() => { if (rootWrap.isConnected) refreshDuty({ silent: true }); }, 1200);
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  deleteBtn.addEventListener('click', () => {
    confirmBar.hidden = false;
    cancelDeleteBtn.focus();
  });
  cancelDeleteBtn.addEventListener('click', () => {
    confirmBar.hidden = true;
    deleteBtn.focus();
  });
  confirmDeleteBtn.addEventListener('click', async () => {
    setError('');
    confirmDeleteBtn.disabled = true;
    confirmDeleteBtn.textContent = 'Deleting…';
    try {
      await api('DELETE', `/duties/${encoded}`, {});
      toast('Duty deleted');
      changed();
      await open('duties');
    } catch (err) {
      setError(err.message);
      showError(err);
      confirmDeleteBtn.disabled = false;
      confirmDeleteBtn.textContent = 'Confirm delete';
    }
  });

  const replyInput = el('textarea', {
    rows: 3,
    maxlength: 10000,
    required: true,
    placeholder: 'Reply to this duty…',
  });
  const replyBtn = el('button', { type: 'submit', class: 'primary', text: 'Send reply' });
  const sendReply = async () => {
    setError('');
    const text = replyInput.value.trim();
    if (!text) {
      setError('Reply text cannot be empty.');
      replyInput.focus();
      return;
    }
    replyBtn.disabled = true;
    replyBtn.textContent = 'Sending…';
    try {
      const created = await api('POST', `/duties/${encoded}/messages`, { text });
      replyInput.value = '';
      messages = [...messages, created];
      duty = { ...duty, awaiting_reply: 0, status: 'active' };
      syncView();
      toast('Reply sent');
      changed();
      await refreshDuty({ silent: true });
    } catch (err) {
      setError(err.message);
      showError(err);
    } finally {
      replyBtn.disabled = false;
      replyBtn.textContent = 'Send reply';
    }
  };
  replyInput.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!replyBtn.disabled) sendReply();
    }
  });
  const replyForm = el('form', {
    class: 'form',
    onsubmit: (e) => {
      e.preventDefault();
      sendReply();
    },
  },
  field('Reply', replyInput),
  el('div', { class: 'actions' }, replyBtn));

  syncView();

  const poll = setInterval(() => {
    if (!rootWrap.isConnected) {
      clearInterval(poll);
      return;
    }
    if (!document.hidden) refreshDuty({ silent: true });
  }, DUTY_POLL_MS);

  rootWrap.append(
    errorBanner,
    statusWrap,
    el('div', { class: 'actions start' }, toggleBtn, runBtn, deleteBtn),
    confirmBar,
    el('section', {}, el('h3', { text: 'Goal' }), el('p', { class: 'duty-goal', text: duty.goal })),
    el('section', {}, el('h3', { text: 'Settings' }), settingsWrap),
    el('section', {}, el('h3', { text: 'Conversation' }), messagesWrap, replyForm),
    el('section', {}, el('h3', { text: 'Last runs' }), runsWrap),
    el('p', {}, el('button', { type: 'button', onclick: () => open('duties'), text: 'All duties' })),
  );

  return [duty.title, rootWrap];
}

// ---- Runs ---------------------------------------------------------------------------------

async function showRuns(kind = '') {
  const runs = await api('GET', `/runs?limit=100${kind ? `&kind=${kind}` : ''}`);
  const select = el('select', { onchange: () => open('runs', select.value) },
    options(['', 'agent', 'routine'], kind, { '': 'All', agent: 'Agents', routine: 'Routines' }));
  return ['Runs', el('div', { class: 'toolbar' }, field('Kind', select)),
    runs.length
      ? el('ul', { class: 'list' }, runs.map((run) => el('li', {},
        el('button', { type: 'button', class: 'card', onclick: () => open('run', run.id) },
          el('span', { class: 'head-line' }, el('span', { class: 'title', text: `${run.kind} · ${run.name}${run.repo ? ` · ${run.repo}` : ''}` }), badge(run.status)),
          el('span', { class: 'meta' },
            el('span', { text: formatTime(run.started_at) }),
            el('span', { text: formatDuration(run.duration_ms) }),
            run.tool ? el('span', { text: `${run.tool}:${run.model}` }) : null,
            run.exit_code !== null ? el('span', { text: `exit ${run.exit_code}` }) : null,
            run.dry_run ? el('span', { text: 'dry run' }) : null),
          run.task ? el('span', { text: run.task }) : null,
          run.summary ? el('span', { class: 'muted', text: run.summary }) : null))))
      : el('p', { class: 'muted', text: 'No runs yet.' })];
}

const EVENT_POLL_MS = 3000;

/** One event of a run: agent to you (`out`) or you to agent (`in`). Text only. */
function eventItem(event) {
  return el('li', { class: `event ${event.direction}` },
    el('span', { class: 'meta' },
      el('span', { text: event.direction === 'out' ? 'agent' : 'you' }),
      el('span', { class: `badge ${event.kind}`, text: event.kind }),
      el('span', { text: new Date(event.at).toLocaleTimeString() }),
      event.direction === 'in' ? el('span', { class: 'muted', text: event.read_at ? 'read' : 'not read yet' }) : null),
    el('span', { class: 'event-message', text: event.message }));
}

/**
 * The events of a run (both directions) and, while it runs, a field to write to the agent
 * (which reads it with `crewboss inbox`). The list refreshes every few seconds while it is on screen.
 */
function eventsBlock(run) {
  const list = el('ul', { class: 'list events' });
  const empty = el('p', { class: 'muted', text: 'No events yet.' });
  let last = 0;
  const add = (events) => {
    for (const event of events) {
      list.append(eventItem(event));
      last = Math.max(last, event.id);
    }
    empty.hidden = last > 0;
  };
  add(run.events ?? []);
  const poll = setInterval(async () => {
    if (!list.isConnected) { clearInterval(poll); return; }
    try { add(await api('GET', `/events?run=${run.id}&since=${last}&limit=200`)); } catch { /* try again on the next tick */ }
  }, EVENT_POLL_MS);
  const input = el('textarea', { rows: 3, maxlength: 10000, placeholder: 'Message for the agent' });
  const send = el('button', { type: 'button', text: 'Send', onclick: async () => {
    const message = input.value.trim();
    if (!message) return;
    send.disabled = true;
    try {
      add([await api('POST', `/runs/${run.id}/messages`, { message })]);
      input.value = '';
    } catch (err) {
      toast(err.message, { error: true });
    } finally {
      send.disabled = false;
    }
  } });
  return el('div', {}, el('h3', { text: 'Events' }), empty, list,
    run.status === 'running'
      ? el('div', { class: 'toolbar' }, field('Message', input, { grow: true }), send)
      : el('p', { class: 'muted', text: 'The run finished: messages are no longer read.' }));
}

async function showRun(id) {
  const run = await api('GET', `/runs/${encodeURIComponent(id)}`);
  const pre = (text) => el('pre', { class: 'body', text });
  return [`${run.kind} · ${run.name}${run.repo ? ` · ${run.repo}` : ''}`,
    el('p', { class: 'meta' },
      badge(run.status),
      run.tool ? el('span', { text: `${run.tool}:${run.model}` }) : null,
      el('span', { text: `started ${formatTime(run.started_at)}` }),
      el('span', { text: formatDuration(run.duration_ms) }),
      run.exit_code !== null ? el('span', { text: `exit ${run.exit_code}` }) : null,
      run.dry_run ? el('span', { text: 'dry run' }) : null),
    run.summary ? el('p', { text: run.summary }) : null,
    run.task ? el('h3', { text: 'Task' }) : null,
    run.task ? pre(run.task) : null,
    eventsBlock(run),
    el('h3', { text: 'Answer' }),
    run.answer !== null
      ? pre(run.answer + (run.answer_truncated ? '\n\n[… truncated]' : ''))
      : el('p', { class: 'muted', text: run.status === 'running' ? 'Still working: no answer.md yet.' : 'No answer.md.' }),
    run.prompt !== null ? el('details', {}, el('summary', { text: 'Full prompt' }), pre(run.prompt)) : null,
    run.log_tail !== null ? el('details', {}, el('summary', { text: 'agent.log (end)' }), pre(run.log_tail)) : null,
    run.answer_path ? el('p', { class: 'muted', text: run.answer_path }) : null,
    run.work_dir ? el('p', { class: 'muted', text: `Directory: ${run.work_dir}` }) : null,
    run.log_dir ? el('p', { class: 'muted', text: `Logs: ${run.log_dir}` }) : null];
}

// ---- CEOs ---------------------------------------------------------------------------------

/** A main Claude Code session with a presence: the agents it directs and their latest events. */
async function showCeo(session) {
  const presence = await api('GET', '/presence');
  const ceo = presence.find((entry) => entry.session === session);
  if (!ceo) return ['CEO', el('p', { class: 'muted', text: 'This session is not present any more (it ended, or sent nothing for a while).' })];
  const agents = ceo.agents ?? [];
  return [`CEO · ${ceo.label || 'session'}`,
    el('p', { class: 'meta' },
      el('span', { class: `badge ${ceo.state === 'busy' ? 'running' : 'skipped'}`, text: ceo.state }),
      el('span', { text: `${agents.length} agent${agents.length === 1 ? '' : 's'} running` }),
      el('span', { text: `here since ${formatTime(ceo.started_at)}` }),
      el('span', { text: `last sign ${formatTime(ceo.updated_at)}` })),
    ceo.cwd ? el('p', { class: 'muted', text: `Directory: ${ceo.cwd}` }) : null,
    el('h3', { text: 'Agents it directs' }),
    agents.length
      ? el('ul', { class: 'list' }, agents.map((run) => el('li', {},
        el('button', { type: 'button', class: 'card', onclick: () => open('run', run.id) },
          el('span', { class: 'head-line' }, el('span', { class: 'title', text: `${run.name}${run.repo ? ` · ${run.repo}` : ''}` }), badge(run.status)),
          el('span', { class: 'meta' }, el('span', { text: formatTime(run.started_at) }), run.tool ? el('span', { text: `${run.tool}:${run.model}` }) : null),
          run.task ? el('span', { text: run.task }) : null))))
      : el('p', { class: 'muted', text: 'No agent is running with --notify for this session.' }),
    el('h3', { text: 'Latest events of its agents' }),
    (ceo.events ?? []).length
      ? el('ul', { class: 'list events' }, ceo.events.slice().reverse().map((event) => el('li', { class: 'event out' },
        el('span', { class: 'meta' },
          el('span', { text: `${event.run_name ?? 'run'}${event.repo ? ` · ${event.repo}` : ''} #${event.run_id}` }),
          el('span', { class: `badge ${event.kind}`, text: event.kind }),
          el('span', { text: new Date(event.at).toLocaleTimeString() })),
        el('span', { class: 'event-message', text: event.message }))))
      : el('p', { class: 'muted', text: 'No events yet.' })];
}

// ---- Reports ------------------------------------------------------------------------------

async function showReports() {
  const reports = await api('GET', '/reports?limit=100');
  return ['Reports', reports.length
    ? el('ul', { class: 'list' }, reports.map((report) => el('li', {},
      el('button', { type: 'button', class: 'card', onclick: () => open('report', report.id) },
        el('span', { class: 'title', text: report.title }),
        el('span', { class: 'meta' }, badge(report.status),
          report.tasks_total ? el('span', { class: report.tasks_done === report.tasks_total ? 'badge done' : 'badge open', text: `${report.tasks_done}/${report.tasks_total} tasks done` }) : null,
          el('span', { text: report.summary }))))))
    : el('p', { class: 'muted', text: 'No reports yet.' })];
}

async function showReport(id) {
  const report = await api('GET', `/reports/${encodeURIComponent(id)}`);
  return [report.title,
    el('p', { class: 'meta' }, badge(report.status), el('span', { text: `project ${report.project}` }), el('span', { text: formatTime(report.created_at) })),
    el('p', { text: report.summary }),
    el('h3', { text: `Findings (${report.findings.length})` }),
    report.findings.length
      ? el('ul', { class: 'list' }, report.findings.map((f) => el('li', { class: 'item' },
        el('div', { class: 'head' }, el('strong', { text: f.title }), badge(f.severity)),
        el('p', {}, el('strong', { text: 'Evidence: ' }), f.evidence),
        el('p', {}, el('strong', { text: 'Proposal: ' }), f.proposal),
        f.task_id
          ? el('p', { class: 'meta' },
            el('button', { type: 'button', onclick: () => open('task', f.task_id), text: `Task ${f.task_id}` }),
            f.task_status ? badge(f.task_status) : el('span', { text: 'status unknown' }))
          : null)))
      : el('p', { class: 'muted', text: 'No findings.' }),
    report.body ? el('details', {}, el('summary', { text: 'Full report' }), el('pre', { class: 'body', text: report.body })) : null];
}

// ---- Memory -------------------------------------------------------------------------------

async function showMemory(q = '', scope = '') {
  const query = new URLSearchParams({ limit: '200' });
  if (q) query.set('q', q);
  if (scope) query.set('scope', scope);
  const notes = await api('GET', `/memory?${query}`);

  const search = el('input', { type: 'search', value: q });
  const scopeFilter = el('input', { value: scope, placeholder: 'any', autocomplete: 'off' });
  const searchForm = el('form', { class: 'toolbar', role: 'search', onsubmit: (e) => {
    e.preventDefault();
    open('memory', search.value.trim(), scopeFilter.value.trim());
  } }, field('Search', search, { grow: true }), field('Scope', scopeFilter), el('button', { type: 'submit', text: 'Search' }));

  const newScope = el('input', { value: scope || 'global', required: true, autocomplete: 'off' });
  const newText = el('textarea', { required: true });
  const addForm = el('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/memory', { scope: newScope.value.trim(), text: newText.value });
      toast('Note added');
      await open('memory', q, scope);
    } catch (err) { showError(err); }
  } },
  field('Scope (global, persona:<name>, project:<id>, routine:<name>)', newScope),
  field('Text', newText),
  el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'primary', text: 'Add note' })));

  return ['Memory',
    el('details', { class: 'panel' }, el('summary', { text: 'New note' }), addForm),
    searchForm,
    notes.length
      ? el('ul', { class: 'list' }, notes.map((note) => el('li', { class: 'item' },
        el('div', { class: 'head' },
          el('span', { class: 'badge', text: note.scope }),
          el('button', { type: 'button', class: 'danger', 'aria-label': `Delete note ${note.id}`, text: 'Delete', onclick: async () => {
            if (!window.confirm('Delete this note?')) return;
            try {
              await api('DELETE', `/memory/${note.id}`);
              toast('Note deleted');
              await open('memory', q, scope);
            } catch (err) { showError(err); }
          } })),
        el('p', { text: note.text }),
        el('div', { class: 'meta' }, el('span', { text: note.author || 'anonymous' }), el('span', { text: formatTime(note.created_at) })))))
      : el('p', { class: 'muted', text: q ? 'No notes match.' : 'No notes yet.' })];
}

const PANELS = {
  tasks: showTasks, newTask: showNewTask, task: showTask, routines: showRoutines, duties: showDuties,
  duty: showDuty, runs: showRuns, run: showRun, ceo: showCeo, reports: showReports, report: showReport, memory: showMemory,
};

function menu() {
  return el('nav', { class: 'menu', 'aria-label': 'Sections' },
    MENU.map(([name, label]) => {
      const btn = el('button', {
        type: 'button',
        'data-panel': name,
        hidden: name === 'duties' && !dutiesSupported,
        onclick: () => open(name),
        text: label,
      });
      if (name === 'duties') dutyMenuButtons.add(btn);
      return btn;
    }));
}

// ---- Start --------------------------------------------------------------------------------

/** The plain page: the menu and the panels inline. Used when the 3D office cannot run. */
function startPlain(reason) {
  if (stopOffice) stopOffice();
  stopOffice = null;
  document.body.classList.remove('office-mode');
  const section = el('section', { class: 'plain-panel', 'aria-labelledby': 'panel-title' });
  main.replaceChildren(
    el('h1', { text: 'crewboss' }),
    reason ? el('p', { class: 'muted', text: reason }) : null,
    menu(),
    section);
  host = {
    closable: false,
    show: (...content) => section.replaceChildren(...content),
    close: () => render('tasks'),
  };
  route();
}

/** Resolve with the promise, or reject after `ms` (a module that never loads must not block the page). */
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const OFFICE_TIMEOUT_MS = 10_000;

async function start() {
  try {
    await api('GET', '/status');
  } catch (err) {
    if (err instanceof Unauthorized) {
      showError(err);
      return;
    }
  }
  try {
    await api('GET', '/duties');
    setDutiesSupported(true);
  } catch (err) {
    if (err instanceof Unauthorized) {
      showError(err);
      return;
    }
    if (isDutiesApiMissing(err)) setDutiesSupported(false);
  }
  let result;
  try {
    const office = await withTimeout(import('./office.js'), OFFICE_TIMEOUT_MS, 'loading the office');
    result = await office.mountOffice(main, {
      api, el, toast, showError, Unauthorized, menu, open, closePanel, withTimeout,
      isDutiesSupported: () => dutiesSupported,
      setDutiesSupported,
      loadTimeoutMs: OFFICE_TIMEOUT_MS,
      setHost: (h) => { host = h; },
      onChange: (fn) => {
        changeListeners.add(fn);
        return () => changeListeners.delete(fn);
      },
      fallback: (reason) => startPlain(`${reason} This is the plain view with the same data.`),
    });
  } catch (err) {
    result = { ok: false, reason: `The 3D office could not load (${err.message}).` };
  }
  if (!result.ok) {
    startPlain(`${result.reason} This is the plain view with the same data.`);
    return;
  }
  stopOffice = result.stop;
  document.body.classList.add('office-mode');
  route();
}

start();
