/* Supply chain analytics dashboard + blockchain explorer. */
(function () {
  const { api, esc, fmtNum, fmtDateTime, timeAgo, shortHash, badge, modal } = PC;
  const $ = (s) => document.querySelector(s);

  // Validated categorical palette (fixed order) and reserved status colours.
  const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
  const STATUS_COLOR = { good: '#0ca30c', warning: '#fab219', serious: '#ec835a', critical: '#d03b3b', info: '#2a78d6', neutral: '#9aa3ad' };
  const SURFACE = '#ffffff';
  const GRID = '#e1e0d9';
  const TEXT2 = '#52514e';

  Chart.defaults.font.family = "'Segoe UI', system-ui, sans-serif";
  Chart.defaults.color = TEXT2;
  Chart.defaults.plugins.tooltip.backgroundColor = '#0f1b2a';
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 8;
  Chart.defaults.maintainAspectRatio = false;

  const charts = {};
  const scales = (horizontal = false, stacked = false) => {
    const value = { beginAtZero: true, stacked, grid: { color: GRID }, border: { display: false }, ticks: { precision: 0 } };
    const cat = { stacked, grid: { display: false }, border: { color: '#c3c2b7' } };
    return horizontal ? { x: value, y: cat } : { x: cat, y: value };
  };
  const barStyle = { borderRadius: 4, borderSkipped: 'start', borderColor: SURFACE, borderWidth: 2, maxBarThickness: 28 };

  function draw(id, config) {
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(document.getElementById(id), config);
  }

  const dayLabel = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString(undefined, { day: '2-digit', month: 'short', timeZone: 'UTC' });
  const hours = (h) => (h >= 48 ? `${(h / 24).toFixed(1)} days` : `${h.toFixed(1)} h`);

  async function load() {
    const days = Number($('#days').value);
    const a = await api(`/analytics?days=${days}`);
    const k = a.kpis;
    $('#updated').textContent = `Updated ${new Date(a.generatedAt).toLocaleTimeString()}`;

    const tiles = [
      ['Tracked batches', fmtNum(k.batches), `${fmtNum(k.units)} units tagged`],
      ['Units dispensed', fmtNum(k.dispensedUnits), `${k.inTransit} batch(es) in transit`],
      ['Fraud attempts', fmtNum(k.fraudAttempts), `${k.counterfeitScans} counterfeit · ${k.suspiciousScans} suspicious · ${k.violations} blocked`],
      ['Consumer scans', fmtNum(k.scans), `${k.genuineScans} verified genuine`],
      ['Blockchain height', fmtNum(k.blocks), `${fmtNum(k.transactions)} signed transactions`],
      ['Participants', fmtNum(k.participants), 'licensed network members'],
      ['Recalled / quarantined', `${k.recalled} / ${k.quarantined}`, 'batches frozen by contract'],
      ['Near expiry', fmtNum(k.nearExpiry), 'batches expiring within 60 days'],
    ];
    $('#kpis').innerHTML = tiles
      .map(([l, v, s]) => `<div class="card kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`)
      .join('');

    const labels = a.days.map(dayLabel);
    const seg = (label, data, color) => ({ label, data, backgroundColor: color, ...barStyle, borderRadius: 0, borderWidth: { top: 2 } });
    draw('c-movement', {
      type: 'bar',
      data: { labels, datasets: [seg('Batches created', a.movement.CREATE_BATCH, SERIES[0]), seg('Shipments', a.movement.SHIP, SERIES[1]), seg('Receipts', a.movement.RECEIVE, SERIES[2])] },
      options: { scales: scales(false, true), interaction: { mode: 'index', intersect: false }, plugins: { legend: { position: 'bottom' } } },
    });
    draw('c-dispensed', {
      type: 'bar',
      data: { labels, datasets: [{ label: 'Units dispensed', data: a.movement.DISPENSE, backgroundColor: SERIES[0], ...barStyle }] },
      options: { scales: scales(), plugins: { legend: { display: false } } },
    });

    // Bottlenecks
    const b = a.bottleneck;
    $('#bottleneck-text').innerHTML = b
      ? `Slowest stage: <strong>${esc(b.stage)}</strong> – ${hours(b.avgHours)} on average (${b.samples} hand-offs).`
      : 'Not enough data yet.';
    draw('c-stages', {
      type: 'bar',
      data: {
        labels: a.stages.map((s) => s.stage),
        datasets: [{
          label: 'Average hours',
          data: a.stages.map((s) => Math.round(s.avgHours * 10) / 10),
          backgroundColor: a.stages.map((s, i) => (i === 0 ? SERIES[1] : SERIES[0])),
          ...barStyle,
        }],
      },
      options: {
        indexAxis: 'y',
        scales: scales(true),
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${hours(c.raw)} average · ${a.stages[c.dataIndex].samples} samples` } } },
      },
    });
    $('#delayed').innerHTML = a.delayedShipments.length
      ? `<div class="table-wrap"><table><thead><tr><th>Batch</th><th>Route</th><th>In transit</th></tr></thead><tbody>${a.delayedShipments
          .map((d) => `<tr><td>${esc(d.batchId)}<span class="sub">${esc(d.productName)}</span></td><td>${esc(d.from)} → ${esc(d.to)}</td><td><span class="badge b-warn">${hours(d.hours)}</span></td></tr>`)
          .join('')}</tbody></table></div>`
      : '<p class="muted">No delayed shipments. ✔</p>';
    $('#routes').innerHTML = a.routes.length
      ? `<div class="table-wrap"><table><thead><tr><th>Route</th><th style="text-align:right">Shipments</th></tr></thead><tbody>${a.routes
          .slice(0, 6)
          .map((r) => `<tr><td>${esc(r.route)}</td><td style="text-align:right">${r.count}</td></tr>`)
          .join('')}</tbody></table></div>`
      : '<p class="muted">No shipments yet.</p>';

    // Fraud
    const stackBar = (label, data, color) => ({ label, data, backgroundColor: color, ...barStyle, borderRadius: 0, borderWidth: { top: 2 } });
    draw('c-fraud', {
      type: 'bar',
      data: {
        labels,
        datasets: [
          stackBar('Counterfeit scans', a.fraudSeries.COUNTERFEIT, SERIES[0]),
          stackBar('Suspicious scans', a.fraudSeries.SUSPICIOUS, SERIES[1]),
          stackBar('Blocked violations', a.fraudSeries.VIOLATION, SERIES[2]),
        ],
      },
      options: { scales: scales(false, true), interaction: { mode: 'index', intersect: false }, plugins: { legend: { position: 'bottom' } } },
    });
    const types = Object.entries(a.fraudByType).sort((x, y) => y[1] - x[1]);
    draw('c-fraudtype', {
      type: 'bar',
      data: { labels: types.map((t) => t[0]), datasets: [{ label: 'Attempts', data: types.map((t) => t[1]), backgroundColor: SERIES[0], ...barStyle }] },
      options: { indexAxis: 'y', scales: scales(true), plugins: { legend: { display: false } } },
    });

    // Status & scan results (state → reserved status colours, always labelled)
    const statusMap = [
      ['ACTIVE', 'Active', STATUS_COLOR.good], ['IN_TRANSIT', 'In transit', STATUS_COLOR.info], ['QUARANTINED', 'Quarantined', STATUS_COLOR.serious],
      ['RECALLED', 'Recalled', STATUS_COLOR.critical], ['EXPIRED', 'Expired', STATUS_COLOR.warning], ['DEPLETED', 'Sold out', STATUS_COLOR.neutral],
    ];
    draw('c-status', {
      type: 'bar',
      data: { labels: statusMap.map((s) => s[1]), datasets: [{ label: 'Batches', data: statusMap.map((s) => a.statusCounts[s[0]] || 0), backgroundColor: statusMap.map((s) => s[2]), ...barStyle }] },
      options: { indexAxis: 'y', scales: scales(true), plugins: { legend: { display: false } } },
    });
    const scanMap = [['GENUINE', 'Genuine', STATUS_COLOR.good], ['SUSPICIOUS', 'Suspicious', STATUS_COLOR.warning], ['UNSAFE', 'Unsafe', STATUS_COLOR.serious], ['COUNTERFEIT', 'Counterfeit', STATUS_COLOR.critical]];
    draw('c-scans', {
      type: 'bar',
      data: { labels: scanMap.map((s) => s[1]), datasets: [{ label: 'Scans', data: scanMap.map((s) => a.scanResults[s[0]]), backgroundColor: scanMap.map((s) => s[2]), ...barStyle }] },
      options: { indexAxis: 'y', scales: scales(true), plugins: { legend: { display: false } } },
    });
    const spots = Object.entries(a.fraudByLocation).sort((x, y) => y[1] - x[1]);
    const max = spots.length ? spots[0][1] : 1;
    $('#hotspots').innerHTML = spots.length
      ? spots
          .slice(0, 10)
          .map(([city, n]) => `<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:0.88rem"><span>${esc(city)}</span><strong>${n}</strong></div>
            <div style="height:8px;background:#eef0f2;border-radius:4px"><div style="height:8px;width:${(n / max) * 100}%;background:${SERIES[0]};border-radius:4px"></div></div></div>`)
          .join('')
      : '<p class="muted">No fraud scans recorded.</p>';

    draw('c-inventory', {
      type: 'bar',
      data: { labels: a.inventory.map((p) => p.name), datasets: [{ label: 'Units on hand', data: a.inventory.map((p) => p.units), backgroundColor: SERIES[0], ...barStyle }] },
      options: {
        indexAxis: 'y',
        scales: scales(true),
        plugins: { legend: { display: false }, tooltip: { callbacks: { afterLabel: (c) => `${a.inventory[c.dataIndex].batches} batch(es) · ${a.inventory[c.dataIndex].location}` } } },
      },
    });

    $('#alerts').innerHTML = a.alerts.length
      ? a.alerts
          .map((al) => `<li><div>${badge(al.severity)}</div><div style="flex:1">${esc(al.message)}<div class="when">${timeAgo(al.timestamp)} · block #${al.blockIndex}</div></div></li>`)
          .join('')
      : '<li class="muted">No alerts.</li>';
  }

  // ------------------------------------------------------------ explorer
  let oldest = null;
  const describeTypes = (types) => types.map((t) => `<code>${esc(t)}</code>`).join(' ');

  async function loadBlocks(reset) {
    const q = reset || oldest === null ? '' : `&before=${oldest}`;
    const blocks = await api(`/chain/blocks?limit=15${q}`);
    if (reset) $('#blocks').innerHTML = '';
    if (blocks.length) oldest = blocks[blocks.length - 1].index;
    $('#older').disabled = !blocks.length || oldest === 0;
    $('#blocks').insertAdjacentHTML(
      'beforeend',
      blocks
        .map((b) => `<tr><td><a class="hash-link" data-block="${b.index}">#${b.index}</a></td><td>${fmtDateTime(b.timestamp)}</td><td>${describeTypes(b.types)}</td>
          <td class="mono">${shortHash(b.hash, 14)}</td><td class="mono">${shortHash(b.previousHash, 14)}</td><td>${fmtNum(b.nonce)}</td></tr>`)
        .join('')
    );
  }

  async function showBlock(index) {
    try {
      const block = await api(`/chain/blocks/${index}`);
      const view = { ...block, transactions: block.transactions.map((t) => ({ ...t, payload: t.payload && t.payload.publicKey ? { ...t.payload, publicKey: '[PEM public key]' } : t.payload })) };
      modal({
        title: `Block #${block.index}`,
        wide: true,
        body: `<dl class="kv"><dt>Hash</dt><dd class="mono">${esc(block.hash)}</dd><dt>Previous</dt><dd class="mono">${esc(block.previousHash)}</dd>
          <dt>Merkle root</dt><dd class="mono">${esc(block.merkleRoot)}</dd><dt>Nonce / difficulty</dt><dd>${fmtNum(block.nonce)} / ${block.difficulty}</dd>
          <dt>Timestamp</dt><dd>${fmtDateTime(block.timestamp)}</dd></dl>
          <h3 style="margin-top:14px">Transactions</h3><pre class="json">${esc(JSON.stringify(view.transactions, null, 2))}</pre>`,
      });
    } catch (e) {
      PC.toast(e.message, 'error');
    }
  }

  $('#blocks').addEventListener('click', (e) => {
    const a = e.target.closest('[data-block]');
    if (a) showBlock(a.dataset.block);
  });
  $('#older').addEventListener('click', () => loadBlocks(false));
  $('#tx-search').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim().replace(/^#/, '');
    if (!q) return;
    if (/^\d+$/.test(q)) return showBlock(q);
    try {
      const found = await api(`/chain/tx/${encodeURIComponent(q)}`);
      showBlock(found.block.index);
    } catch (err) {
      PC.toast(err.message, 'error');
    }
  });
  $('#verify-chain').addEventListener('click', async () => {
    $('#integrity').innerHTML = '<div class="alert-box info">Re-validating every block, signature and smart-contract rule…</div>';
    const v = await api('/chain/verify');
    $('#integrity').innerHTML = v.valid
      ? `<div class="alert-box info">✅ <strong>Chain valid.</strong> ${fmtNum(v.blocks)} blocks / ${fmtNum(v.transactions)} transactions re-verified (hash links, proof-of-work, Merkle roots, ECDSA signatures, contract rules) in ${v.checkedInMs} ms.</div>`
      : `<div class="alert-box error">❌ <strong>Tampering detected</strong> at block #${v.blockIndex}: ${esc(v.error)}</div>`;
  });

  async function refresh() {
    try {
      await load();
      await loadBlocks(true);
    } catch (e) {
      PC.toast(`Could not load analytics: ${e.message}`, 'error');
    }
  }
  $('#refresh').addEventListener('click', refresh);
  $('#days').addEventListener('change', load);
  refresh();
  setInterval(() => load().catch(() => {}), 30000);
})();
