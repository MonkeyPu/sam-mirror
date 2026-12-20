/* SAM — Scanner, rebuilt 2026-12-20 (v4.0, iPhone 13 TrueDepth)

   The scanning head is the iPhone 13, not the mirror's webcam. The iPhone runs the SAMScanner
   companion app (scanner/ios/), which streams its TrueDepth depth maps and colour frames over
   the local Wi-Fi; the Mac backend (scanner/server.py) relays them to this page on /ws.

   Stage 1 — the depth is real and on the glass:
     · the iPhone's connection, the live colour frame and the live depth map
     · honest counters: frames, rate, depth resolution, valid depth, near/far
     · START / FINISH / CANCEL arm and disarm the iPhone's camera
   Nothing here draws a model yet: the reconstruction that turns these depth maps into a mesh
   is a later stage, and until it exists there is no progress bar pretending to be one.

   The layer is fixed to the WINDOW, never to the mirror's #stage (the stage turns 90°).
*/

export const SCANNER_VERSION = '4.0';

const WS_PATH = '/ws?role=sam';
const RECONNECT_MS = 2000;

/* ------------------------------------------------------------------ small helpers */
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

const RAMP = [
  [0.00, [ 10,  24,  60]],
  [0.25, [ 32, 132, 214]],
  [0.50, [ 88, 232, 214]],
  [0.75, [255, 214,  90]],
  [1.00, [255,  86,  70]],
];

function ramp(t) {
  t = Math.max(0, Math.min(1, t));
  for (let i = 1; i < RAMP.length; i++) {
    if (t <= RAMP[i][0]) {
      const [a, ca] = RAMP[i - 1], [b, cb] = RAMP[i];
      const k = (t - a) / (b - a || 1);
      return [
        Math.round(ca[0] + (cb[0] - ca[0]) * k),
        Math.round(ca[1] + (cb[1] - ca[1]) * k),
        Math.round(ca[2] + (cb[2] - ca[2]) * k),
      ];
    }
  }
  return RAMP[RAMP.length - 1][1];
}

/* "SAMS" | uint32 header length | header JSON | JPEG | Float16 LE depth */
function parseFrame(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength < 8 || dv.getUint32(0) !== 0x53414d53) return null;
  const hl = dv.getUint32(4);
  if (!hl || 8 + hl > buf.byteLength) return null;
  let head;
  try { head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))); }
  catch { return null; }
  const jpegStart = 8 + hl;
  const jpegEnd = jpegStart + ((head.rgb && head.rgb.n) || 0);
  if (jpegEnd > buf.byteLength) return null;
  return { head, jpeg: buf.slice(jpegStart, jpegEnd), depth: buf.slice(jpegEnd) };
}

/* ------------------------------------------------------------------ the app */
export function createScanner(opts = {}) {
  const stage = opts.stage;
  const flash = opts.flash || (() => {});

  const st = {
    open: false,
    ws: null,
    wsOk: false,
    phone: false,
    device: '',
    mode: 'idle',            // idle | capturing | review
    frames: 0,
    fps: 0,
    bytes: 0,
    startedAt: 0,
    depthW: 0, depthH: 0, depthFmt: '',
    valid: 0,
    near: 0, far: 0,
    lastAt: 0,
    rgb: null,
    depth: null,
    age: 0,
  };

  /* ---------- the layer */
  const root = el('div');
  root.id = 'scan4';
  root.hidden = true;

  const bar = el('div', 'sc-bar');
  const pill = el('span', 'sc-pill', 'scanner · stage 1 · depth capture');
  const conn = el('span', 'sc-conn', 'connecting to the Mac backend…');
  bar.append(pill, conn);

  const feeds = el('div', 'sc-feeds');

  const rgbWrap = el('div', 'sc-feed');
  const rgbCv = el('canvas', 'sc-cv');
  rgbWrap.append(rgbCv, el('span', 'sc-lab', 'iPhone colour'));

  const depthWrap = el('div', 'sc-feed');
  const depthCv = el('canvas', 'sc-cv');
  const scaleEl = el('span', 'sc-scale', '');
  depthWrap.append(depthCv, el('span', 'sc-lab', 'TrueDepth'), scaleEl);

  feeds.append(rgbWrap, depthWrap);

  const stats = el('div', 'sc-stats');
  const mkRow = (k) => {
    const r = el('div', 'sc-row');
    const kk = el('span', 'sc-k', k);
    const vv = el('span', 'sc-v', '—');
    r.append(kk, vv);
    stats.append(r);
    return vv;
  };
  const vFrames = mkRow('frames');
  const vRate = mkRow('rate');
  const vDepth = mkRow('depth map');
  const vValid = mkRow('valid depth');
  const vRange = mkRow('range');
  const vLink = mkRow('link');

  const note = el('div', 'sc-note', '');

  const ctl = el('div', 'sc-ctl');
  const btnStart = el('button', 'sc-btn sc-go', 'START SCANNING');
  const btnFinish = el('button', 'sc-btn', 'FINISH');
  const btnCancel = el('button', 'sc-btn', 'CANCEL');
  const btnClose = el('button', 'sc-round', '✕');
  ctl.append(btnStart, btnFinish, btnCancel, btnClose);

  const ver = el('div', 'sc-ver', 'v' + SCANNER_VERSION);

  root.append(bar, feeds, stats, note, ctl, ver);
  document.body.append(root);

  /* ---------- the socket to the local backend */
  let retry = 0;

  function connect() {
    if (st.ws && (st.ws.readyState === 0 || st.ws.readyState === 1)) return;
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + WS_PATH;
    let ws;
    try { ws = new WebSocket(url); }
    catch { scheduleRetry(); return; }
    ws.binaryType = 'arraybuffer';
    st.ws = ws;
    setConn('connecting to the Mac backend…', 'busy');

    ws.onopen = () => {
      st.wsOk = true;
      setConn('backend connected · looking for the iPhone…', 'busy');
      send({ t: 'hello', role: 'sam', device: navigator.userAgent.slice(0, 40) });
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') { onJson(ev.data); return; }
      onFrame(ev.data);
    };
    ws.onclose = () => {
      st.ws = null; st.wsOk = false; st.phone = false;
      setConn('backend not running — start serve.command', 'bad');
      scheduleRetry();
    };
    ws.onerror = () => {};
  }

  function scheduleRetry() {
    clearTimeout(retry);
    retry = setTimeout(connect, RECONNECT_MS);
  }

  function send(obj) {
    if (st.ws && st.ws.readyState === 1) st.ws.send(JSON.stringify(obj));
  }

  function setConn(text, kind) {
    conn.textContent = text;
    conn.className = 'sc-conn' + (kind ? ' ' + kind : '');
  }

  function onJson(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'status') {
      st.phone = !!m.phone;
      st.device = m.device || '';
      paintConn();
    } else if (m.t === 'stats') {
      st.frames = m.frames || 0;
      st.fps = m.fps || 0;
      st.bytes = m.bytes || 0;
      st.age = m.lastFrameAge == null ? null : m.lastFrameAge;
      if (m.depth) { st.depthW = m.depth.w || st.depthW; st.depthH = m.depth.h || st.depthH; }
      if (m.stats) {
        st.valid = m.stats.valid || 0;
        st.near = m.stats.near || 0;
        st.far = m.stats.far || 0;
      }
      if (m.phone !== undefined) st.phone = !!m.phone;
      if (m.device !== undefined) st.device = m.device || '';
      paint();
    } else if (m.t === 'hello' && m.role === 'iphone') {
      st.phone = true;
      st.device = m.device || '';
      paintConn();
    } else if (m.t === 'command' && m.cmd === 'reset') {
      st.frames = 0;
      paint();
    }
  }

  function paintConn() {
    if (!st.wsOk) { setConn('backend not running — start serve.command', 'bad'); return; }
    if (st.phone) setConn('iPhone connected · ' + (st.device || 'TrueDepth'), 'ok');
    else setConn('no iPhone — open SAM Scanner on the iPhone 13', 'busy');
    paint();
  }

  /* ---------- a frame arrives */
  function onFrame(buf) {
    const f = parseFrame(buf);
    if (!f) return;
    st.lastAt = performance.now();
    st.frames = Math.max(st.frames, f.head.seq || 0);
    if (f.head.depth) {
      st.depthW = f.head.depth.w;
      st.depthH = f.head.depth.h;
      st.depthFmt = f.head.depth.fmt;
    }
    if (f.head.stats) {
      st.valid = f.head.stats.valid || 0;
      st.near = f.head.stats.near || 0;
      st.far = f.head.stats.far || 0;
    }
    drawRGB(f.jpeg);
    drawDepth(f.depth);
    paint();
  }

  function drawRGB(jpeg) {
    if (!st.open) return;
    createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' })).then((bm) => {
      if (rgbCv.width !== bm.width || rgbCv.height !== bm.height) {
        rgbCv.width = bm.width; rgbCv.height = bm.height;
      }
      const ctx = rgbCv.getContext('2d');
      // the front camera's buffer is unmirrored (that is what keeps it aligned with the depth
      // map) — flip both here, for the eye only
      ctx.save();
      ctx.setTransform(-1, 0, 0, 1, rgbCv.width, 0);
      ctx.drawImage(bm, 0, 0);
      ctx.restore();
      bm.close();
    }).catch(() => {});
  }

  function drawDepth(buf) {
    if (!st.open || !st.depthW || !st.depthH) return;
    const n = st.depthW * st.depthH;
    if (buf.byteLength < n * 2) return;
    if (depthCv.width !== st.depthW || depthCv.height !== st.depthH) {
      depthCv.width = st.depthW; depthCv.height = st.depthH;
    }
    const u16 = new Uint16Array(buf, 0, n);
    const vals = new Float32Array(n);
    let lo = Infinity, hi = -Infinity, valid = 0;
    for (let i = 0; i < n; i++) {
      const v = halfToFloat(u16[i]);
      if (v > 0 && Number.isFinite(v) && v < 10) {
        vals[i] = v; valid++;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    const ctx = depthCv.getContext('2d');
    const img = ctx.createImageData(st.depthW, st.depthH);
    const span = hi > lo ? hi - lo : 1;
    for (let y = 0; y < st.depthH; y++) {
      for (let x = 0; x < st.depthW; x++) {
        const i = y * st.depthW + x;
        const o = (y * st.depthW + (st.depthW - 1 - x)) * 4;   // mirrored, like the colour feed
        const v = vals[i];
        if (!v) { img.data[o + 3] = 0; continue; }
        const c = ramp((v - lo) / span);
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    st.valid = valid / n;
    st.near = valid ? lo : 0;
    st.far = valid ? hi : 0;
    scaleEl.textContent = valid
      ? (lo.toFixed(2) + ' m near · ' + hi.toFixed(2) + ' m far')
      : 'no valid depth in this frame';
  }

  /* ---------- the readouts (all of them measured, none of them invented) */
  function paint() {
    if (!st.open) return;
    vFrames.textContent = String(st.frames);
    vRate.textContent = st.fps ? st.fps.toFixed(1) + ' fps' : '—';
    vDepth.textContent = st.depthW ? st.depthW + ' × ' + st.depthH +
      (st.depthFmt ? ' · ' + st.depthFmt : '') : '—';
    vValid.textContent = st.valid ? (st.valid * 100).toFixed(1) + ' %' : '—';
    vRange.textContent = st.near ? st.near.toFixed(2) + ' – ' + st.far.toFixed(2) + ' m' : '—';
    vLink.textContent = st.wsOk ? (st.phone ? 'iPhone → Mac → SAM' : 'waiting for iPhone') : 'no backend';

    if (st.frames && st.startedAt && st.mode === 'capturing') {
      const secs = (performance.now() - st.startedAt) / 1000;
      note.textContent = 'capturing · ' + secs.toFixed(0) + ' s · ' +
        Math.round(st.bytes / 1024) + ' KB received';
      note.className = 'sc-note';
    } else if (st.mode === 'review') {
      const secs = st.startedAt ? (performance.now() - st.startedAt) / 1000 : 0;
      note.textContent = 'capture finished · ' + st.frames + ' frames · ' + secs.toFixed(0) +
        ' s · no mesh yet (reconstruction is the next stage)';
      note.className = 'sc-note';
    } else if (st.age != null && st.age > 3) {
      note.textContent = 'no frames for ' + st.age.toFixed(1) + ' s — is the iPhone awake and streaming?';
      note.className = 'sc-note bad';
    } else {
      note.textContent = 'hold the object 25–60 cm in front of the iPhone\'s TrueDepth camera';
      note.className = 'sc-note';
    }
    btnStart.disabled = !st.phone || st.mode === 'capturing';
    btnFinish.disabled = st.mode !== 'capturing';
    btnCancel.disabled = st.mode === 'idle';
    pill.textContent = st.mode === 'capturing' ? 'capturing true depth'
      : st.mode === 'review' ? 'capture finished'
      : 'scanner · stage 1 · depth capture';
  }

  /* ---------- what the buttons do */
  function startScan() {
    if (!st.phone) return;
    st.mode = 'capturing';
    st.startedAt = performance.now();
    st.frames = 0;
    st.bytes = 0;
    send({ t: 'command', cmd: 'start' });
    flash('SCANNING');
    paint();
  }

  function finishScan() {
    if (st.mode !== 'capturing') return;
    st.mode = 'review';
    send({ t: 'command', cmd: 'stop' });
    flash('CAPTURE FINISHED');
    paint();
  }

  function cancelScan() {
    st.mode = 'idle';
    st.startedAt = 0;
    st.frames = 0;
    st.bytes = 0;
    st.valid = 0; st.near = 0; st.far = 0;
    send({ t: 'command', cmd: 'reset' });
    send({ t: 'reset' });
    clearCanvases();
    flash('SCAN CANCELLED');
    paint();
  }

  function clearCanvases() {
    for (const cv of [rgbCv, depthCv]) {
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, cv.width, cv.height);
    }
    scaleEl.textContent = '';
  }

  btnStart.addEventListener('click', (e) => { e.stopPropagation(); startScan(); });
  btnFinish.addEventListener('click', (e) => { e.stopPropagation(); finishScan(); });
  btnCancel.addEventListener('click', (e) => { e.stopPropagation(); cancelScan(); });
  btnClose.addEventListener('click', (e) => { e.stopPropagation(); close(); });
  root.addEventListener('pointerdown', (e) => e.stopPropagation());

  /* ---------- the pinch targets (the mirror has no pointer: every control is also a target) */
  function stageBox(node) {
    const r = node.getBoundingClientRect();
    const sr = stage ? stage.getBoundingClientRect() : null;
    const turned = sr && stage.offsetWidth && stage.offsetHeight &&
      Math.abs(sr.width - stage.offsetHeight) < 2 && Math.abs(sr.height - stage.offsetWidth) < 2;
    if (!turned) return { left: r.left, top: r.top, width: r.width, height: r.height };
    const wh = window.innerHeight;
    return { left: wh - r.bottom, top: r.left, width: r.height, height: r.width };
  }

  function targets() {
    if (!st.open) return [];
    const out = [];
    const add = (node, item) => {
      if (!node || node.disabled || !node.offsetWidth) return;
      const b = stageBox(node);
      out.push({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                 rw: Math.max(14, b.width / 2), rh: Math.max(12, b.height / 2), item });
    };
    add(btnStart,  { name: 'SCANNER: START', draggable: false, press(){ startScan(); } });
    add(btnFinish, { name: 'SCANNER: FINISH', draggable: false, press(){ finishScan(); } });
    add(btnCancel, { name: 'SCANNER: CANCEL', draggable: false, press(){ cancelScan(); } });
    add(btnClose,  { name: 'SCANNER: CLOSE', draggable: false, press(){ close(); } });
    return out;
  }

  /* ---------- open / close */
  function open() {
    if (st.open) return;
    st.open = true;
    root.hidden = false;
    connect();
    paintConn();
    flash('SCANNER');
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    root.hidden = true;
    if (st.mode === 'capturing') send({ t: 'command', cmd: 'stop' });
    st.mode = 'idle';
    st.startedAt = 0;
    clearCanvases();
    flash('SCANNER OFF');
  }

  /* keep the readouts honest when the phone goes quiet */
  setInterval(() => {
    if (!st.open || !st.wsOk) return;
    const age = st.lastAt ? (performance.now() - st.lastAt) / 1000 : null;
    st.age = age;
    paint();
  }, 500);

  return {
    el: root,
    open, close,
    layout() {},
    targets,
    get isOpen() { return st.open; },
    get mode() { return st.mode; },
    get frames() { return st.frames; },
    _st: st,
  };
}
