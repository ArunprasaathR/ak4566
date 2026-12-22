/* Shared browser helpers for all PharmaChain pages. */
(function () {
  const TOKEN_KEY = 'pharmachain_token';

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/json' };
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`/api${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data && data.code;
      err.violationLogged = data && data.violationLogged;
      throw err;
    }
    return data;
  }

  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const fmtDate = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
  const fmtDateTime = (ts) =>
    ts ? new Date(ts).toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const fmtNum = (n) => Number(n || 0).toLocaleString();
  const shortHash = (h, n = 10) => (h ? `${h.slice(0, n)}…` : '—');

  function timeAgo(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.round(h / 24)} days ago`;
  }

  const STATUS = {
    ACTIVE: ['b-good', 'Active'],
    IN_TRANSIT: ['b-info', 'In transit'],
    QUARANTINED: ['b-serious', 'Quarantined'],
    RECALLED: ['b-critical', 'Recalled'],
    EXPIRED: ['b-warn', 'Expired'],
    DEPLETED: ['b-neutral', 'Sold out'],
    GENUINE: ['b-good', 'Genuine'],
    SUSPICIOUS: ['b-warn', 'Suspicious'],
    UNSAFE: ['b-serious', 'Unsafe'],
    COUNTERFEIT: ['b-critical', 'Counterfeit'],
    CRITICAL: ['b-critical', 'Critical'],
    HIGH: ['b-serious', 'High'],
    MEDIUM: ['b-warn', 'Medium'],
    INFO: ['b-info', 'Info'],
  };
  function badge(status) {
    const [cls, label] = STATUS[status] || ['b-neutral', status];
    return `<span class="badge ${cls}">${esc(label)}</span>`;
  }

  const ROLE_LABEL = { REGULATOR: 'Regulator', MANUFACTURER: 'Manufacturer', DISTRIBUTOR: 'Distributor', WHOLESALER: 'Wholesaler', PHARMACY: 'Pharmacy', SYSTEM: 'Smart contract' };
  const roleLabel = (r) => ROLE_LABEL[r] || r;

  function toast(message, type = 'info', ms = 4500) {
    let box = document.getElementById('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      document.body.appendChild(box);
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  /** Opens a modal. Returns { el, close }. `onSubmit(form)` may return a promise. */
  function modal({ title, body, submitLabel, submitClass = '', wide = false, onSubmit }) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
      <form class="modal ${wide ? 'wide' : ''}" novalidate>
        <div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="close-x" aria-label="Close">&times;</button></div>
        <div class="modal-body"><div class="modal-error"></div>${body}</div>
        <div class="modal-foot">
          <button type="button" class="btn secondary" data-close>${onSubmit ? 'Cancel' : 'Close'}</button>
          ${onSubmit ? `<button type="submit" class="btn ${submitClass}">${esc(submitLabel || 'Submit')}</button>` : ''}
        </div>
      </form>`;
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap || e.target.closest('.close-x') || e.target.hasAttribute('data-close')) close();
    });
    const form = wrap.querySelector('form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!onSubmit) return;
      const btn = form.querySelector('button[type=submit]');
      const errBox = form.querySelector('.modal-error');
      errBox.innerHTML = '';
      btn.disabled = true;
      try {
        await onSubmit(form);
        close();
      } catch (err) {
        errBox.innerHTML = `<div class="alert-box error"><strong>Rejected:</strong> ${esc(err.message)}${
          err.violationLogged ? '<br><span class="small">⚠ This attempt was recorded on the blockchain as a compliance violation.</span>' : ''
        }</div>`;
      } finally {
        btn.disabled = false;
      }
    });
    document.body.appendChild(wrap);
    const first = form.querySelector('input, select, textarea');
    if (first) first.focus();
    return { el: form, close };
  }

  function formData(form) {
    const out = {};
    for (const el of form.querySelectorAll('[name]')) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    return out;
  }

  function timelineHtml(events) {
    if (!events || !events.length) return '<p class="muted">No events recorded.</p>';
    return `<ul class="timeline">${events
      .map((e) => {
        const bad = ['RECALL', 'EXPIRE'].includes(e.type) || e.excursion;
        const warn = e.type === 'RELEASE';
        let detail = '';
        if (e.type === 'CREATE_BATCH') detail = `${fmtNum(e.quantity)} units tagged at ${esc(e.location)}`;
        if (e.type === 'SHIP') detail = `${esc(e.fromName)} → ${esc(e.toName)} · dispatched at ${e.temperature} °C from ${esc(e.location)}`;
        if (e.type === 'RECEIVE')
          detail = `Received by ${esc(e.toName)} at ${esc(e.location)} · ${e.temperature} °C${e.excursion ? ' <strong>(temperature excursion – quarantined)</strong>' : ''} · transit ${Math.round(e.transitHours)} h`;
        if (e.type === 'DISPENSE') detail = `${fmtNum(e.count)} unit(s) dispensed (serial ${e.firstSerial}${e.lastSerial !== e.firstSerial ? `–${e.lastSerial}` : ''})`;
        if (['RECALL', 'RELEASE', 'EXPIRE'].includes(e.type)) detail = esc(e.reason);
        return `<li><span class="dot ${bad ? 'bad' : warn ? 'warn' : ''}"></span>
          <div class="t-title">${esc(e.label)} <span class="muted small">· ${esc(e.actorName)}</span></div>
          <div class="t-meta">${detail}</div>
          <div class="t-meta small">${fmtDateTime(e.timestamp)}</div>
          <div class="t-chain">Block #${e.blockIndex} · tx ${shortHash(e.txId, 16)}</div></li>`;
      })
      .join('')}</ul>`;
  }

  window.PC = { api, esc, fmtDate, fmtDateTime, fmtNum, shortHash, timeAgo, badge, roleLabel, toast, modal, formData, timelineHtml, TOKEN_KEY };
})();
