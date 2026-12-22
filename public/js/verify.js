/* Consumer verification app: camera / photo QR scanning + blockchain verification. */
(function () {
  const { api, esc, fmtDate, fmtDateTime, badge, timelineHtml } = PC;
  const $ = (s) => document.querySelector(s);
  const LOC_KEY = 'pharmachain_city';
  let stream = null;
  let busy = false;

  $('#location').value = localStorage.getItem(LOC_KEY) || '';

  const HEAD = {
    GENUINE: ['✔', 'Genuine product', 'This pack is authentic and safe to use according to the blockchain record.'],
    SUSPICIOUS: ['⚠', 'Suspicious – take care', 'The code is real, but its history looks wrong. Consult your pharmacist before use.'],
    UNSAFE: ['⛔', 'Do not use', 'This pack is genuine but has been blocked from sale.'],
    COUNTERFEIT: ['✖', 'Counterfeit alert', 'This code was not issued by a registered manufacturer. Do not consume – report it to the regulator.'],
  };

  async function verify(code) {
    if (busy || !code) return;
    busy = true;
    stopCamera();
    const location = $('#location').value.trim();
    if (location) localStorage.setItem(LOC_KEY, location);
    const panel = $('#result-panel');
    panel.classList.remove('hidden');
    $('#scan-panel').classList.add('hidden');
    panel.innerHTML = '<div class="card empty">Verifying on the blockchain…</div>';
    try {
      render(await api('/verify', { method: 'POST', body: { code, location } }));
    } catch (e) {
      panel.innerHTML = `<div class="alert-box error">${esc(e.message)}</div><button class="btn" id="again">Scan again</button>`;
      $('#again').onclick = reset;
    } finally {
      busy = false;
      window.scrollTo(0, 0);
    }
  }

  function render(r) {
    const [icon, title, text] = HEAD[r.result];
    const p = r.product;
    $('#result-panel').innerHTML = `
      <div class="result ${r.result}"><div class="icon">${icon}</div><h2>${title}</h2><p>${text}</p>
        <ul class="reasons">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
      ${p ? `<div class="card" style="margin-top:14px"><h3>${esc(p.productName)} <span class="muted small">${esc(p.genericName)} ${esc(p.strength)} · ${esc(p.dosageForm)}</span></h3>
        <dl class="kv">
          <dt>Manufacturer</dt><dd>${esc(r.manufacturer.name)}, ${esc(r.manufacturer.location)}<br><span class="small muted">Licence ${esc(r.manufacturer.licenseNo)}</span></dd>
          <dt>Batch</dt><dd>${esc(p.batchId)} ${badge(p.status)}</dd>
          ${r.unit ? `<dt>Pack serial</dt><dd>${r.unit.serial}</dd>` : ''}
          <dt>Manufactured</dt><dd>${fmtDate(Date.parse(p.mfgDate))}</dd>
          <dt>Expires</dt><dd>${fmtDate(Date.parse(p.expiryDate))}</dd>
          <dt>Storage</dt><dd>${esc(p.storage)}</dd>
          ${r.unit ? `<dt>Sold by</dt><dd>${r.unit.pharmacy ? `${esc(r.unit.pharmacy)} on ${fmtDate(r.unit.dispensedAt)}` : 'Not yet recorded as sold'}</dd>
          <dt>Times scanned</dt><dd>${r.unit.scanCount}</dd>` : ''}
        </dl></div>
        <div class="card"><h3>Journey of this pack</h3>${timelineHtml(r.journey)}</div>` : ''}
      <div class="card"><h3>Blockchain receipt</h3>
        <dl class="kv"><dt>Verified at</dt><dd>${fmtDateTime(r.scannedAt)}${r.location !== 'Unknown' ? ` · ${esc(r.location)}` : ''}</dd>
        <dt>Recorded in block</dt><dd>#${r.record.blockIndex}</dd><dt>Block hash</dt><dd class="mono">${esc(r.record.blockHash)}</dd>
        <dt>Transaction</dt><dd class="mono">${esc(r.record.txId)}</dd></dl></div>
      <div class="btn-row" style="justify-content:center"><button class="btn lg" id="again">Scan another pack</button></div>`;
    $('#again').onclick = reset;
  }

  function reset() {
    $('#result-panel').classList.add('hidden');
    $('#scan-panel').classList.remove('hidden');
    history.replaceState(null, '', '/verify.html');
  }

  // ------------------------------------------------------------ QR decoding
  function decodeFrom(source, w, h) {
    const canvas = $('#canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const hit = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
    return hit ? hit.data : null;
  }

  async function startCamera() {
    const note = $('#cam-note');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      note.textContent = 'Live camera needs HTTPS or localhost. Use “Upload photo” instead – it opens your phone camera.';
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch (e) {
      note.textContent = `Camera unavailable (${e.message}). Use “Upload photo” instead.`;
      return;
    }
    const video = $('#video');
    video.srcObject = stream;
    await video.play();
    $('#scanner').classList.remove('hidden');
    $('#cam-btn').textContent = '■ Stop camera';
    note.textContent = 'Point the camera at the QR code on the pack.';
    const tick = () => {
      if (!stream) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        const scale = Math.min(1, 640 / video.videoWidth);
        const data = decodeFrom(video, Math.round(video.videoWidth * scale), Math.round(video.videoHeight * scale));
        if (data) return verify(data);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function stopCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    $('#scanner').classList.add('hidden');
    $('#cam-btn').textContent = '📷 Scan with camera';
  }

  $('#cam-btn').addEventListener('click', () => (stream ? stopCamera() : startCamera()));

  $('#file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
      const data = decodeFrom(img, Math.round(img.width * scale), Math.round(img.height * scale));
      URL.revokeObjectURL(img.src);
      if (data) verify(data);
      else $('#cam-note').textContent = 'No QR code found in that photo – try again closer and in focus.';
    };
    img.src = URL.createObjectURL(file);
    e.target.value = '';
  });

  $('#manual').addEventListener('submit', (e) => {
    e.preventDefault();
    verify(e.target.code.value.trim());
  });

  // ------------------------------------------------------------ demo codes
  api('/demo/codes')
    .then((list) => {
      $('#demo-list').innerHTML = list
        .map((d, i) => `<button class="btn secondary" style="justify-content:space-between" data-i="${i}"><span>${esc(d.label)}</span>${badge(d.expected)}</button>`)
        .join('');
      $('#demo-list').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => verify(list[b.dataset.i].code)));
    })
    .catch(() => $('#demo-card').classList.add('hidden'));

  // Opened from a scanned QR URL (phone camera app) → verify immediately.
  const fromUrl = new URLSearchParams(location.search).get('code');
  if (fromUrl) verify(fromUrl);
})();
