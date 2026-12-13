/**
 * crewboss web UI. The page is a 3D office (office.js); every feature lives in panels that this
 * file builds: teams, members, tasks, recurring tasks, runs, reports, presence and memory. The
 * office shows them in a side panel when you click its objects or the menu. Without WebGL (or if
 * Three.js cannot load) the same panels are shown as a plain page, so crewboss is never unusable.
 */
import {
  buildMemberState, conversationMessageMeta, formatTaskCadence, formatTaskNextCheck, formatTeamMetric,
  groupRecurringTasksByTeam, isRecurringTask, isTaskRunning, isTeamThinking, orderMessages, parseTime,
  presentChildren, projectNameOf, projectNamesOf, sortRecurringTasks, splitTeamActivity, taskLastRunSummary,
  taskStatusOf, teamHudLabel, teamMetricOf,
} from './logic.js';
import {
  createEventStream, mergeStreamMessage, mergeStreamRun, runEventFromStreamMessage,
} from './stream.js';

const main = document.getElementById('main');
const statusBox = document.getElementById('status');
const stream = createEventStream({ url: '/api/stream' });

const STATUS_LABELS = { open: 'Open', in_progress: 'In progress', paused: 'Paused', done: 'Done' };
const ONE_OFF_COLUMNS = ['open', 'in_progress', 'done'];
const PRIORITIES = ['high', 'medium', 'low'];
const RECURRING_STATUS_FILTER = { all: 'All', open: 'Active', paused: 'Paused', done: 'Done', retired: 'Retired' };
const RUN_KINDS = ['', 'agent', 'task', 'team', 'member'];
const RUN_KIND_LABELS = { '': 'All', agent: 'Agent', task: 'Recurring task', team: 'Team', member: 'Member' };
/** The menu: panels reachable from the office HUD and the plain page. */
const MENU = [
  ['teams', 'Teams'], ['members', 'Members'], ['tasks', 'Tasks'], ['newTask', 'New task'],
  ['recurring', 'Recurring'], ['runs', 'Runs'], ['reports', 'Reports'], ['memory', 'Memory'],
];
let uid = 0;
let knownTeams = [];
const teamMenuButtons = new Set();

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

function badge(value, textOverride = null) {
  return el('span', { class: `badge ${value}`, text: textOverride ?? STATUS_LABELS[value] ?? value });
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

function localDateParam(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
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

function runDurationText(run) {
  if (Number.isFinite(run?.duration_ms)) return formatDuration(run.duration_ms);
  const started = parseTime(run?.started_at);
  const ended = parseTime(run?.ended_at);
  if (Number.isFinite(started) && Number.isFinite(ended)) return formatDuration(ended - started);
  return null;
}

let stopOffice = null;

function showError(err) {
  if (err instanceof Unauthorized) {
    stream.close();
    disposePanelsExcept(null);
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
const panelCleanups = new Map();

function bindPanelCleanup(seq, fn) {
  if (typeof fn !== 'function') return;
  if (seq !== renderSeq) {
    try { fn(); } catch { /* ignore */ }
    return;
  }
  let list = panelCleanups.get(seq);
  if (!list) {
    list = [];
    panelCleanups.set(seq, list);
  }
  list.push(fn);
}

function disposePanelsExcept(keepSeq = null) {
  for (const [key, list] of [...panelCleanups.entries()]) {
    if (key === keepSeq) continue;
    panelCleanups.delete(key);
    for (const fn of list) {
      try { fn(); } catch { /* ignore */ }
    }
  }
}

function createCoalescedRefresh(runFn) {
  let inFlight = false;
  let again = false;
  return async function trigger(...args) {
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    try {
      do {
        again = false;
        await runFn(...args);
      } while (again);
    } finally {
      inFlight = false;
    }
  };
}

/** Tell the office (or anyone listening) that data changed, so it refreshes now. */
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
// #teams, #team/ID, #members, #member/ID, #tasks?project=P&status=S, #newTask?project=P,
// #recurring?status=S, #task/ID, #runs?kind=K, #run/ID, #reports, #report/ID, #ceo/SESSION,
// #memory?q=Q&scope=S.
const QUERY_ARGS = {
  tasks: ['project', 'status'],
  newTask: ['project'],
  recurring: ['status'],
  runs: ['kind'],
  memory: ['q', 'scope'],
};
const ID_PANELS = ['team', 'member', 'task', 'run', 'report', 'ceo'];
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
  disposePanelsExcept(null);
  document.title = 'crewboss';
  if (location.hash) history.pushState(null, '', `${location.pathname}${location.search}`);
  host.close();
}

let renderSeq = 0;

/** Update the cached team list and the HUD/menu Teams button label. */
function setTeamsState(teams) {
  if (Array.isArray(teams)) knownTeams = teams;
  const label = teamHudLabel(knownTeams);
  for (const btn of [...teamMenuButtons]) {
    if (!btn.isConnected) {
      teamMenuButtons.delete(btn);
      continue;
    }
    btn.textContent = label;
  }
}

/** Draw a panel; a response that arrives after a newer panel was asked for is dropped. */
async function render(name, ...args) {
  const panel = PANELS[name];
  if (!panel || !host) return;
  current = [name, ...args];
  renderSeq += 1;
  const seq = renderSeq;
  disposePanelsExcept(seq);
  try {
    const [title, ...content] = await panel(...args);
    if (seq === renderSeq) show(title, ...content);
    else disposePanelsExcept(renderSeq);
  } catch (err) {
    if (seq !== renderSeq) return;
    disposePanelsExcept(null);
    showError(err);
  }
}

/** Open a panel by name and put it in the hash. */
async function open(name, ...args) {
  if (!PANELS[name]) return;
  const hash = toHash(name, args);
  if (location.hash !== hash) history.pushState(null, '', `${location.pathname}${location.search}${hash}`);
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
    disposePanelsExcept(null);
    document.title = 'crewboss';
    host.close();
  } else render('teams');
}
window.addEventListener('popstate', route);

// ---- Shared conversation, proposal & recurring-task UI helpers ----------------------------

function messageItem(msg, fallbackSender) {
  const meta = conversationMessageMeta(msg, fallbackSender);
  return el('li', { class: meta.itemClass },
    el('div', { class: 'meta' },
      el('strong', { text: meta.senderLabel }),
      meta.kindLabel ? el('span', { class: meta.badgeClass, text: `${meta.kindMarker} ${meta.kindLabel}` }) : null,
      el('span', { text: formatTime(msg.at) }),
      meta.role === 'user' ? el('span', { class: 'muted', text: msg.read_at ? 'read' : 'unread' }) : null),
    el('p', { class: 'conv-msg-text', text: msg.text }));
}

function runSummaryItem(run) {
  const duration = runDurationText(run);
  const actions = Array.isArray(run.actions) ? run.actions.filter(Boolean) : [];
  return el('li', { class: 'item' },
    el('div', { class: 'head' },
      el('div', { class: 'meta' },
        badge(run.status),
        run.kind ? el('span', { text: run.kind }) : null,
        el('span', { text: formatTime(run.started_at) }),
        duration ? el('span', { text: duration }) : null),
      run.id ? el('button', { type: 'button', onclick: () => open('run', run.id), text: 'Details' }) : null),
    el('p', {
      class: run.summary ? '' : 'muted',
      text: run.summary || (run.status === 'running' ? 'Run in progress…' : 'No summary.'),
    }),
    actions.length
      ? el('ul', { class: 'task-actions-list' }, actions.map((action) => el('li', { text: action })))
      : null);
}

function proposalItem(proposal, { onDecided, setError }) {
  const approveBtn = el('button', { type: 'button', class: 'primary', text: 'Approve' });
  const rejectBtn = el('button', { type: 'button', class: 'danger', text: 'Reject' });
  const decide = async (action) => {
    setError?.('');
    approveBtn.disabled = true;
    rejectBtn.disabled = true;
    try {
      await api('POST', `/proposals/${encodeURIComponent(proposal.id)}/${action}`, {});
      toast(action === 'approve' ? 'Role proposal approved' : 'Role proposal rejected');
      changed();
      await onDecided?.();
    } catch (err) {
      setError?.(err.message);
      showError(err);
      approveBtn.disabled = false;
      rejectBtn.disabled = false;
    }
  };
  approveBtn.addEventListener('click', () => decide('approve'));
  rejectBtn.addEventListener('click', () => decide('reject'));
  return el('li', { class: 'item task-waiting' },
    el('div', { class: 'head' },
      el('button', {
        type: 'button',
        class: 'link-title',
        onclick: () => open('member', proposal.member_id),
        text: `${proposal.member_name || proposal.member_id} · role proposal #${proposal.id}`,
      }),
      badge('waiting', 'Pending')),
    el('pre', { class: 'body', text: proposal.text }),
    el('div', { class: 'inline-actions' }, approveBtn, rejectBtn));
}

function recurringStatusBadge(task) {
  const info = taskStatusOf(task);
  return el('span', { class: `badge ${info.badge}`, text: info.label });
}

async function toggleTaskPause(task) {
  const action = task.status === 'paused' ? 'resume' : 'pause';
  const updated = await api('POST', `/tasks/${encodeURIComponent(task.id)}/${action}`, {});
  return { action, updated };
}

async function triggerTaskRun(task) {
  return api('POST', `/tasks/${encodeURIComponent(task.id)}/run`, {});
}

function recurringTaskRow(task, { projectNames, runs = [], now, onUpdated, setError, showWaitingQuestion = false }) {
  const info = taskStatusOf(task);
  const running = isTaskRunning(task, runs);
  const summary = taskLastRunSummary(task);
  const nextText = formatTaskNextCheck(task, now, runs);
  const cadence = formatTaskCadence(task);
  const canToggle = task.status !== 'done' && task.status !== 'retired';

  const toggleBtn = canToggle
    ? el('button', { type: 'button', text: task.status === 'paused' ? 'Resume' : 'Pause' })
    : null;
  const runBtn = task.status !== 'retired'
    ? el('button', { type: 'button', class: 'primary', disabled: running, text: running ? 'Running…' : 'Run now' })
    : null;

  if (toggleBtn) {
    toggleBtn.addEventListener('click', async () => {
      const action = task.status === 'paused' ? 'resume' : 'pause';
      setError?.('');
      toggleBtn.disabled = true;
      toggleBtn.textContent = action === 'pause' ? 'Pausing…' : 'Resuming…';
      try {
        await toggleTaskPause(task);
        toast(action === 'pause' ? 'Task paused' : 'Task resumed');
        changed();
        await onUpdated?.();
      } catch (err) {
        setError?.(err.message);
        showError(err);
        toggleBtn.disabled = false;
        toggleBtn.textContent = task.status === 'paused' ? 'Resume' : 'Pause';
      }
    });
  }

  if (runBtn) {
    runBtn.addEventListener('click', async () => {
      setError?.('');
      runBtn.disabled = true;
      runBtn.textContent = 'Starting…';
      try {
        await triggerTaskRun(task);
        toast(`Task "${task.title || task.name}" started`);
        changed();
      } catch (err) {
        setError?.(err.message);
        showError(err);
        runBtn.disabled = false;
        runBtn.textContent = 'Run now';
      }
    });
  }

  const questionText = showWaitingQuestion && task.waiting_question?.text ? String(task.waiting_question.text).trim() : '';

  return el('li', { class: `item team-item${info.waiting ? ' task-waiting' : ''}` },
    el('div', { class: 'head' },
      el('button', {
        type: 'button',
        class: 'link-title',
        onclick: () => open('task', task.id),
        text: task.title || task.name || task.id,
      }),
      el('span', { class: 'badge-group' },
        recurringStatusBadge(task),
        running ? el('span', { class: 'badge running', text: 'Running' }) : null)),
    el('div', { class: 'meta' },
      task.member_name ? el('span', { text: task.member_name }) : null,
      cadence ? el('span', { text: cadence }) : null,
      el('span', { text: `Next: ${nextText}` }),
      task.mode ? el('span', { text: `${task.mode} mode` }) : null,
      task.project ? el('span', { text: `Project ${projectNameOf(task.project, projectNames, task.project_name)}` }) : null),
    questionText ? el('p', { class: 'question-quote', text: `? ${questionText}` }) : null,
    running
      ? el('p', { class: 'item-summary', text: summary ? `Run in progress… Last: ${summary}` : 'Run in progress…' })
      : summary
        ? el('p', { class: 'item-summary muted', text: summary })
        : el('p', { class: 'item-summary muted', text: task.last_run_at ? `Last run ${formatTime(task.last_run_at)}` : 'Never run.' }),
    el('div', { class: 'inline-actions' },
      info.waiting ? el('button', { type: 'button', onclick: () => open('task', task.id), text: 'Open & reply' }) : null,
      toggleBtn,
      runBtn));
}

function memberCard(m) {
  const statusBadge = m.state === 'working'
    ? el('span', { class: 'badge running', text: 'Working' })
    : m.paused
      ? el('span', { class: 'badge paused', text: 'Paused' })
      : m.idle
        ? el('span', { class: 'badge skipped', text: 'Idle · resting' })
        : el('span', { class: 'badge ok', text: 'Resting' });
  const detailLine = m.state === 'working'
    ? `Working on: ${m.currentWork || m.activeRun?.name || 'run in progress'}`
    : m.lastRunSummary
      ? `Last run: ${m.lastRunSummary}`
      : 'No runs yet.';
  return el('button', {
    type: 'button',
    class: `card team-card${m.waitingCount ? ' task-waiting' : ''}`,
    onclick: () => open('member', m.id),
  },
  el('span', { class: 'head-line' },
    el('span', { class: 'title', text: `${m.lead ? '★ ' : ''}${m.name}` }),
    el('span', { class: 'badge-group' },
      m.lead ? el('span', { class: 'badge lead', text: 'Lead' }) : null,
      statusBadge)),
  el('span', { class: 'meta' },
    el('span', { text: `Role: ${m.role || 'none'}` }),
    m.openTasksCount ? el('span', { text: `${m.openTasksCount} open task${m.openTasksCount === 1 ? '' : 's'}` }) : null,
    m.recurringTasksCount ? el('span', { text: `${m.recurringTasksCount} recurring` }) : null),
  el('span', { class: 'item-summary muted', text: detailLine }));
}

// ---- Teams (Activity View) ----------------------------------------------------------------

async function showTeams() {
  const seq = renderSeq;
  const [teams, initialRuns, initialOneOff] = await Promise.all([
    api('GET', '/teams'),
    api('GET', '/runs?limit=100').catch(() => []),
    api('GET', `/tasks?done_since=${localDateParam()}`).catch(() => []),
  ]);
  const list = Array.isArray(teams) ? teams : [];
  setTeamsState(list);
  if (list.length === 1) return showTeam(list[0].id);

  let runs = Array.isArray(initialRuns) ? initialRuns : [];
  let oneOffTasks = Array.isArray(initialOneOff) ? initialOneOff : [];

  const formError = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const nameInput = el('input', { required: true, autocomplete: 'off', placeholder: 'e.g. Platform' });
  const goalInput = el('textarea', { rows: 2, placeholder: 'Optional team goal…' });
  const leadInput = el('input', { autocomplete: 'off', placeholder: 'Lead name (defaults to team name)' });
  const briefInput = el('input', { autocomplete: 'off', placeholder: 'HH:MM (e.g. 09:00)' });
  const createForm = el('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      formError.hidden = true;
      const body = { name: nameInput.value.trim() };
      if (!body.name) return;
      if (goalInput.value.trim()) body.goal = goalInput.value.trim();
      if (leadInput.value.trim()) body.lead = leadInput.value.trim();
      if (briefInput.value.trim()) body.brief_at = briefInput.value.trim();
      try {
        const created = await api('POST', '/teams', body);
        toast(`Team "${created.name}" created`);
        changed();
        await open('team', created.id);
      } catch (err) {
        formError.textContent = err.message;
        formError.hidden = false;
        showError(err);
      }
    },
  },
  formError,
  el('div', { class: 'row' }, field('Team name', nameInput), field('Lead name (optional)', leadInput)),
  field('Goal (optional)', goalInput),
  field('Daily brief (optional)', briefInput),
  el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'primary', text: 'Create team' })));

  if (!list.length) {
    return ['Teams',
      el('p', { class: 'muted', text: 'No teams yet. Create one below or run "crewboss team add <name>".' }),
      el('details', { class: 'panel', open: true }, el('summary', { text: 'New team' }), createForm)];
  }

  let views = await Promise.all(list.map((t) => api('GET', `/teams/${encodeURIComponent(t.id)}`).catch(() => t)));
  const listWrap = el('div');
  const renderTeamsList = () => {
    listWrap.replaceChildren(el('ul', { class: 'list' }, views.map((team) => {
      const split = splitTeamActivity(team, { runs, oneOffTasks });
      const metric = teamMetricOf(team);
      const metricText = formatTeamMetric(metric);
      const needs = split.needsYou.length + split.proposals.length;
      const inProg = split.inProgress.length;
      const membersCount = (team.members ?? []).length;
      return el('li', {},
        el('button', {
          type: 'button',
          class: `card team-card${needs ? ' task-waiting' : ''}${team.paused_at ? ' team-paused' : ''}`,
          onclick: () => open('team', team.id),
        },
        el('span', { class: 'head-line' },
          el('span', { class: 'title', text: team.name }),
          el('span', { class: 'badge-group' },
            team.paused_at ? el('span', { class: 'badge paused', text: 'Paused' }) : null,
            needs ? el('span', { class: 'badge waiting', text: `${needs} needs you` }) : null,
            inProg ? el('span', { class: 'badge running', text: `${inProg} in progress` }) : null,
            !team.paused_at && !needs && !inProg ? el('span', { class: 'badge active', text: `${membersCount} member${membersCount === 1 ? '' : 's'}` }) : null)),
        team.goal ? el('span', { class: 'item-summary', text: team.goal }) : null,
        metricText ? el('span', { class: 'metric-chip', text: metricText }) : null,
        el('span', { class: 'meta' },
          team.lead ? el('span', { text: `Lead: ${team.lead.name}` }) : null,
          el('span', { text: team.brief_at ? `Daily brief ${team.brief_at}` : 'No daily brief' }),
          split.idleMembers.length ? el('span', { text: `${split.idleMembers.length} idle` }) : null)));
    })));
  };
  renderTeamsList();

  const refreshTeams = createCoalescedRefresh(async () => {
    if (!listWrap.isConnected) return;
    try {
      const [nextTeams, nextRuns, nextOneOff] = await Promise.all([
        api('GET', '/teams'),
        api('GET', '/runs?limit=100').catch(() => runs),
        api('GET', `/tasks?done_since=${localDateParam()}`).catch(() => oneOffTasks),
      ]);
      if (!listWrap.isConnected) return;
      const nextList = Array.isArray(nextTeams) ? nextTeams : [];
      setTeamsState(nextList);
      runs = Array.isArray(nextRuns) ? nextRuns : runs;
      oneOffTasks = Array.isArray(nextOneOff) ? nextOneOff : oneOffTasks;
      views = await Promise.all(nextList.map((t) => api('GET', `/teams/${encodeURIComponent(t.id)}`).catch(() => t)));
      if (!listWrap.isConnected) return;
      renderTeamsList();
    } catch (err) {
      if (err instanceof Unauthorized) showError(err);
    }
  });

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !listWrap.isConnected) return;
    runs = mergeStreamRun(runs, ev);
    renderTeamsList();
    if (ev.phase === 'finished') refreshTeams();
  }));
  bindPanelCleanup(seq, stream.subscribe('message', (ev) => {
    if (!ev || !listWrap.isConnected) return;
    if (ev.owner_kind === 'task') refreshTeams();
  }));
  bindPanelCleanup(seq, stream.onResume(() => {
    if (listWrap.isConnected) refreshTeams();
  }));

  return ['Teams',
    el('details', { class: 'panel' }, el('summary', { text: 'New team' }), createForm),
    listWrap];
}

async function showTeam(id) {
  const seq = renderSeq;
  const encoded = encodeURIComponent(id);
  const [initialTeam, initialMessages, initialRuns, initialOneOff, projectNames] = await Promise.all([
    api('GET', `/teams/${encoded}`),
    api('GET', `/teams/${encoded}/messages?limit=200`).catch(() => null),
    api('GET', '/runs?limit=100').catch(() => []),
    api('GET', `/tasks?done_since=${localDateParam()}`).catch(() => []),
    projectsMap().catch(() => new Map()),
  ]);

  let team = initialTeam;
  let messages = Array.isArray(initialMessages) ? initialMessages : (initialTeam.messages ?? []);
  let runs = Array.isArray(initialRuns) ? initialRuns : [];
  let oneOffTasks = Array.isArray(initialOneOff) ? initialOneOff : [];
  let pendingReply = null;

  const rootWrap = el('div', { class: 'stack' });
  const errorBanner = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const setError = (msg) => {
    errorBanner.textContent = msg || '';
    errorBanner.hidden = !msg;
  };

  const profileWrap = el('div');
  const membersWrap = el('div');
  const proposalsWrap = el('div');
  const needsYouWrap = el('div');
  const inProgressWrap = el('div');
  const keepingAnEyeWrap = el('div');
  const watchesWrap = el('div');
  const inactiveWrap = el('div');
  const messagesWrap = el('div');

  const togglePauseBtn = el('button', { type: 'button' });
  const runTeamBtn = el('button', { type: 'button', class: 'primary', text: 'Run team round' });

  const syncView = () => {
    const now = Date.now();
    const teamRunning = runs.some((r) => !r.dry_run && r.status === 'running' && r.kind === 'team' && String(r.team_id) === String(team.id));
    const thinking = isTeamThinking(messages, pendingReply);
    if (!thinking && pendingReply) pendingReply = null;
    const showThinking = thinking || teamRunning;
    const paused = Boolean(team.paused_at);

    togglePauseBtn.textContent = paused ? 'Resume team' : 'Pause team';
    togglePauseBtn.disabled = false;
    runTeamBtn.disabled = teamRunning;
    runTeamBtn.textContent = teamRunning ? 'Running…' : 'Run team round';

    const metric = teamMetricOf(team);
    const rulesText = typeof team.rules === 'string' ? team.rules.trim() : '';

    profileWrap.replaceChildren(el('div', { class: `team-profile${paused ? ' team-paused' : ''}` },
      el('div', { class: 'meta' },
        paused ? el('span', { class: 'badge paused', text: 'Paused' }) : el('span', { class: 'badge active', text: 'Active' }),
        showThinking ? el('span', { class: 'badge running', text: 'Answering' }) : null,
        team.lead
          ? el('button', {
            type: 'button',
            class: 'link-title',
            onclick: () => open('member', team.lead.id),
            text: `Lead: ${team.lead.name}${team.lead.role ? ` (${team.lead.role})` : ''}`,
          })
          : el('span', { text: 'No lead' }),
        el('span', { text: team.brief_at ? `Daily brief: ${team.brief_at}` : 'Daily brief: off' })),
      el('div', { class: 'stack-tight' },
        el('span', { class: 'muted', text: 'Goal' }),
        el('p', { class: 'info-box', text: team.goal?.trim() || 'No goal configured.' })),
      metric
        ? el('div', { class: 'metric-box' },
          el('div', { class: 'head' },
            el('strong', { text: `Metric · ${metric.name}` }),
            metric.id
              ? el('button', {
                type: 'button',
                text: 'Check now',
                onclick: async () => {
                  try {
                    await api('POST', `/watches/${encodeURIComponent(metric.id)}/run`, {});
                    toast(`Watch "${metric.name}" checked`);
                    changed();
                    await refreshTeam({ silent: true });
                  } catch (err) { showError(err); }
                },
              })
              : null),
          el('div', { class: 'metric-values' },
            el('span', {}, el('span', { class: 'muted', text: 'Latest: ' }), el('strong', { text: metric.latest || '—' })),
            el('span', {}, el('span', { class: 'muted', text: 'Previous: ' }), el('strong', { text: metric.previous || '—' }))),
          metric.lastError ? el('div', { class: 'inline-error', text: `Error: ${metric.lastError}` }) : null)
        : null,
      rulesText
        ? el('div', { class: 'stack-tight' },
          el('span', { class: 'muted', text: 'Rules' }),
          el('p', { class: 'team-rules', text: rulesText }))
        : null));

    const memberStates = (team.members ?? [])
      .map((m) => buildMemberState(m, { runs, recurringTasks: team.tasks ?? [], oneOffTasks, teamPaused: paused }))
      .sort((a, b) => (b.lead - a.lead) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const workingCount = memberStates.filter((m) => m.state === 'working').length;
    const idleCount = memberStates.filter((m) => m.idle).length;

    membersWrap.replaceChildren(
      el('div', { class: 'section-head' },
        el('h3', { text: 'Members' }),
        el('span', { class: 'muted', text: `${workingCount} working · ${memberStates.length - workingCount} resting${idleCount ? ` (${idleCount} idle)` : ''}` })),
      memberStates.length
        ? el('ul', { class: 'list' }, memberStates.map((m) => el('li', {}, memberCard(m))))
        : el('p', { class: 'muted', text: 'No members in this team.' }));

    const ordered = orderMessages(messages);
    const senderFallback = team.lead?.name || team.name;
    messagesWrap.replaceChildren(...presentChildren([
      ordered.length
        ? el('ul', { class: 'list conv-messages' }, ordered.map((m) => messageItem(m, senderFallback)))
        : el('p', { class: 'muted', text: 'No messages yet. Talk to the team lead below.' }),
      showThinking
        ? el('div', { class: 'thinking-indicator', role: 'status', 'aria-live': 'polite' },
          el('span', { class: 'thinking-pulse', 'aria-hidden': 'true' }),
          el('span', { text: `${senderFallback} is thinking…` }))
        : null,
    ]));

    const split = splitTeamActivity(team, { runs, oneOffTasks });
    const itemOpts = { projectNames, runs, now, onUpdated: () => refreshTeam({ silent: true }), setError };

    proposalsWrap.replaceChildren(...presentChildren([
      split.proposals.length
        ? el('section', {},
          el('div', { class: 'section-head' },
            el('h3', { text: 'Pending role proposals' }),
            el('span', { class: 'muted', text: String(split.proposals.length) })),
          el('ul', { class: 'list' }, split.proposals.map((p) => proposalItem(p, { onDecided: () => refreshTeam({ silent: true }), setError }))))
        : null,
    ]));

    needsYouWrap.replaceChildren(
      el('div', { class: 'section-head' },
        el('h3', { text: 'Needs you' }),
        el('span', { class: 'muted', text: String(split.needsYou.length) })),
      split.needsYou.length
        ? el('ul', { class: 'list' }, split.needsYou.map((t) => recurringTaskRow(t, { ...itemOpts, showWaitingQuestion: true })))
        : el('p', { class: 'muted', text: 'Nothing waiting for your reply.' }));

    inProgressWrap.replaceChildren(
      el('div', { class: 'section-head' },
        el('h3', { text: 'In progress' }),
        el('span', { class: 'muted', text: String(split.inProgress.length) })),
      split.inProgress.length
        ? el('ul', { class: 'list' }, split.inProgress.map((item) => (item.isRun
          ? el('li', { class: 'item team-item' },
            el('div', { class: 'head' },
              el('button', {
                type: 'button',
                class: 'link-title',
                onclick: () => (item.taskId ? open('task', item.taskId) : open('run', item.id)),
                text: `${item.kind} · ${item.title}`,
              }),
              el('span', { class: 'badge running', text: 'Running' })),
            el('div', { class: 'meta' },
              el('span', { text: `Started ${formatTime(item.run.started_at)}` }),
              item.run.tool ? el('span', { text: `${item.run.tool}:${item.run.model}` }) : null),
            el('div', { class: 'inline-actions' },
              el('button', { type: 'button', onclick: () => open('run', item.id), text: 'Open run' }),
              item.memberId ? el('button', { type: 'button', onclick: () => open('member', item.memberId), text: 'Member' }) : null))
          : recurringTaskRow(item, itemOpts))))
        : el('p', { class: 'muted', text: 'Nothing running right now.' }));

    keepingAnEyeWrap.replaceChildren(
      el('div', { class: 'section-head' },
        el('h3', { text: 'Keeping an eye on' }),
        el('span', { class: 'muted', text: String(split.keepingAnEye.length) })),
      split.keepingAnEye.length
        ? el('ul', { class: 'list' }, split.keepingAnEye.map((t) => recurringTaskRow(t, itemOpts)))
        : el('p', { class: 'muted', text: 'No active recurring tasks.' }));

    const watches = Array.isArray(team.watches) ? team.watches : [];
    watchesWrap.replaceChildren(...presentChildren([
      watches.length
        ? el('details', { class: 'panel' },
          el('summary', { text: `Watches (${watches.length})` }),
          el('ul', { class: 'list' }, watches.map((w) => {
            const wPaused = w.status === 'paused';
            return el('li', { class: 'item team-item' },
              el('div', { class: 'head' },
                el('strong', { text: `${w.name}${w.metric ? ' [metric]' : ''}` }),
                badge(wPaused ? 'paused' : 'active', wPaused ? 'Paused' : 'Active')),
              el('div', { class: 'meta' },
                el('span', { text: `every ${w.every_minutes} min` }),
                w.last_change_at ? el('span', { text: `changed ${formatTime(w.last_change_at)}` }) : null),
              w.last_output !== null && w.last_output !== undefined
                ? el('p', { class: 'item-summary muted', text: `Latest: ${w.last_output}${w.previous_output ? ` (prev ${w.previous_output})` : ''}` })
                : null,
              w.last_error ? el('p', { class: 'inline-error', text: w.last_error }) : null,
              el('div', { class: 'inline-actions' },
                el('button', {
                  type: 'button',
                  text: wPaused ? 'Resume' : 'Pause',
                  onclick: async () => {
                    try {
                      await api('POST', `/watches/${encodeURIComponent(w.id)}/${wPaused ? 'resume' : 'pause'}`, {});
                      toast(wPaused ? 'Watch resumed' : 'Watch paused');
                      changed();
                      await refreshTeam({ silent: true });
                    } catch (err) { showError(err); }
                  },
                }),
                el('button', {
                  type: 'button',
                  class: 'primary',
                  text: 'Run now',
                  onclick: async () => {
                    try {
                      await api('POST', `/watches/${encodeURIComponent(w.id)}/run`, {});
                      toast(`Watch "${w.name}" checked`);
                      changed();
                      await refreshTeam({ silent: true });
                    } catch (err) { showError(err); }
                  },
                })));
          })))
        : null,
    ]));

    inactiveWrap.replaceChildren(...presentChildren([
      split.inactive.length
        ? el('details', { class: 'panel' },
          el('summary', { text: `Paused & done (${split.inactive.length})` }),
          el('ul', { class: 'list' }, split.inactive.map((t) => recurringTaskRow(t, itemOpts))))
        : null,
    ]));
  };

  togglePauseBtn.addEventListener('click', async () => {
    const action = team.paused_at ? 'resume' : 'pause';
    setError('');
    togglePauseBtn.disabled = true;
    try {
      const updated = await api('POST', `/teams/${encoded}/${action}`, {});
      team = { ...team, ...updated };
      syncView();
      toast(action === 'pause' ? 'Team paused' : 'Team resumed');
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  runTeamBtn.addEventListener('click', async () => {
    setError('');
    runTeamBtn.disabled = true;
    runTeamBtn.textContent = 'Starting…';
    try {
      await api('POST', `/teams/${encoded}/run`, {});
      toast(`Team "${team.name}" round started`);
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  const refreshTeam = async ({ silent = false } = {}) => {
    try {
      const [nextTeam, nextMessages, nextRuns, nextOneOff] = await Promise.all([
        api('GET', `/teams/${encoded}`),
        api('GET', `/teams/${encoded}/messages?limit=200`).catch(() => null),
        api('GET', '/runs?limit=100').catch(() => runs),
        api('GET', `/tasks?done_since=${localDateParam()}`).catch(() => oneOffTasks),
      ]);
      if (!rootWrap.isConnected) return;
      team = nextTeam;
      messages = Array.isArray(nextMessages) ? nextMessages : (nextTeam.messages ?? []);
      runs = Array.isArray(nextRuns) ? nextRuns : runs;
      oneOffTasks = Array.isArray(nextOneOff) ? nextOneOff : oneOffTasks;
      if (!isTeamThinking(messages, pendingReply)) pendingReply = null;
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
        setError('This team no longer exists.');
      }
    }
  };
  const scheduleRefreshTeam = createCoalescedRefresh(() => refreshTeam({ silent: true }));

  const replyInput = el('textarea', {
    rows: 3,
    maxlength: 10000,
    required: true,
    placeholder: `Message ${team.lead?.name || team.name}…`,
  });
  const replyBtn = el('button', { type: 'submit', class: 'primary', text: 'Send' });
  const sendReply = async () => {
    setError('');
    const text = replyInput.value.trim();
    if (!text) {
      setError('Message cannot be empty.');
      replyInput.focus();
      return;
    }
    replyBtn.disabled = true;
    replyBtn.textContent = 'Sending…';
    try {
      const created = await api('POST', `/teams/${encoded}/messages`, { text });
      replyInput.value = '';
      messages = mergeStreamMessage(messages, created);
      pendingReply = { afterId: created.id, sentAt: created.at };
      syncView();
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
    } finally {
      replyBtn.disabled = false;
      replyBtn.textContent = 'Send';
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
  field(`Talk to ${team.lead?.name || team.name}`, replyInput),
  el('div', { class: 'actions' }, replyBtn));

  const runAffectsTeam = (ev) => {
    if (!ev) return false;
    if (ev.team_id !== null && ev.team_id !== undefined && String(ev.team_id) === String(team.id)) return true;
    if (ev.member_id && (team.members ?? []).some((m) => String(m.id) === String(ev.member_id))) return true;
    if (ev.task_id && (team.tasks ?? []).some((t) => String(t.id) === String(ev.task_id))) return true;
    return false;
  };

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !rootWrap.isConnected) return;
    runs = mergeStreamRun(runs, ev);
    syncView();
    if (runAffectsTeam(ev) && (ev.phase === 'finished' || ev.kind === 'member' || ev.kind === 'task')) {
      scheduleRefreshTeam();
    }
  }));

  bindPanelCleanup(seq, stream.subscribe('message', (ev) => {
    if (!ev || !rootWrap.isConnected) return;
    if (ev.owner_kind === 'team' && String(ev.owner_id) === String(team.id)) {
      messages = mergeStreamMessage(messages, ev);
      if (!isTeamThinking(messages, pendingReply)) pendingReply = null;
      syncView();
      return;
    }
    if (ev.owner_kind === 'task' && (team.tasks ?? []).some((t) => String(t.id) === String(ev.owner_id))) {
      scheduleRefreshTeam();
    }
  }));

  bindPanelCleanup(seq, stream.onResume(() => {
    if (rootWrap.isConnected) scheduleRefreshTeam();
  }));

  syncView();

  rootWrap.append(...presentChildren([
    errorBanner,
    el('div', { class: 'actions start' }, togglePauseBtn, runTeamBtn),
    profileWrap,
    el('section', {}, membersWrap),
    proposalsWrap,
    el('section', {}, el('h3', { text: 'Conversation' }), messagesWrap, replyForm),
    el('section', {}, needsYouWrap),
    el('section', {}, inProgressWrap),
    el('section', {}, keepingAnEyeWrap),
    watchesWrap,
    inactiveWrap,
    knownTeams.length > 1
      ? el('p', {}, el('button', { type: 'button', onclick: () => open('teams'), text: 'All teams' }))
      : null,
  ]));

  return [team.name, rootWrap];
}

// ---- Members & Agents ---------------------------------------------------------------------

async function showMembers() {
  const seq = renderSeq;
  const [members, teams, initialRuns, initialOneOff, initialRecurring, personas] = await Promise.all([
    api('GET', '/members'),
    api('GET', '/teams').catch(() => []),
    api('GET', '/runs?limit=100').catch(() => []),
    api('GET', `/tasks?done_since=${localDateParam()}`).catch(() => []),
    api('GET', '/tasks?recurring=true').catch(() => []),
    api('GET', '/personas').catch(() => []),
  ]);
  let teamList = Array.isArray(teams) ? teams : [];
  let memberList = Array.isArray(members) ? members : [];
  const personaList = Array.isArray(personas) ? personas : [];
  let runs = Array.isArray(initialRuns) ? initialRuns : [];
  let oneOffTasks = Array.isArray(initialOneOff) ? initialOneOff : [];
  let recurringTasks = Array.isArray(initialRecurring) ? initialRecurring : [];

  // Fetch team views to grab each member's `last_run` summary.
  let teamViews = await Promise.all(teamList.slice(0, 20).map((t) => api('GET', `/teams/${encodeURIComponent(t.id)}`).catch(() => t)));

  const groupsWrap = el('div');
  const renderGroups = () => {
    const lastRunByMember = new Map();
    const teamPausedMap = new Map();
    for (const tv of teamViews) {
      teamPausedMap.set(String(tv.id), Boolean(tv.paused_at));
      for (const m of tv.members ?? []) {
        if (m.last_run) lastRunByMember.set(String(m.id), m.last_run);
      }
    }

    const enriched = memberList.map((m) => buildMemberState(
      { ...m, last_run: m.last_run ?? lastRunByMember.get(String(m.id)) ?? null },
      { runs, recurringTasks, oneOffTasks, teamPaused: m.team_id ? teamPausedMap.get(String(m.team_id)) : false },
    ));

    // Group members by team.
    const groups = [];
    const byTeam = new Map();
    const independent = [];
    for (const m of enriched) {
      if (!m.teamId) independent.push(m);
      else {
        const key = String(m.teamId);
        if (!byTeam.has(key)) byTeam.set(key, []);
        byTeam.get(key).push(m);
      }
    }
    const sortGroup = (arr) => arr.sort((a, b) => (b.lead - a.lead) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    for (const t of teamList) {
      const arr = byTeam.get(String(t.id));
      if (arr?.length) groups.push({ teamId: t.id, name: t.name, paused: Boolean(t.paused_at), members: sortGroup(arr) });
    }
    if (independent.length) groups.push({ teamId: null, name: 'Independent', paused: false, members: sortGroup(independent) });

    groupsWrap.replaceChildren(groups.length
      ? el('div', { class: 'stack' }, groups.map((g) => el('section', { class: 'team-group' },
        el('h3', { class: 'team-group-head' },
          g.teamId
            ? el('button', { type: 'button', class: 'group-link', onclick: () => open('team', g.teamId), text: g.name })
            : el('span', { text: g.name }),
          el('span', { class: 'badge-group' },
            g.paused ? el('span', { class: 'badge paused', text: 'Paused' }) : null,
            el('span', { class: 'muted', text: String(g.members.length) }))),
        el('ul', { class: 'list' }, g.members.map((m) => el('li', {}, memberCard(m)))))))
      : el('p', { class: 'muted', text: 'No members yet. Create a team or add one with "crewboss member add <name>".' }));
  };
  renderGroups();

  const refreshMembers = createCoalescedRefresh(async () => {
    if (!groupsWrap.isConnected) return;
    try {
      const [nextMembers, nextTeams, nextRuns, nextOneOff, nextRecurring] = await Promise.all([
        api('GET', '/members'),
        api('GET', '/teams').catch(() => teamList),
        api('GET', '/runs?limit=100').catch(() => runs),
        api('GET', `/tasks?done_since=${localDateParam()}`).catch(() => oneOffTasks),
        api('GET', '/tasks?recurring=true').catch(() => recurringTasks),
      ]);
      if (!groupsWrap.isConnected) return;
      memberList = Array.isArray(nextMembers) ? nextMembers : memberList;
      teamList = Array.isArray(nextTeams) ? nextTeams : teamList;
      runs = Array.isArray(nextRuns) ? nextRuns : runs;
      oneOffTasks = Array.isArray(nextOneOff) ? nextOneOff : oneOffTasks;
      recurringTasks = Array.isArray(nextRecurring) ? nextRecurring : recurringTasks;
      teamViews = await Promise.all(teamList.slice(0, 20).map((t) => api('GET', `/teams/${encodeURIComponent(t.id)}`).catch(() => t)));
      if (!groupsWrap.isConnected) return;
      renderGroups();
    } catch (err) {
      if (err instanceof Unauthorized) showError(err);
    }
  });

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !groupsWrap.isConnected) return;
    runs = mergeStreamRun(runs, ev);
    renderGroups();
    if (ev.phase === 'finished') refreshMembers();
  }));
  bindPanelCleanup(seq, stream.onResume(() => {
    if (groupsWrap.isConnected) refreshMembers();
  }));

  // Quick form to start an ad-hoc agent run (POST /api/runs).
  const runError = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const personaNames = personaList.map((p) => p.name);
  const personaSelect = personaNames.length
    ? el('select', {}, options(personaNames, personaNames[0]))
    : el('input', { required: true, placeholder: 'Persona name' });
  const memberSelect = el('select', {}, options(['', ...memberList.map((m) => m.name)], '', {
    '': 'Ad-hoc (no member)',
    ...Object.fromEntries(memberList.map((m) => [m.name, `${m.name}${m.team_name ? ` (${m.team_name})` : ''}`])),
  }));
  const modeSelect = el('select', {}, options(['', 'read', 'write'], '', { '': 'Default mode', read: 'read', write: 'write' }));
  const sizeSelect = el('select', {}, options(['', 'small', 'medium', 'large'], '', { '': 'Default tier', small: 'small', medium: 'medium', large: 'large' }));
  const taskInput = el('textarea', { required: true, rows: 3, placeholder: 'Describe the task for the agent…' });
  const launchBtn = el('button', { type: 'submit', class: 'primary', text: 'Start agent' });
  const runAgentForm = el('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      runError.hidden = true;
      const persona = personaSelect.value.trim();
      const task = taskInput.value.trim();
      if (!persona || !task) return;
      launchBtn.disabled = true;
      launchBtn.textContent = 'Starting…';
      try {
        const body = { persona, task };
        if (memberSelect.value) body.member = memberSelect.value;
        if (modeSelect.value) body.mode = modeSelect.value;
        if (sizeSelect.value) body.size = sizeSelect.value;
        const started = await api('POST', '/runs', body);
        toast(`Run #${started.run_id} started`);
        changed();
        await open('run', started.run_id);
      } catch (err) {
        runError.textContent = err.message;
        runError.hidden = false;
        showError(err);
      } finally {
        launchBtn.disabled = false;
        launchBtn.textContent = 'Start agent';
      }
    },
  },
  runError,
  el('div', { class: 'row' }, field('Persona', personaSelect), field('Attribute to member', memberSelect)),
  el('div', { class: 'row' }, field('Mode', modeSelect), field('Tier', sizeSelect)),
  field('Task', taskInput),
  el('div', { class: 'actions' }, launchBtn));

  return ['Members & Agents',
    el('details', { class: 'panel' }, el('summary', { text: 'Start agent run' }), runAgentForm),
    groupsWrap,
    personaList.length
      ? el('details', { class: 'panel' },
        el('summary', { text: `Configured personas (${personaList.length})` }),
        el('ul', { class: 'list' }, personaList.map((p) => el('li', { class: 'item' },
          el('div', { class: 'head' },
            el('strong', { text: p.name }),
            el('span', { class: 'badge-group' },
              p.mode ? badge('active', p.mode) : null,
              p.size ? badge('skipped', p.size) : null)),
          el('div', { class: 'meta' },
            p.dir ? el('span', { text: `dir: ${p.dir}` }) : null,
            p.mod ? el('span', { text: `mod: ${p.mod}` }) : null,
            p.error ? el('span', { text: `error: ${p.error}` }) : null)))))
      : null];
}

async function showMember(id) {
  const seq = renderSeq;
  const encoded = encodeURIComponent(id);
  const [initialMember, initialMessages, initialRuns, initialOneOff, projectNames] = await Promise.all([
    api('GET', `/members/${encoded}`),
    api('GET', `/members/${encoded}/messages?limit=200`).catch(() => null),
    api('GET', '/runs?limit=100').catch(() => []),
    api('GET', `/tasks?member=${encoded}`).catch(() => []),
    projectsMap().catch(() => new Map()),
  ]);

  let member = initialMember;
  let messages = Array.isArray(initialMessages) ? initialMessages : (initialMember.messages ?? []);
  let runs = Array.isArray(initialRuns) ? initialRuns : [];
  let oneOffTasks = Array.isArray(initialOneOff) ? initialOneOff : [];
  let pendingReply = null;

  const rootWrap = el('div', { class: 'stack' });
  const errorBanner = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const setError = (msg) => {
    errorBanner.textContent = msg || '';
    errorBanner.hidden = !msg;
  };

  const togglePauseBtn = el('button', { type: 'button' });
  const runShiftBtn = el('button', { type: 'button', class: 'primary', text: 'Run shift now' });
  const profileWrap = el('div');
  const workWrap = el('div');
  const proposalsWrap = el('div');
  const tasksWrap = el('div');
  const messagesWrap = el('div');
  const runsWrap = el('div');

  const syncView = () => {
    const now = Date.now();
    const state = buildMemberState(member, { runs, recurringTasks: member.tasks ?? [], oneOffTasks });
    const thinking = isTeamThinking(messages, pendingReply);
    if (!thinking && pendingReply) pendingReply = null;
    const shiftRunning = state.activeRuns.some((r) => r.kind === 'member');

    togglePauseBtn.textContent = member.paused_at ? 'Resume' : 'Pause';
    togglePauseBtn.disabled = false;
    runShiftBtn.disabled = shiftRunning;
    runShiftBtn.textContent = shiftRunning ? 'Running…' : 'Run shift now';

    profileWrap.replaceChildren(el('div', { class: 'team-profile' },
      el('div', { class: 'meta' },
        member.lead ? el('span', { class: 'badge lead', text: 'Lead' }) : null,
        state.state === 'working'
          ? el('span', { class: 'badge running', text: 'Working' })
          : member.paused_at
            ? el('span', { class: 'badge paused', text: 'Paused' })
            : el('span', { class: 'badge ok', text: 'Resting' }),
        el('span', { text: `Role: ${member.role || 'none'}` }),
        el('span', { text: `Mode: ${member.mode || 'role default'}` }),
        el('span', { text: `Tier: ${member.size || 'role default'}` }),
        member.team_id
          ? el('button', {
            type: 'button',
            class: 'link-title',
            onclick: () => open('team', member.team_id),
            text: `Team: ${member.team_name || member.team_id}`,
          })
          : el('span', { text: 'No team' })),
      el('div', { class: 'stack-tight' },
        el('span', { class: 'muted', text: 'Last run summary' }),
        el('p', { class: 'info-box', text: state.lastRunSummary || 'No completed runs yet.' }))));

    workWrap.replaceChildren(...presentChildren([
      state.activeRuns.length
        ? el('section', {},
          el('h3', { text: 'Current work' }),
          el('ul', { class: 'list' }, state.activeRuns.map((run) => el('li', {},
            el('button', { type: 'button', class: 'card', onclick: () => open('run', run.id) },
              el('span', { class: 'head-line' },
                el('span', { class: 'title', text: `${run.kind} · ${run.name}` }),
                el('span', { class: 'badge running', text: 'Running' })),
              el('span', { class: 'meta' },
                el('span', { text: `Started ${formatTime(run.started_at)}` }),
                run.tool ? el('span', { text: `${run.tool}:${run.model}` }) : null),
              run.task ? el('span', { text: run.task }) : null)))))
        : null,
    ]));

    const pendingProposals = (member.proposals ?? []).filter((p) => p && (!p.status || p.status === 'pending'));
    proposalsWrap.replaceChildren(...presentChildren([
      pendingProposals.length
        ? el('section', {},
          el('h3', { text: 'Pending role proposals' }),
          el('ul', { class: 'list' }, pendingProposals.map((p) => proposalItem(p, { onDecided: () => refreshMember({ silent: true }), setError }))))
        : null,
    ]));

    const openOneOff = oneOffTasks.filter((t) => !isRecurringTask(t) && t.status !== 'done' && t.status !== 'retired');
    const recurring = sortRecurringTasks(member.tasks ?? []);
    const itemOpts = { projectNames, runs, now, onUpdated: () => refreshMember({ silent: true }), setError };
    tasksWrap.replaceChildren(
      el('h3', { text: `Assigned tasks (${openOneOff.length} open · ${recurring.length} recurring)` }),
      openOneOff.length
        ? el('ul', { class: 'cards' }, openOneOff.map((t) => el('li', {}, taskCard(t, projectNames))))
        : el('p', { class: 'muted', text: 'No open one-off tasks.' }),
      recurring.length
        ? el('ul', { class: 'list' }, recurring.map((t) => recurringTaskRow(t, itemOpts)))
        : el('p', { class: 'muted', text: 'No recurring tasks.' }));

    const ordered = orderMessages(messages);
    messagesWrap.replaceChildren(...presentChildren([
      ordered.length
        ? el('ul', { class: 'list conv-messages' }, ordered.map((m) => messageItem(m, member.name)))
        : el('p', { class: 'muted', text: 'No mailbox messages yet.' }),
      thinking || shiftRunning
        ? el('div', { class: 'thinking-indicator', role: 'status', 'aria-live': 'polite' },
          el('span', { class: 'thinking-pulse', 'aria-hidden': 'true' }),
          el('span', { text: `${member.name} is working on your message…` }))
        : null,
    ]));

    const recentRuns = Array.isArray(member.runs) ? member.runs : [];
    runsWrap.replaceChildren(recentRuns.length
      ? el('ul', { class: 'list' }, recentRuns.map(runSummaryItem))
      : el('p', { class: 'muted', text: 'No runs yet.' }));
  };

  togglePauseBtn.addEventListener('click', async () => {
    const action = member.paused_at ? 'resume' : 'pause';
    setError('');
    togglePauseBtn.disabled = true;
    try {
      const updated = await api('POST', `/members/${encoded}/${action}`, {});
      member = { ...member, ...updated };
      syncView();
      toast(action === 'pause' ? 'Member paused' : 'Member resumed');
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  runShiftBtn.addEventListener('click', async () => {
    setError('');
    runShiftBtn.disabled = true;
    runShiftBtn.textContent = 'Starting…';
    try {
      await api('POST', `/members/${encoded}/run`, {});
      toast(`Shift started for ${member.name}`);
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  const refreshMember = async ({ silent = false } = {}) => {
    try {
      const [nextMember, nextMessages, nextRuns, nextOneOff] = await Promise.all([
        api('GET', `/members/${encoded}`),
        api('GET', `/members/${encoded}/messages?limit=200`).catch(() => null),
        api('GET', '/runs?limit=100').catch(() => runs),
        api('GET', `/tasks?member=${encoded}`).catch(() => oneOffTasks),
      ]);
      if (!rootWrap.isConnected) return;
      member = nextMember;
      messages = Array.isArray(nextMessages) ? nextMessages : (nextMember.messages ?? []);
      runs = Array.isArray(nextRuns) ? nextRuns : runs;
      oneOffTasks = Array.isArray(nextOneOff) ? nextOneOff : oneOffTasks;
      if (!isTeamThinking(messages, pendingReply)) pendingReply = null;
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
        setError('This member no longer exists.');
      }
    }
  };
  const scheduleRefreshMember = createCoalescedRefresh(() => refreshMember({ silent: true }));

  const replyInput = el('textarea', {
    rows: 3,
    maxlength: 10000,
    required: true,
    placeholder: `Send a mailbox message to ${member.name}…`,
  });
  const replyBtn = el('button', { type: 'submit', class: 'primary', text: 'Send' });
  const sendReply = async () => {
    setError('');
    const text = replyInput.value.trim();
    if (!text) {
      setError('Message cannot be empty.');
      replyInput.focus();
      return;
    }
    replyBtn.disabled = true;
    replyBtn.textContent = 'Sending…';
    try {
      const created = await api('POST', `/members/${encoded}/messages`, { text });
      replyInput.value = '';
      messages = mergeStreamMessage(messages, created);
      pendingReply = { afterId: created.id, sentAt: created.at };
      syncView();
      toast(`Message delivered to ${member.name}`);
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
    } finally {
      replyBtn.disabled = false;
      replyBtn.textContent = 'Send';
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
  field(`Message ${member.name}`, replyInput),
  el('div', { class: 'actions' }, replyBtn));

  const runAffectsMember = (ev) => {
    if (!ev) return false;
    if (ev.member_id !== null && ev.member_id !== undefined && String(ev.member_id) === String(member.id)) return true;
    if (member.lead && member.team_id && ev.team_id !== null && ev.team_id !== undefined && String(ev.team_id) === String(member.team_id)) return true;
    if (ev.task_id && (member.tasks ?? []).some((t) => String(t.id) === String(ev.task_id))) return true;
    return false;
  };

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !rootWrap.isConnected) return;
    runs = mergeStreamRun(runs, ev);
    syncView();
    if (runAffectsMember(ev) && (ev.phase === 'finished' || ev.kind === 'member' || ev.kind === 'task')) {
      scheduleRefreshMember();
    }
  }));

  bindPanelCleanup(seq, stream.subscribe('message', (ev) => {
    if (!ev || !rootWrap.isConnected) return;
    if (ev.owner_kind === 'member' && String(ev.owner_id) === String(member.id)) {
      messages = mergeStreamMessage(messages, ev);
      if (!isTeamThinking(messages, pendingReply)) pendingReply = null;
      syncView();
      return;
    }
    if (ev.owner_kind === 'task' && (member.tasks ?? []).some((t) => String(t.id) === String(ev.owner_id))) {
      scheduleRefreshMember();
    }
  }));

  bindPanelCleanup(seq, stream.onResume(() => {
    if (rootWrap.isConnected) scheduleRefreshMember();
  }));

  syncView();

  rootWrap.append(...presentChildren([
    errorBanner,
    el('div', { class: 'actions start' }, togglePauseBtn, runShiftBtn),
    profileWrap,
    workWrap,
    proposalsWrap,
    el('section', { class: 'stack' }, tasksWrap),
    el('section', {}, el('h3', { text: 'Mailbox' }), messagesWrap, replyForm),
    el('section', {}, el('h3', { text: 'Recent runs' }), runsWrap),
    el('div', { class: 'actions start' },
      member.team_id ? el('button', { type: 'button', onclick: () => open('team', member.team_id), text: `Team ${member.team_name || member.team_id}` }) : null,
      el('button', { type: 'button', onclick: () => open('members'), text: 'All members' })),
  ]));

  return [`${member.lead ? '★ ' : ''}${member.name}`, rootWrap];
}

// ---- One-off Tasks ------------------------------------------------------------------------

async function showTasks(project = '', status = 'all') {
  const seq = renderSeq;
  const query = new URLSearchParams({ status });
  if (project) query.set('project', project);
  const [initialTasks, projectNames] = await Promise.all([api('GET', `/tasks?${query}`), projectsMap()]);

  const filter = el('input', { type: 'search', value: project, placeholder: 'All projects' });
  const statusSelect = el('select', {}, options(['all', ...Object.keys(STATUS_LABELS)], status, { all: 'All', ...STATUS_LABELS }));
  const filterForm = el('form', { class: 'toolbar', onsubmit: (e) => {
    e.preventDefault();
    open('tasks', filter.value.trim(), statusSelect.value);
  } }, field('Project', filter, { grow: true }), field('Status', statusSelect), el('button', { type: 'submit', text: 'Filter' }));

  const boardWrap = el('div', { class: 'stack' });
  const renderBoard = (tasks) => {
    const list = Array.isArray(tasks) ? tasks : [];
    const shownStatuses = status === 'all' ? [...ONE_OFF_COLUMNS, ...(list.some((t) => t.status === 'paused') ? ['paused'] : [])] : [status];
    boardWrap.replaceChildren(...shownStatuses.map((s) => {
      const items = list.filter((t) => t.status === s);
      return el('section', { class: 'column', 'aria-labelledby': `col-${s}` },
        el('h3', { id: `col-${s}` }, STATUS_LABELS[s] ?? s, ' ', el('span', { class: 'muted', text: String(items.length) })),
        items.length
          ? el('ul', { class: 'cards' }, items.map((task) => el('li', {}, taskCard(task, projectNames))))
          : el('p', { class: 'muted', text: 'No tasks.' }));
    }));
  };
  renderBoard(initialTasks);

  const refreshTasks = createCoalescedRefresh(async () => {
    if (!boardWrap.isConnected) return;
    try {
      const freshTasks = await api('GET', `/tasks?${query}`);
      if (!boardWrap.isConnected) return;
      renderBoard(freshTasks);
    } catch (err) {
      if (err instanceof Unauthorized) showError(err);
    }
  });

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !boardWrap.isConnected) return;
    if (ev.phase === 'finished' || ev.kind === 'member') refreshTasks();
  }));
  bindPanelCleanup(seq, stream.onResume(() => {
    if (boardWrap.isConnected) refreshTasks();
  }));

  return ['Tasks',
    el('div', { class: 'actions start' },
      el('button', { type: 'button', class: 'primary', onclick: () => open('newTask', project), text: 'New task' }),
      el('button', { type: 'button', onclick: () => open('recurring'), text: 'Recurring tasks' })),
    filterForm,
    boardWrap];
}

function taskCard(task, projectNames) {
  return el('button', { type: 'button', class: 'card', onclick: () => open('task', task.id) },
    el('span', { class: 'title', text: task.title }),
    el('span', { class: 'meta' },
      task.project ? el('span', { text: projectNameOf(task.project, projectNames, task.project_name) }) : null,
      task.priority ? badge(task.priority) : null,
      el('span', { text: task.member_name || 'unassigned' })));
}

async function showNewTask(project = '') {
  const members = await api('GET', '/members').catch(() => []);
  const memberList = Array.isArray(members) ? members : [];
  const memberLabels = {
    '': 'Unassigned',
    ...Object.fromEntries(memberList.map((m) => [m.id, `${m.name}${m.team_name ? ` (${m.team_name})` : ''}`])),
  };
  const inputs = {
    project: el('input', { required: true, value: project, autocomplete: 'off' }),
    title: el('input', { required: true, autocomplete: 'off' }),
    priority: el('select', {}, options(PRIORITIES, 'medium')),
    member: el('select', {}, options(['', ...memberList.map((m) => m.id)], '', memberLabels)),
    notes: el('textarea'),
  };
  const form = el('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    try {
      const body = {
        project: inputs.project.value.trim(),
        title: inputs.title.value.trim(),
        priority: inputs.priority.value,
        notes: inputs.notes.value,
      };
      if (inputs.member.value) body.member = inputs.member.value;
      const { id } = await api('POST', '/tasks', body);
      toast(`Task ${id} created`);
      changed();
      await open('task', id);
    } catch (err) { showError(err); }
  } },
  el('div', { class: 'row' }, field('Project', inputs.project), field('Title', inputs.title)),
  el('div', { class: 'row' }, field('Priority', inputs.priority), field('Member', inputs.member)),
  field('Notes', inputs.notes),
  el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'primary', text: 'Create task' })));
  return ['New task', form];
}

// ---- Recurring Tasks ----------------------------------------------------------------------

function recurringTaskCard(task, projectNames, runs, now) {
  const info = taskStatusOf(task);
  const running = isTaskRunning(task, runs);
  const summary = taskLastRunSummary(task);
  const nextText = formatTaskNextCheck(task, now, runs);
  const cadence = formatTaskCadence(task);
  return el('button', {
    type: 'button',
    class: `card team-card${info.waiting ? ' task-waiting' : ''}`,
    onclick: () => open('task', task.id),
  },
  el('span', { class: 'head-line' },
    el('span', { class: 'title', text: task.title || task.name || task.id }),
    el('span', { class: 'badge-group' },
      recurringStatusBadge(task),
      running ? el('span', { class: 'badge running', text: 'Running' }) : null)),
  el('span', { class: 'meta' },
    task.member_name ? el('span', { text: task.member_name }) : null,
    cadence ? el('span', { text: cadence }) : null,
    el('span', { text: `Next: ${nextText}` }),
    task.mode ? el('span', { text: `${task.mode} mode` }) : null,
    task.project ? el('span', { text: `Project ${projectNameOf(task.project, projectNames, task.project_name)}` }) : null,
    task.source && task.source !== 'store' ? el('span', { text: task.source }) : null),
  running
    ? el('span', { class: 'item-summary', text: summary ? `Run in progress… Last: ${summary}` : 'Run in progress…' })
    : summary
      ? el('span', { class: 'item-summary muted', text: summary })
      : el('span', { class: 'item-summary muted', text: task.last_run_at ? `Last run ${formatTime(task.last_run_at)}` : 'Never run.' }));
}

async function showRecurring(status = 'all') {
  const seq = renderSeq;
  const query = new URLSearchParams({ recurring: 'true' });
  if (status && status !== 'all') query.set('status', status);
  const [initialTasks, teams, members, initialRuns, projectNames] = await Promise.all([
    api('GET', `/tasks?${query}`),
    api('GET', '/teams').catch(() => []),
    api('GET', '/members').catch(() => []),
    api('GET', '/runs?limit=100').catch(() => []),
    projectsMap().catch(() => new Map()),
  ]);
  const teamList = Array.isArray(teams) ? teams : [];
  const memberList = Array.isArray(members) ? members : [];
  let currentTasks = Array.isArray(initialTasks) ? initialTasks : [];
  let runs = Array.isArray(initialRuns) ? initialRuns : [];

  const formError = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const setFormError = (msg) => {
    formError.textContent = msg || '';
    formError.hidden = !msg;
  };
  const titleInput = el('input', { required: true, autocomplete: 'off', placeholder: 'Short title for the recurring task' });
  const goalInput = el('textarea', { required: true, rows: 3, placeholder: 'Describe what this recurring task should check or maintain…' });
  const memberSelect = memberList.length
    ? el('select', { required: true }, options(memberList.map((m) => m.id), memberList[0].id,
      Object.fromEntries(memberList.map((m) => [m.id, `${m.name}${m.team_name ? ` (${m.team_name})` : ''}`]))))
    : el('input', { required: true, placeholder: 'Member name (create a member first)' });
  const cadenceType = el('select', {}, options(['adaptive', 'every_minutes', 'schedule'], 'adaptive', {
    adaptive: 'Adaptive',
    every_minutes: 'Every N minutes',
    schedule: 'OnCalendar schedule',
  }));
  const cadenceValue = el('input', { autocomplete: 'off', placeholder: 'e.g. 60 or Mon *-*-* 09:00:00', disabled: true });
  cadenceType.addEventListener('change', () => {
    cadenceValue.disabled = cadenceType.value === 'adaptive';
    cadenceValue.placeholder = cadenceType.value === 'every_minutes' ? 'Minutes (1..10080)' : 'e.g. daily or Mon *-*-* 09:00:00';
  });
  const modeSelect = el('select', {}, options(['read', 'write'], 'read', {
    read: 'Read (investigate & propose)',
    write: 'Write (may make changes)',
  }));
  const submitBtn = el('button', { type: 'submit', class: 'primary', text: 'Create recurring task' });
  const createForm = el('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      setFormError('');
      const title = titleInput.value.trim();
      const goal = goalInput.value.trim();
      const member = memberSelect.value.trim();
      if (!title || !goal || !member) {
        setFormError('Title, member and goal are required.');
        return;
      }
      const body = { title, goal, member, mode: modeSelect.value };
      if (cadenceType.value === 'adaptive') body.adaptive = true;
      else if (cadenceType.value === 'every_minutes') {
        const mins = Number.parseInt(cadenceValue.value.trim(), 10);
        if (!Number.isFinite(mins) || mins < 1) {
          setFormError('Enter a valid number of minutes.');
          return;
        }
        body.every_minutes = mins;
      } else {
        const sched = cadenceValue.value.trim();
        if (!sched) {
          setFormError('Schedule expression is required.');
          return;
        }
        body.schedule = sched;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating…';
      try {
        const created = await api('POST', '/tasks', body);
        toast(`Recurring task "${created.title}" created`);
        changed();
        await open('task', created.id);
      } catch (err) {
        setFormError(err.message);
        showError(err);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create recurring task';
      }
    },
  },
  formError,
  el('div', { class: 'row' }, field('Title', titleInput), field('Member', memberSelect)),
  field('Goal', goalInput),
  el('div', { class: 'row' }, field('Cadence', cadenceType), field('Interval / schedule', cadenceValue), field('Mode', modeSelect)),
  el('div', { class: 'actions' }, submitBtn));

  const statusSelect = el('select', { onchange: () => open('recurring', statusSelect.value) },
    options(Object.keys(RECURRING_STATUS_FILTER), status || 'all', RECURRING_STATUS_FILTER));

  const pollError = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const listWrap = el('div', { class: 'stack' });
  const renderList = (tasks) => {
    const now = Date.now();
    const visible = Array.isArray(tasks) ? tasks : [];
    if (!visible.length) {
      listWrap.replaceChildren(el('p', { class: 'muted', text: status && status !== 'all' ? `No ${status} recurring tasks.` : 'No recurring tasks yet.' }));
      return;
    }
    const groups = groupRecurringTasksByTeam(visible, teamList);
    listWrap.replaceChildren(...groups.map((group) => el('section', { class: 'team-group' },
      el('h3', { class: 'team-group-head' },
        group.teamId
          ? el('button', { type: 'button', class: 'group-link', onclick: () => open('team', group.teamId), text: group.name })
          : el('span', { text: group.name }),
        el('span', { class: 'muted', text: String(group.tasks.length) })),
      el('ul', { class: 'list' }, group.tasks.map((t) => el('li', {}, recurringTaskCard(t, projectNames, runs, now)))))));
  };
  renderList(currentTasks);

  const refreshRecurring = createCoalescedRefresh(async () => {
    if (!listWrap.isConnected) return;
    try {
      const [freshTasks, freshRuns] = await Promise.all([
        api('GET', `/tasks?${query}`),
        api('GET', '/runs?limit=100').catch(() => runs),
      ]);
      if (!listWrap.isConnected) return;
      currentTasks = Array.isArray(freshTasks) ? freshTasks : currentTasks;
      runs = Array.isArray(freshRuns) ? freshRuns : runs;
      pollError.hidden = true;
      pollError.textContent = '';
      renderList(currentTasks);
    } catch (err) {
      if (err instanceof Unauthorized) {
        showError(err);
        return;
      }
      pollError.textContent = `Could not refresh recurring tasks: ${err.message}`;
      pollError.hidden = false;
    }
  });

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !listWrap.isConnected) return;
    runs = mergeStreamRun(runs, ev);
    renderList(currentTasks);
    if (ev.kind === 'task' || ev.task_id || ev.phase === 'finished') refreshRecurring();
  }));
  bindPanelCleanup(seq, stream.subscribe('message', (ev) => {
    if (!ev || !listWrap.isConnected) return;
    if (ev.owner_kind === 'task') refreshRecurring();
  }));
  bindPanelCleanup(seq, stream.onResume(() => {
    if (listWrap.isConnected) refreshRecurring();
  }));

  return ['Recurring tasks',
    el('details', { class: 'panel' }, el('summary', { text: 'New recurring task' }), createForm),
    el('div', { class: 'toolbar' }, field('Status', statusSelect)),
    pollError,
    listWrap];
}

// ---- Unified Task Detail (one-off or recurring) -------------------------------------------

async function showTask(id) {
  const seq = renderSeq;
  const encoded = encodeURIComponent(id);
  const [task, projectNames, members] = await Promise.all([
    api('GET', `/tasks/${encoded}`),
    projectsMap().catch(() => new Map()),
    api('GET', '/members').catch(() => []),
  ]);
  if (isRecurringTask(task)) return showRecurringTaskDetail(task, projectNames, seq);

  const memberList = Array.isArray(members) ? members : [];
  const memberLabels = {
    '': 'Unassigned',
    ...Object.fromEntries(memberList.map((m) => [m.id, `${m.name}${m.team_name ? ` (${m.team_name})` : ''}`])),
  };
  const projectName = projectNameOf(task.project, projectNames, task.project_name);
  const save = async (changes, message) => {
    try {
      await api('PATCH', `/tasks/${encoded}`, changes);
      toast(message);
      changed();
      await open('task', id);
    } catch (err) { showError(err); }
  };
  const inputs = {
    title: el('input', { required: true, value: task.title }),
    status: el('select', {}, options(Object.keys(STATUS_LABELS), task.status, STATUS_LABELS)),
    priority: el('select', {}, options(PRIORITIES, task.priority)),
    member: el('select', {}, options(['', ...memberList.map((m) => m.id)], task.member_id ?? '', memberLabels)),
    notes: el('textarea', { text: task.notes }),
  };
  const edit = el('form', { class: 'form', onsubmit: (e) => {
    e.preventDefault();
    save({
      title: inputs.title.value,
      status: inputs.status.value,
      priority: inputs.priority.value,
      member: inputs.member.value || null,
      notes: inputs.notes.value,
    }, 'Task saved');
  } },
  field('Title', inputs.title),
  el('div', { class: 'row' }, field('Status', inputs.status), field('Priority', inputs.priority), field('Member', inputs.member)),
  field('Notes', inputs.notes),
  el('div', { class: 'actions' },
    task.status !== 'done'
      ? el('button', {
        type: 'button',
        onclick: async () => {
          try {
            await api('POST', `/tasks/${encoded}/done`, {});
            toast('Task done');
            changed();
            await open('task', id);
          } catch (err) { showError(err); }
        },
        text: 'Mark done',
      })
      : null,
    el('button', { type: 'submit', class: 'primary', text: 'Save' })));

  const comment = el('textarea', { required: true });
  const commentForm = el('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    try {
      await api('POST', `/tasks/${encoded}/comments`, { text: comment.value });
      toast('Comment added');
      await open('task', id);
    } catch (err) { showError(err); }
  } }, field('New comment', comment), el('div', { class: 'actions' }, el('button', { type: 'submit', text: 'Comment' })));

  const comments = task.comments ?? [];
  return [`${task.id} · ${task.title}`,
    el('p', { class: 'meta' },
      badge(task.status),
      el('span', { text: `Project ${projectName}` }),
      task.member_id
        ? el('button', { type: 'button', class: 'link-title', onclick: () => open('member', task.member_id), text: `Member: ${task.member_name || task.member_id}` })
        : el('span', { text: 'Unassigned' }),
      el('span', { text: `Created ${formatTime(task.created_at)}` })),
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

async function showRecurringTaskDetail(initialTask, projectNames, seq = renderSeq) {
  const encoded = encodeURIComponent(initialTask.id);
  const initialMessages = await api('GET', `/tasks/${encoded}/messages?limit=200`).catch(() => null);

  let task = initialTask;
  let messages = Array.isArray(initialMessages) ? initialMessages : (initialTask.messages ?? []);

  const rootWrap = el('div', { class: 'stack' });
  const errorBanner = el('div', { class: 'inline-error', role: 'alert', hidden: true });
  const setError = (msg) => {
    errorBanner.textContent = msg || '';
    errorBanner.hidden = !msg;
  };

  const statusWrap = el('div', { class: 'stack-tight' });
  const toggleBtn = el('button', { type: 'button' });
  const runBtn = el('button', { type: 'button', class: 'primary' });
  const wakeBtn = el('button', { type: 'button', text: 'Wake' });
  const isStoreOwned = task.source === 'store';
  const deleteBtn = isStoreOwned ? el('button', { type: 'button', class: 'danger', text: 'Delete' }) : null;
  const cancelDeleteBtn = el('button', { type: 'button', text: 'Cancel' });
  const confirmDeleteBtn = el('button', { type: 'button', class: 'danger', text: 'Confirm delete' });
  const confirmBar = el('div', { class: 'confirm-bar', role: 'region', 'aria-label': 'Confirm delete', hidden: true },
    el('span', { text: 'Delete this recurring task and all its messages?' }),
    el('div', { class: 'actions' }, cancelDeleteBtn, confirmDeleteBtn));

  const settingsWrap = el('div');
  const messagesWrap = el('div');
  const runsWrap = el('div');

  const syncView = () => {
    const now = Date.now();
    const info = taskStatusOf(task);
    const running = isTaskRunning(task);
    const nextText = formatTaskNextCheck(task, now);
    const cadence = formatTaskCadence(task);

    statusWrap.replaceChildren(...presentChildren([
      el('p', { class: 'meta' },
        recurringStatusBadge(task),
        running ? el('span', { class: 'badge running', text: 'Running' }) : null,
        el('span', { text: `${task.mode} mode` }),
        cadence ? el('span', { text: cadence }) : null,
        el('span', { text: `Next: ${nextText}`, title: task.next_check_at ? formatTime(task.next_check_at) : '' }),
        el('span', { text: `ID ${task.id}` })),
      info.waiting
        ? el('div', { class: 'waiting-callout', role: 'status' },
          'Waiting for your reply. Scheduled checks resume as soon as you answer below.')
        : null,
    ]));

    toggleBtn.textContent = task.status === 'paused' ? 'Resume' : 'Pause';
    toggleBtn.disabled = task.status === 'done' || task.status === 'retired';
    runBtn.disabled = running || task.status === 'retired';
    runBtn.textContent = running ? 'Running…' : 'Run now';
    wakeBtn.disabled = task.status !== 'open';

    const settings = [
      ['Cadence', cadence || 'adaptive'],
      ['Mode', task.mode || 'read'],
      ['Size', task.tool && task.model ? `${task.tool}:${task.model}` : (task.size || 'automatic')],
      ['Member', task.member_name || task.member_id || 'none'],
      ...(task.team_id ? [['Team', task.team_name || task.team_id]] : []),
      ['Persona', task.persona || 'member default'],
      ['Project', task.project ? projectNameOf(task.project, projectNames, task.project_name) : 'none'],
      ['Source', task.source || 'store'],
      ['Next check', task.next_check_at && !info.waiting && task.status === 'open'
        ? `${nextText} (${formatTime(task.next_check_at)})`
        : nextText],
      ['Last run', task.last_run_at ? formatTime(task.last_run_at) : 'never'],
      ['Created', formatTime(task.created_at)],
    ];
    settingsWrap.replaceChildren(el('dl', { class: 'kv-settings' },
      settings.flatMap(([k, v]) => [
        el('dt', { text: k }),
        k === 'Team' && task.team_id
          ? el('dd', {}, el('button', { type: 'button', class: 'link-title', onclick: () => open('team', task.team_id), text: String(v) }))
          : k === 'Member' && task.member_id
            ? el('dd', {}, el('button', { type: 'button', class: 'link-title', onclick: () => open('member', task.member_id), text: String(v) }))
            : el('dd', { text: String(v) }),
      ])));

    const ordered = orderMessages(messages);
    messagesWrap.replaceChildren(ordered.length
      ? el('ul', { class: 'list conv-messages' }, ordered.map((m) => messageItem(m, task.member_name || task.title)))
      : el('p', { class: 'muted', text: 'No messages yet.' }));

    const runs = Array.isArray(task.runs) ? task.runs : [];
    runsWrap.replaceChildren(runs.length
      ? el('ul', { class: 'list' }, runs.map(runSummaryItem))
      : el('p', { class: 'muted', text: 'No runs yet.' }));
  };

  const refreshTask = async ({ silent = false } = {}) => {
    try {
      const [nextTask, nextMessages] = await Promise.all([
        api('GET', `/tasks/${encoded}`),
        api('GET', `/tasks/${encoded}/messages?limit=200`).catch(() => null),
      ]);
      if (!rootWrap.isConnected) return;
      task = nextTask;
      messages = Array.isArray(nextMessages) ? nextMessages : (nextTask.messages ?? []);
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
        setError('This task no longer exists.');
      }
    }
  };

  const scheduleRefreshTask = createCoalescedRefresh(() => refreshTask({ silent: true }));

  toggleBtn.addEventListener('click', async () => {
    const action = task.status === 'paused' ? 'resume' : 'pause';
    setError('');
    toggleBtn.disabled = true;
    toggleBtn.textContent = action === 'pause' ? 'Pausing…' : 'Resuming…';
    try {
      const { updated } = await toggleTaskPause(task);
      task = { ...task, ...updated };
      syncView();
      toast(action === 'pause' ? 'Task paused' : 'Task resumed');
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
      await triggerTaskRun(task);
      toast('Task run started');
      changed();
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  wakeBtn.addEventListener('click', async () => {
    setError('');
    wakeBtn.disabled = true;
    try {
      await api('POST', `/tasks/${encoded}/wake`, {});
      toast('Task woken for next tick');
      changed();
      await refreshTask({ silent: true });
    } catch (err) {
      setError(err.message);
      showError(err);
      syncView();
    }
  });

  if (deleteBtn) {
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
        await api('DELETE', `/tasks/${encoded}`, {});
        toast('Task deleted');
        changed();
        await open('recurring');
      } catch (err) {
        setError(err.message);
        showError(err);
        confirmDeleteBtn.disabled = false;
        confirmDeleteBtn.textContent = 'Confirm delete';
      }
    });
  }

  const replyInput = el('textarea', {
    rows: 3,
    maxlength: 10000,
    required: true,
    placeholder: 'Reply to this recurring task…',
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
      const created = await api('POST', `/tasks/${encoded}/messages`, { text });
      replyInput.value = '';
      messages = mergeStreamMessage(messages, created);
      task = { ...task, awaiting_reply: 0 };
      syncView();
      toast('Reply sent');
      changed();
      await refreshTask({ silent: true });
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

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !rootWrap.isConnected) return;
    const matchesTask = (ev.task_id !== null && ev.task_id !== undefined && String(ev.task_id) === String(task.id))
      || (ev.owner?.kind === 'task' && ev.owner?.id !== null && ev.owner?.id !== undefined && String(ev.owner.id) === String(task.id));
    if (!matchesTask) return;
    task = { ...task, runs: mergeStreamRun(task.runs, ev, { max: 50 }) };
    syncView();
    scheduleRefreshTask();
  }));

  bindPanelCleanup(seq, stream.subscribe('message', (ev) => {
    if (!ev || !rootWrap.isConnected) return;
    if (ev.owner_kind !== 'task' || String(ev.owner_id) !== String(task.id)) return;
    messages = mergeStreamMessage(messages, ev);
    if (ev.direction === 'out' && ev.kind === 'question') task = { ...task, awaiting_reply: 1 };
    else if (ev.direction === 'in') task = { ...task, awaiting_reply: 0 };
    syncView();
    scheduleRefreshTask();
  }));

  bindPanelCleanup(seq, stream.onResume(() => {
    if (rootWrap.isConnected) scheduleRefreshTask();
  }));

  syncView();

  rootWrap.append(...presentChildren([
    errorBanner,
    statusWrap,
    el('div', { class: 'actions start' }, toggleBtn, runBtn, wakeBtn, deleteBtn),
    confirmBar,
    task.goal ? el('section', {}, el('h3', { text: 'Goal' }), el('p', { class: 'info-box', text: task.goal })) : null,
    el('section', {}, el('h3', { text: 'Settings' }), settingsWrap),
    el('section', {}, el('h3', { text: 'Conversation' }), messagesWrap, replyForm),
    el('section', {}, el('h3', { text: 'Last runs' }), runsWrap),
    el('p', {}, el('button', { type: 'button', onclick: () => open('recurring'), text: 'All recurring tasks' })),
  ]));

  return [task.title || task.name || task.id, rootWrap];
}

// ---- Runs ---------------------------------------------------------------------------------

async function showRuns(kind = '') {
  const seq = renderSeq;
  const endpoint = `/runs?limit=100${kind ? `&kind=${encodeURIComponent(kind)}` : ''}`;
  const initialRuns = await api('GET', endpoint);
  let runs = Array.isArray(initialRuns) ? initialRuns : [];
  const select = el('select', { onchange: () => open('runs', select.value) },
    options(RUN_KINDS, kind, RUN_KIND_LABELS));
  const listWrap = el('div');

  const renderRuns = () => {
    listWrap.replaceChildren(runs.length
      ? el('ul', { class: 'list' }, runs.map((run) => el('li', {},
        el('button', { type: 'button', class: 'card', onclick: () => open('run', run.id) },
          el('span', { class: 'head-line' }, el('span', { class: 'title', text: `${run.kind} · ${run.name}${run.repo ? ` · ${run.repo}` : ''}` }), badge(run.status)),
          el('span', { class: 'meta' },
            el('span', { text: formatTime(run.started_at) }),
            el('span', { text: runDurationText(run) ?? '—' }),
            run.tool ? el('span', { text: `${run.tool}:${run.model}` }) : null,
            run.exit_code !== null && run.exit_code !== undefined ? el('span', { text: `exit ${run.exit_code}` }) : null,
            run.dry_run ? el('span', { text: 'dry run' }) : null),
          run.task ? el('span', { text: run.task }) : null,
          run.summary ? el('span', { class: 'muted', text: run.summary }) : null))))
      : el('p', { class: 'muted', text: 'No runs yet.' }));
  };
  renderRuns();

  const refreshRuns = createCoalescedRefresh(async () => {
    if (!listWrap.isConnected) return;
    try {
      const fresh = await api('GET', endpoint);
      if (!listWrap.isConnected) return;
      if (Array.isArray(fresh)) runs = fresh;
      renderRuns();
    } catch (err) {
      if (err instanceof Unauthorized) showError(err);
    }
  });

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !listWrap.isConnected) return;
    if (kind && ev.kind !== kind) return;
    runs = mergeStreamRun(runs, ev, { max: 100 });
    renderRuns();
  }));
  bindPanelCleanup(seq, stream.onResume(() => {
    if (listWrap.isConnected) refreshRuns();
  }));

  return ['Runs', el('div', { class: 'toolbar' }, field('Kind', select)), listWrap];
}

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
 * (which reads it with `crewboss inbox`). New events arrive live over the shared SSE stream.
 */
function eventsBlock(run, seq) {
  const list = el('ul', { class: 'list events' });
  const empty = el('p', { class: 'muted', text: 'No events yet.' });
  const seen = new Set();
  let last = 0;
  const add = (events) => {
    for (const event of events) {
      if (!event || seen.has(event.id)) continue;
      seen.add(event.id);
      list.append(eventItem(event));
      last = Math.max(last, event.id);
    }
    empty.hidden = last > 0;
  };
  add(run.events ?? []);

  bindPanelCleanup(seq, stream.subscribe('message', (ev) => {
    if (!ev || !list.isConnected) return;
    if (ev.owner_kind !== 'run' || String(ev.owner_id) !== String(run.id)) return;
    const item = runEventFromStreamMessage(ev);
    if (item) add([item]);
  }));

  bindPanelCleanup(seq, stream.subscribe('run', (ev) => {
    if (!ev || !list.isConnected) return;
    if (String(ev.id) === String(run.id) && ev.phase === 'finished' && seq === renderSeq) {
      render('run', run.id);
    }
  }));

  bindPanelCleanup(seq, stream.onResume(async () => {
    if (!list.isConnected) return;
    try {
      add(await api('GET', `/events?run=${run.id}&since=${last}&limit=200`));
    } catch (err) {
      if (err instanceof Unauthorized) showError(err);
    }
  }));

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
  const seq = renderSeq;
  const run = await api('GET', `/runs/${encodeURIComponent(id)}`);
  const pre = (text) => el('pre', { class: 'body', text });
  const duration = runDurationText(run);
  return [`${run.kind} · ${run.name}${run.repo ? ` · ${run.repo}` : ''}`,
    el('p', { class: 'meta' },
      badge(run.status),
      run.tool ? el('span', { text: `${run.tool}:${run.model}` }) : null,
      el('span', { text: `started ${formatTime(run.started_at)}` }),
      run.ended_at ? el('span', { text: `ended ${formatTime(run.ended_at)}` }) : null,
      duration ? el('span', { text: duration }) : null,
      run.exit_code !== null && run.exit_code !== undefined ? el('span', { text: `exit ${run.exit_code}` }) : null,
      run.dry_run ? el('span', { text: 'dry run' }) : null),
    run.member_id || run.team_id || run.task_id
      ? el('div', { class: 'actions start' },
        run.member_id ? el('button', { type: 'button', onclick: () => open('member', run.member_id), text: 'Open member' }) : null,
        run.team_id ? el('button', { type: 'button', onclick: () => open('team', run.team_id), text: 'Open team' }) : null,
        run.task_id ? el('button', { type: 'button', onclick: () => open('task', run.task_id), text: 'Open task' }) : null)
      : null,
    run.summary ? el('p', { text: run.summary }) : null,
    run.task ? el('h3', { text: 'Task' }) : null,
    run.task ? pre(run.task) : null,
    eventsBlock(run, seq),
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

// ---- CEOs (Presence) ----------------------------------------------------------------------

/** A main session with a presence: the agents it directs and their latest events. */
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
  field('Scope (global, persona:<name>, project:<id>, task:<id>, team:<id>, member:<id>)', newScope),
  field('Text', newText),
  el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'primary', text: 'Add note' })));

  return ['Memory',
    el('details', { class: 'panel' }, el('summary', { text: 'New note' }), addForm),
    searchForm,
    notes.length
      ? el('ul', { class: 'list' }, notes.map((note) => {
        const deleteBtn = el('button', { type: 'button', class: 'danger', 'aria-label': `Delete note ${note.id}`, text: 'Delete' });
        const cancelBtn = el('button', { type: 'button', text: 'Cancel' });
        const confirmBtn = el('button', { type: 'button', class: 'danger', text: 'Confirm delete' });
        const confirmBar = el('div', { class: 'confirm-bar', role: 'region', 'aria-label': 'Confirm delete note', hidden: true },
          el('span', { text: 'Delete this note?' }),
          el('div', { class: 'actions' }, cancelBtn, confirmBtn));
        deleteBtn.addEventListener('click', () => {
          confirmBar.hidden = false;
          cancelBtn.focus();
        });
        cancelBtn.addEventListener('click', () => {
          confirmBar.hidden = true;
          deleteBtn.focus();
        });
        confirmBtn.addEventListener('click', async () => {
          confirmBtn.disabled = true;
          try {
            await api('DELETE', `/memory/${note.id}`);
            toast('Note deleted');
            await open('memory', q, scope);
          } catch (err) {
            confirmBtn.disabled = false;
            showError(err);
          }
        });
        return el('li', { class: 'item' },
          el('div', { class: 'head' },
            el('span', { class: 'badge', text: note.scope }),
            deleteBtn),
          confirmBar,
          el('p', { text: note.text }),
          el('div', { class: 'meta' }, el('span', { text: note.author || 'anonymous' }), el('span', { text: formatTime(note.created_at) })));
      }))
      : el('p', { class: 'muted', text: q ? 'No notes match.' : 'No notes yet.' })];
}

const PANELS = {
  teams: showTeams,
  team: showTeam,
  members: showMembers,
  member: showMember,
  tasks: showTasks,
  newTask: showNewTask,
  recurring: showRecurring,
  task: showTask,
  runs: showRuns,
  run: showRun,
  ceo: showCeo,
  reports: showReports,
  report: showReport,
  memory: showMemory,
};

function menu() {
  return el('nav', { class: 'menu', 'aria-label': 'Sections' },
    MENU.map(([name, label]) => {
      const btn = el('button', {
        type: 'button',
        'data-panel': name,
        onclick: () => open(name),
        text: name === 'teams' ? teamHudLabel(knownTeams) : label,
      });
      if (name === 'teams') teamMenuButtons.add(btn);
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
    close: () => render('teams'),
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
    const teams = await api('GET', '/teams');
    setTeamsState(Array.isArray(teams) ? teams : []);
  } catch (err) {
    if (err instanceof Unauthorized) {
      showError(err);
      return;
    }
  }
  stream.connect();
  let result;
  try {
    const office = await withTimeout(import('./office.js'), OFFICE_TIMEOUT_MS, 'loading the office');
    result = await office.mountOffice(main, {
      api, el, toast, showError, Unauthorized, menu, open, closePanel, withTimeout, stream,
      setTeamsState,
      getKnownTeams: () => knownTeams,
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
