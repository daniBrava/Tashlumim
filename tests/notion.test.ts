import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupOf, isPageId, isValidStatus, stageOf, statusPatch, toTask, toVendor } from '../src/notion';
import { taskPage, vendorPage } from './fixtures';

test('maps a Notion task page', () => {
  const t = toTask(taskPage({ title: 'לסגור אולם', status: 'בתהליך', category: 'ספקים מרכזיים', deadline: '2027-01-05', priority: 'גבוהה', owner: 'שנינו', notes: 'שתי אופציות' }));
  assert.equal(t.title, 'לסגור אולם');
  assert.equal(t.status, 'בתהליך');
  assert.equal(t.category, 'ספקים מרכזיים');
  assert.equal(t.deadline, '2027-01-05');
  assert.equal(t.priority, 'גבוהה');
  assert.equal(t.owner, 'שנינו');
  assert.equal(t.notes, 'שתי אופציות');
  assert.match(t.url, /^https:\/\/www\.notion\.so\//);
});

test('empty status means not started; datetime deadlines become dates', () => {
  const t = toTask(taskPage({ title: 'x', deadline: '2027-02-01T10:00:00.000+02:00' }));
  assert.equal(t.status, 'לא התחיל');
  assert.equal(t.deadline, '2027-02-01');
});

test('maps a vendor page', () => {
  const v = toVendor(vendorPage({ name: 'אולם הגפן', type: 'אולם', contract: 'חוזה חתום', phone: '050-1234567', total: 90000, paid: 20000 }));
  assert.deepEqual([v.name, v.type, v.contract, v.phone, v.total, v.paid, v.deposit], ['אולם הגפן', 'אולם', 'חוזה חתום', '050-1234567', 90000, 20000, null]);
});

test('status groups and contract stages', () => {
  assert.equal(groupOf('בוצע'), 'done');
  assert.equal(groupOf('לא רלוונטי'), 'na');
  assert.equal(groupOf('ממתין למישהו'), 'doing');
  assert.equal(groupOf('לא התחיל'), 'todo');
  assert.equal(stageOf('חוזה חתום'), 'signed');
  assert.equal(stageOf('נפסל'), 'rejected');
  assert.equal(stageOf(''), 'checking');
});

test('status writes are validated', () => {
  assert.ok(isValidStatus('בוצע'));
  assert.ok(!isValidStatus('נמחק'));
  assert.ok(!isValidStatus(5));
  assert.deepEqual(statusPatch('בוצע'), { properties: { 'סטטוס': { status: { name: 'בוצע' } } } });
  assert.ok(isPageId('438b75a6-49ed-810e-a929-cf7ecd23232c'));
  assert.ok(isPageId('438b75a649ed810ea929cf7ecd23232c'));
  assert.ok(!isPageId('../../users'));
});
