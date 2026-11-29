window.App = window.App || {};

(function (A) {
  const U = A.utils;
  const S = A.state;
  const pages = (A.pages = A.pages || {});
  const M = A.sheetsMeta;

  const PER_PAGE = 25;
  const DATE_PRESETS = [
    { kind: '7', label: 'Last 7 days' },
    { kind: '30', label: 'Last 30 days' },
    { kind: 'month', label: 'This month' },
    { kind: 'all', label: 'All time' },
  ];
  const WAITING = [
    { value: '', label: 'Any time' },
    { value: '1', label: '1 day or more' },
    { value: '3', label: '3 days or more' },
    { value: '7', label: 'A week or more' },
    { value: '14', label: 'Two weeks or more' },
  ];
  const BLANK = { tab: 'all', sheet: '', from: '', to: '', waiting: '', active: '', q: '', priority: '', sort: 'default', page: 1 };

  let view = { ...BLANK };
  let sheetNames = [];
  let dateFields = { from: null, to: null };

  function icon(name) { return `<svg viewBox="0 0 24 24" aria-hidden="true">${A.ui.icons[name]}</svg>`; }

  function presetRange(kind) {
    const now = new Date();
    if (kind === 'all') return { from: '', to: '' };
    if (kind === 'month') return { from: U.isoOf(new Date(now.getFullYear(), now.getMonth(), 1)), to: U.todayKey() };
    const from = new Date(now);
    from.setDate(from.getDate() - (parseInt(kind, 10) - 1));
    return { from: U.isoOf(from), to: U.todayKey() };
  }

  function activePreset() {
    const hit = DATE_PRESETS.find((p) => {
      const r = presetRange(p.kind);
      return r.from === view.from && r.to === view.to;
    });
    return hit ? hit.kind : '';
  }

  /* Days since the last logged outcome — the "how long has this been sitting" number.
     Joined rows are finished, so they never count as waiting. */
  function waitingDays(item) {
    if (item.row.recruitId) return 0;
    return Math.max(0, U.daysBetween(U.dateKey(item.statusAt), U.todayKey()));
  }

  function telLink(mobile) {
    return `<a class="call-card__tel" href="tel:${U.esc(mobile)}" aria-label="Call ${U.esc(mobile)}">${icon('phone')} ${U.esc(mobile)}</a>`;
  }

  function quickStatuses(item) {
    if (item.row.recruitId) return '';
    const options = ['no_answer', 'interested', 'interviewed', 'not_interested', 'wrong_number'];
    return `<div class="quick-status">${options.map((s) =>
      `<button type="button" class="qs qs--${s}${item.status === s ? ' is-on' : ''}" data-status="${s}" data-entry="${U.esc(item.entryId)}">${M.STATUS_META[s].label}</button>`).join('')}
      <button type="button" class="qs qs--joined" data-join="${U.esc(item.entryId)}">${icon('check')} Joined</button></div>`;
  }

  function card(item) {
    const locked = !!item.row.recruitId;
    const waited = waitingDays(item);
    return `<article class="call-card${locked ? ' call-card--locked' : ''}${item.sheet.status === 'closed' ? ' call-card--closed' : ''}${item.row.priority ? ' call-card--priority' : ''}" data-card="${U.esc(item.entryId)}">
      <div class="call-card__head">
        <div><strong>${U.esc(item.row.name)}</strong>${item.sheet.name ? `<p class="cell-sub">${U.esc(item.sheet.name)}${item.sheet.status === 'closed' ? ' · closed' : ''}</p>` : ''}</div>
        <div class="call-card__flags">
          ${item.row.priority ? `<span class="badge badge--priority">${icon('warning')} Priority</span>` : ''}
          ${M.statusBadge(item.status)}
        </div>
      </div>
      ${locked ? `<p class="call-card__joined">${icon('check')} Joined as <a class="link-btn" href="#/recruits/${U.esc(item.row.recruitId)}">${U.esc(item.row.recruitCode)}</a> by ${U.esc(item.row.joinedBy || '—')}</p>` : ''}
      <div class="call-card__meta">
        ${telLink(item.row.mobile)}
        ${item.row.detail ? `<span class="cell-muted">${U.esc(item.row.detail)}</span>` : ''}
        ${waited > 0 ? `<span class="cell-muted">waiting ${waited} day${waited === 1 ? '' : 's'}</span>` : ''}
        <span class="cell-muted">added ${U.fmtDate(item.row.addedAt)}</span>
      </div>
      <div class="field" style="margin:8px 0">
        <textarea class="control call-remarks" data-entry="${U.esc(item.entryId)}" rows="2" placeholder="Remarks from the call…" ${locked ? 'disabled' : ''}>${U.esc(item.remarks || '')}</textarea>
      </div>
      ${locked ? '' : `<div class="btn-row btn-row--end"><button type="button" class="btn btn--ghost btn--sm" data-save="${U.esc(item.entryId)}">Save remarks</button></div>`}
      ${quickStatuses(item)}
      <div class="call-card__foot"><button type="button" class="link-btn" data-history="${U.esc(item.row.id)}">History and other recruiters ${icon('chev')}</button></div>
    </article>`;
  }

  function filterCard() {
    return `<section class="card" id="callFilterCard">
      <div class="card__head">
        <h3 class="section-title" style="margin:0">${icon('filter')}Filter calls</h3>
        <div class="presets" role="group" aria-label="Date added ranges">
          <span class="presets__label">Added</span>
          ${DATE_PRESETS.map((p) => `<button class="preset" type="button" data-preset="${p.kind}">${p.label}</button>`).join('')}
        </div>
        <button class="link-btn" type="button" id="toggleCallFilters">Hide</button>
      </div>
      <div class="card__body" id="callFilterBody">
        <div class="filters">
          <div class="filters__row filters--doj">
            <span class="filters__label">Date added to the sheet</span>
            <div class="date-pair">
              <label><span>From</span><div id="callFrom-host"></div></label>
              <label><span>To</span><div id="callTo-host"></div></label>
            </div>
            <span class="field__error" id="callDateError"></span>
          </div>
          <div class="filters__row">
            <span class="filters__label">Sheet</span>
            <div id="sheetFilterMount"></div>
          </div>
          <div class="filters__row">
            <label class="filters__label" for="callActiveFilter">Sheet status</label>
            <select class="control" id="callActiveFilter">
              <option value="">All sheets</option>
              <option value="open">Active only</option>
              <option value="closed">Closed only</option>
            </select>
          </div>
          <div class="filters__row">
            <label class="filters__label" for="callWaitingFilter">Waiting since</label>
            <select class="control" id="callWaitingFilter">
              ${WAITING.map((w) => `<option value="${w.value}">${w.label}</option>`).join('')}
            </select>
          </div>
          <div class="filters__row filters__actions">
            <button class="btn btn--primary" type="button" id="applyCallFilters">Apply</button>
            <button class="btn" type="button" id="resetCallFilters">Reset</button>
          </div>
        </div>
        <p class="filters__hint">Waiting is days since the last outcome logged on that contact. Blank fields are ignored.</p>
      </div>
    </section>`;
  }

  function listHead() {
    return `<div class="card__head">
      <div style="min-width:0">
        <h3 class="card__title">Call list<span class="count-pill" id="callCount">—</span></h3>
        <p class="card__sub">Priority leads first, then the newest sheet</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex:1;justify-content:flex-end">
        <label class="search">
          <svg viewBox="0 0 24 24" aria-hidden="true">${A.ui.icons.search}</svg>
          <input class="control" type="search" id="callSearch" placeholder="Search name, mobile or detail" value="${U.esc(view.q)}" />
        </label>
        <button class="preset${view.priority ? ' is-on' : ''}" type="button" id="callPriorityToggle">${icon('warning')} Priority only</button>
        <select class="control" id="callSort" style="width:auto" aria-label="Sort calls">
          <option value="default">Newest sheet first</option>
          <option value="waiting">Longest waiting first</option>
        </select>
      </div>
    </div>`;
  }

  pages.myCalls = function (container) {
    container.innerHTML = `<div class="stack">
      <div class="page-head"><div class="page-head__text"><h2>My Calls</h2><p>Sheet contacts assigned to you — log what happened on each call</p></div></div>
      ${filterCard()}
      <section class="card" id="callListCard">
        ${listHead()}
        <div class="card__body"><div id="callTabs"></div><div id="callList"></div></div>
        <div class="card__foot" id="callPager"></div>
      </section>
    </div>`;
    const list = U.by('callList');
    list.innerHTML = '<span class="skeleton" style="display:block;height:70px;margin-bottom:12px"></span>'.repeat(4);

    dateFields.from = A.DateField({ mount: U.by('callFrom-host'), id: 'callFrom', label: 'Added from', value: view.from });
    dateFields.to = A.DateField({ mount: U.by('callTo-host'), id: 'callTo', label: 'Added to', value: view.to });
    U.by('callActiveFilter').value = view.active;
    U.by('callWaitingFilter').value = view.waiting;
    U.by('callSort').value = view.sort;

    let combo = null;

    function entriesPath() {
      const p = new URLSearchParams();
      if (view.tab !== 'all') p.set('status', view.tab);
      if (view.sheet) p.set('sheet', view.sheet);
      if (view.active) p.set('active', view.active);
      if (view.from) p.set('from', view.from);
      if (view.to) p.set('to', view.to);
      if (view.waiting) p.set('waiting', view.waiting);
      if (view.q) p.set('q', view.q);
      if (view.priority) p.set('priority', '1');
      if (view.sort !== 'default') p.set('sort', view.sort);
      const qs = p.toString();
      return `/sheets/my/entries${qs ? `?${qs}` : ''}`;
    }

    let firstLoad = true;

    function refresh() {
      return A.api.get(entriesPath()).then((payload) => {
        pages.myCalls._items = payload.items || [];
        pages.myCalls._counts = payload.counts || {};
        paintTabs();
        paintList();
        if (firstLoad) {
          /* The sheet picker lists every sheet the recruiter works, so it is read from /sheets
             rather than from the filtered page — otherwise a filter can hide a sheet. */
          firstLoad = false;
          A.api.get('/sheets').then((sheets) => {
            sheetNames = (sheets.items || []).map((s) => ({ id: s.id, name: s.name }));
            if (sheetNames.length < 2) return;
            const current = sheetNames.filter((s) => s.id === view.sheet)[0];
            combo = A.ui.Combobox({
              mount: U.by('sheetFilterMount'),
              data: ['All sheets'].concat(sheetNames.map((s) => s.name)),
              value: current ? current.name : '',
              placeholder: 'All sheets',
              label: 'Sheet',
              searchable: false,
              onChange(value) {
                const hit = sheetNames.filter((s) => s.name === value)[0];
                view.sheet = hit ? hit.id : '';
                view.page = 1;
                refresh();
              },
            });
          }).catch(() => { U.by('sheetFilterMount').innerHTML = ''; });
        }
      });
    }

    function paintList() {
      const items = pages.myCalls._items || [];
      U.by('callCount').textContent = items.length;
      if (!items.length) {
        list.innerHTML = `<div class="empty">
          <span class="empty__icon">${icon('phone')}</span>
          <h3>No calls here</h3>
          <p>${view.tab === 'all' && !hasFilters()
    ? 'Your manager has not assigned any sheet to you yet. Sheets arrive here automatically when they are assigned.'
    : 'Nothing matches these filters.'}</p>
        </div>`;
        U.by('callPager').innerHTML = '';
        return;
      }
      const totalPages = Math.max(1, Math.ceil(items.length / PER_PAGE));
      if (view.page > totalPages) view.page = totalPages;
      if (view.page < 1) view.page = 1;
      const from = (view.page - 1) * PER_PAGE;
      list.innerHTML = `<div class="call-list">${items.slice(from, from + PER_PAGE).map(card).join('')}</div>`;
      U.by('callPager').innerHTML = A.pagination.render({
        page: view.page, totalPages, total: items.length, limit: PER_PAGE,
        hasPrev: view.page > 1, hasNext: view.page < totalPages,
      });
    }

    function hasFilters() {
      return !!(view.sheet || view.active || view.from || view.to || view.waiting || view.q || view.priority || view.sort !== 'default');
    }

    function paintTabs() {
      const counts = pages.myCalls._counts || {};
      const tabs = [['all', 'All']].concat(M.STATUS_ORDER.map((s) => [s, M.STATUS_META[s].label]));
      U.by('callTabs').innerHTML = `<div class="tabs tabs--scroll" role="tablist" aria-label="Call outcomes">${tabs.map(([key, label]) => {
        const n = key === 'all' ? Object.keys(counts).reduce((sum, k) => sum + (M.STATUS_ORDER.includes(k) ? counts[k] : 0), 0) : (counts[key] || 0);
        return `<button class="tab${view.tab === key ? ' is-on' : ''}" type="button" role="tab" aria-selected="${view.tab === key}" data-tab="${key}">${label}<span class="tab__count">${n}</span></button>`;
      }).join('')}</div>`;
    }

    function markPresets() {
      const on = activePreset();
      container.querySelectorAll('[data-preset]').forEach((btn) => btn.classList.toggle('is-on', btn.dataset.preset === on));
    }

    function readFilters() {
      view.from = dateFields.from ? dateFields.from.value : '';
      view.to = dateFields.to ? dateFields.to.value : '';
      view.active = U.by('callActiveFilter').value;
      view.waiting = U.by('callWaitingFilter').value;
      view.sort = U.by('callSort').value;
      view.page = 1;
    }

    function syncFilterInputs() {
      if (dateFields.from) dateFields.from.setValue(view.from);
      if (dateFields.to) dateFields.to.setValue(view.to);
      U.by('callActiveFilter').value = view.active;
      U.by('callWaitingFilter').value = view.waiting;
      U.by('callSort').value = view.sort;
      if (combo) {
        const hit = sheetNames.filter((s) => s.id === view.sheet)[0];
        combo.setValue(hit ? hit.name : '', true);
      }
      markPresets();
    }

    U.delegate(container, 'click', '[data-tab]', (ev, btn) => {
      view.tab = btn.dataset.tab;
      view.page = 1;
      refresh();
    });

    U.delegate(container, 'click', '[data-page]', (ev, btn) => {
      const next = parseInt(btn.dataset.page, 10);
      if (!next || btn.disabled) return;
      view.page = next;
      paintList();
      const top = U.by('callListCard');
      if (top) window.scrollTo({ top: top.getBoundingClientRect().top + window.scrollY - 12, behavior: 'smooth' });
    });

    U.delegate(container, 'click', '[data-preset]', (ev, btn) => {
      const r = presetRange(btn.dataset.preset);
      view.from = r.from;
      view.to = r.to;
      view.page = 1;
      syncFilterInputs();
      refresh();
    });

    U.delegate(container, 'click', '#toggleCallFilters', (ev, btn) => {
      const body = U.by('callFilterBody');
      body.hidden = !body.hidden;
      btn.textContent = body.hidden ? 'Show' : 'Hide';
    });

    U.delegate(container, 'click', '#callPriorityToggle', (ev, btn) => {
      view.priority = !view.priority;
      view.page = 1;
      btn.classList.toggle('is-on', view.priority);
      refresh();
    });

    U.delegate(container, 'change', '#callActiveFilter', (ev, el) => { view.active = el.value; view.page = 1; refresh(); });
    U.delegate(container, 'change', '#callWaitingFilter', (ev, el) => { view.waiting = el.value; view.page = 1; refresh(); });
    U.delegate(container, 'change', '#callSort', (ev, el) => { view.sort = el.value; view.page = 1; refresh(); });

    const onSearch = U.debounce(() => { view.page = 1; refresh(); }, 300);
    U.delegate(container, 'input', '#callSearch', (ev, el) => { view.q = el.value.trim(); onSearch(); });

    U.delegate(container, 'click', '#applyCallFilters', () => {
      readFilters();
      if (view.from && view.to && view.from > view.to) {
        A.ui.error(U.by('callDateError').closest('.filters__row'), 'From date must be before the To date');
        return;
      }
      A.ui.clearErrors(U.by('callFilterCard'));
      markPresets();
      refresh().catch((error) => A.ui.toast('error', 'Could not load', error.message));
    });

    U.delegate(container, 'click', '#resetCallFilters', () => {
      view = { ...BLANK };
      U.by('callSearch').value = '';
      syncFilterInputs();
      A.ui.clearErrors(U.by('callFilterCard'));
      refresh().then(() => A.ui.toast('info', 'Filters reset', 'Showing every call assigned to you.'));
    });

    U.delegate(container, 'click', '[data-status]', (ev, btn) => {
      const entryId = btn.dataset.entry;
      const status = btn.dataset.status;
      btn.disabled = true;
      A.api.patch(`/sheets/entries/${entryId}`, { status }).then(() => {
        A.ui.toast('success', 'Logged', M.STATUS_META[status].label);
        return refresh();
      }).catch((error) => {
        A.ui.toast('error', 'Not saved', error.message);
        if (btn.isConnected) btn.disabled = false;
      });
    });

    U.delegate(container, 'click', '[data-save]', (ev, btn) => {
      const entryId = btn.dataset.save;
      const box = container.querySelector(`.call-remarks[data-entry="${entryId}"]`);
      btn.disabled = true;
      A.api.patch(`/sheets/entries/${entryId}`, { remarks: box ? box.value.trim() : '' }).then(() => {
        A.ui.toast('success', 'Remarks saved', 'Notes stored on this call.');
      }).catch((error) => A.ui.toast('error', 'Not saved', error.message))
        .then(() => { if (btn.isConnected) btn.disabled = false; });
    });

    U.delegate(container, 'click', '[data-history]', (ev, btn) => M.openRowHistory(btn.dataset.history));

    U.delegate(container, 'click', '[data-join]', (ev, btn) => {
      const cardEl = btn.closest('[data-card]');
      const remarksBox = cardEl.querySelector('.call-remarks');
      const entry = (pages.myCalls._items || []).filter((i) => i.entryId === btn.dataset.join)[0];
      btn.disabled = true;
      startJoin(entry, remarksBox ? remarksBox.value.trim() : '', btn);
    });

    markPresets();
    return refresh().catch((error) => A.loadFailed(container, error));
  };

  /* ---------- Joined: link an existing recruit, or open the pre-filled add form ---------- */
  function startJoin(entry, callRemarks, btn) {
    if (!entry) { if (btn) btn.disabled = false; return; }
    A.api.get('/recruits/exists?mobile=' + encodeURIComponent(entry.row.mobile)).then((res) => {
      if (res.found) { linkExisting(entry, res); return; }
      A.pendingJoin = { rowId: entry.row.id, name: entry.row.name, mobile: entry.row.mobile, remarks: callRemarks || '' };
      A.router('#/recruits/new');
    }).catch((error) => {
      if (btn) btn.disabled = false;
      A.ui.toast('error', 'Could not start', error.message);
    });
  }

  function linkExisting(entry, res) {
    A.api.post(`/sheets/rows/${entry.row.id}/convert`, {}).then((result) => {
      A.ui.toast('success', 'Linked to existing recruit', result.message);
      S.reload(['recruits', 'staff']).then(() => {
        const fresh = pages.myCalls._items.filter((i) => i.entryId === entry.entryId)[0];
        if (fresh) { fresh.row.recruitId = result.item.id; fresh.row.recruitCode = result.item.code || res.code; }
        A.router('#/my-calls');
      });
    }).catch((error) => {
      if (error.status === 409) {
        A.ui.notice('Already joined', `<p>${U.esc(error.message)}</p>`, 'Understood');
        A.router('#/my-calls');
        return;
      }
      A.ui.toast('error', 'Not saved', error.message);
    });
  }
})(window.App);
