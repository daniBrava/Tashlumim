import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toTask, toVendor } from '../src/notion';
import { addDays, badgeCount, bucketOf, byCategory, daysBetween, progress, sortOpen, upNext, vendorSummary, withQueue } from '../src/stats';
import { taskPage, vendorPage } from './fixtures';

const T = (o: Parameters<typeof taskPage>[0]) => toTask(taskPage(o));
const today = '2026-12-17';

test('countdown to the wedding', () => {
  assert.equal(daysBetween(today, '2027-03-29'), 102);
  assert.equal(daysBetween('2027-03-29', '2027-03-29'), 0);
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
});

test('progress ignores "not relevant" tasks', () => {
  const p = progress([T({ title: 'a', status: 'בוצע' }), T({ title: 'b' }), T({ title: 'c', status: 'לא רלוונטי' }), T({ title: 'd', status: 'בתהליך' })]);
  assert.deepEqual(p, { done: 1, total: 3, pct: 33 });
  assert.deepEqual(progress([]), { done: 0, total: 0, pct: 0 });
});

test('categories: furthest along first', () => {
  const rows = byCategory([
    T({ title: 'a', category: 'מוזיקה', status: 'בוצע' }),
    T({ title: 'b', category: 'צילום', status: 'בוצע' }), T({ title: 'c', category: 'צילום' }),
    T({ title: 'd', category: 'רבנות וטקס' }), T({ title: 'e' }),
  ]);
  assert.deepEqual(rows.map((r) => [r.name, r.done, r.total, r.pct]), [
    ['מוזיקה', 1, 1, 100], ['צילום', 1, 2, 50], ['כללי', 0, 1, 0], ['רבנות וטקס', 0, 1, 0],
  ]);
});

test('open tasks sorted by deadline, no date last, high priority first', () => {
  const list = sortOpen([
    T({ title: 'no date' }), T({ title: 'late', deadline: '2026-12-01' }), T({ title: 'done', status: 'בוצע', deadline: '2026-11-01' }),
    T({ title: 'jan low', deadline: '2027-01-10', priority: 'נמוכה' }), T({ title: 'jan high', deadline: '2027-01-10', priority: 'גבוהה' }),
  ]);
  assert.deepEqual(list.map((t) => t.title), ['late', 'jan high', 'jan low', 'no date']);
});

test('up next: high priority, open, within range, overdue included', () => {
  const tasks = [
    T({ title: 'overdue', priority: 'גבוהה', deadline: '2026-12-10' }),
    T({ title: 'in 5 days', priority: 'גבוהה', deadline: '2026-12-22' }),
    T({ title: 'in 20 days', priority: 'גבוהה', deadline: '2027-01-06' }),
    T({ title: 'in 40 days', priority: 'גבוהה', deadline: '2027-01-26' }),
    T({ title: 'medium', priority: 'בינונית', deadline: '2026-12-20' }),
    T({ title: 'done', priority: 'גבוהה', deadline: '2026-12-20', status: 'בוצע' }),
  ];
  assert.deepEqual(upNext(tasks, today).map((t) => t.title), ['overdue', 'in 5 days', 'in 20 days']);
});

test('badge: open tasks overdue or due today, any priority', () => {
  const tasks = [
    T({ title: 'overdue high', priority: 'גבוהה', deadline: '2026-12-10' }),
    T({ title: 'overdue low', priority: 'נמוכה', deadline: '2026-12-01' }),
    T({ title: 'today', priority: 'בינונית', deadline: today }),
    T({ title: 'tomorrow', priority: 'גבוהה', deadline: '2026-12-18' }),
    T({ title: 'overdue done', deadline: '2026-12-01', status: 'בוצע' }),
    T({ title: 'overdue n/a', deadline: '2026-12-01', status: 'לא רלוונטי' }),
    T({ title: 'no date' }),
  ];
  assert.equal(badgeCount(tasks, today), 3);
});

test('vendor summary counts signed contracts and money', () => {
  const s = vendorSummary([
    toVendor(vendorPage({ name: 'a', contract: 'חוזה חתום', total: 1000, paid: 300 })),
    toVendor(vendorPage({ name: 'b', contract: 'הצעת מחיר', total: 5000 })),
    toVendor(vendorPage({ name: 'c', contract: 'נפסל', total: 9000 })),
  ]);
  assert.deepEqual(s, { signed: 1, inTalks: 1, total: 2, price: 1000, paid: 300 });
});

test('queued changes show on screen before they are sent; the last change wins', () => {
  const a = T({ title: 'a' });
  const data = { fetchedAt: '', tasks: [a], vendors: [] };
  const q = [
    { id: '1', taskId: a.id, status: 'בוצע', at: '' },
    { id: '2', taskId: a.id, status: 'בתהליך', at: '' },
  ];
  assert.equal(withQueue(data, q).tasks[0].status, 'בתהליך');
  assert.equal(withQueue(data, []).tasks[0].status, 'לא התחיל');
});

test('month buckets', () => {
  assert.equal(bucketOf(T({ title: 'x', deadline: '2026-12-01' }), today), 'overdue');
  assert.equal(bucketOf(T({ title: 'x', deadline: '2026-12-01', status: 'בוצע' }), today), '2026-12');
  assert.equal(bucketOf(T({ title: 'x' }), today), 'none');
  assert.equal(bucketOf(T({ title: 'x', deadline: '2027-02-02' }), today), '2027-02');
});
