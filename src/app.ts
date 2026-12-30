// "החתונה שלנו" — a high-level view of the wedding plan, read live from Notion through the Worker.
import { Data, DONE, OPEN, STATUSES, Task, Vendor, groupOf, stageOf } from './notion';
import {
  QueuedChange, WEDDING, badgeCount, bucketOf, byCategory, daysBetween, isOpen, progress, sortOpen, todayString, upNext,
  vendorSummary, withQueue,
} from './stats';
import * as store from './store';

declare global {
  interface Window { BUILD_ID: string }
  interface Navigator { standalone?: boolean }
}

type Tab = 'overview' | 'tasks' | 'vendors' | 'settings';
type Filter = 'open' | 'soon' | 'bride' | 'groom' | 'both' | 'done';
type Status = 'idle' | 'loading' | 'code' | 'setup' | 'error';
type SubView = { kind: 'task' | 'vendor'; id: string } | null;

const TABS: Tab[] = ['overview', 'tasks', 'vendors', 'settings'];
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pane = $('pane');
const sub = $('sub');
const layer = $('layer');
const toastEl = $('toast');

const cleanedOldApp = store.migrateFromOldApp();

const state = {
  raw: store.loadData(),
  queue: store.loadQueue(),
  code: store.loadCode(),
  today: todayString(),
  tab: 'overview' as Tab,
  filter: 'open' as Filter,
  category: null as string | null,
  theme: store.loadTheme(),
  status: 'idle' as Status,
  error: '',
  setupMissing: [] as string[],
  sub: null as SubView,
  updateWaiting: false,
};
const scrollPos: Record<string, number> = {};
const data = (): Data | null => (state.raw ? withQueue(state.raw, state.queue) : null);

// ---------- formatting helpers (RTL-safe) ----------

const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
const n = (v: number | string) => `<bdi class="num" dir="ltr">${v}</bdi>`;
const ils = (v: number) => n(`₪${Math.round(v).toLocaleString('en-US')}`);
function date(s: string, withYear?: boolean): string {
  const [y, m, d] = s.split('-').map(Number);
  const year = withYear ?? y !== Number(state.today.slice(0, 4));
  return `${n(d)} ב${MONTHS[m - 1]}${year ? ` ${n(y)}` : ''}`;
}
function relDay(s: string): string {
  const d = daysBetween(state.today, s);
  if (d === 0) return 'היום';
  if (d === 1) return 'מחר';
  if (d === -1) return 'אתמול';
  if (d < 0) return `לפני ${n(-d)} ימים`;
  if (d < 14) return `בעוד ${n(d)} ימים`;
  return date(s);
}
const time = (iso: string) => {
  const t = new Date(iso);
  const hm = t.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  return todayString(t) === state.today ? n(hm) : `${date(todayString(t))} ${n(hm)}`;
};
const OWNER_COLOR: Record<string, string> = { 'חתן': 'var(--teal)', 'כלה': 'var(--rose)', 'שנינו': 'var(--mustard)' };

// ---------- API ----------

class ApiError extends Error {
  constructor(public status: number, public body: any) { super(body?.error || `http ${status}`); }
}

async function api(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(path, {
    ...init,
    cache: 'no-store',
    headers: { 'x-app-code': encodeURIComponent(state.code), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

function handleApiError(e: unknown): 'stop' | 'retry-later' {
  if (e instanceof ApiError) {
    if (e.status === 401) {
      state.status = 'code';
      return 'stop';
    }
    if (e.status === 503 && e.body?.error === 'setup') {
      state.status = 'setup';
      state.setupMissing = e.body.missing ?? [];
      return 'stop';
    }
    state.status = 'error';
    state.error = e.body?.message || 'משהו השתבש מול נושן';
    return 'retry-later';
  }
  // Network failure (offline / timeout): keep what's on the device.
  state.status = 'idle';
  return 'retry-later';
}

let refreshing: Promise<void> | null = null;
function refresh(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    if (!state.code) {
      state.status = 'code';
      render();
      return;
    }
    if (!navigator.onLine) {
      renderSync();
      return;
    }
    state.status = 'loading';
    renderSync();
    await flushQueue();
    const after = state.status as Status;
    if (after === 'code' || after === 'setup') return render();
    try {
      const d: Data = await api('/api/data');
      state.raw = d;
      store.saveData(d);
      state.status = 'idle';
      state.error = '';
    } catch (e) {
      handleApiError(e);
    }
    render();
    refreshNotices(true);
  })().finally(() => (refreshing = null));
  return refreshing;
}

let inflight = '';
async function flushQueue() {
  while (state.queue.length && navigator.onLine) {
    const q = state.queue[0];
    inflight = q.id;
    try {
      const res = await api(`/api/tasks/${q.taskId}/status`, { method: 'POST', body: JSON.stringify({ status: q.status }) });
      if (state.raw && res?.task) {
        state.raw = { ...state.raw, tasks: state.raw.tasks.map((t) => (t.id === res.task.id ? res.task : t)) };
        store.saveData(state.raw);
      }
      state.queue = state.queue.filter((x) => x.id !== q.id);
      store.saveQueue(state.queue);
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) {
        state.queue = state.queue.filter((x) => x.id !== q.id); // can never succeed
        store.saveQueue(state.queue);
        continue;
      }
      handleApiError(e);
      break;
    } finally {
      inflight = '';
    }
  }
  renderSync();
}

/** Change a task's status: shows at once, saved on the phone, sent to Notion now or when back online. */
function setStatus(taskId: string, status: string, undoable = true) {
  const before = data()?.tasks.find((t) => t.id === taskId);
  if (!before || before.status === status) return;
  const change: QueuedChange = { id: store.newId(), taskId, status, at: new Date().toISOString() };
  state.queue = [...state.queue.filter((x) => x.taskId !== taskId || x.id === inflight), change];
  store.saveQueue(state.queue);
  render();
  if (state.sub?.kind === 'task' && state.sub.id === taskId) openTask(taskId, false);
  const msg = status === DONE ? 'סומן כבוצע 🎉' : `הסטטוס עודכן ל„${status}”`;
  toast(msg, undoable ? { label: 'ביטול', run: () => setStatus(taskId, before.status, false) } : undefined);
  refreshNotices(false);
  if (navigator.onLine) flushQueue().then(render);
}

// ---------- rendering ----------

const TITLES: Record<Tab, string> = { overview: 'החתונה שלנו', tasks: 'משימות', vendors: 'ספקים', settings: 'הגדרות' };

function render() {
  const keep = pane.scrollTop;
  $('title').textContent = TITLES[state.tab];
  $('topActions').innerHTML = state.tab === 'settings' ? '' :
    `<button class="round-btn${state.status === 'loading' ? ' spin' : ''}" type="button" data-action="refresh" aria-label="רענון מנושן" data-testid="refresh"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"/></svg></button>`;
  document.querySelectorAll<HTMLElement>('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === state.tab));
  const gate = gateHTML();
  pane.innerHTML = gate ?? (state.tab === 'overview' ? overviewHTML() : state.tab === 'tasks' ? tasksHTML() : state.tab === 'vendors' ? vendorsHTML() : settingsHTML());
  pane.scrollTop = keep;
  renderSync();
}

function renderSync() {
  const el = $('sync');
  const q = state.queue.length;
  const btn = document.querySelector('[data-action="refresh"]');
  btn?.classList.toggle('spin', state.status === 'loading');
  let msg = '';
  if (q && !navigator.onLine) msg = `${q === 1 ? 'שינוי אחד ממתין' : `${q} שינויים ממתינים`} · יישלחו כשיחזור החיבור`;
  else if (q) msg = 'שולח שינויים לנושן…';
  else if (state.status === 'loading') msg = 'מתעדכן מנושן…';
  else if (state.status === 'error') msg = state.error;
  else if (state.raw) msg = `מעודכן מנושן · ${time(state.raw.fetchedAt)}`;
  el.innerHTML = msg;
  el.classList.toggle('warn', state.status === 'error' || (q > 0 && !navigator.onLine));
  el.dataset.testid = 'sync';
}

/** Screens shown instead of content: access code, server not set up, first load. */
function gateHTML(): string | null {
  if (state.tab === 'settings' && state.status !== 'code') return null;
  if (state.status === 'code') {
    return `
    <form class="gate" id="code-form" data-testid="code-gate" autocomplete="off">
      <div class="gate-ico">💍</div>
      <h2>ברוכים הבאים</h2>
      <p>הקלידו את קוד הכניסה שקיבלתם. צריך לעשות את זה רק פעם אחת בכל טלפון.</p>
      <input class="input code-input" name="code" type="password" inputmode="text" autocomplete="current-password" enterkeyhint="go" placeholder="קוד כניסה" data-testid="code-input" aria-label="קוד כניסה">
      ${state.code ? '<p class="error" data-testid="code-error">הקוד לא נכון. נסו שוב.</p>' : ''}
      <button class="btn btn-teal" type="submit" data-testid="code-submit">כניסה</button>
    </form>`;
  }
  if (state.status === 'setup' && !state.raw) {
    return `
    <div class="gate" data-testid="setup-gate">
      <div class="gate-ico">🛠️</div>
      <h2>כמעט מוכן</h2>
      <p>החיבור לנושן עוד לא הוגדר בשרת. חסר: ${state.setupMissing.map((m) => n(esc(m))).join(', ')}.</p>
      <button class="btn btn-ghost" type="button" data-action="refresh">לנסות שוב</button>
    </div>`;
  }
  if (!state.raw) {
    if (!navigator.onLine) return `<div class="gate"><div class="gate-ico">📡</div><h2>אין חיבור</h2><p>בפעם הראשונה צריך חיבור לרשת כדי להביא את הנתונים מנושן.</p></div>`;
    if (state.status === 'error') return `<div class="gate"><div class="gate-ico">😕</div><h2>לא הצלחתי להביא נתונים</h2><p>${esc(state.error)}</p><button class="btn btn-ghost" type="button" data-action="refresh">לנסות שוב</button></div>`;
    return `<div class="gate" data-testid="loading"><div class="spinner"></div><p>מביא את הנתונים מנושן…</p></div>`;
  }
  return null;
}

function ring(pct: number): string {
  const r = 46, c = 2 * Math.PI * r;
  return `<svg class="ring" viewBox="0 0 110 110" aria-hidden="true">
    <circle cx="55" cy="55" r="${r}" class="ring-bg"/>
    <circle cx="55" cy="55" r="${r}" class="ring-fg" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(1)}"/>
  </svg>`;
}

function overviewHTML(): string {
  const d = data()!;
  const days = daysBetween(state.today, WEDDING);
  const all = progress(d.tasks);
  const high = progress(d.tasks.filter((t) => t.priority === 'גבוהה'));
  const vs = vendorSummary(d.vendors);
  const next = upNext(d.tasks, state.today, 30);
  const cats = byCategory(d.tasks);

  const countdown = days > 0
    ? `<div class="k-label">עד החתונה</div><div class="k-value" data-testid="days-left">${n(days)}</div><div class="k-sub">${days === 1 ? 'יום' : 'ימים'} · יום שני, ${date(WEDDING, true)}</div>`
    : days === 0 ? `<div class="k-value">היום! 💍</div><div class="k-sub">מזל טוב</div>`
      : `<div class="k-value">מזל טוב 💍</div><div class="k-sub">${date(WEDDING, true)}</div>`;

  return `
  <div class="totals">
    <div class="card hero" data-testid="countdown">${countdown}</div>
    <div class="card side ring-card" data-testid="progress-card">
      <div class="ring-wrap">${ring(all.pct)}<div class="ring-pct">${n(all.pct + '%')}</div></div>
      <div class="k-sub" data-testid="progress-text">${n(all.done)} מתוך ${n(all.total)} משימות</div>
    </div>
  </div>

  <div class="stats">
    <button class="stat" type="button" data-action="go-filter" data-filter="open" data-testid="stat-high">
      <span class="stat-v">${n(high.done)} <small>מתוך ${n(high.total)}</small></span><span class="stat-l">משימות חשובות הושלמו</span>
    </button>
    <button class="stat" type="button" data-action="tab" data-tab="vendors" data-testid="stat-vendors">
      <span class="stat-v">${n(vs.signed)}</span><span class="stat-l">${vs.signed === 1 ? 'ספק סגור' : 'ספקים סגורים'}${vs.inTalks ? ` · ${n(vs.inTalks)} בבדיקה` : ''}</span>
    </button>
  </div>

  <div class="section">על הפרק בחודש הקרוב</div>
  ${next.length ? `<div class="list" data-testid="up-next">${next.slice(0, 5).map((t) => taskRow(t)).join('')}
    ${next.length > 5 ? `<button class="more" type="button" data-action="go-filter" data-filter="soon">עוד ${n(next.length - 5)} משימות ›</button>` : ''}</div>`
    : `<div class="empty-note" data-testid="up-next-empty">אין משימות חשובות פתוחות לחודש הקרוב. נשימה עמוקה 😌</div>`}

  <div class="section">התקדמות לפי נושא</div>
  <div class="list bars" data-testid="categories">${cats.map((c) => `
    <button class="bar-row" type="button" data-action="go-category" data-category="${esc(c.name)}">
      <span class="bar-top"><span class="bar-name">${esc(c.name)}</span><span class="bar-count">${c.pct === 100 ? '✓ הושלם' : `${n(c.done)} מתוך ${n(c.total)}`}</span></span>
      <span class="bar"><span class="bar-fill${c.pct === 100 ? ' full' : ''}" style="width:${Math.max(c.pct, c.done ? 4 : 0)}%"></span></span>
    </button>`).join('')}</div>`;
}

function taskRow(t: Task, showMeta = true): string {
  const g = groupOf(t.status);
  const overdue = isOpen(t) && t.deadline && t.deadline < state.today;
  const meta = [
    t.deadline ? `<span class="${overdue ? 'late' : ''}">${relDay(t.deadline)}</span>` : '',
    t.owner ? `<span class="owner"><i style="background:${OWNER_COLOR[t.owner] ?? 'var(--faint)'}"></i>${esc(t.owner)}</span>` : '',
    g === 'doing' ? esc(t.status) : '',
  ].filter(Boolean);
  return `
  <div class="row task-row${g === 'done' ? ' is-done' : ''}${g === 'na' ? ' is-na' : ''}" data-testid="task-${esc(t.id)}">
    <button class="check-btn" type="button" data-action="toggle" data-id="${esc(t.id)}" aria-label="${g === 'done' ? 'החזרה לפתוח' : 'סימון כבוצע'}" aria-pressed="${g === 'done'}"><span class="check-mark"></span></button>
    <button class="row-body" type="button" data-action="task" data-id="${esc(t.id)}">
      <span class="row-name">${t.priority === 'גבוהה' && isOpen(t) ? '<span class="prio" aria-label="חשוב">●</span>' : ''}${esc(t.title)}</span>
      ${showMeta && meta.length ? `<span class="row-meta">${meta.join(' · ')}</span>` : ''}
    </button>
  </div>`;
}

const FILTERS: [Filter, string][] = [['open', 'פתוחות'], ['soon', 'חשובות החודש'], ['bride', 'של הכלה'], ['groom', 'של החתן'], ['both', 'שנינו'], ['done', 'בוצעו']];

function filtered(tasks: Task[]): Task[] {
  let list = state.category ? tasks.filter((t) => (t.category || 'כללי') === state.category) : tasks;
  switch (state.filter) {
    case 'open': return sortOpen(list);
    case 'soon': return upNext(list, state.today, 30);
    case 'bride': return sortOpen(list.filter((t) => t.owner === 'כלה'));
    case 'groom': return sortOpen(list.filter((t) => t.owner === 'חתן'));
    case 'both': return sortOpen(list.filter((t) => t.owner === 'שנינו'));
    case 'done':
      list = list.filter((t) => groupOf(t.status) === 'done');
      return list.sort((a, b) => (b.deadline || '').localeCompare(a.deadline || ''));
  }
}

function tasksHTML(): string {
  const d = data()!;
  const list = filtered(d.tasks);
  const chips = FILTERS.map(([f, label]) => `<button type="button" class="chip${state.filter === f ? ' on' : ''}" data-action="filter" data-filter="${f}" data-testid="filter-${f}">${label}</button>`).join('');
  const catChip = state.category
    ? `<button type="button" class="cat-chip" data-action="clear-category" data-testid="category-chip">נושא: ${esc(state.category)} <span aria-hidden="true">✕</span><span class="sr">ניקוי</span></button>` : '';

  let body = '';
  if (!list.length) {
    body = `<div class="empty-note">${state.filter === 'done' ? 'עוד לא סומנו משימות כבוצעו.' : 'אין כאן משימות פתוחות 🎉'}</div>`;
  } else if (state.filter === 'done') {
    body = `<div class="list">${list.map((t) => taskRow(t)).join('')}</div>`;
  } else {
    const groups = new Map<string, Task[]>();
    for (const t of list) {
      const b = bucketOf(t, state.today);
      groups.set(b, [...(groups.get(b) ?? []), t]);
    }
    body = [...groups.entries()].map(([b, ts]) => {
      const head = b === 'overdue' ? 'עבר התאריך' : b === 'none' ? 'בלי תאריך' : (() => {
        const [y, m] = b.split('-').map(Number);
        return `${MONTHS[m - 1]}${y !== Number(state.today.slice(0, 4)) ? ` ${n(y)}` : ''}`;
      })();
      return `<div class="section month-head">${head} <span class="chip-sub">${n(ts.length)}</span></div><div class="list">${ts.map((t) => taskRow(t)).join('')}</div>`;
    }).join('');
  }
  return `<div class="chips" data-testid="filters">${chips}</div>${catChip}${body}`;
}

const STAGE_TITLE: Record<string, string> = { signed: 'חוזה חתום', quote: 'הצעת מחיר', checking: 'בבדיקה' };

function vendorsHTML(): string {
  const d = data()!;
  const vs = vendorSummary(d.vendors);
  const active = d.vendors.filter((v) => stageOf(v.contract) !== 'rejected');
  if (!active.length) {
    return `<div class="empty-note" data-testid="vendors-empty">עוד לא נוספו ספקים בנושן. כשיתווספו, הם יופיעו כאן לפי מצב החוזה.</div>`;
  }
  const sections = (['signed', 'quote', 'checking'] as const).map((s) => {
    const list = active.filter((v) => stageOf(v.contract) === s).sort((a, b) => a.name.localeCompare(b.name, 'he'));
    if (!list.length) return '';
    return `<div class="section">${STAGE_TITLE[s]} <span class="chip-sub">${n(list.length)}</span></div>
    <div class="list">${list.map((v) => `
      <button class="row" type="button" data-action="vendor" data-id="${esc(v.id)}" data-testid="vendor-${esc(v.name)}">
        <span class="dot stage-${s}">${esc(v.name.trim().charAt(0))}</span>
        <span class="row-main"><span class="row-name">${esc(v.name)}</span><span class="row-meta">${esc(v.type || 'ספק')}${v.nextPayment ? ` · תשלום ${relDay(v.nextPayment)}` : ''}</span></span>
        ${v.total ? `<span class="row-amt">${ils(v.total)}${v.paid ? `<span class="per">שולם ${ils(v.paid)}</span>` : ''}</span>` : ''}
      </button>`).join('')}</div>`;
  }).join('');
  const money = vs.price ? `<div class="card side money-card" data-testid="vendor-money"><div class="k-label">ספקים סגורים</div><div class="k-value">${ils(vs.price)}</div><div class="k-sub">שולם ${ils(vs.paid)} · נשאר ${ils(vs.price - vs.paid)}</div></div>` : '';
  return money + sections;
}

// ---------- settings ----------

const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

function notificationsHTML(): string {
  const shareIcon = `<svg class="share-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M6 11H5v10h14V11h-1"/></svg>`;
  if (isIOS() && !isStandalone()) {
    return `<div class="group" data-testid="install-help">
      <span class="status warn">צריך להוסיף למסך הבית</span>
      <p style="margin-top:8px">באייפון התראות ומספר על האייקון עובדים רק כשהאפליקציה נפתחת ממסך הבית (iOS ${n('16.4')} ומעלה):</p>
      <ol>
        <li>בספארי, לוחצים על כפתור השיתוף ${shareIcon}</li>
        <li>בוחרים „הוספה למסך הבית”</li>
        <li>פותחים את „החתונה” מהאייקון וחוזרים לכאן</li>
      </ol>
    </div>`;
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    return `<div class="group"><span class="status">לא נתמך</span><p style="margin-top:8px">הדפדפן הזה לא תומך בהתראות.</p></div>`;
  }
  const perm = Notification.permission;
  if (perm === 'granted') {
    return `<div class="group" data-testid="notif"><span class="status ok">תזכורות פעילות</span>
      <p style="margin-top:8px">פעם ביום, כשפותחים את האפליקציה, מופיעה תזכורת אם יש משימה חשובה ב־${n(3)} הימים הקרובים. המספר על האייקון הוא כמה משימות פתוחות עבר להן התאריך או שהן להיום.</p>
      <button class="btn btn-ghost" type="button" data-action="test-notif">תזכורת לדוגמה</button></div>`;
  }
  if (perm === 'denied') {
    return `<div class="group" data-testid="notif"><span class="status warn">התראות חסומות</span><p style="margin-top:8px">אפשר להפעיל אותן בהגדרות המכשיר › התראות › החתונה.</p></div>`;
  }
  return `<div class="group" data-testid="notif"><p>תזכורת כשמשימה חשובה מתקרבת, ועל האייקון מספר המשימות שעבר להן התאריך או שהן להיום.</p>
    <button class="btn btn-teal" type="button" data-action="enable-notif" data-testid="enable-notif">הפעלת תזכורות</button></div>`;
}

function settingsHTML(): string {
  const themes: [store.Theme, string][] = [['device', 'לפי המכשיר'], ['light', 'בהיר'], ['dark', 'כהה']];
  const d = state.raw;
  return `
  <div class="section" style="margin-top:6px">מראה</div>
  <div class="segment" data-testid="theme">${themes.map(([v, l]) => `<button type="button" class="${state.theme === v ? 'on' : ''}" data-action="theme" data-theme="${v}">${l}</button>`).join('')}</div>

  <div class="section">תזכורות</div>
  ${notificationsHTML()}

  <div class="section">נתונים</div>
  <div class="group">
    <p>הכול מגיע מנושן, ושם הוא נשאר. סימון „בוצע” כאן מתעדכן גם בנושן. בלי חיבור, השינוי נשמר בטלפון ונשלח כשהחיבור חוזר.</p>
    ${d ? `<p>${n(d.tasks.length)} משימות · ${n(d.vendors.length)} ספקים · עודכן ${time(d.fetchedAt)}</p>` : ''}
    <button class="btn btn-ghost" type="button" data-action="refresh">רענון מנושן</button>
    <button class="btn btn-ghost" type="button" data-action="logout" data-testid="logout">החלפת קוד כניסה</button>
  </div>

  <div class="section">על האפליקציה</div>
  <div class="group"><p>החתונה שלנו · גרסה ${n(esc(window.BUILD_ID))}</p></div>`;
}

function applyTheme(t: store.Theme) {
  state.theme = t;
  store.saveTheme(t);
  const root = document.documentElement;
  if (t === 'device') delete root.dataset.theme;
  else root.dataset.theme = t;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    const isDark = (m.getAttribute('media') || '').includes('dark');
    const dark = t === 'device' ? isDark : t === 'dark';
    m.content = dark ? '#1C1917' : '#F6EFE6';
  });
}

// ---------- full-screen sub-views (task / vendor) ----------

let subToken = 0;

function showSub(html: string, push: boolean, hash: string) {
  subToken++;
  const wasOpen = !sub.hidden && !sub.classList.contains('leave');
  sub.innerHTML = html + '<div class="edge" aria-hidden="true"></div>';
  sub.hidden = false;
  sub.classList.remove('leave');
  sub.style.transform = '';
  if (!wasOpen) {
    sub.classList.add('enter');
    sub.addEventListener('animationend', () => sub.classList.remove('enter'), { once: true });
  }
  if (push) history.pushState({ sub: hash }, '', `#${hash}`);
}

function subBar(title: string) {
  return `<div class="sub-bar"><button class="text-btn back" type="button" data-action="back" data-testid="sub-back">‹ חזרה</button><h2>${esc(title)}</h2><span class="text-btn" aria-hidden="true"></span></div>`;
}

function openTask(id: string, push = true) {
  const t = data()?.tasks.find((x) => x.id === id);
  if (!t) return;
  if (!state.sub) scrollPos[state.tab] = pane.scrollTop;
  state.sub = { kind: 'task', id };
  const g = groupOf(t.status);
  const keep = (sub.querySelector('.sub-pane') as HTMLElement | null)?.scrollTop ?? 0;
  showSub(`
    ${subBar('משימה')}
    <div class="sub-pane" data-testid="task-detail">
      <h1 class="detail-title">${esc(t.title)}</h1>
      <div class="facts">
        ${fact('סטטוס', `<span class="pill g-${g}">${esc(t.status)}</span>`)}
        ${t.deadline ? fact('עד', `${date(t.deadline, true)} <span class="muted">· ${relDay(t.deadline)}</span>`) : ''}
        ${t.owner ? fact('אחראי', esc(t.owner)) : ''}
        ${t.category ? fact('נושא', esc(t.category)) : ''}
        ${t.priority ? fact('עדיפות', esc(t.priority)) : ''}
      </div>
      ${t.notes ? `<div class="notes">${esc(t.notes).replace(/\n/g, '<br>')}</div>` : ''}
      ${g === 'done'
        ? `<button class="btn btn-ghost" type="button" data-action="set-status" data-id="${esc(t.id)}" data-status="${OPEN}" data-testid="reopen">החזרה לרשימה</button>`
        : `<button class="btn btn-teal" type="button" data-action="set-status" data-id="${esc(t.id)}" data-status="${DONE}" data-testid="mark-done">סימון כבוצע ✓</button>`}
      <div class="section">שינוי סטטוס</div>
      <div class="status-chips">${STATUSES.map((s) => `<button type="button" class="chip${s === t.status ? ' on' : ''}" data-action="set-status" data-id="${esc(t.id)}" data-status="${s}">${s}</button>`).join('')}</div>
      ${t.url ? `<a class="btn btn-ghost notion-link" href="${esc(t.url)}" target="_blank" rel="noopener">פתיחה בנושן</a>` : ''}
    </div>`, push, `task/${t.id}`);
  const sp = sub.querySelector('.sub-pane') as HTMLElement | null;
  if (sp && !push) sp.scrollTop = keep;
}

function fact(k: string, v: string) {
  return `<div class="fact"><span class="fact-k">${k}</span><span class="fact-v">${v}</span></div>`;
}

function openVendor(id: string, push = true) {
  const v = data()?.vendors.find((x) => x.id === id);
  if (!v) return;
  if (!state.sub) scrollPos[state.tab] = pane.scrollTop;
  state.sub = { kind: 'vendor', id };
  const tel = v.phone.replace(/[^\d+]/g, '');
  showSub(`
    ${subBar('ספק')}
    <div class="sub-pane" data-testid="vendor-detail">
      <h1 class="detail-title">${esc(v.name)}</h1>
      <div class="facts">
        ${fact('סוג', esc(v.type || 'ספק'))}
        ${fact('חוזה', `<span class="pill stage-${stageOf(v.contract)}">${esc(v.contract)}</span>`)}
        ${v.contact ? fact('איש קשר', esc(v.contact)) : ''}
        ${v.total != null ? fact('מחיר', ils(v.total)) : ''}
        ${v.deposit != null ? fact('מקדמה', ils(v.deposit)) : ''}
        ${v.paid != null ? fact('שולם', ils(v.paid)) : ''}
        ${v.total != null && v.paid != null ? fact('נשאר', ils(v.total - v.paid)) : ''}
        ${v.nextPayment ? fact('תשלום הבא', date(v.nextPayment, true)) : ''}
      </div>
      ${v.notes ? `<div class="notes">${esc(v.notes).replace(/\n/g, '<br>')}</div>` : ''}
      ${tel ? `<a class="btn btn-teal" href="tel:${esc(tel)}" data-testid="vendor-call">התקשרות · ${n(esc(v.phone))}</a>` : ''}
      ${v.email ? `<a class="btn btn-ghost" href="mailto:${esc(v.email)}">שליחת מייל</a>` : ''}
      ${v.url ? `<a class="btn btn-ghost notion-link" href="${esc(v.url)}" target="_blank" rel="noopener">פתיחה בנושן</a>` : ''}
    </div>`, push, `vendor/${v.id}`);
}

function closeSub(fromPop = false) {
  if (!state.sub) return;
  state.sub = null;
  sub.classList.remove('enter');
  sub.style.transition = '';
  sub.classList.add('leave');
  const token = ++subToken;
  const done = () => {
    if (token !== subToken) return;
    sub.hidden = true;
    sub.classList.remove('leave');
    sub.style.transform = '';
    sub.innerHTML = '';
  };
  sub.addEventListener('transitionend', done, { once: true });
  setTimeout(done, 320);
  if (!fromPop && /^#(task|vendor)\//.test(location.hash)) history.back();
  render();
  pane.scrollTop = scrollPos[state.tab] ?? 0;
  if (state.updateWaiting) maybeApplyUpdate();
}

// ---------- sheets & toast ----------

function openSheet(html: string) {
  layer.innerHTML = `<div class="scrim" data-action="close-sheet"></div><div class="sheet" role="dialog" aria-modal="true" data-testid="sheet"><div class="grabber"></div>${html}</div>`;
  requestAnimationFrame(() => layer.querySelectorAll('.scrim, .sheet').forEach((e) => e.classList.add('show')));
}

function closeSheet() {
  const items = layer.querySelectorAll('.scrim, .sheet');
  if (!items.length) return;
  items.forEach((e) => e.classList.remove('show'));
  setTimeout(() => { if (!layer.querySelector('.show')) layer.innerHTML = ''; }, 250);
}

let toastTimer = 0;
let toastUndo: (() => void) | undefined;
function toast(msg: string, action?: { label: string; run: () => void }) {
  toastUndo = action?.run;
  toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" data-action="toast-action">${esc(action.label)}</button>` : ''}`;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), action ? 5000 : 2200);
}

// ---------- events ----------

function goTab(tab: Tab) {
  if (state.sub) closeSub();
  if (tab === state.tab) return scrollTop();
  scrollPos[state.tab] = pane.scrollTop;
  state.tab = tab;
  history.replaceState(null, '', `#${tab}`);
  pane.scrollTop = 0;
  render();
  pane.scrollTop = scrollPos[tab] ?? 0;
}

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!el) return;
  switch (el.dataset.action) {
    case 'tab': return goTab(el.dataset.tab as Tab);
    case 'to-top': return scrollTop();
    case 'refresh': return void refresh();
    case 'task': return openTask(el.dataset.id!);
    case 'vendor': return openVendor(el.dataset.id!);
    case 'back': return closeSub();
    case 'toggle': {
      const t = data()?.tasks.find((x) => x.id === el.dataset.id);
      if (t) setStatus(t.id, groupOf(t.status) === 'done' ? OPEN : DONE);
      return;
    }
    case 'set-status': return setStatus(el.dataset.id!, el.dataset.status!);
    case 'filter':
      state.filter = el.dataset.filter as Filter;
      pane.scrollTop = 0;
      return render();
    case 'go-filter':
      state.filter = el.dataset.filter as Filter;
      state.category = null;
      scrollPos.tasks = 0;
      return goTab('tasks');
    case 'go-category':
      state.category = el.dataset.category!;
      state.filter = 'open';
      scrollPos.tasks = 0;
      return goTab('tasks');
    case 'clear-category':
      state.category = null;
      return render();
    case 'close-sheet': return closeSheet();
    case 'theme':
      applyTheme(el.dataset.theme as store.Theme);
      return render();
    case 'enable-notif': return void enableNotifications();
    case 'test-notif': return void testNotification();
    case 'logout':
      return openSheet(`
        <h3>להחליף קוד כניסה?</h3>
        <p>האפליקציה תבקש את הקוד מחדש. הנתונים בנושן לא משתנים.</p>
        <button class="btn btn-danger" type="button" data-action="confirm-logout" data-testid="confirm-logout">החלפת קוד</button>
        <button class="btn btn-ghost" type="button" data-action="close-sheet">ביטול</button>`);
    case 'confirm-logout':
      closeSheet();
      state.code = '';
      store.saveCode('');
      state.status = 'code';
      return render();
    case 'reload':
      if (state.sub) closeSub(true);
      history.replaceState(null, '', `#${state.tab}`);
      return location.reload();
    case 'toast-action': {
      const run = toastUndo;
      toastUndo = undefined;
      toastEl.classList.remove('show');
      run?.();
      return;
    }
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement;
  if (f.id !== 'code-form') return;
  const code = String(new FormData(f).get('code') ?? '').trim();
  if (!code) return;
  (document.activeElement as HTMLElement | null)?.blur?.();
  state.code = code;
  store.saveCode(code);
  state.status = 'loading';
  render();
  refresh().then(() => {
    if (state.status === 'code') {
      const input = pane.querySelector<HTMLInputElement>('[data-testid="code-input"]');
      input?.focus();
    }
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (layer.querySelector('.sheet')) closeSheet();
  else if (state.sub) closeSub();
});

pane.addEventListener('scroll', () => { if (!state.sub) scrollPos[state.tab] = pane.scrollTop; }, { passive: true });

function scrollTop() {
  const target = state.sub ? (sub.querySelector('.sub-pane') as HTMLElement | null) : pane;
  target?.scrollTo({ top: 0, behavior: 'smooth' });
}
sub.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('.sub-bar h2')) scrollTop(); });

window.addEventListener('popstate', () => {
  if (state.sub && !/^#(task|vendor)\//.test(location.hash)) {
    closeSheet();
    closeSub(true);
  }
});

window.addEventListener('storage', (e) => {
  if (e.key === store.DATA_KEY || e.key === store.QUEUE_KEY) {
    state.raw = store.loadData();
    state.queue = store.loadQueue();
    render();
  }
});

// Swipe back from the leading (right, in RTL) edge of a full-screen sub-view.
(() => {
  let startX = 0, startY = 0, dx = 0, tracking = false, decided = false, t0 = 0;
  sub.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    const r = sub.getBoundingClientRect();
    if (e.touches.length !== 1 || r.right - t.clientX > 28) return;
    tracking = true; decided = false; dx = 0; startX = t.clientX; startY = t.clientY; t0 = Date.now();
  }, { passive: true });
  sub.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    const t = e.touches[0];
    const mx = startX - t.clientX;
    const my = Math.abs(t.clientY - startY);
    if (!decided) {
      if (Math.abs(mx) < 8 && my < 8) return;
      decided = true;
      if (my > Math.abs(mx) || mx < 0) { tracking = false; return; }
      sub.style.transition = 'none';
    }
    dx = Math.max(0, mx);
    sub.style.transform = `translateX(${-dx}px)`;
    e.preventDefault();
  }, { passive: false });
  const end = () => {
    if (!tracking) return;
    tracking = false;
    const w = sub.clientWidth;
    const fast = dx > 40 && dx / Math.max(1, Date.now() - t0) > 0.5;
    sub.style.transition = 'transform .2s ease-out';
    if (dx > w * 0.33 || fast) {
      sub.style.transform = `translateX(${-w}px)`;
      setTimeout(() => closeSub(), 180);
    } else sub.style.transform = '';
  };
  sub.addEventListener('touchend', end);
  sub.addEventListener('touchcancel', end);
})();

// ---------- notifications & badge ----------

async function refreshNotices(notify: boolean) {
  const d = data();
  if (!d) return;
  const count = badgeCount(d.tasks, state.today);
  try {
    if (count) await (navigator as any).setAppBadge?.(count);
    else await (navigator as any).clearAppBadge?.();
  } catch { /* badge not supported */ }
  if (!notify || !('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
  const soon = upNext(d.tasks, state.today, 3);
  const shown = store.loadNotified();
  const key = `daily:${state.today}`;
  if (!soon.length || shown[key]) return;
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification(soon.length === 1 ? 'משימה חשובה מתקרבת' : `${soon.length} משימות חשובות מתקרבות`, {
    body: soon.slice(0, 3).map((t) => t.title).join(' · '), tag: 'daily', lang: 'he', dir: 'rtl',
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: '/#tasks' },
  });
  store.saveNotified({ [key]: state.today });
}

async function enableNotifications() {
  try {
    const result = await Notification.requestPermission(); // only from a button tap, as iOS requires
    if (result === 'granted') {
      toast('התזכורות הופעלו');
      await refreshNotices(true);
    } else toast('ההתראות לא אושרו');
  } catch {
    toast('לא ניתן להפעיל התראות כאן');
  }
  render();
}

async function testNotification() {
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification('החתונה שלנו', { body: 'כך תיראה תזכורת למשימה חשובה.', tag: 'test', lang: 'he', dir: 'rtl', icon: '/icons/icon-192.png', data: { url: '/#tasks' } });
}

/** The old "קבועים" app left a badge and maybe notifications: clear them once. */
async function clearOldAppTraces() {
  try { await (navigator as any).clearAppBadge?.(); } catch { /* ignore */ }
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      (await reg.getNotifications()).forEach((nt) => nt.close());
    }
  } catch { /* ignore */ }
}

// ---------- connection, freshness & updates ----------

function updateOnline() {
  $('offline').hidden = navigator.onLine;
  renderSync();
}
window.addEventListener('online', () => { updateOnline(); refresh(); checkVersion(); });
window.addEventListener('offline', updateOnline);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const t = todayString();
  if (t !== state.today) state.today = t;
  render();
  refresh();
  checkVersion();
});

let latestBuild = '';
async function checkVersion() {
  if (!navigator.onLine) return;
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const { build } = await res.json();
    if (build && build !== window.BUILD_ID) {
      latestBuild = build;
      state.updateWaiting = true;
      maybeApplyUpdate();
    }
  } catch { /* offline: try again later */ }
}

function busy(): boolean {
  const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.value !== '';
  return !!state.sub || !!layer.querySelector('.sheet') || typing;
}

function maybeApplyUpdate() {
  const tried = sessionStorage.getItem('reloadedFor') === latestBuild;
  if (!busy() && !tried) {
    sessionStorage.setItem('reloadedFor', latestBuild);
    history.replaceState(null, '', `#${state.tab}`);
    location.reload();
  } else {
    $('update').hidden = false;
  }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'navigate') routeTo(new URL(e.data.url, location.href).hash);
  });
}

function routeTo(hash: string) {
  const h = hash.replace(/^#/, '');
  if (h.startsWith('task/')) return openTask(decodeURIComponent(h.slice(5)), true);
  if (h.startsWith('vendor/')) return openVendor(decodeURIComponent(h.slice(7)), true);
  if ((TABS as string[]).includes(h)) goTab(h as Tab);
}

// ---------- start ----------

applyTheme(state.theme);
updateOnline();
if (cleanedOldApp) clearOldAppTraces();
const startHash = location.hash.replace(/^#/, '');
if ((TABS as string[]).includes(startHash)) state.tab = startHash as Tab;
if (!state.code) state.status = 'code';
history.replaceState(null, '', `#${state.tab}`);
render();
if (startHash.startsWith('task/')) openTask(decodeURIComponent(startHash.slice(5)));
else if (startHash.startsWith('vendor/')) openVendor(decodeURIComponent(startHash.slice(7)));
refreshNotices(false);
refresh();
checkVersion();
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  refresh();
  checkVersion();
}, 3 * 60_000);
