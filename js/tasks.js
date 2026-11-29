window.App = window.App || {};

(function (A) {
  const U = A.utils;
  const S = A.state;
  const pages = (A.pages = A.pages || {});

  const PER_PAGE = 25;
  const VIEWS = [
    { key: 'mine', label: 'My tasks' },
    { key: 'assigned', label: 'Assigned by me' },
    { key: 'team', label: 'Team' },
  ];
  const STATUS = {
    open: { label: 'Open', tone: 'badge--info' },
    done: { label: 'Done', tone: 'badge--active' },
    cancelled: { label: 'Cancelled', tone: 'badge--neutral' },
  };
  const BLANK = { view: 'mine', status: 'open', q: '', assignee: '', sort: 'priority-desc', overdue: false, page: 1 };
  /* The arrow carries the direction, so every press changes the order. */
  const PRIORITY_SORT = ['priority-desc', 'priority-asc'];

  let state = { ...BLANK };
  let items = [];
  let summary = {};
  let team = false;
  let combos = {};
  let personReady = null;

  function icon(name) { return `<svg viewBox="0 0 24 24" aria-hidden="true">${A.ui.icons[name]}</svg>`; }

  function statusBadge(status) {
    const meta = STATUS[status] || STATUS.open;
    return `<span class="badge ${meta.tone}"><i></i>${meta.label}</span>`;
  }

  function isOverdue(item) {
    return item.status === 'open' && item.dueDate && item.dueDate < U.todayKey();
  }

  function dueLabel(item) {
    if (!item.dueDate) return '<span class="cell-muted">No due date</span>';
    if (isOverdue(item)) {
      const late = Math.max(1, U.daysBetween(item.dueDate, U.todayKey()));
      return `<span class="badge badge--inactive"><i></i>${late} day${late === 1 ? '' : 's'} late</span>`;
    }
    return `<span class="cell-sub">Due ${U.fmtDate(item.dueDate)}</span>`;
  }

  function listPath() {
    const p = new URLSearchParams();
    p.set('view', state.view);
    if (state.status) p.set('status', state.status);
    if (state.q) p.set('q', state.q);
    if (state.assignee) p.set('assignee', state.assignee);
    if (state.sort) p.set('sort', state.sort);
    if (state.overdue) p.set('overdue', '1');
    return `/tasks?${p.toString()}`;
  }

  function head() {
    const canAssign = S.isManager() || S.isAdmin();
    return `<div class="page-head">
      <div class="page-head__text"><h2>Tasks</h2><p>Work handed to a person, closed by that person</p></div>
      <div class="page-head__actions">${canAssign ? `<button class="btn btn--primary" type="button" data-new>${icon('plus')} Assign a task</button>` : ''}</div>
    </div>`;
  }

  function viewTabs() {
    const allowed = VIEWS.filter((v) => v.key === 'mine' || team);
    return `<div class="tabs tabs--scroll" role="tablist" aria-label="Task lists">${allowed.map((v) => {
      const n = v.key === 'mine' ? summary.open : '';
      return `<button class="tab${state.view === v.key ? ' is-on' : ''}" type="button" role="tab" aria-selected="${state.view === v.key}" data-view="${v.key}">${v.label}${n !== '' && v.key === 'mine' ? `<span class="tab__count">${n || 0}</span>` : ''}</button>`;
    }).join('')}</div>`;
  }

  function statusPills() {
    const tabs = [['', 'All'], ['open', 'Open'], ['done', 'Done'], ['cancelled', 'Cancelled']];
    return tabs.map(([key, label]) => `<button class="preset${state.status === key ? ' is-on' : ''}" type="button" data-status="${key}">${label}</button>`).join('')
      + `<button class="preset${state.overdue ? ' is-on' : ''}" type="button" data-flag="overdue">Overdue</button>`;
  }

  /* One control carries both the word and the direction, so the arrow can never wrap away
     from the label: down = flagged first, up = flagged last. */
  function priorityPill() {
    const desc = state.sort !== 'priority-asc';
    const label = desc ? 'Highest priority first' : 'Lowest priority first';
    return `<button class="preset${desc ? ' is-flip' : ''}" type="button"
      id="taskPrioritySort" data-priority-sort title="${label} — click to flip" aria-label="Priority order: ${label}">
      ${icon('up')} Priority</button>`;
  }

  /* Rendered once with the page: the person picker lives inside it, and re-writing this
     markup would throw the mounted combobox away. Only the pill groups are repainted. */
  function taskBar() {
    return `<div class="task-bar">
      <div class="task-bar__group">
        <span class="filters__label">Status</span>
        <div class="presets presets--tight" id="taskStatusTabs" role="group" aria-label="Task status"></div>
      </div>
      <div class="task-bar__group">
        <span class="filters__label">Sort by</span>
        <div class="presets presets--tight">${priorityPill()}</div>
      </div>
      <div class="task-bar__group task-bar__grow">
        <label class="filters__label" for="taskSearch">Search</label>
        <input class="control" type="search" id="taskSearch" placeholder="Title or details" value="${U.esc(state.q)}" />
      </div>
      <div class="task-bar__group task-bar__person" id="taskPerson" hidden>
        <span class="filters__label">Person</span>
        <div id="taskAssigneeMount"></div>
      </div>
      <div class="task-bar__group task-bar__end">
        <button class="btn" type="button" data-reset>Reset</button>
      </div>
    </div>`;
  }

  function row(item) {
    const mine = item.assignee.id === S.session.userId;
    const mineAsOwner = item.assignedBy.id === S.session.userId;
    const acts = [];
    if (mine && item.status !== 'cancelled') {
      acts.push(item.status === 'done'
        ? `<button class="btn btn--ghost btn--sm" type="button" data-reopen="${U.esc(item.id)}">Reopen</button>`
        : `<button class="btn btn--sm btn--primary" type="button" data-done="${U.esc(item.id)}">${icon('check')} Done</button>`);
    }
    if ((mineAsOwner || S.isAdmin()) && item.status !== 'done') {
      acts.push(`<button class="btn btn--ghost btn--sm" type="button" data-edit="${U.esc(item.id)}">${icon('pencil')} Edit</button>`);
      acts.push(item.status === 'cancelled'
        ? `<button class="btn btn--ghost btn--sm" type="button" data-cancel="${U.esc(item.id)}">Reinstate</button>`
        : `<button class="btn btn--ghost btn--sm" type="button" data-cancel="${U.esc(item.id)}">Cancel</button>`);
    }
    return `<tr class="${item.priority && item.status === 'open' ? 'row-priority' : ''}">
      <td class="cell-task">
        <strong>${U.esc(item.title)}</strong>
        ${item.details ? `<span class="cell-sub cell-ellip">${U.esc(item.details)}</span>` : ''}
        ${item.status === 'done' && item.doneNote ? `<span class="cell-sub cell-ellip">“${U.esc(item.doneNote)}”</span>` : ''}
      </td>
      <td>${team && state.view !== 'mine' ? `${U.esc(item.assignee.name)}<span class="cell-sub">${U.esc(item.assignee.employeeCode || '')}</span>` : `<span class="cell-sub">by ${U.esc(item.assignedBy.name)}</span>`}</td>
      <td>${dueLabel(item)}</td>
      <td>
        ${item.priority && item.status === 'open' ? `<span class="badge badge--priority">${icon('warning')} Priority</span>` : ''}
        ${statusBadge(item.status)}
        ${item.status === 'done' ? `<span class="cell-sub">${U.fmtDate(item.doneAt)}</span>` : ''}
      </td>
      <td class="col-actions"><div class="btn-row" style="justify-content:flex-end">${acts.join('')}</div></td>
    </tr>`;
  }

  function paintList() {
    const host = U.by('taskRows');
    U.by('taskCount').textContent = items.length;
    if (!items.length) {
      host.innerHTML = `<tr><td colspan="5" class="cell-muted">${state.view === 'mine'
        ? 'Nothing assigned to you right now. A manager or the HR Admin can hand you a task.'
        : 'Nothing matches these filters.'}</td></tr>`;
      U.by('taskPager').innerHTML = '';
      return;
    }
    const totalPages = Math.max(1, Math.ceil(items.length / PER_PAGE));
    if (state.page > totalPages) state.page = totalPages;
    const from = (state.page - 1) * PER_PAGE;
    host.innerHTML = items.slice(from, from + PER_PAGE).map(row).join('');
    U.by('taskPager').innerHTML = A.pagination.render({
      page: state.page, totalPages, total: items.length, limit: PER_PAGE,
      hasPrev: state.page > 1, hasNext: state.page < totalPages,
    });
  }

  function showPerson() {
    return team && state.view !== 'mine';
  }

  function paint() {
    U.by('taskViewTabs').innerHTML = viewTabs();
    U.by('taskStatusTabs').innerHTML = statusPills();
    U.by('taskPrioritySort').outerHTML = priorityPill();
    U.by('taskWhoCol').textContent = state.view === 'mine' ? 'Assigned by' : 'Who';
    if (!showPerson()) {
      U.by('taskPerson').hidden = true;
      if (combos.assignee) combos.assignee.setValue('');
    } else {
      /* Hidden until the picker is really in there, so a bare label never flashes up. */
      U.by('taskPerson').hidden = personReady !== true;
      ensureAssigneeCombo();
    }
    paintList();
  }

  /* Built once against a host that never gets re-written, then only shown and hidden. The people
     come from the assignable list, so the choices survive filtering and paging of the table. */
  function ensureAssigneeCombo() {
    if (personReady === 'loading' || personReady === false || combos.assignee) return;
    personReady = 'loading';
    A.api.get('/tasks/assignable').then((res) => {
      const people = res.items || [];
      if (people.length < 2) { personReady = false; U.by('taskPerson').hidden = true; return; }
      combos.assignee = A.ui.Combobox({
        mount: U.by('taskAssigneeMount'),
        data: people.map((p) => p.name),
        value: '',
        placeholder: 'Everyone',
        label: 'Person',
        searchable: people.length > 8,
        onChange(value) {
          const hit = people.filter((p) => p.name === value)[0];
          state.assignee = hit ? hit.id : '';
          state.page = 1;
          refresh();
        },
      });
      personReady = true;
      /* Nothing else repaints after the async fetch, so reveal the group here. */
      U.by('taskPerson').hidden = !showPerson();
    }).catch(() => {
      personReady = false;
      U.by('taskPerson').hidden = true;
    });
  }

  function refresh() {
    return A.api.get(listPath()).then((payload) => {
      items = payload.items || [];
      summary = payload.summary || {};
      team = !!payload.team;
      paint();
    });
  }

  /* ---------- Create / edit ---------- */
  function taskForm(existing) {
    const editing = !!existing;
    const canAssignTeam = S.isManager() || S.isAdmin();
    return A.api.get('/tasks/assignable').then((assignable) => {
      const people = assignable.items || [];
      const picked = new Set(editing ? [existing.assignee.id] : []);
      const m = A.ui.modal({
        title: editing ? 'Edit task' : 'Assign a task',
        body: `<div class="form-grid form-grid--2">
            <div class="field">
              <label class="field__label" for="taskTitle">Task <span class="req">*</span></label>
              <input class="control" id="taskTitle" type="text" maxlength="160" placeholder="e.g. Call the 3 shortlisted delivery boys back" data-autofocus value="${U.esc(editing ? existing.title : '')}" />
              <span class="field__error"></span>
            </div>
            <div class="field">
              <label class="field__label" for="taskDue">Due date</label>
              <input class="control" id="taskDue" type="date" value="${U.esc(editing && existing.dueDate ? existing.dueDate : '')}" />
            </div>
          </div>
          <div class="field" style="margin-top:12px">
            <label class="field__label" for="taskDetails">Details <span class="field__hint">(optional)</span></label>
            <textarea class="control" id="taskDetails" rows="3" maxlength="2000" placeholder="Anything they need to know">${U.esc(editing ? existing.details : '')}</textarea>
          </div>
          ${canAssignTeam ? `<div class="field" style="margin-top:12px">
            <span class="field__label">Who does this? <span class="req">*</span></span>
            <div class="presets">${people.map((p) =>
              `<button type="button" class="preset${picked.has(p.id) ? ' is-on' : ''}" data-pick="${U.esc(p.id)}">${U.esc(p.name)}<small>${U.esc(p.employee_code || '')}</small></button>`).join('')}</div>
            <span class="field__error" id="taskPickError"></span>
          </div>` : ''}
          <div class="field" style="margin-top:12px">
            <label class="preset${!editing || existing.priority ? ' is-on' : ''}" for="taskPriority">
              <input type="checkbox" id="taskPriority" ${!editing || existing.priority ? 'checked' : ''} style="margin-right:6px" /> Mark as priority
            </label>
          </div>`,
        actions: [
          { label: 'Cancel', onClick: (x) => x.close() },
          { label: editing ? 'Save' : 'Assign task', variant: 'primary', onClick: (x) => {
            const title = U.by('taskTitle').value.trim();
            if (!title) { A.ui.error(U.by('taskTitle').closest('.field'), 'Write what needs doing'); return; }
            const id = Array.from(x.body.querySelectorAll('[data-pick].is-on')).map((b) => b.dataset.pick)[0];
            if (!id) { U.by('taskPickError').textContent = 'Pick who does this'; return; }
            const btn = x.foot.querySelector('.btn--primary');
            btn.disabled = true;
            const body = {
              title,
              details: U.by('taskDetails').value.trim(),
              dueDate: U.by('taskDue').value || null,
              priority: U.by('taskPriority').checked,
            };
            const call = editing
              ? A.api.patch(`/tasks/${existing.id}`, Object.assign(body, { assignedTo: id }))
              : A.api.post('/tasks', Object.assign(body, { assignedTo: id }));
            call.then((result) => {
              x.close();
              A.ui.toast('success', editing ? 'Task updated' : 'Task assigned', result.message);
              return refresh();
            }).catch((error) => { btn.disabled = false; A.ui.toast('error', 'Not saved', error.message); });
          } },
        ],
      });
      U.delegate(m.body, 'click', '[data-pick]', (ev, btn) => {
        m.body.querySelectorAll('[data-pick]').forEach((b) => { if (b !== btn) b.classList.remove('is-on'); });
        btn.classList.add('is-on');
        U.by('taskPickError').textContent = '';
      });
      return m;
    });
  }

  function markDone(item) {
    return A.ui.modal({
      title: 'Mark as done',
      compact: true,
      body: `<p class="card__sub">${U.esc(item.title)}</p>
        <div class="field" style="margin-top:10px">
          <label class="field__label" for="doneNote">Note <span class="field__hint">(optional — what was done)</span></label>
          <textarea class="control" id="doneNote" rows="2" maxlength="1000" data-autofocus placeholder="e.g. Called all three, two confirmed for Monday"></textarea>
        </div>`,
      actions: [
        { label: 'Not yet', onClick: (x) => x.close() },
        { label: 'Mark done', variant: 'primary', onClick: (x) => {
          const btn = x.foot.querySelector('.btn--primary');
          btn.disabled = true;
          A.api.post(`/tasks/${item.id}/progress`, { status: 'done', note: U.by('doneNote').value.trim() })
            .then((result) => { x.close(); A.ui.toast('success', 'Done', result.message); return refresh(); })
            .catch((error) => { btn.disabled = false; A.ui.toast('error', 'Not saved', error.message); });
        } },
      ],
    });
  }

  pages.tasks = function (container) {
    container.innerHTML = `<div class="stack">${head()}
      <section class="card">
        <div class="card__head">
          <div style="min-width:0">
            <h3 class="card__title">Tasks<span class="count-pill" id="taskCount">—</span></h3>
            <p class="card__sub">Open work leads; the priority control decides which end of it comes first</p>
          </div>
        </div>
        <div class="card__body">
          <div id="taskViewTabs"></div>
          ${taskBar()}
        </div>
        <div class="card__body card__body--flush"><div class="table-wrap">
          <table class="data-table task-table">
            <colgroup><col /><col class="col-who" /><col class="col-due" /><col class="col-status" /><col class="col-actions" /></colgroup>
            <thead><tr>
              <th>Task</th>
              <th id="taskWhoCol">Assigned by</th>
              <th>Due</th>
              <th>Status</th>
              <th><span class="sr-only">Actions</span></th>
            </tr></thead>
            <tbody id="taskRows"></tbody>
          </table>
        </div></div>
        <div class="card__foot" id="taskPager"></div>
      </section>
      <p class="filters__hint">Only you, the person who assigned it and your manager line can see a task. Nobody can close a task for someone else.</p>
    </div>`;
    U.by('taskRows').innerHTML = '<tr><td colspan="5" class="cell-muted">Loading…</td></tr>';
    /* The mount is replaced on every visit, so the picker built into the previous one is gone. */
    combos = {};
    personReady = null;

    const onSearch = U.debounce(() => { state.page = 1; refresh(); }, 300);
    U.delegate(container, 'input', '#taskSearch', (ev, el) => { state.q = el.value.trim(); onSearch(); });
    U.delegate(container, 'click', '[data-view]', (ev, btn) => {
      state.view = btn.dataset.view;
      state.page = 1;
      if (state.view === 'mine') {
        state.assignee = '';
        if (combos.assignee) combos.assignee.setValue('');
      }
      refresh();
    });
    U.delegate(container, 'click', '[data-priority-sort]', () => {
      state.sort = PRIORITY_SORT[(PRIORITY_SORT.indexOf(state.sort) + 1) % PRIORITY_SORT.length];
      state.page = 1;
      refresh();
    });
    U.delegate(container, 'click', '[data-status]', (ev, btn) => {
      state.status = btn.dataset.status;
      /* Overdue is a narrower question than a status, so leaving it lit alongside 'done'
         would ask the server for something that cannot exist. */
      state.overdue = false;
      state.page = 1;
      refresh();
    });
    U.delegate(container, 'click', '[data-flag]', (ev, btn) => {
      const key = btn.dataset.flag;
      state[key] = !state[key];
      if (state.overdue) state.status = 'open';
      state.page = 1;
      refresh();
    });
    U.delegate(container, 'click', '[data-reset]', () => {
      state = { ...BLANK, view: state.view };
      U.by('taskSearch').value = '';
      if (combos.assignee) combos.assignee.setValue('');
      refresh().then(() => A.ui.toast('info', 'Filters cleared', ''));
    });
    U.delegate(container, 'click', '[data-page]', (ev, btn) => {
      const next = parseInt(btn.dataset.page, 10);
      if (!next || btn.disabled) return;
      state.page = next;
      paintList();
    });
    U.delegate(container, 'click', '[data-new]', () => taskForm(null));
    U.delegate(container, 'click', '[data-edit]', (ev, btn) => {
      taskForm(items.filter((i) => i.id === btn.dataset.edit)[0]);
    });
    U.delegate(container, 'click', '[data-done]', (ev, btn) => {
      markDone(items.filter((i) => i.id === btn.dataset.done)[0]);
    });
    U.delegate(container, 'click', '[data-reopen]', (ev, btn) => {
      btn.disabled = true;
      A.api.post(`/tasks/${btn.dataset.reopen}/progress`, { status: 'open' })
        .then((result) => { A.ui.toast('success', 'Back on the list', result.message); return refresh(); })
        .catch((error) => { A.ui.toast('error', 'Not saved', error.message); if (btn.isConnected) btn.disabled = false; });
    });
    U.delegate(container, 'click', '[data-cancel]', (ev, btn) => {
      const item = items.filter((i) => i.id === btn.dataset.cancel)[0];
      const cancelling = item.status !== 'cancelled';
      return A.ui.confirm({
        title: cancelling ? 'Cancel task' : 'Reinstate task',
        tone: cancelling ? 'warning' : 'brand',
        confirmLabel: cancelling ? 'Cancel task' : 'Reinstate',
        cancelLabel: 'Keep it',
        message: cancelling
          ? `<strong>Take “${U.esc(item.title)}” off ${U.esc(item.assignee.name)}'s list.</strong> The task is kept so the record stays, and you can reinstate it.`
          : `Put “${U.esc(item.title)}” back on ${U.esc(item.assignee.name)}'s open list.`,
      }).then((yes) => {
        if (!yes) return;
        btn.disabled = true;
        return A.api.post(`/tasks/${item.id}/cancel`, {}).then((result) => {
          A.ui.toast('success', result.message, '');
          return refresh();
        }).catch((error) => { A.ui.toast('error', 'Not saved', error.message); if (btn.isConnected) btn.disabled = false; });
      });
    });

    return refresh().catch((error) => A.loadFailed(container, error));
  };
})(window.App);
