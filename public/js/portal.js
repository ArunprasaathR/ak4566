/* Supply chain participant portal. */
(function () {
  const { api, esc, fmtDateTime, fmtNum, shortHash, badge, roleLabel, toast, modal, formData, timelineHtml, TOKEN_KEY } = PC;
  const S = { me: null, participants: [], config: null, tab: null };
  const $ = (sel) => document.querySelector(sel);

  const TABS = {
    MANUFACTURER: [['inventory', 'My inventory'], ['register', 'Register batch'], ['outgoing', 'Outgoing shipments'], ['rfid', 'RFID reader']],
    DISTRIBUTOR: [['incoming', 'Incoming'], ['inventory', 'My inventory'], ['outgoing', 'Outgoing shipments'], ['rfid', 'RFID reader']],
    WHOLESALER: [['incoming', 'Incoming'], ['inventory', 'My inventory'], ['outgoing', 'Outgoing shipments'], ['rfid', 'RFID reader']],
    PHARMACY: [['incoming', 'Incoming'], ['inventory', 'My inventory'], ['rfid', 'RFID reader']],
    REGULATOR: [['oversight', 'All batches'], ['participants', 'Participants'], ['violations', 'Violations'], ['rfid', 'RFID reader']],
  };

  // ------------------------------------------------------------------ session
  async function init() {
    document.querySelectorAll('#demo-accounts tr').forEach((tr) =>
      tr.addEventListener('click', (e) => {
        e.preventDefault();
        $('#login-form [name=username]').value = tr.dataset.u;
        $('#login-form [name=password]').value = 'password123';
      })
    );
    $('#login-form').addEventListener('submit', login);
    $('#logout-btn').addEventListener('click', logout);
    $('#refresh-btn').addEventListener('click', () => renderTab(S.tab));
    if (localStorage.getItem(TOKEN_KEY)) {
      try {
        const { participant } = await api('/auth/me');
        return start(participant);
      } catch {
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    $('#login-view').classList.remove('hidden');
  }

  async function login(e) {
    e.preventDefault();
    const { username, password } = formData(e.target);
    try {
      const { token, participant } = await api('/auth/login', { method: 'POST', body: { username, password } });
      localStorage.setItem(TOKEN_KEY, token);
      start(participant);
    } catch (err) {
      $('#login-error').innerHTML = `<div class="alert-box error">${esc(err.message)}</div>`;
    }
  }

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    localStorage.removeItem(TOKEN_KEY);
    location.reload();
  }

  async function start(me) {
    S.me = me;
    [S.participants, S.config] = await Promise.all([api('/participants'), api('/config')]);
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#me-name').textContent = me.name;
    $('#me-meta').innerHTML = `${esc(roleLabel(me.role))} · ${esc(me.location)} · ID <code>${esc(me.id)}</code> · Licence <code>${esc(me.licenseNo)}</code> valid until ${esc(me.licenseExpiry)}${
      me.companyPrefix ? ` · GS1 prefix <code>${esc(me.companyPrefix)}</code>` : ''
    }`;
    $('#licence-warning').innerHTML = me.licenseValid
      ? ''
      : `<div class="alert-box error"><strong>Your licence is ${me.active ? 'expired' : 'suspended'}.</strong> The smart contract will reject your transactions and log them as compliance violations.</div>`;
    const tabs = TABS[me.role];
    $('#tabs').innerHTML = tabs.map(([k, label]) => `<button data-tab="${k}">${esc(label)}<span class="count hidden" data-count="${k}"></span></button>`).join('');
    $('#tabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => renderTab(b.dataset.tab)));
    renderTab(tabs[0][0]);
    updateCounts();
  }

  async function updateCounts() {
    if (!['DISTRIBUTOR', 'WHOLESALER', 'PHARMACY'].includes(S.me.role)) return;
    try {
      const incoming = await api('/batches?scope=incoming');
      const el = document.querySelector('[data-count=incoming]');
      if (el) {
        el.textContent = incoming.length;
        el.classList.toggle('hidden', !incoming.length);
      }
    } catch {
      /* ignore */
    }
  }

  function apiErr(err) {
    if (err.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      toast('Session expired – please sign in again', 'error');
      setTimeout(() => location.reload(), 1200);
    }
    throw err;
  }

  async function act(path, body, successMsg) {
    try {
      const res = await api(path, { method: 'POST', body });
      toast(`${successMsg} · sealed in block #${res.blockIndex}`, 'success');
      renderTab(S.tab);
      updateCounts();
      return res;
    } catch (err) {
      if (err.violationLogged) renderTab(S.tab);
      return apiErr(err);
    }
  }

  // ------------------------------------------------------------------ tabs
  async function renderTab(tab) {
    S.tab = tab;
    $('#tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    const box = $('#tab-content');
    box.innerHTML = '<div class="card empty">Loading…</div>';
    try {
      await ({ inventory, incoming, outgoing, register, rfid, oversight, participants, violations })[tab](box);
    } catch (err) {
      box.innerHTML = `<div class="alert-box error">${esc(err.message)}</div>`;
    }
  }

  function batchTable(list, actionsFn, { showCustodian = false, emptyText = 'No batches.' } = {}) {
    if (!list.length) return `<div class="empty">${esc(emptyText)}</div>`;
    return `<div class="table-wrap"><table>
      <thead><tr><th>Batch</th><th>Product</th><th>Qty / left</th><th>Expiry</th>${showCustodian ? '<th>Custodian</th>' : ''}<th>Status</th><th></th></tr></thead>
      <tbody>${list
        .map(
          (b) => `<tr>
        <td><a href="#" class="hash-link" data-detail="${esc(b.batchId)}">${esc(b.batchId)}</a><span class="sub">EPC ${esc(b.epc)}</span></td>
        <td><strong>${esc(b.productName)}</strong><span class="sub">${esc(b.genericName)} ${esc(b.strength)} · ${esc(b.dosageForm)}</span></td>
        <td>${fmtNum(b.quantity)}<span class="sub">${fmtNum(b.remaining)} left</span></td>
        <td>${esc(b.expiryDate)}<span class="sub">${b.daysToExpiry >= 0 ? `${b.daysToExpiry} days` : 'expired'}${b.nearExpiry ? ' · near expiry' : ''}</span></td>
        ${showCustodian ? `<td>${esc(b.custodianName)}<span class="sub">${b.pendingToName ? `→ ${esc(b.pendingToName)}` : esc(roleLabel(b.custodianRole))}</span></td>` : ''}
        <td>${badge(b.status)}</td>
        <td><div class="btn-row" style="justify-content:flex-end">${actionsFn(b)}</div></td>
      </tr>`
        )
        .join('')}</tbody></table></div>`;
  }

  function wireTable(root, list) {
    const byId = Object.fromEntries(list.map((b) => [b.batchId, b]));
    root.querySelectorAll('[data-detail]').forEach((a) =>
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openDetails(a.dataset.detail);
      })
    );
    root.querySelectorAll('[data-act]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const b = byId[btn.dataset.id];
        ({ ship: openShip, receive: openReceive, dispense: openDispense, recall: openRecall, release: openRelease, labels: () => window.open(`/labels.html?batch=${encodeURIComponent(b.batchId)}`, '_blank') })[btn.dataset.act](b);
      })
    );
  }

  const btn = (act, b, label, cls = 'secondary') => `<button class="btn sm ${cls}" data-act="${act}" data-id="${esc(b.batchId)}">${label}</button>`;

  async function inventory(box) {
    const list = await api('/batches?scope=mine').catch(apiErr);
    const role = S.me.role;
    box.innerHTML = `<div class="card"><div class="card-head"><h3>Batches in my custody</h3><span class="muted small">${list.length} batch(es)</span></div>
      ${batchTable(list, (b) => {
        const out = [];
        if (role === 'PHARMACY') out.push(btn('dispense', b, 'Dispense', ''));
        else out.push(btn('ship', b, 'Ship', ''));
        if (role === 'MANUFACTURER') out.push(btn('labels', b, 'Labels'), btn('recall', b, 'Recall', 'danger'));
        else out.push(btn('labels', b, 'Labels'));
        return out.join('');
      }, { emptyText: 'Nothing in your custody right now.' })}</div>`;
    wireTable(box, list);
  }

  async function incoming(box) {
    const list = await api('/batches?scope=incoming').catch(apiErr);
    box.innerHTML = `<div class="card"><div class="card-head"><h3>Shipments addressed to you</h3><span class="muted small">Confirm receipt to take custody on-chain</span></div>
      ${batchTable(list, (b) => btn('receive', b, 'Receive', ''), { showCustodian: true, emptyText: 'No incoming shipments.' })}</div>`;
    wireTable(box, list);
  }

  async function outgoing(box) {
    const list = await api('/batches?scope=outgoing').catch(apiErr);
    box.innerHTML = `<div class="card"><div class="card-head"><h3>Shipments in transit from you</h3></div>
      ${batchTable(list, () => '', { showCustodian: true, emptyText: 'No shipments in transit.' })}</div>`;
    wireTable(box, list);
  }

  async function oversight(box) {
    box.innerHTML = `<div class="card"><div class="card-head"><h3>All batches on the network</h3>
      <div class="btn-row"><input id="q" placeholder="Search batch, product, GTIN, EPC" style="width:260px" />
      <select id="st" style="width:160px"><option value="">All statuses</option>${['ACTIVE', 'IN_TRANSIT', 'QUARANTINED', 'RECALLED', 'EXPIRED', 'DEPLETED'].map((s) => `<option>${s}</option>`).join('')}</select></div></div>
      <div id="ov-table"></div></div>`;
    const load = async () => {
      const q = encodeURIComponent($('#q').value.trim());
      const st = $('#st').value;
      const list = await api(`/batches?q=${q}${st ? `&status=${st}` : ''}`);
      const t = $('#ov-table');
      t.innerHTML = batchTable(list, (b) => {
        const out = [btn('labels', b, 'Labels')];
        if (b.status === 'QUARANTINED') out.push(btn('release', b, 'Release', 'warn'));
        if (b.status !== 'RECALLED') out.push(btn('recall', b, 'Recall', 'danger'));
        return out.join('');
      }, { showCustodian: true });
      wireTable(t, list);
    };
    let timer;
    $('#q').addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(load, 250);
    });
    $('#st').addEventListener('change', load);
    await load();
  }

  async function participants(box) {
    S.participants = await api('/participants');
    box.innerHTML = `<div class="card"><div class="card-head"><h3>Registered participants</h3><button class="btn" id="add-p">+ Register participant</button></div>
      <div class="table-wrap"><table><thead><tr><th>ID</th><th>Name</th><th>Role</th><th>Licence</th><th>Status</th><th></th></tr></thead><tbody>
      ${S.participants
        .map(
          (p) => `<tr><td><code>${esc(p.id)}</code></td><td><strong>${esc(p.name)}</strong><span class="sub">${esc(p.location)}${p.companyPrefix ? ` · GS1 ${esc(p.companyPrefix)}` : ''}</span></td>
          <td>${esc(roleLabel(p.role))}</td><td>${esc(p.licenseNo)}<span class="sub">until ${esc(p.licenseExpiry)}</span></td>
          <td>${p.licenseValid ? '<span class="badge b-good">Licensed</span>' : `<span class="badge b-critical">${p.active ? 'Expired' : 'Suspended'}</span>`}</td>
          <td><button class="btn sm secondary" data-lic="${esc(p.id)}">Licence…</button></td></tr>`
        )
        .join('')}</tbody></table></div></div>`;
    $('#add-p').addEventListener('click', openRegisterParticipant);
    box.querySelectorAll('[data-lic]').forEach((b) => b.addEventListener('click', () => openLicence(S.participants.find((p) => p.id === b.dataset.lic))));
  }

  async function violations(box) {
    const list = await api('/violations');
    box.innerHTML = `<div class="card"><div class="card-head"><h3>Blocked compliance violations</h3><span class="muted small">Recorded on-chain by the smart contract</span></div>
      ${
        list.length
          ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>Actor</th><th>Attempted</th><th>Rule</th><th>Reason</th><th>Block</th></tr></thead><tbody>
        ${list
          .map(
            (v) => `<tr><td>${fmtDateTime(v.timestamp)}</td><td>${esc(v.actorName)}</td><td><code>${esc(v.attemptedType)}</code>${v.batchId ? `<span class="sub">${esc(v.batchId)}</span>` : ''}</td>
            <td><span class="badge b-serious">${esc(v.code)}</span></td><td>${esc(v.reason)}</td><td>#${v.blockIndex}</td></tr>`
          )
          .join('')}</tbody></table></div>`
          : '<div class="empty">No violations recorded.</div>'
      }</div>`;
  }

  // ------------------------------------------------------------------ register batch (QR + RFID tagging)
  async function register(box) {
    const mine = await api(`/batches?q=${encodeURIComponent(S.me.id.replace('-', ''))}`);
    const presets = {};
    for (const b of mine) if (b.manufacturerId === S.me.id && !presets[b.productName]) presets[b.productName] = b;
    const today = new Date().toISOString().slice(0, 10);
    const in2y = new Date(Date.now() + 730 * 86400000).toISOString().slice(0, 10);
    const refLen = 12 - S.me.companyPrefix.length;
    box.innerHTML = `<div class="grid grid-2" style="align-items:start">
      <div class="card"><h3>Register &amp; tag a new batch</h3>
      <p class="small muted">The batch receives a GS1 SGTIN-96 RFID tag and signed QR labels. The smart contract checks GTIN ownership, shelf life and storage conditions.</p>
      <form id="reg-form" class="form-grid">
        <label class="field full"><span>Load product details from a previous batch</span>
          <select id="preset"><option value="">— New product —</option>${Object.keys(presets).map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
        <label class="field"><span>Brand / product name</span><input name="productName" required /></label>
        <label class="field"><span>Generic name</span><input name="genericName" /></label>
        <label class="field"><span>Strength</span><input name="strength" placeholder="500 mg" required /></label>
        <label class="field"><span>Dosage form</span><select name="dosageForm">${['Tablet', 'Capsule', 'Syrup', 'Injection', 'Ointment', 'Inhaler', 'Drops'].map((d) => `<option>${d}</option>`).join('')}</select></label>
        <label class="field"><span>GS1 item reference</span><input name="itemReference" pattern="\\d{1,${refLen}}" maxlength="${refLen}" placeholder="${'1'.padStart(refLen, '0')}" required />
          <div class="hint">GTIN = 0 + ${esc(S.me.companyPrefix)} + item ref (${refLen} digits) + check digit</div></label>
        <label class="field"><span>Quantity (units)</span><input name="quantity" type="number" min="1" max="100000" value="500" required /></label>
        <label class="field"><span>Manufacturing date</span><input name="mfgDate" type="date" value="${today}" max="${today}" required /></label>
        <label class="field"><span>Expiry date</span><input name="expiryDate" type="date" value="${in2y}" required /></label>
        <label class="field"><span>Min storage °C</span><input name="storageMin" type="number" step="0.5" value="15" required /></label>
        <label class="field"><span>Max storage °C</span><input name="storageMax" type="number" step="0.5" value="25" required /></label>
        <div class="full" id="reg-error"></div>
        <div class="full"><button class="btn" type="submit">Register batch on blockchain</button></div>
      </form></div>
      <div class="card" id="reg-result"><h3>Generated tags</h3><p class="muted">Register a batch to generate its RFID EPC and QR labels.</p></div>
    </div>`;
    const form = $('#reg-form');
    $('#preset').addEventListener('change', (e) => {
      const b = presets[e.target.value];
      if (!b) return;
      form.productName.value = b.productName;
      form.genericName.value = b.genericName;
      form.strength.value = b.strength;
      form.dosageForm.value = b.dosageForm;
      form.itemReference.value = b.gtin.slice(1 + S.me.companyPrefix.length, 13);
      form.storageMin.value = b.storageMin;
      form.storageMax.value = b.storageMax;
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#reg-error').innerHTML = '';
      const btnEl = form.querySelector('button[type=submit]');
      btnEl.disabled = true;
      try {
        const res = await api('/batches', { method: 'POST', body: formData(form) });
        const label = await api(`/batches/${encodeURIComponent(res.batch.batchId)}/label`);
        toast(`Batch ${res.batch.batchId} registered in block #${res.blockIndex}`, 'success');
        $('#reg-result').innerHTML = `<h3>✅ ${esc(res.batch.productName)} registered</h3>
          <div class="batch-label"><img src="${label.qr}" alt="Batch QR" />
          <dl class="kv"><dt>Batch ID</dt><dd>${esc(res.batch.batchId)}</dd><dt>GTIN</dt><dd>${esc(res.batch.gtin)}</dd>
          <dt>Units</dt><dd>${fmtNum(res.batch.quantity)}</dd><dt>Block</dt><dd>#${res.blockIndex}</dd><dt>Tx</dt><dd class="mono">${shortHash(res.txId, 20)}</dd></dl></div>
          <p style="margin:14px 0 6px"><strong>RFID tag (SGTIN-96 EPC)</strong></p><span class="rfid-chip">${esc(label.epc)}</span>
          <p class="small muted">${esc(label.rfidUri)}</p>
          <div class="btn-row"><a class="btn" target="_blank" href="/labels.html?batch=${encodeURIComponent(res.batch.batchId)}">Print unit QR labels</a></div>`;
      } catch (err) {
        $('#reg-error').innerHTML = `<div class="alert-box error"><strong>Rejected by smart contract:</strong> ${esc(err.message)}${err.violationLogged ? '<br><span class="small">Recorded on-chain as a compliance violation.</span>' : ''}</div>`;
        if (err.status === 401) apiErr(err);
      } finally {
        btnEl.disabled = false;
      }
    });
  }

  // ------------------------------------------------------------------ RFID reader
  async function rfid(box) {
    box.innerHTML = `<div class="grid grid-2" style="align-items:start">
      <div class="card"><h3>RFID reader</h3>
        <p class="small muted">Enter or paste an SGTIN-96 EPC (24 hex characters), or simulate a reader sweep of tags at your premises.</p>
        <form id="rfid-form" class="btn-row"><input name="epc" placeholder="e.g. 30561F49C809C4400000002A" style="flex:1;min-width:220px;font-family:var(--mono)" />
        <button class="btn" type="submit">Read tag</button></form>
        <div style="margin-top:12px"><button class="btn secondary" id="sweep">📡 Simulate reader sweep</button></div>
        <div id="sweep-result" style="margin-top:12px"></div>
      </div>
      <div class="card" id="rfid-result"><h3>Tag details</h3><p class="muted">No tag read yet.</p></div></div>`;
    const lookup = async (epc) => {
      const out = $('#rfid-result');
      try {
        const r = await api(`/rfid/${encodeURIComponent(epc.trim())}`);
        const t = r.tag;
        out.innerHTML = `<h3>Tag details</h3><span class="rfid-chip">${esc(t.epc)}</span>
          <dl class="kv" style="margin-top:12px"><dt>EPC URI</dt><dd class="mono">${esc(t.uri)}</dd><dt>Company prefix</dt><dd>${esc(t.companyPrefix)}</dd>
          <dt>Item reference</dt><dd>${esc(t.itemReference)}</dd><dt>GTIN-14</dt><dd>${esc(t.gtin)}</dd><dt>Serial</dt><dd>${t.serial}</dd><dt>Filter / partition</dt><dd>${t.filter} / ${t.partition}</dd></dl>
          ${
            r.registered
              ? `<div class="alert-box info" style="margin-top:12px">Registered on blockchain → <strong>${esc(r.batch.productName)}</strong> batch <a href="#" data-detail="${esc(r.batch.batchId)}">${esc(r.batch.batchId)}</a> ${badge(r.batch.status)}<br>
                 Custodian: ${esc(r.batch.custodianName)}${r.batch.pendingToName ? ` (in transit to ${esc(r.batch.pendingToName)})` : ''}</div>
                 <div class="btn-row">${r.batch.pendingTransfer && r.batch.pendingTransfer.to === S.me.id ? `<button class="btn" data-act="receive" data-id="${esc(r.batch.batchId)}">Receive shipment</button>` : ''}</div>`
              : '<div class="alert-box error" style="margin-top:12px"><strong>Unregistered tag.</strong> This EPC is not on the blockchain – treat the goods as suspect.</div>'
          }`;
        if (r.registered) wireTable(out, [r.batch]);
      } catch (err) {
        out.innerHTML = `<h3>Tag details</h3><div class="alert-box error">${esc(err.message)}</div>`;
      }
    };
    $('#rfid-form').addEventListener('submit', (e) => {
      e.preventDefault();
      lookup(e.target.epc.value);
    });
    $('#sweep').addEventListener('click', async () => {
      let tags = [];
      if (S.me.role === 'REGULATOR') tags = (await api('/batches')).slice(0, 8);
      else {
        const [mine, inc] = await Promise.all([api('/batches?scope=mine'), api('/batches?scope=incoming')]);
        tags = [...inc, ...mine];
      }
      $('#sweep-result').innerHTML = tags.length
        ? `<p class="small muted">${tags.length} tag(s) in range:</p>${tags
            .map((b) => `<div style="margin-bottom:6px"><a href="#" class="hash-link" data-epc="${esc(b.epc)}">${esc(b.epc)}</a> <span class="small muted">${esc(b.productName)}</span></div>`)
            .join('')}`
        : '<p class="muted">No tags in range.</p>';
      document.querySelectorAll('[data-epc]').forEach((a) =>
        a.addEventListener('click', (e) => {
          e.preventDefault();
          $('#rfid-form').epc.value = a.dataset.epc;
          lookup(a.dataset.epc);
        })
      );
    });
  }

  // ------------------------------------------------------------------ modals
  async function openDetails(batchId) {
    const [b, label] = await Promise.all([api(`/batches/${encodeURIComponent(batchId)}`), api(`/batches/${encodeURIComponent(batchId)}/label`)]);
    modal({
      title: `${b.productName} · ${b.batchId}`,
      wide: true,
      body: `<div class="grid grid-2">
        <div><dl class="kv">
          <dt>Status</dt><dd>${badge(b.status)}</dd>
          <dt>Product</dt><dd>${esc(b.genericName)} ${esc(b.strength)} · ${esc(b.dosageForm)}</dd>
          <dt>Manufacturer</dt><dd>${esc(b.manufacturerName)}</dd>
          <dt>Custodian</dt><dd>${esc(b.custodianName)}${b.pendingToName ? ` → ${esc(b.pendingToName)} (in transit)` : ''}</dd>
          <dt>GTIN</dt><dd>${esc(b.gtin)}</dd>
          <dt>Units</dt><dd>${fmtNum(b.quantity)} (${fmtNum(b.dispensedCount)} dispensed)</dd>
          <dt>Mfg / Expiry</dt><dd>${esc(b.mfgDate)} / ${esc(b.expiryDate)}</dd>
          <dt>Storage</dt><dd>${b.storageMin} – ${b.storageMax} °C</dd>
          ${b.recall ? `<dt>Recall</dt><dd>${esc(b.recall.reason)}</dd>` : ''}
          ${b.quarantine ? `<dt>Quarantine</dt><dd>${esc(b.quarantine.reason)}${b.quarantine.releasedAt ? ` – released: ${esc(b.quarantine.releaseReason)}` : ''}</dd>` : ''}
        </dl>
        <p style="margin:14px 0 4px"><strong>RFID EPC</strong></p><span class="rfid-chip">${esc(b.epc)}</span>
        <p class="small muted">${esc(b.rfidUri)}</p></div>
        <div style="text-align:center"><img src="${label.qr}" alt="Batch QR" style="width:200px;border:1px solid var(--border);border-radius:8px" />
          <p class="small muted">Signed batch QR (scan to verify)</p>
          <a class="btn secondary sm" target="_blank" href="/labels.html?batch=${encodeURIComponent(b.batchId)}">Unit labels</a></div>
      </div>
      <h3 style="margin-top:18px">Blockchain audit trail</h3>${timelineHtml(b.history)}`,
    });
  }

  function openShip(b) {
    const allowed = S.config.allowedFlows[S.me.role] || [];
    const options = S.participants.filter((p) => allowed.includes(p.role) && p.id !== S.me.id);
    const mid = Math.round(((b.storageMin + b.storageMax) / 2) * 10) / 10;
    modal({
      title: `Ship ${b.batchId}`,
      submitLabel: 'Sign & ship',
      body: `<p class="small muted">${esc(b.productName)} · ${fmtNum(b.remaining)} units · storage ${b.storageMin}–${b.storageMax} °C</p>
        ${allowed.length ? '' : '<div class="alert-box warn">Your role is not allowed to ship stock onwards. The contract will reject this.</div>'}
        <div class="form-grid">
        <label class="field full"><span>Receiver</span><select name="to">${
          options.length
            ? options.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} – ${esc(roleLabel(p.role))}, ${esc(p.location)}${p.licenseValid ? '' : ' ⚠ licence invalid'}</option>`).join('')
            : S.participants.filter((p) => p.id !== S.me.id && p.role !== 'REGULATOR').map((p) => `<option value="${esc(p.id)}">${esc(p.name)} – ${esc(roleLabel(p.role))}</option>`).join('')
        }</select></label>
        <label class="field"><span>Dispatch temperature (°C)</span><input name="temperature" type="number" step="0.1" value="${mid}" required /><div class="hint">IoT data-logger reading</div></label>
        <label class="field"><span>Dispatch location</span><input name="location" value="${esc(S.me.location)}" required /></label>
        <label class="field full"><span>Notes (vehicle, AWB, …)</span><input name="notes" /></label></div>`,
      onSubmit: (f) => act(`/batches/${encodeURIComponent(b.batchId)}/ship`, formData(f), `Shipped ${b.batchId}`),
    });
  }

  function openReceive(b) {
    const mid = Math.round(((b.storageMin + b.storageMax) / 2) * 10) / 10;
    modal({
      title: `Receive ${b.batchId}`,
      submitLabel: 'Sign & receive',
      body: `<p class="small muted">${esc(b.productName)} from ${esc(b.custodianName)} · required storage ${b.storageMin}–${b.storageMax} °C. An out-of-range arrival temperature automatically quarantines the batch.</p>
        <div class="form-grid">
        <label class="field"><span>Arrival temperature (°C)</span><input name="temperature" type="number" step="0.1" value="${mid}" required /></label>
        <label class="field"><span>Receiving location</span><input name="location" value="${esc(S.me.location)}" required /></label></div>`,
      onSubmit: (f) => act(`/batches/${encodeURIComponent(b.batchId)}/receive`, formData(f), `Received ${b.batchId}`),
    });
  }

  function parseSerials(text) {
    const out = [];
    for (const part of text.split(/[\s,]+/).filter(Boolean)) {
      const m = /^(\d+)(?:-(\d+))?$/.exec(part);
      if (!m) throw new Error(`Invalid serial "${part}"`);
      const a = Number(m[1]);
      const z = m[2] ? Number(m[2]) : a;
      if (z < a || z - a > 500) throw new Error(`Invalid range "${part}"`);
      for (let i = a; i <= z; i++) out.push(i);
    }
    return out;
  }

  function openDispense(b) {
    modal({
      title: `Dispense from ${b.batchId}`,
      submitLabel: 'Sign & dispense',
      body: `<p class="small muted">${esc(b.productName)} · ${fmtNum(b.remaining)} of ${fmtNum(b.quantity)} units left. Each unit can only be dispensed once.</p>
        <div class="form-grid">
        <label class="field"><span>Number of units</span><input name="count" type="number" min="1" max="${S.config.rules.maxUnitsPerDispense}" value="1" /><div class="hint">Next undispensed serials are used</div></label>
        <label class="field"><span>…or specific serials</span><input name="serials" placeholder="e.g. 12, 15-18" /><div class="hint">Scanned from unit QR labels</div></label></div>`,
      onSubmit: (f) => {
        const d = formData(f);
        const body = d.serials.trim() ? { serials: parseSerials(d.serials) } : { count: Number(d.count) };
        return act(`/batches/${encodeURIComponent(b.batchId)}/dispense`, body, 'Units dispensed');
      },
    });
  }

  function openRecall(b) {
    modal({
      title: `Recall ${b.batchId}`,
      submitLabel: 'Sign & recall',
      submitClass: 'danger',
      body: `<div class="alert-box warn">A recall freezes the batch everywhere in the network and every consumer scan will show it as unsafe. This cannot be undone.</div>
        <label class="field"><span>Reason</span><textarea name="reason" rows="3" required placeholder="e.g. Failed stability test, contamination report…"></textarea></label>`,
      onSubmit: (f) => act(`/batches/${encodeURIComponent(b.batchId)}/recall`, formData(f), `Batch ${b.batchId} recalled`),
    });
  }

  function openRelease(b) {
    modal({
      title: `Release ${b.batchId} from quarantine`,
      submitLabel: 'Sign & release',
      body: `<p class="small">${esc(b.quarantine ? b.quarantine.reason : '')}</p>
        <label class="field"><span>Justification</span><textarea name="reason" rows="3" required placeholder="e.g. Stability data reviewed; within excursion budget"></textarea></label>`,
      onSubmit: (f) => act(`/batches/${encodeURIComponent(b.batchId)}/release`, formData(f), `Batch ${b.batchId} released`),
    });
  }

  function openRegisterParticipant() {
    const inTwoYears = new Date(Date.now() + 730 * 86400000).toISOString().slice(0, 10);
    const m = modal({
      title: 'Register participant',
      submitLabel: 'Generate keys & register',
      body: `<p class="small muted">A new secp256k1 key pair is generated for the participant and its public key is published on-chain.</p>
        <div class="form-grid">
        <label class="field"><span>Organisation name</span><input name="name" required /></label>
        <label class="field"><span>Role</span><select name="role">${S.config.roles.map((r) => `<option value="${r}">${roleLabel(r)}</option>`).join('')}</select></label>
        <label class="field"><span>Licence number</span><input name="licenseNo" required /></label>
        <label class="field"><span>Licence valid until</span><input name="licenseExpiry" type="date" value="${inTwoYears}" required /></label>
        <label class="field"><span>Location (city)</span><input name="location" required /></label>
        <label class="field" id="cp-field"><span>GS1 company prefix</span><input name="companyPrefix" placeholder="7 digits, e.g. 8907777" /></label>
        <label class="field"><span>Login username</span><input name="username" required /></label>
        <label class="field"><span>Initial password</span><input name="password" type="password" minlength="6" required /></label></div>`,
      onSubmit: async (f) => {
        const res = await api('/participants', { method: 'POST', body: formData(f) }).catch(apiErr);
        toast(`${res.participant.name} registered as ${res.participant.id} (block #${res.blockIndex})`, 'success');
        renderTab('participants');
      },
    });
    const sync = () => m.el.querySelector('#cp-field').classList.toggle('hidden', m.el.role.value !== 'MANUFACTURER');
    m.el.role.addEventListener('change', sync);
    sync();
  }

  function openLicence(p) {
    modal({
      title: `Licence – ${p.name}`,
      submitLabel: 'Sign & update',
      body: `<div class="form-grid">
        <label class="field"><span>Licence valid until</span><input name="licenseExpiry" type="date" value="${esc(p.licenseExpiry)}" required /></label>
        <label class="field"><span>Status</span><select name="active"><option value="true" ${p.active ? 'selected' : ''}>Active</option><option value="false" ${p.active ? '' : 'selected'}>Suspended</option></select></label></div>`,
      onSubmit: async (f) => {
        const d = formData(f);
        const res = await api(`/participants/${encodeURIComponent(p.id)}/license`, { method: 'POST', body: { licenseExpiry: d.licenseExpiry, active: d.active === 'true' } }).catch(apiErr);
        toast(`Licence updated (block #${res.blockIndex})`, 'success');
        renderTab('participants');
      },
    });
  }

  init();
})();
