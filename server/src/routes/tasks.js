import { Router } from 'express';
import { one, query, rows } from '../db.js';
import { ApiError, handler } from '../errors.js';
import { authenticate, requireRole, scopeStaff } from '../middleware/auth.js';
import { writeAudit } from '../services/audit.js';
import { isAdmin, isManager } from '../services/scope.js';
import { taskCreate, taskProgress, taskUpdate } from '../validation/schemas.js';

const router = Router();

router.use(authenticate, scopeStaff);

const SELECT = `
  SELECT t.*, s.name AS assignee_name, s.employee_code AS assignee_code, b.name AS assigned_by_name
    FROM task t
    JOIN staff s ON s.id = t.assigned_to
    JOIN staff b ON b.id = t.assigned_by`;

const shape = (row) => ({
  id: row.id,
  title: row.title,
  details: row.details,
  status: row.status,
  priority: row.priority,
  dueDate: row.due_date,
  doneAt: row.done_at,
  doneNote: row.done_note,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  assignee: { id: row.assigned_to, name: row.assignee_name, employeeCode: row.assignee_code },
  assignedBy: { id: row.assigned_by, name: row.assigned_by_name },
});

const shapeById = async (id) => {
  const row = await one(`${SELECT} WHERE t.id = $1`, [id]);
  return shape(row);
};

/* A task is private to the two people in it: whoever wrote it and whoever does it. */
async function canSee(actor, task) {
  if (task.assigned_to === actor.id || task.assigned_by === actor.id || isAdmin(actor)) return true;
  if (!isManager(actor)) return false;
  const inLine = await one('SELECT 1 FROM staff_descendants($1) WHERE staff_id = $2', [actor.id, task.assigned_to]);
  return !!inLine;
}

async function loadTask(actor, id) {
  const task = await one(`${SELECT} WHERE t.id::text = $1`, [id]);
  if (!task) throw ApiError.notFound('No such task');
  if (!(await canSee(actor, task))) throw ApiError.forbidden('This task is not yours');
  return task;
}

/* Anyone may keep themselves on the list; handing work to someone else needs the manager's line. */
async function checkAssignee(actor, scope, staffId) {
  const found = await one(
    `SELECT id, name FROM staff
      WHERE id = $1 AND active AND (id = $2 OR id = ANY($3::uuid[]))`,
    [staffId, actor.id, scope],
  );
  if (!found) throw ApiError.forbidden('That person is not available to you');
  return found;
}

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));

router.get('/assignable', requireRole('manager', 'hr_admin'), handler(async (req, res) => {
  const items = await rows(
    `SELECT s.id, s.name, s.role, s.employee_code
       FROM staff s
       LEFT JOIN staff_account a ON a.staff_id = s.id
      WHERE s.active AND s.id = ANY($1::uuid[])
        AND NOT COALESCE(a.locked, false)
        AND (a.locked_until IS NULL OR a.locked_until <= now())
      ORDER BY s.role, s.name`,
    [req.scope],
  );
  res.json({ items });
}));

/* view=mine is the employee list and is pinned to their own rows; 'assigned' and 'team' are
   only ever reachable by a manager or the HR Admin, and stay inside their reporting line. */
/* Open work always stays on top; the priority control only decides which end of that group
   comes first, so 'asc' is "the small stuff first" and 'desc' is "the flagged stuff first". */
const ORDERS = {
  'priority-desc': "(t.status = 'open') DESC, t.priority DESC, t.due_date NULLS LAST, t.created_at DESC",
  'priority-asc': "(t.status = 'open') DESC, t.priority ASC, t.due_date NULLS LAST, t.created_at DESC",
};

router.get('/', handler(async (req, res) => {
  const team = isManager(req.actor) || isAdmin(req.actor);
  const view = team ? (['assigned', 'team'].includes(req.query.view) ? req.query.view : 'mine') : 'mine';
  const wanted = req.query.status;

  const where = [];
  const params = [];
  const add = (clause, value) => {
    params.push(value);
    where.push(clause.replace(/\?/g, `$${params.length}`));
  };

  if (view === 'mine') add('t.assigned_to = ?', req.actor.id);
  else if (view === 'assigned') add('t.assigned_by = ?', req.actor.id);
  else add('t.assigned_to = ANY(?::uuid[])', req.scope);

  if (req.query.assignee) add('t.assigned_to::text = ?', req.query.assignee);
  if (req.query.priority === '1') where.push('t.priority');
  if (req.query.overdue === '1') where.push("t.status = 'open' AND t.due_date < current_date");
  if (isDate(req.query.from)) add('t.due_date >= ?', req.query.from);
  if (isDate(req.query.to)) add('t.due_date <= ?', req.query.to);
  if (String(req.query.q || '').trim()) add('(t.title ILIKE ? OR t.details ILIKE ?)', `%${String(req.query.q).trim()}%`);

  /* The status tab must not shrink the other tabs, so the counts run on every filter except status. */
  const scoped = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const summary = { open: 0, done: 0, cancelled: 0, priority: 0, overdue: 0 };
  for (const c of await rows(
    `SELECT t.status, count(*)::int AS total,
            count(*) FILTER (WHERE t.priority)::int AS flagged,
            count(*) FILTER (WHERE t.status = 'open' AND t.due_date < current_date)::int AS late
     FROM task t ${scoped} GROUP BY t.status`,
    params,
  )) {
    summary[c.status] = c.total;
    summary.priority += c.flagged;
    summary.overdue += c.late;
  }

  let itemWhere = scoped;
  const itemParams = [...params];
  if (['open', 'done', 'cancelled'].includes(wanted)) {
    itemParams.push(wanted);
    itemWhere += `${itemWhere ? ' AND' : 'WHERE'} t.status = $${itemParams.length}`;
  }

  const order = ORDERS[req.query.sort] || ORDERS['priority-desc'];
  const items = await rows(
    `${SELECT} ${itemWhere}
     ORDER BY ${order}`,
    itemParams,
  );
  res.json({ view, team, sort: ORDERS[req.query.sort] ? req.query.sort : 'priority-desc', items: items.map(shape), summary });
}));

router.post('/', requireRole('manager', 'hr_admin'), handler(async (req, res) => {
  const input = taskCreate.parse(req.body);
  const assignee = await checkAssignee(req.actor, req.scope, input.assignedTo);
  const row = await one(
    `INSERT INTO task (title, details, assigned_to, assigned_by, due_date, priority)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [input.title, input.details || '', assignee.id, req.actor.id, input.dueDate || null, !!input.priority],
  );
  await writeAudit(query, {
    actor: req.actor, action: 'task_created', entity: 'task', entityId: row.id,
    after: { title: input.title, assignee: assignee.name, dueDate: input.dueDate || null, priority: !!input.priority }, req,
  });
  res.status(201).json({ item: await shapeById(row.id), message: `Task assigned to ${assignee.name}` });
}));

/* The assigner side: what the task asks for, who does it, and when it is due. */
router.patch('/:id', handler(async (req, res) => {
  const task = await loadTask(req.actor, req.params.id);
  if (task.assigned_by !== req.actor.id && !isAdmin(req.actor)) {
    throw ApiError.forbidden('Only the person who assigned this task or the HR Admin may change it');
  }
  const input = taskUpdate.parse(req.body);
  const assigneeId = input.assignedTo && input.assignedTo !== task.assigned_to
    ? (await checkAssignee(req.actor, req.scope, input.assignedTo)).id
    : task.assigned_to;
  const row = await one(
    `UPDATE task SET title = $2, details = $3, assigned_to = $4, due_date = $5, priority = $6
      WHERE id = $1 RETURNING id`,
    [
      task.id,
      input.title ?? task.title,
      input.details ?? task.details,
      assigneeId,
      input.dueDate === undefined ? task.due_date : input.dueDate,
      input.priority ?? task.priority,
    ],
  );
  await writeAudit(query, {
    actor: req.actor, action: 'task_updated', entity: 'task', entityId: task.id,
    before: { title: task.title, dueDate: task.due_date, priority: task.priority },
    after: { title: input.title ?? task.title, dueDate: input.dueDate === undefined ? task.due_date : input.dueDate, priority: input.priority ?? task.priority },
    req,
  });
  res.json({ item: await shapeById(row.id), message: 'Task updated' });
}));

/* Cancelling is the assigner's call and it reverses, so a mis-tap cannot lose the task. */
router.post('/:id/cancel', handler(async (req, res) => {
  const task = await loadTask(req.actor, req.params.id);
  if (task.assigned_by !== req.actor.id && !isAdmin(req.actor)) {
    throw ApiError.forbidden('Only the person who assigned this task or the HR Admin may cancel it');
  }
  if (task.status === 'done') throw ApiError.conflict('The task is already done — reopen it instead of cancelling');
  const nextStatus = task.status === 'cancelled' ? 'open' : 'cancelled';
  const row = await one('UPDATE task SET status = $2 WHERE id = $1 RETURNING id', [task.id, nextStatus]);
  await writeAudit(query, {
    actor: req.actor, action: nextStatus === 'cancelled' ? 'task_cancelled' : 'task_reinstated',
    entity: 'task', entityId: task.id, before: { status: task.status }, after: { status: nextStatus }, req,
  });
  res.json({ item: await shapeById(row.id), message: nextStatus === 'cancelled' ? 'Task cancelled' : 'Task reopened' });
}));

/* The employee side: mark it done, or undo the mark. Nobody closes a task for someone else. */
router.post('/:id/progress', handler(async (req, res) => {
  const task = await loadTask(req.actor, req.params.id);
  if (task.assigned_to !== req.actor.id) throw ApiError.forbidden('Only the person this task is assigned to may mark it');
  if (task.status === 'cancelled') throw ApiError.conflict('This task was cancelled');
  const input = taskProgress.parse(req.body);
  const row = await one(
    `UPDATE task SET status = $2, done_at = $3, done_note = $4 WHERE id = $1 RETURNING id`,
    [task.id, input.status, input.status === 'done' ? new Date() : null, input.status === 'done' ? (input.note || '') : ''],
  );
  await writeAudit(query, {
    actor: req.actor, action: input.status === 'done' ? 'task_done' : 'task_reopened',
    entity: 'task', entityId: task.id, before: { status: task.status }, after: { status: input.status, note: input.note || '' }, req,
  });
  res.json({ item: await shapeById(row.id), message: input.status === 'done' ? 'Marked as done' : 'Moved back to open' });
}));

export default router;
