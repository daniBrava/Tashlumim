// Cloudflare Worker: serves the static app (./dist) and a small API that reads and updates
// the wedding workspace in Notion. The Notion token never leaves the server.
//
// Secrets (Cloudflare dashboard › Workers › snowy-queen-2bd3 › Settings › Variables and Secrets):
//   NOTION_TOKEN  — internal integration secret, with the integration connected to the wedding page
//   APP_CODE      — the access code the app asks for once on each phone
import { Data, isPageId, isValidStatus, statusPatch, toTask, toVendor } from '../src/notion';

export interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  NOTION_TOKEN?: string;
  APP_CODE?: string;
  TASKS_DS?: string;
  VENDORS_DS?: string;
  NOTION_API?: string; // override for tests
}

const DEFAULT_TASKS_DS = '438b75a6-49ed-81bb-81e8-000b8b7d5795';
const DEFAULT_VENDORS_DS = '438b75a6-49ed-817a-8931-000bee4624a7';
const NOTION_VERSION = '2025-09-03';
const CACHE_MS = 15_000;

let cache: { at: number; data: Data } | null = null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/** Constant-time comparison so the code can't be guessed by timing. */
function sameCode(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function notion(env: Env, path: string, init: { method: string; body?: unknown }) {
  const res = await fetch(`${env.NOTION_API || 'https://api.notion.com'}/v1/${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.message || `notion ${res.status}`), { status: res.status, code: body?.code });
  return body;
}

async function queryAll(env: Env, dataSource: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const body: any = await notion(env, `data_sources/${dataSource}/query`, {
      method: 'POST',
      body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
    });
    out.push(...(body.results ?? []).filter((p: any) => p.object === 'page' && !p.in_trash && !p.archived));
    if (!body.has_more || !body.next_cursor) break;
    cursor = body.next_cursor;
  }
  return out;
}

async function loadData(env: Env): Promise<Data> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const [tasks, vendors] = await Promise.all([
    queryAll(env, env.TASKS_DS || DEFAULT_TASKS_DS),
    queryAll(env, env.VENDORS_DS || DEFAULT_VENDORS_DS),
  ]);
  const data: Data = { fetchedAt: new Date().toISOString(), tasks: tasks.map(toTask), vendors: vendors.map(toVendor) };
  cache = { at: Date.now(), data };
  return data;
}

function notionError(e: any) {
  const status = e?.status;
  if (status === 401) return json({ error: 'notion-auth', message: 'מפתח הנושן לא תקין' }, 502);
  if (status === 404 || e?.code === 'object_not_found')
    return json({ error: 'notion-access', message: 'לחיבור בנושן אין גישה לעמוד החתונה' }, 502);
  if (status === 429) return json({ error: 'notion-busy', message: 'נושן עמוס, נסו שוב בעוד רגע' }, 503);
  return json({ error: 'notion', message: 'לא הצלחתי לדבר עם נושן' }, 502);
}

export async function handleApi(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const missing = [!env.NOTION_TOKEN && 'NOTION_TOKEN', !env.APP_CODE && 'APP_CODE'].filter(Boolean);
  if (missing.length) return json({ error: 'setup', missing }, 503);
  // The app sends the code URI-encoded (headers can't carry Hebrew letters).
  let given = '';
  try { given = decodeURIComponent(req.headers.get('x-app-code') ?? ''); } catch { /* malformed */ }
  if (!sameCode(given.trim(), env.APP_CODE!.trim())) return json({ error: 'code' }, 401);

  if (url.pathname === '/api/data' && req.method === 'GET') {
    try {
      return json(await loadData(env));
    } catch (e) {
      return notionError(e);
    }
  }

  const m = url.pathname.match(/^\/api\/tasks\/([0-9a-fA-F-]{32,36})\/status$/);
  if (m && req.method === 'POST') {
    if (!isPageId(m[1])) return json({ error: 'bad-id' }, 400);
    const body: any = await req.json().catch(() => null);
    if (!isValidStatus(body?.status)) return json({ error: 'bad-status' }, 400);
    try {
      const page = await notion(env, `pages/${m[1]}`, { method: 'PATCH', body: statusPatch(body.status) });
      cache = null;
      return json({ ok: true, task: toTask(page) });
    } catch (e) {
      return notionError(e);
    }
  }
  return json({ error: 'not-found' }, 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return handleApi(req, env);
    return env.ASSETS.fetch(req);
  },
};

/** Test hook. */
export function _resetCache() {
  cache = null;
}
