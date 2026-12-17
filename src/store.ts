// On-device storage (localStorage), all keys under the "wedding:" prefix.
import type { Data } from './notion';
import type { QueuedChange } from './stats';

const P = 'wedding:';
const K = {
  data: `${P}data`, queue: `${P}queue`, code: `${P}code`, theme: `${P}theme`, notified: `${P}notified`, migrated: `${P}migrated`,
};
export const DATA_KEY = K.data;
export const QUEUE_KEY = K.queue;

export type Theme = 'device' | 'light' | 'dark';

function get(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function set(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}
function del(key: string) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}
function readJSON<T>(key: string, fallback: T): T {
  const raw = get(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/**
 * First run after replacing the old "קבועים" app at the same address: drop its data.
 * Returns true when this run did the cleanup (the caller then clears the badge and old notifications).
 */
export function migrateFromOldApp(): boolean {
  if (get(K.migrated)) return false;
  try {
    const old: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('fixedPayments:') || k === 'periodicPayments')) old.push(k);
    }
    old.forEach(del);
  } catch { /* storage unavailable */ }
  set(K.migrated, new Date().toISOString());
  return true;
}

export const loadData = (): Data | null => {
  const d = readJSON<Data | null>(K.data, null);
  return d && Array.isArray(d.tasks) && Array.isArray(d.vendors) ? d : null;
};
export const saveData = (d: Data) => set(K.data, JSON.stringify(d));

export const loadQueue = (): QueuedChange[] => {
  const q = readJSON<QueuedChange[]>(K.queue, []);
  return Array.isArray(q) ? q.filter((x) => x && x.id && x.taskId && x.status) : [];
};
export const saveQueue = (q: QueuedChange[]) => set(K.queue, JSON.stringify(q));

export const loadCode = () => get(K.code) ?? '';
export const saveCode = (c: string) => (c ? set(K.code, c) : (del(K.code), true));

export function loadTheme(): Theme {
  const t = get(K.theme);
  return t === 'light' || t === 'dark' ? t : 'device';
}
export const saveTheme = (t: Theme) => set(K.theme, t);

export const loadNotified = () => readJSON<Record<string, string>>(K.notified, {});
export const saveNotified = (m: Record<string, string>) => set(K.notified, JSON.stringify(m));

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
