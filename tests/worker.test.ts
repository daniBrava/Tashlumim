import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { Env, _resetCache } from '../worker/index';
import { taskPage, vendorPage } from './fixtures';

type Call = { url: string; method: string; headers: Record<string, string>; body: any };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body: any };
const realFetch = globalThis.fetch;

beforeEach(() => {
  _resetCache();
  calls = [];
  globalThis.fetch = (async (url: string, init: any) => {
    const c: Call = { url: String(url), method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});

const env = (over: Partial<Env> = {}): Env => ({
  ASSETS: { fetch: async () => new Response('static', { status: 200 }) },
  NOTION_TOKEN: 'secret-token', APP_CODE: 'רימון-2027', ...over,
});
const req = (path: string, init: RequestInit & { code?: string } = {}) =>
  new Request(`https://x.test${path}`, { ...init, headers: { ...(init.code !== undefined ? { 'x-app-code': encodeURIComponent(init.code) } : {}), ...(init.headers || {}) } });

test('static paths go to the assets', async () => {
  const res = await worker.fetch(req('/'), env());
  assert.equal(await res.text(), 'static');
});

test('without secrets the API says what is missing', async () => {
  const res = await worker.fetch(req('/api/data', { code: 'x' }), env({ NOTION_TOKEN: undefined, APP_CODE: undefined }));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'setup', missing: ['NOTION_TOKEN', 'APP_CODE'] });
});

test('a wrong or missing code is refused, and Notion is never called', async () => {
  respond = () => ({ status: 200, body: {} });
  assert.equal((await worker.fetch(req('/api/data', { code: 'wrong' }), env())).status, 401);
  assert.equal((await worker.fetch(req('/api/data'), env())).status, 401);
  assert.equal(calls.length, 0);
});

test('reads both data sources with paging, token stays server-side', async () => {
  const t1 = taskPage({ title: 'one' }), t2 = taskPage({ title: 'two', status: 'בוצע' });
  respond = (c) => {
    if (c.url.includes('438b75a6-49ed-81bb-81e8-000b8b7d5795')) {
      return c.body.start_cursor ? { status: 200, body: { results: [t2], has_more: false } } : { status: 200, body: { results: [t1, { ...taskPage({ title: 'trashed' }), in_trash: true }], has_more: true, next_cursor: 'c2' } };
    }
    return { status: 200, body: { results: [vendorPage({ name: 'צלם', contract: 'חוזה חתום' })], has_more: false } };
  };
  const res = await worker.fetch(req('/api/data', { code: 'רימון-2027' }), env());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const body: any = await res.json();
  assert.deepEqual(body.tasks.map((t: any) => t.title), ['one', 'two']);
  assert.equal(body.vendors[0].name, 'צלם');
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.url.startsWith('https://api.notion.com/v1/data_sources/') && c.method === 'POST'));
  assert.equal(calls[0].headers.Authorization, 'Bearer secret-token');
  assert.equal(calls[0].headers['Notion-Version'], '2025-09-03');
  assert.ok(!JSON.stringify(body).includes('secret-token'));
});

test('updates a task status in Notion', async () => {
  const pid = '438b75a6-49ed-810e-a929-cf7ecd23232c';
  respond = () => ({ status: 200, body: taskPage({ id: pid, title: 'x', status: 'בוצע' }) });
  const res = await worker.fetch(req(`/api/tasks/${pid}/status`, { method: 'POST', code: 'רימון-2027', body: JSON.stringify({ status: 'בוצע' }) }), env());
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `https://api.notion.com/v1/pages/${pid}`);
  assert.equal(calls[0].method, 'PATCH');
  assert.deepEqual(calls[0].body, { properties: { 'סטטוס': { status: { name: 'בוצע' } } } });
  assert.equal(((await res.json()) as any).task.status, 'בוצע');
});

test('rejects unknown statuses and bad ids without calling Notion', async () => {
  respond = () => ({ status: 200, body: {} });
  const pid = '438b75a649ed810ea929cf7ecd23232c';
  assert.equal((await worker.fetch(req(`/api/tasks/${pid}/status`, { method: 'POST', code: 'רימון-2027', body: JSON.stringify({ status: 'מחק' }) }), env())).status, 400);
  assert.equal((await worker.fetch(req(`/api/tasks/not-an-id/status`, { method: 'POST', code: 'רימון-2027', body: '{}' }), env())).status, 404);
  assert.equal(calls.length, 0);
});

test('Notion errors become friendly messages', async () => {
  respond = () => ({ status: 404, body: { code: 'object_not_found', message: 'not shared' } });
  const res = await worker.fetch(req('/api/data', { code: 'רימון-2027' }), env());
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as any).error, 'notion-access');
});

test.after(() => { globalThis.fetch = realFetch; });
