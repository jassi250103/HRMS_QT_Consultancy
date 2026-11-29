import assert from 'node:assert/strict';
import { test } from 'node:test';
import { query } from '../src/db.js';
import { api, loginAs, useDatabase } from './helpers.js';

useDatabase();

const sheet = {
  name: 'TEST priority sheet',
  note: 'created by the tasks regression suite',
  rows: [
    { name: 'Asha Verma', mobile: '9876500011', detail: 'delivery exec Noida' },
    { name: 'Bilal Khan', mobile: '9876500012', detail: 'warehouse Pune' },
    { name: 'Cheta Rane', mobile: '9876500013', detail: 'delivery exec Pune' },
  ],
};

let sheetId;
let priorityRowId;
let plainRowId;

test('a manager creates a sheet and flags one contact as priority', async () => {
  const sanjay = await loginAs('sanjay.iyer');
  const assignable = await api(sanjay).get('/api/sheets/assignable');
  assert.ok(assignable.body.items.length >= 2, 'the seeded line must have recruiters to assign');
  const ananya = assignable.body.items.find((r) => r.name.toLowerCase().includes('ananya'));
  const vikram = assignable.body.items.find((r) => r.name.toLowerCase().includes('vikram'));

  const created = await api(sanjay).post('/api/sheets').send({ ...sheet, recruiterIds: [ananya.id, vikram.id] });
  assert.equal(created.status, 201, created.body.error?.message);
  sheetId = created.body.item.id;

  const detail = await api(sanjay).get(`/api/sheets/${sheetId}`);
  assert.equal(detail.body.rows.length, 3);
  assert.equal(detail.body.rows[0].priority, false, 'a fresh contact is not priority');

  plainRowId = detail.body.rows.find((r) => r.name === 'Bilal Khan').id;
  priorityRowId = detail.body.rows.find((r) => r.name === 'Cheta Rane').id;
  const flagged = await api(sanjay).patch(`/api/sheets/rows/${priorityRowId}/priority`).send({ priority: true });
  assert.equal(flagged.status, 200, flagged.body.error?.message);

  const after = await api(sanjay).get(`/api/sheets/${sheetId}`);
  assert.equal(after.body.rows.find((r) => r.id === priorityRowId).priority, true);
});

test('a recruiter cannot flag a contact as priority', async () => {
  const ananya = await loginAs('ananya.rao');
  const res = await api(ananya).patch(`/api/sheets/rows/${priorityRowId}/priority`).send({ priority: false });
  assert.equal(res.status, 403, 'priority is a manager instruction, not the recruiter\'s');
  assert.equal(res.body.error.code, 'forbidden');
});

test('the flagged contact heads both recruiters\' call lists and the priority filter finds it', async () => {
  for (const loginId of ['ananya.rao', 'vikram.desai']) {
    const person = await loginAs(loginId);
    const all = await api(person).get('/api/sheets/my/entries');
    assert.equal(all.status, 200, all.body.error?.message);
    assert.equal(all.body.items[0].row.id, priorityRowId, `${loginId} must see the priority lead first`);
    assert.equal(all.body.items[0].row.priority, true, 'the payload carries the flag');

    const only = await api(person).get('/api/sheets/my/entries?priority=1');
    assert.equal(only.body.items.length, 1, `${loginId} has exactly one priority contact`);
    assert.equal(only.body.items[0].row.id, priorityRowId);
    assert.equal(only.body.counts.priority, 1, 'the count follows the filters, not the whole list');
  }
});

test('call list filters narrow by sheet, status, search and sheet activity', async () => {
  const ananya = await loginAs('ananya.rao');
  const bySheet = await api(ananya).get(`/api/sheets/my/entries?sheet=${sheetId}`);
  assert.equal(bySheet.body.items.length, 3, 'the whole sheet is assigned in full');

  const logged = await api(ananya).patch(`/api/sheets/entries/${bySheet.body.items.find((i) => i.row.id === plainRowId).entryId}`).send({ status: 'interested' });
  assert.equal(logged.status, 200, logged.body.error?.message);

  const interested = await api(ananya).get(`/api/sheets/my/entries?status=interested`);
  assert.equal(interested.body.items.length, 1, 'status filter returns only the logged call');
  assert.equal(interested.body.items[0].row.id, plainRowId);
  assert.equal(interested.body.counts.interested, 1);
  assert.equal(interested.body.counts.new, 2, 'other tabs keep counting the same filtered set');

  const searched = await api(ananya).get('/api/sheets/my/entries?q=Cheta');
  assert.equal(searched.body.items.length, 1, 'search matches the contact name');

  const byCity = await api(ananya).get('/api/sheets/my/entries?q=pune');
  assert.equal(byCity.body.items.length, 2, 'search matches the detail, case-insensitively');

  const closed = await api(ananya).get('/api/sheets/my/entries?active=closed');
  assert.equal(closed.body.items.length, 0, 'the sheet is still open');
  const open = await api(ananya).get('/api/sheets/my/entries?active=open');
  assert.ok(open.body.items.length >= 3, 'active=open keeps the working sheet');

  const future = await api(ananya).get('/api/sheets/my/entries?from=2030-01-01');
  assert.equal(future.body.items.length, 0, 'a date range with nothing in it returns nothing');

  const bogus = await api(ananya).get('/api/sheets/my/entries?from=today&waiting=99');
  assert.equal(bogus.body.items.length, open.body.items.length, 'unparseable filter values are ignored, not applied');
});

test('the waiting filter counts days a contact has gone unworked', async () => {
  const ananya = await loginAs('ananya.rao');
  const entries = await api(ananya).get(`/api/sheets/my/entries?sheet=${sheetId}`);
  const stale = entries.body.items.find((i) => i.row.id === plainRowId);

  /* The sheet was built minutes ago, so nothing is cold yet. Backdate one call to make it so. */
  await query(`UPDATE sheet_entry SET status_at = now() - interval '10 days' WHERE id = $1`, [stale.entryId]);

  const week = await api(ananya).get('/api/sheets/my/entries?waiting=7');
  assert.equal(week.body.items.length, 1, 'a week-old contact is the only one waiting that long');
  assert.equal(week.body.items[0].row.id, plainRowId);

  const fortnight = await api(ananya).get('/api/sheets/my/entries?waiting=14');
  assert.equal(fortnight.body.items.length, 0, 'ten days is not two weeks');

  const oldest = await api(ananya).get('/api/sheets/my/entries?sort=waiting');
  assert.deepEqual(oldest.body.items.slice(0, 2).map((i) => i.row.id), [priorityRowId, plainRowId],
    'priority still leads, then the coldest contact');
});

test('the priority flag reaches the sheet diary and the CSV export', async () => {
  const sanjay = await loginAs('sanjay.iyer');
  const detail = await api(sanjay).get(`/api/sheets/${sheetId}`);
  const entry = detail.body.activity.find((a) => a.action === 'priority_on');
  assert.ok(entry, 'flagging a contact is written to the diary');
  assert.match(entry.detail, /Cheta Rane/);

  const csv = await api(sanjay).get(`/api/sheets/${sheetId}/export.csv`);
  const lines = String(csv.text).replace(/^/, '').split('\r\n');
  assert.ok(lines[0].includes('"Priority"'), 'the export carries the column');
  assert.ok(lines[1].startsWith('"Cheta Rane","9876500013","delivery exec Pune","yes"'), 'priority contact exports first');
});

/* ---------------- Tasks ---------------- */

let ananyaId;
let vikramId;
let taskId;

test('a manager assigns a task and only the named person sees it', async () => {
  const sanjay = await loginAs('sanjay.iyer');
  const people = await api(sanjay).get('/api/tasks/assignable');
  assert.equal(people.status, 200, people.body.error?.message);
  ananyaId = people.body.items.find((p) => p.name.toLowerCase().includes('ananya')).id;
  vikramId = people.body.items.find((p) => p.name.toLowerCase().includes('vikram')).id;

  const res = await api(sanjay).post('/api/tasks').send({
    title: 'TEST collect reliving proofs',
    details: 'Three joined candidates are still missing the reliving note.',
    assignedTo: ananyaId,
    dueDate: '2026-12-05',
    priority: true,
  });
  assert.equal(res.status, 201, res.body.error?.message);
  assert.equal(res.body.item.status, 'open');
  assert.equal(res.body.item.priority, true, 'a priority task is stored as one');
  assert.equal(res.body.item.assignee.id, ananyaId);
  taskId = res.body.item.id;

  const ananya = await loginAs('ananya.rao');
  const mine = await api(ananya).get('/api/tasks');
  assert.equal(mine.status, 200, mine.body.error?.message);
  assert.equal(mine.body.view, 'mine');
  assert.equal(mine.body.team, false, 'a recruiter has no team views');
  assert.ok(mine.body.items.some((t) => t.id === taskId), 'the assignee sees the task');
  assert.equal(mine.body.summary.priority, 1);

  const vikram = await loginAs('vikram.desai');
  const other = await api(vikram).get('/api/tasks');
  assert.equal(other.body.items.some((t) => t.id === taskId), false, 'another recruiter cannot see it at all');
});

test('a recruiter cannot assign a task or reach the team list', async () => {
  const vikram = await loginAs('vikram.desai');
  const denied = await api(vikram).post('/api/tasks').send({ title: 'TEST own list', assignedTo: vikramId });
  assert.equal(denied.status, 403, 'only a manager or the HR Admin hands out tasks');
  assert.equal(denied.body.error.code, 'forbidden');

  const team = await api(vikram).get('/api/tasks?view=team');
  assert.equal(team.status, 200);
  assert.equal(team.body.view, 'mine', 'a requested team view collapses to their own list');
  assert.equal(team.body.items.every((t) => t.assignee.id === vikramId), true);
});

test('the assignee closes the task; nobody else can', async () => {
  const sanjay = await loginAs('sanjay.iyer');
  const wrongOwner = await api(sanjay).post(`/api/tasks/${taskId}/progress`).send({ status: 'done' });
  assert.equal(wrongOwner.status, 403, 'the manager who assigned it cannot mark it done');

  const ananya = await loginAs('ananya.rao');
  const done = await api(ananya).post(`/api/tasks/${taskId}/progress`).send({ status: 'done', note: 'Two sent it, one has no phone.' });
  assert.equal(done.status, 200, done.body.error?.message);
  assert.equal(done.body.item.status, 'done');
  assert.equal(done.body.item.doneNote, 'Two sent it, one has no phone.');
  assert.ok(done.body.item.doneAt, 'closing records when it happened');

  const list = await api(ananya).get('/api/tasks?status=open');
  assert.equal(list.body.items.some((t) => t.id === taskId), false, 'it leaves the open tab');
  assert.equal(list.body.summary.open, 0, 'the closed task drops out of the open count');
  const closedTab = await api(ananya).get('/api/tasks?status=done');
  assert.ok(closedTab.body.items.some((t) => t.id === taskId));
  assert.equal(closedTab.body.summary.done, 1, 'the other tabs still count the same set');

  const reopened = await api(ananya).post(`/api/tasks/${taskId}/progress`).send({ status: 'open' });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.item.doneAt, null, 'reopening clears the completion');
});

test('the assigner edits and cancels; the assignee cannot', async () => {
  const ananya = await loginAs('ananya.rao');
  const notOwner = await api(ananya).patch(`/api/tasks/${taskId}`).send({ title: 'TEST rewritten by the assignee' });
  assert.equal(notOwner.status, 403, 'the person doing the work does not rewrite it');

  const sanjay = await loginAs('sanjay.iyer');
  const edited = await api(sanjay).patch(`/api/tasks/${taskId}`).send({ title: 'TEST collect reliving proofs (reworded)', dueDate: null });
  assert.equal(edited.status, 200, edited.body.error?.message);
  assert.equal(edited.body.item.title, 'TEST collect reliving proofs (reworded)');
  assert.equal(edited.body.item.dueDate, null, 'an explicit null clears the due date');

  const cancelled = await api(sanjay).post(`/api/tasks/${taskId}/cancel`).send({});
  assert.equal(cancelled.status, 200, cancelled.body.error?.message);
  assert.equal(cancelled.body.item.status, 'cancelled');

  const blocked = await api(ananya).post(`/api/tasks/${taskId}/progress`).send({ status: 'done' });
  assert.equal(blocked.status, 409, 'a cancelled task cannot be worked');

  const reinstated = await api(sanjay).post(`/api/tasks/${taskId}/cancel`).send({});
  assert.equal(reinstated.body.item.status, 'open', 'cancelling reverses');
});

test('an HR Admin assigns inside the whole book and cannot be locked out by a manager', async () => {
  const meera = await loginAs('meera.krishnan');
  const res = await api(meera).post('/api/tasks').send({ title: 'TEST audit the diary', assignedTo: vikramId });
  assert.equal(res.status, 201, res.body.error?.message);
  const created = res.body.item.id;

  const vikram = await loginAs('vikram.desai');
  const seen = await api(vikram).get('/api/tasks');
  assert.ok(seen.body.items.some((t) => t.id === created), 'the assignee sees an admin task');

  const sanjay = await loginAs('sanjay.iyer');
  const peek = await api(sanjay).get('/api/tasks?view=team');
  assert.ok(peek.body.items.some((t) => t.id === created), 'the manager sees it as their line');
  const tooLate = await api(sanjay).post(`/api/tasks/${created}/progress`).send({ status: 'done' });
  assert.equal(tooLate.status, 403);
  const cancel = await api(sanjay).post(`/api/tasks/${created}/cancel`).send({});
  assert.equal(cancel.status, 403, 'only the assigner or the HR Admin cancels');

  const adminCancel = await api(meera).post(`/api/tasks/${created}/cancel`).send({});
  assert.equal(adminCancel.status, 200, adminCancel.body.error?.message);
});

test('a task cannot be assigned outside the actor\'s line or without a title', async () => {
  const sanjay = await loginAs('sanjay.iyer');
  const meera = await loginAs('meera.krishnan');
  const staff = await api(meera).get('/api/staff');
  const outside = staff.body.items.find((p) => p.name === 'Rajeev Nair');
  assert.ok(outside, 'the seed has a person above sanjay.iyer, outside his line');

  const res = await api(sanjay).post('/api/tasks').send({ title: 'TEST across the line', assignedTo: outside.id });
  assert.equal(res.status, 403, 'assigning outside your own reporting line is refused');

  const blank = await api(sanjay).post('/api/tasks').send({ title: '   ', assignedTo: ananyaId });
  assert.equal(blank.status, 422);
  assert.equal(blank.body.error.fields.title, 'Title is required');
});

test('the priority sort runs in both directions', async () => {
  const meera = await loginAs('meera.krishnan');
  const make = (title, priority) => api(meera).post('/api/tasks').send({ title, assignedTo: vikramId, priority });
  const first = await make('TEST sort plain one', false);
  const flagged = await make('TEST sort flagged', true);
  const second = await make('TEST sort plain two', false);
  assert.equal(first.status + flagged.status + second.status, 603, 'all three are assigned');

  const base = `/api/tasks?view=team&status=open&assignee=${vikramId}`;
  const down = await api(meera).get(`${base}&sort=priority-desc`);
  assert.equal(down.status, 200, down.body.error?.message);
  assert.deepEqual(down.body.items.map((t) => t.title),
    ['TEST sort flagged', 'TEST sort plain two', 'TEST sort plain one'], 'flagged leads, newest plain next');
  assert.equal(down.body.sort, 'priority-desc', 'the list reports the order it used');

  const up = await api(meera).get(`${base}&sort=priority-asc`);
  assert.deepEqual(up.body.items.map((t) => t.title),
    ['TEST sort plain two', 'TEST sort plain one', 'TEST sort flagged'], 'the flagged task drops to the end');

  const bogus = await api(meera).get(`${base}&sort=name`);
  assert.deepEqual(bogus.body.items.map((t) => t.title), down.body.items.map((t) => t.title),
    'an unknown sort falls back to the default instead of failing');
});

/* The filter bar offers Overdue beside the status pills, so it has to keep one meaning wherever
   it is combined: overdue is late *open* work, and never a late done or cancelled row. */
test('overdue only ever means late open work', async () => {
  const meera = await loginAs('meera.krishnan');
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const late = await api(meera).post('/api/tasks').send({ title: 'TEST overdue late', assignedTo: vikramId, dueDate: day(-3) });
  assert.equal(late.status, 201, late.body.error?.message);
  const lateId = late.body.item.id;
  const future = await api(meera).post('/api/tasks').send({ title: 'TEST overdue future', assignedTo: vikramId, dueDate: day(9) });
  const futureTask = future.body.item;
  const vikram = await loginAs('vikram.desai');

  const base = `/api/tasks?view=team&assignee=${vikramId}`;
  const found = await api(meera).get(`${base}&overdue=1`);
  assert.equal(found.status, 200, found.body.error?.message);
  const ids = found.body.items.map((t) => t.id);
  assert.ok(ids.includes(lateId), 'a past-due open task is overdue');
  assert.equal(ids.includes(futureTask.id), false, 'a task not due yet is never overdue');
  assert.ok(found.body.items.every((t) => t.status === 'open'), 'every row is open work');
  assert.ok(found.body.summary.overdue >= 1, 'the overdue count agrees with the list');

  const closed = await api(vikram).post(`/api/tasks/${lateId}/progress`).send({ status: 'done', note: 'TEST finished late' });
  assert.equal(closed.status, 200, closed.body.error?.message);
  const afterDone = await api(meera).get(`${base}&overdue=1`);
  assert.equal(afterDone.body.items.some((t) => t.id === lateId), false, 'closing it stops the clock');

  const contradictory = await api(meera).get(`${base}&overdue=1&status=cancelled`);
  assert.equal(contradictory.status, 200, 'a filter that cannot match answers, it does not fail');
  assert.deepEqual(contradictory.body.items, [], 'overdue cannot reach a cancelled task');
});
