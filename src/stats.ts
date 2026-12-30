// Progress math for the overview. Pure functions (tested in tests/stats.test.ts).
import { Data, Task, Vendor, groupOf, stageOf } from './notion';

export const WEDDING = '2027-03-29';

export function todayString(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole days from a to b (both YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

export function addDays(s: string, n: number): string {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export const isOpen = (t: Task) => { const g = groupOf(t.status); return g === 'todo' || g === 'doing'; };
export const counts = (t: Task) => groupOf(t.status) !== 'na';

export interface Progress { done: number; total: number; pct: number }

export function progress(tasks: Task[]): Progress {
  const relevant = tasks.filter(counts);
  const done = relevant.filter((t) => groupOf(t.status) === 'done').length;
  return { done, total: relevant.length, pct: relevant.length ? Math.round((done / relevant.length) * 100) : 0 };
}

export interface CategoryRow extends Progress { name: string; open: number }

/** Progress per category: furthest along first, so the screen opens on what's already handled. */
export function byCategory(tasks: Task[]): CategoryRow[] {
  const map = new Map<string, Task[]>();
  for (const t of tasks.filter(counts)) {
    const k = t.category || 'כללי';
    map.set(k, [...(map.get(k) ?? []), t]);
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, ...progress(list), open: list.filter(isOpen).length }))
    .sort((a, b) => b.pct - a.pct || b.total - a.total || a.name.localeCompare(b.name, 'he'));
}

const PRIO: Record<string, number> = { 'גבוהה': 0, 'בינונית': 1, 'נמוכה': 2 };

/** Open tasks by deadline (no date last), high priority first on the same day. */
export function sortOpen(tasks: Task[]): Task[] {
  return tasks.filter(isOpen).sort((a, b) => {
    if (a.deadline !== b.deadline) return !a.deadline ? 1 : !b.deadline ? -1 : a.deadline < b.deadline ? -1 : 1;
    return (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3) || a.title.localeCompare(b.title, 'he');
  });
}

/** "On the table now": open high-priority tasks due within `days` (overdue included). */
export function upNext(tasks: Task[], today: string, days = 30): Task[] {
  const until = addDays(today, days);
  return sortOpen(tasks).filter((t) => t.priority === 'גבוהה' && t.deadline && t.deadline <= until);
}

/** Number on the app icon: open tasks that are overdue or due today (any priority). */
export function badgeCount(tasks: Task[], today: string): number {
  return tasks.filter((t) => isOpen(t) && t.deadline && t.deadline <= today).length;
}

export interface VendorSummary { signed: number; inTalks: number; total: number; paid: number; price: number }

export function vendorSummary(vendors: Vendor[]): VendorSummary {
  const active = vendors.filter((v) => stageOf(v.contract) !== 'rejected');
  const signed = active.filter((v) => stageOf(v.contract) === 'signed');
  return {
    signed: signed.length,
    inTalks: active.length - signed.length,
    total: active.length,
    price: signed.reduce((s, v) => s + (v.total ?? 0), 0),
    paid: signed.reduce((s, v) => s + (v.paid ?? 0), 0),
  };
}

export interface QueuedChange { id: string; taskId: string; status: string; at: string }

/** Apply changes still waiting to be sent, so the screen shows what the user did. */
export function withQueue(data: Data, queue: QueuedChange[]): Data {
  if (!queue.length) return data;
  const last = new Map<string, string>();
  for (const q of queue) last.set(q.taskId, q.status);
  return { ...data, tasks: data.tasks.map((t) => (last.has(t.id) ? { ...t, status: last.get(t.id)! } : t)) };
}

/** Month bucket for the task list: 'overdue', 'none' or YYYY-MM. */
export function bucketOf(t: Task, today: string): string {
  if (!t.deadline) return 'none';
  if (t.deadline < today && isOpen(t)) return 'overdue';
  return t.deadline.slice(0, 7);
}
