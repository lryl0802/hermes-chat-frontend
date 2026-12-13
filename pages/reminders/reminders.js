(function () {
  'use strict';

  const API_URL = (typeof window !== 'undefined' && window.APP_REMINDERS_API) || '/home/reminders';
  const WRITE_HEADER = 'X-App-Home';

  const WEEKDAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const WEEKDAY_ZH = {
    mon: '一', tue: '二', wed: '三', thu: '四', fri: '五', sat: '六', sun: '日',
  };
  const TYPE_ZH = {
    plan: '普通计划',
    once: '单次提醒',
    repeat: '循环提醒',
  };
  const STATUS_ZH = {
    todo: '待办',
    reminded: '已提醒',
    done: '已完成',
    skipped: '已跳过',
  };

  const form = document.getElementById('rm-form');
  const whatInput = document.getElementById('rm-what');
  const typeSelect = document.getElementById('rm-type');
  const whenInput = document.getElementById('rm-when');
  const whenPreset = document.getElementById('rm-when-preset');
  const whenHint = document.getElementById('rm-when-hint');
  const promptInput = document.getElementById('rm-prompt');
  const submitBtn = document.getElementById('rm-submit');
  const formStatus = document.getElementById('rm-form-status');
  const summaryEl = document.getElementById('rm-summary');
  const listEl = document.getElementById('rm-list');
  const refreshBtn = document.getElementById('rm-refresh');
  const statusTabs = document.getElementById('rm-status-tabs');
  const whoChips = document.getElementById('rm-who-chips');

  let allItems = [];
  let filterStatus = 'all';
  let filterWho = 'all';
  let confirmDeleteId = null;
  let busyIds = new Set();

  // ── 北京时间辅助 ───────────────────────────────────────────────────────
  function bjNowParts() {
    const now = new Date();
    const bjMs = now.getTime() + 8 * 3600 * 1000;
    const d = new Date(bjMs);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      // JS getUTCDay(): 0=Sun..6=Sat → 转为 0=Mon..6=Sun
      weekday: (d.getUTCDay() + 6) % 7,
      utcMs: now.getTime(),
    };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function bjDateString(offsetDays) {
    const now = new Date();
    const target = new Date(now.getTime() + (8 * 3600 + (offsetDays || 0) * 86400) * 1000);
    return (
      target.getUTCFullYear() + '-' +
      pad2(target.getUTCMonth() + 1) + '-' +
      pad2(target.getUTCDate())
    );
  }

  function bjTimestampMs(year, month, day, hour, minute) {
    return Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0);
  }

  function isValidDateParts(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }

  function isValidHM(h, m) {
    return h >= 0 && h <= 23 && m >= 0 && m <= 59;
  }

  // ── when 解析（与 reminder-tick.py 完全同口径）──────────────────────────
  function parseWhen(raw) {
    const w = String(raw || '').trim();
    if (!w) return { kind: 'empty', detail: null, normalized: '' };

    let m = w.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})$/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      const hh = Number(m[4]), mm = Number(m[5]);
      if (isValidDateParts(y, mo, d) && isValidHM(hh, mm)) {
        const ds = m[1] + '-' + m[2] + '-' + m[3];
        return { kind: 'once', detail: { y, mo, d, hh, mm, ds }, normalized: `${ds} ${pad2(hh)}:${pad2(mm)}` };
      }
      return { kind: 'bad', detail: null, normalized: '' };
    }

    m = w.match(/^daily\s+(\d{1,2}):(\d{2})$/i);
    if (m) {
      const hh = Number(m[1]), mm = Number(m[2]);
      if (isValidHM(hh, mm)) {
        return { kind: 'daily', detail: { hh, mm }, normalized: `daily ${pad2(hh)}:${pad2(mm)}` };
      }
      return { kind: 'bad', detail: null, normalized: '' };
    }

    m = w.match(/^weekly\s+([a-z,]+)\s+(\d{1,2}):(\d{2})$/i);
    if (m) {
      const rawDays = m[1].split(',').map(s => s.trim().toLowerCase().slice(0, 3)).filter(Boolean);
      const hh = Number(m[2]), mm = Number(m[3]);
      if (rawDays.length && rawDays.every(d => WEEKDAY_ORDER.includes(d)) && isValidHM(hh, mm)) {
        const days = WEEKDAY_ORDER.filter(d => rawDays.includes(d));
        return { kind: 'weekly', detail: { days, hh, mm }, normalized: `weekly ${days.join(',')} ${pad2(hh)}:${pad2(mm)}` };
      }
      return { kind: 'bad', detail: null, normalized: '' };
    }

    m = w.match(/^every\s+(\d+)\s*m(?:\s+from\s+(\d{1,2}):(\d{2})\s+to\s+(\d{1,2}):(\d{2}))?$/i);
    if (m) {
      const n = Number(m[1]);
      if (n <= 0 || n > 1440) return { kind: 'bad', detail: null, normalized: '' };
      if (m[2] !== undefined) {
        const lo = { hh: Number(m[2]), mm: Number(m[3]) };
        const hi = { hh: Number(m[4]), mm: Number(m[5]) };
        if (!isValidHM(lo.hh, lo.mm) || !isValidHM(hi.hh, hi.mm)) {
          return { kind: 'bad', detail: null, normalized: '' };
        }
        if (lo.hh * 60 + lo.mm >= hi.hh * 60 + hi.mm) {
          return { kind: 'bad', detail: null, normalized: '' };
        }
        return {
          kind: 'every',
          detail: { n, lo, hi },
          normalized: `every ${n}m from ${pad2(lo.hh)}:${pad2(lo.mm)} to ${pad2(hi.hh)}:${pad2(hi.mm)}`,
        };
      }
      return { kind: 'every', detail: { n, lo: null, hi: null }, normalized: `every ${n}m` };
    }

    m = w.match(/^due\s+(\d{4})-(\d{2})-(\d{2})$/i);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      if (isValidDateParts(y, mo, d)) {
        const ds = m[1] + '-' + m[2] + '-' + m[3];
        return { kind: 'due', detail: { y, mo, d, ds }, normalized: `due ${ds}` };
      }
      return { kind: 'bad', detail: null, normalized: '' };
    }

    return { kind: 'bad', detail: null, normalized: '' };
  }

  function formatWhenZh(raw) {
    const parsed = parseWhen(raw);
    if (parsed.kind === 'once') {
      return `${parsed.detail.ds} ${pad2(parsed.detail.hh)}:${pad2(parsed.detail.mm)}`;
    }
    if (parsed.kind === 'daily') {
      return `每天 ${pad2(parsed.detail.hh)}:${pad2(parsed.detail.mm)}`;
    }
    if (parsed.kind === 'weekly') {
      const dayText = parsed.detail.days.map(d => '周' + WEEKDAY_ZH[d]).join('、');
      return `每${dayText} ${pad2(parsed.detail.hh)}:${pad2(parsed.detail.mm)}`;
    }
    if (parsed.kind === 'every') {
      const { n, lo, hi } = parsed.detail;
      if (lo && hi) {
        return `每 ${n} 分钟（${pad2(lo.hh)}:${pad2(lo.mm)}–${pad2(hi.hh)}:${pad2(hi.mm)}）`;
      }
      return `每 ${n} 分钟`;
    }
    if (parsed.kind === 'due') {
      return `到期日 ${parsed.detail.ds}`;
    }
    if (parsed.kind === 'empty') {
      return '未设时间';
    }
    return String(raw || '').trim() || '未设时间';
  }

  function nextTriggerMs(raw, nowParts) {
    const parsed = parseWhen(raw);
    if (parsed.kind === 'once') {
      const { y, mo, d, hh, mm } = parsed.detail;
      return bjTimestampMs(y, mo, d, hh, mm);
    }
    if (parsed.kind === 'daily') {
      let ts = bjTimestampMs(nowParts.year, nowParts.month, nowParts.day, parsed.detail.hh, parsed.detail.mm);
      if (ts < nowParts.utcMs) ts += 86400 * 1000;
      return ts;
    }
    if (parsed.kind === 'weekly') {
      for (let offset = 0; offset <= 7; offset++) {
        const wd = WEEKDAY_ORDER[(nowParts.weekday + offset) % 7];
        if (!parsed.detail.days.includes(wd)) continue;
        const ts = bjTimestampMs(nowParts.year, nowParts.month, nowParts.day + offset, parsed.detail.hh, parsed.detail.mm);
        if (ts >= nowParts.utcMs) return ts;
      }
    }
    if (parsed.kind === 'every') {
      const { n, lo, hi } = parsed.detail;
      const curMin = nowParts.hour * 60 + nowParts.minute;
      if (lo && hi) {
        const loM = lo.hh * 60 + lo.mm;
        const hiM = hi.hh * 60 + hi.mm;
        if (curMin <= loM) {
          return bjTimestampMs(nowParts.year, nowParts.month, nowParts.day, lo.hh, lo.mm);
        }
        if (curMin <= hiM) {
          const steps = Math.ceil((curMin - loM) / n);
          const nextM = loM + steps * n;
          if (nextM <= hiM) {
            return bjTimestampMs(nowParts.year, nowParts.month, nowParts.day, Math.floor(nextM / 60), nextM % 60);
          }
        }
        return bjTimestampMs(nowParts.year, nowParts.month, nowParts.day + 1, lo.hh, lo.mm);
      }
      const rem = n - (curMin % n || n);
      return bjTimestampMs(nowParts.year, nowParts.month, nowParts.day, nowParts.hour, nowParts.minute + rem);
    }
    if (parsed.kind === 'due') {
      const { y, mo, d } = parsed.detail;
      return bjTimestampMs(y, mo, d, 23, 59);
    }
    return Number.POSITIVE_INFINITY;
  }

  function sortItems(items) {
    const nowParts = bjNowParts();
    return items.slice().sort((a, b) => {
      const closedA = (a.status === 'done' || a.status === 'skipped') ? 1 : 0;
      const closedB = (b.status === 'done' || b.status === 'skipped') ? 1 : 0;
      if (closedA !== closedB) return closedA - closedB;
      const ta = nextTriggerMs(a.when, nowParts);
      const tb = nextTriggerMs(b.when, nowParts);
      if (ta !== tb) return ta - tb;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  // ── 表单辅助 ───────────────────────────────────────────────────────────
  function setFormStatus(message, tone) {
    if (!formStatus) return;
    formStatus.textContent = message || '';
    formStatus.classList.toggle('is-error', tone === 'error');
    formStatus.classList.toggle('is-ok', tone === 'ok');
  }

  function selectedWho() {
    const checked = form && form.querySelector('input[name="who"]:checked');
    return checked ? checked.value : '她';
  }

  function updateWhenHint() {
    if (!whenHint || !whenInput) return;
    const raw = whenInput.value.trim();
    const curType = typeSelect ? typeSelect.value : 'once';
    whenHint.classList.remove('is-ok', 'is-bad');
    if (!raw) {
      whenHint.textContent = curType === 'plan'
        ? '普通计划可以不填时间，也可以填 due YYYY-MM-DD 标个到期日。'
        : '支持：YYYY-MM-DD HH:MM · daily HH:MM · weekly mon,wed,fri HH:MM · every 90m from 09:00 to 22:00 · due YYYY-MM-DD';
      return;
    }
    const parsed = parseWhen(raw);
    if (parsed.kind === 'bad') {
      whenHint.classList.add('is-bad');
      whenHint.textContent = '这种时间写法脚本认不出来，可以从右上角下拉选一个模板再改。';
      return;
    }
    whenHint.classList.add('is-ok');
    whenHint.textContent = '解析为：' + formatWhenZh(parsed.normalized);
  }

  function applyPreset(presetKey) {
    if (!presetKey || !whenInput) return;
    const templates = {
      daily: { when: 'daily 08:00', type: 'repeat' },
      weekly: { when: 'weekly mon,wed,fri 08:00', type: 'repeat' },
      every: { when: 'every 90m from 09:00 to 22:00', type: 'repeat' },
      once: { when: `${bjDateString(0)} 15:00`, type: 'once' },
      due: { when: `due ${bjDateString(7)}`, type: 'plan' },
    };
    const picked = templates[presetKey];
    if (!picked) return;
    whenInput.value = picked.when;
    if (typeSelect) typeSelect.value = picked.type;
    whenPreset.value = '';
    updateWhenHint();
    whenInput.focus();
  }

  // ── 渲染列表 ───────────────────────────────────────────────────────────
  function updateSummary() {
    if (!summaryEl) return;
    const active = allItems.filter(r => r.status !== 'done' && r.status !== 'skipped').length;
    const done = allItems.filter(r => r.status === 'done').length;
    const skipped = allItems.filter(r => r.status === 'skipped').length;
    summaryEl.textContent = `进行中 ${active} · 已完成 ${done}` + (skipped ? ` · 已跳过 ${skipped}` : '');
  }

  function matchesFilters(item) {
    const st = item.status || 'todo';
    if (filterStatus === 'active' && (st === 'done' || st === 'skipped')) return false;
    if (filterStatus === 'done' && st !== 'done') return false;
    if (filterStatus === 'skipped' && st !== 'skipped') return false;
    if (filterWho !== 'all' && item.who !== filterWho) return false;
    return true;
  }

  function buildItemCard(item) {
    const id = String(item.id || '');
    const who = item.who === '我' ? '我' : '她';
    const type = item.type || 'once';
    const status = item.status || 'todo';
    const isClosed = status === 'done' || status === 'skipped';
    const isBusy = busyIds.has(id);

    const card = document.createElement('article');
    card.className = 'rm-item ' + (who === '她' ? 'is-her' : 'is-me') + (isClosed ? ' is-closed' : '');
    card.dataset.id = id;
    card.dataset.who = who;
    card.dataset.status = status;

    // 顶部标签行
    const top = document.createElement('div');
    top.className = 'rm-item-top';

    const badges = document.createElement('div');
    badges.className = 'rm-badges';

    const whoBadge = document.createElement('span');
    whoBadge.className = 'rm-badge ' + (who === '她' ? 'rm-badge-her' : 'rm-badge-me');
    whoBadge.textContent = who === '她' ? '她写的' : '我写的';

    const typeBadge = document.createElement('span');
    typeBadge.className = 'rm-badge rm-badge-type';
    typeBadge.textContent = TYPE_ZH[type] || type;

    const statusBadge = document.createElement('span');
    statusBadge.className = 'rm-badge rm-badge-status-' + (STATUS_ZH[status] ? status : 'todo');
    statusBadge.textContent = STATUS_ZH[status] || status;

    badges.append(whoBadge, typeBadge, statusBadge);

    const idSpan = document.createElement('span');
    idSpan.className = 'rm-id';
    idSpan.textContent = '#' + id;

    top.append(badges, idSpan);

    // 正文内容
    const what = document.createElement('p');
    what.className = 'rm-what';
    what.textContent = item.what || '';

    // 时间与上次提醒信息
    const meta = document.createElement('div');
    meta.className = 'rm-meta';

    const whenLabel = document.createElement('span');
    whenLabel.className = 'rm-when-label';
    whenLabel.textContent = formatWhenZh(item.when);
    meta.append(whenLabel);

    if (item.when) {
      const whenRaw = document.createElement('code');
      whenRaw.className = 'rm-when-raw';
      whenRaw.textContent = item.when;
      meta.append(whenRaw);
    }

    if (item.last_nag) {
      const nag = document.createElement('span');
      nag.className = 'rm-nag';
      nag.textContent = '上次提醒：' + item.last_nag;
      meta.append(nag);
    }

    card.append(top, what, meta);

    if (item.prompt) {
      const promptEl = document.createElement('p');
      promptEl.className = 'rm-prompt-note';
      promptEl.textContent = '到点怎么说：' + item.prompt;
      card.append(promptEl);
    }

    // 操作按钮
    const actions = document.createElement('div');
    actions.className = 'rm-actions';

    if (status !== 'done') {
      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'rm-act rm-act-done';
      doneBtn.textContent = '完成';
      doneBtn.disabled = isBusy;
      doneBtn.addEventListener('click', () => runAction(id, 'done'));
      actions.append(doneBtn);
    }

    if (status !== 'skipped') {
      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'rm-act';
      skipBtn.textContent = '跳过';
      skipBtn.disabled = isBusy;
      skipBtn.addEventListener('click', () => runAction(id, 'skip'));
      actions.append(skipBtn);
    }

    if (isClosed) {
      const reopenBtn = document.createElement('button');
      reopenBtn.type = 'button';
      reopenBtn.className = 'rm-act';
      reopenBtn.textContent = '恢复待办';
      reopenBtn.disabled = isBusy;
      reopenBtn.addEventListener('click', () => runAction(id, 'reopen'));
      actions.append(reopenBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    const confirming = confirmDeleteId === id;
    delBtn.className = 'rm-act rm-act-del' + (confirming ? ' is-confirm' : '');
    delBtn.textContent = confirming ? '再点一次删除' : '删除';
    delBtn.disabled = isBusy;
    delBtn.addEventListener('click', () => {
      if (confirmDeleteId !== id) {
        confirmDeleteId = id;
        renderList();
        return;
      }
      confirmDeleteId = null;
      runAction(id, 'delete');
    });
    actions.append(delBtn);

    card.append(actions);
    return card;
  }

  function renderList() {
    if (!listEl) return;
    updateSummary();
    listEl.replaceChildren();

    const ordered = sortItems(allItems).filter(matchesFilters);
    if (!ordered.length) {
      const empty = document.createElement('p');
      empty.className = 'rm-empty';
      empty.textContent = allItems.length
        ? '当前筛选条件下没有提醒条目。'
        : '提醒单还是空的，上面写第一条吧。';
      listEl.append(empty);
      return;
    }

    ordered.forEach(item => listEl.append(buildItemCard(item)));
  }

  function renderError(message) {
    if (!listEl) return;
    listEl.replaceChildren();
    const box = document.createElement('div');
    box.className = 'rm-error';
    const p = document.createElement('p');
    p.textContent = message;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'rm-btn-ghost';
    retry.textContent = '再试一次';
    retry.addEventListener('click', () => loadReminders());
    box.append(p, retry);
    listEl.append(box);
  }

  // ── 接口通信 ───────────────────────────────────────────────────────────
  function errorFromBody(body, fallback) {
    if (body && typeof body.error === 'string' && body.error) return body.error;
    return fallback;
  }

  async function loadReminders() {
    if (refreshBtn) refreshBtn.disabled = true;
    try {
      const res = await fetch(API_URL, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (res.status === 401) {
        location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
        return;
      }
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.ok !== true || !Array.isArray(body.reminders)) {
        throw new Error(errorFromBody(body, `读不到提醒单（HTTP ${res.status}）`));
      }
      allItems = body.reminders.filter(item => item && typeof item === 'object');
      confirmDeleteId = null;
      renderList();
    } catch (err) {
      if (summaryEl) summaryEl.textContent = '读取失败';
      renderError((err && err.message) || '暂时连不上提醒单服务，请确认 files-server 已启用 /home/reminders。');
    } finally {
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  async function postOp(payload) {
    const res = await fetch(API_URL, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        [WRITE_HEADER]: '1',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
      return null;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.ok !== true) {
      throw new Error(errorFromBody(body, `操作失败（HTTP ${res.status}）`));
    }
    return body;
  }

  async function handleAdd(event) {
    event.preventDefault();
    const what = whatInput.value.trim();
    const type = typeSelect.value;
    const who = selectedWho();
    const whenRaw = whenInput.value.trim();
    const prompt = promptInput.value.trim();

    if (!what) {
      setFormStatus('先写清楚要做什么。', 'error');
      whatInput.focus();
      return;
    }

    let normalizedWhen = '';
    if (whenRaw) {
      const parsed = parseWhen(whenRaw);
      if (parsed.kind === 'bad') {
        setFormStatus('时间写法不对，可以先从下拉菜单挑一个模板。', 'error');
        whenInput.focus();
        return;
      }
      normalizedWhen = parsed.normalized;
    } else if (type !== 'plan') {
      setFormStatus('提醒类需要填时间，可以从下拉菜单选一个写法。', 'error');
      whenInput.focus();
      return;
    }

    submitBtn.disabled = true;
    setFormStatus('正在记进提醒单…', '');
    try {
      await postOp({
        op: 'add',
        what,
        when: normalizedWhen,
        type,
        who,
        prompt,
      });
      whatInput.value = '';
      whenInput.value = '';
      promptInput.value = '';
      updateWhenHint();
      await loadReminders();
      setFormStatus('记好了。', 'ok');
    } catch (err) {
      setFormStatus((err && err.message) || '没记进去，再试一次。', 'error');
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function runAction(id, op) {
    busyIds.add(id);
    renderList();
    try {
      await postOp({ op, id });
      await loadReminders();
    } catch (err) {
      setFormStatus((err && err.message) || '操作失败。', 'error');
    } finally {
      busyIds.delete(id);
      renderList();
    }
  }

  // ── 事件绑定 ───────────────────────────────────────────────────────────
  if (!form || !listEl) return;

  form.addEventListener('submit', handleAdd);
  whenInput.addEventListener('input', updateWhenHint);
  typeSelect.addEventListener('change', updateWhenHint);
  whenPreset.addEventListener('change', () => applyPreset(whenPreset.value));

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadReminders());
  }

  if (statusTabs) {
    statusTabs.addEventListener('click', event => {
      const btn = event.target.closest('button[data-status]');
      if (!btn) return;
      filterStatus = btn.dataset.status;
      statusTabs.querySelectorAll('button[data-status]').forEach(el => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      confirmDeleteId = null;
      renderList();
    });
  }

  if (whoChips) {
    whoChips.addEventListener('click', event => {
      const btn = event.target.closest('button[data-who]');
      if (!btn) return;
      filterWho = btn.dataset.who;
      whoChips.querySelectorAll('button[data-who]').forEach(el => {
        el.classList.toggle('is-active', el === btn);
      });
      confirmDeleteId = null;
      renderList();
    });
  }

  updateWhenHint();
  loadReminders();
})();
