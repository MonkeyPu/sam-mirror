/* SAM — Scanner, rebuilt 2026-12-18 (v3.0)

   The whole app, in the order Nadim described it:

     1. two clicks on the glass make the area — the rectangle between those two spots
     2. a second later the EMPTY area is photographed: that is the background
     3. "put the object in the area" — every look at the area is compared with the background;
        whatever is not the background is the object, and that is what gets kept
     4. one full turn later the kept outlines are carved into a 3D model, and it turns in front
        of you

   Nothing waits for a hand and nothing picks an area by itself: the area exists only because
   two clicks made it.

   Files: app.js (this: the camera, the area, the look, the flow), mesh.js (the carving — the
   visual hull), view.js (the WebGL model), scan.css. The whole layer is fixed to the WINDOW,
   not to the mirror's stage, so the mirror's 90° turn never moves it.
*/

import { buildHull } from './mesh.js';
import { createViewer } from './view.js';

export const SCANNER_VERSION = '3.2';

const M = 128;              // the area is read into a 128×128 canvas
const BG_WAIT_MS = 1000;    // an empty second between the area and the background
const BG_LOOKS = 8;         // looks averaged into that background
const BG_GAP_MS = 70;
const DIFF_ON = 32;         // mean |ΔRGB| that counts as "not the background"
const MIN_FILL = 0.005;     // less than this share of the area is not an object
const MAX_FILL = 0.90;      // more than this and the background is wrong
const LOOK_MS = 110;        // how often the area is looked at while scanning
const REQ_MS = 260;         // between frames that may be kept
const SHARP_MIN = 65;       // Laplacian variance that counts as sharp
const NOVEL_MIN = 0.035;    // mean |Δ grey| for "the object turned"
const RETURN_MAX = 0.03;    // this close to the first frame = the object came full circle
const DESC = 16;            // the descriptor's size in px
const MIN_FRAMES = 8;
const TARGET_FRAMES = 36;
const PICK_MIN = 40;        // px on the glass, both ways: anything smaller is a stray click
const BUILD_MS = 80;        // let the "building" line paint before the carving runs

const now = () => performance.now();

function laplacianVar(g){
  const n = DESC;
  let sum = 0, sum2 = 0, count = 0;
  for (let y = 1; y < n - 1; y++){
    for (let x = 1; x < n - 1; x++){
      const i = y * n + x;
      const l = g[i - 1] + g[i + 1] + g[i - n] + g[i + n] - 4 * g[i];
      sum += l; sum2 += l * l; count++;
    }
  }
  if (!count) return 0;
  const mean = sum / count;
  return sum2 / count - mean * mean;
}

function meanDiff(a, b){
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

export function createScanner(opts = {}){
  const stage = opts.stage || document.body;
  const flash = opts.flash || (() => {});
  const feed = opts.videoEl || null;              // the mirror's own camera element
  const project = opts.project || ((nx, ny) => ({ x: nx, y: ny }));
  const handPoint = opts.handPoint || null;   // a hand → the pinch point in the stage's own pixels
  if (!feed) throw new Error('createScanner needs the mirror\'s video element');

  /* ---------- the layer on the glass ---------- */
  const root = document.createElement('div');
  root.id = 'scan3';
  root.hidden = true;
  root.innerHTML = `
    <div class="sk-model" data-k="model" hidden></div>
    <div class="sk-stat">
      <span class="sk-pill" data-k="pill">starting…</span>
      <div class="sk-prog"><i data-k="bar"></i></div>
      <div class="sk-foot"><span class="sk-pct" data-k="pct">0%</span>
        <span class="sk-note" data-k="note"></span></div>
    </div>
    <div class="sk-ctl">
      <button class="sk-round" data-k="close" title="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
             stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
      <button class="sk-btn sk-go" data-k="finish" hidden>Finish scanning</button>
      <button class="sk-btn" data-k="again" hidden>New scan</button>
    </div>
    <div class="sk-box" data-k="box" hidden>
      <i class="tl"></i><i class="tr"></i><i class="br"></i><i class="bl"></i>
    </div>
    <div class="sk-pick" data-k="pick" hidden>
      <div class="sk-pt" data-k="pt" hidden></div>
      <div class="sk-hint" data-k="hint"></div>
    </div>
    <div class="sk-ver">SCANNER ${SCANNER_VERSION}</div>`;
  document.body.appendChild(root);

  const q = k => root.querySelector('[data-k="' + k + '"]');
  const pickEl = q('pick'), boxEl = q('box'), ptEl = q('pt'), hintEl = q('hint');
  const pillEl = q('pill'), barEl = q('bar'), pctEl = q('pct'), noteEl = q('note');
  const closeBtn = q('close'), finishBtn = q('finish'), againBtn = q('again');
  const modelEl = q('model');

  const work = document.createElement('canvas');
  work.width = M; work.height = M;
  const wcx = work.getContext('2d', { willReadFrequently: true });

  const raw = new Uint8Array(M * M), major = new Uint8Array(M * M), out = new Uint8Array(M * M);
  const seen = new Uint8Array(M * M), dil = new Uint8Array(M * M);
  const labels = new Int32Array(M * M), stack = new Int32Array(M * M);

  const st = {
    open: false,
    mode: 'idle',        // idle | pick | bg | scan | build | view | failed
    area: null,          // { nx, ny, nw, nh } — the picked rectangle in the frame, 0..1
    aspect: 1,           // that rectangle's height / width, in the frame's own pixels
    bg: null, bgSum: null, looks: 0,
    frames: [], firstGrey: null, lastGrey: null,
    bgStartAt: 0, bgLookAt: 0, lookAt: 0, keepAt: 0,
    run: 0,              // bumped by every new scan, so a late build cannot land in a new one
  };

  let raf = 0, viewer = null, corner = null;

  /* ---------- small painters ---------- */
  function setPill(text, kind){
    if (pillEl.textContent !== text) pillEl.textContent = text;
    pillEl.className = 'sk-pill' + (kind ? ' ' + kind : '');
  }
  function setNote(text, bad){
    if (noteEl.textContent !== text) noteEl.textContent = text;
    noteEl.classList.toggle('bad', !!bad);
  }
  function setPct(text){ if (pctEl.textContent !== text) pctEl.textContent = text; }
  function setPercent(p){
    const v = Math.max(0, Math.min(1, p || 0));
    barEl.style.width = (v * 100).toFixed(1) + '%';
    setPct(Math.round(v * 100) + '%');
  }
  function syncButtons(){
    finishBtn.hidden = st.mode !== 'scan';
    againBtn.hidden = !(st.mode === 'view' || st.mode === 'failed');
  }

  /* ---------- where a spot on the glass is in the camera's own picture ---------- */
  /* The video is drawn under every transform the mirror puts on it (the flip, the stage's 90°
     turn, the counter-turn), so glass -> frame is that transform, turned around. It is measured
     rather than assumed: the middle of the video's rectangle has to come back as the middle of
     the frame. If it does not, the mirror's own project() is tried, and failing that a plain
     flipped rectangle. */
  let mapMode = 'measured';   // measured | mirror | rect

  function viewMatrix(el){
    try{
      let m = new DOMMatrix();
      let node = el;
      while (node && node.nodeType === 1 &&
             node !== document.body && node !== document.documentElement){
        const cs = getComputedStyle(node);
        const t = (cs.transform && cs.transform !== 'none') ? new DOMMatrix(cs.transform) : new DOMMatrix();
        const org = (cs.transformOrigin || '0px 0px').split(' ');
        const ox = parseFloat(org[0]) || 0, oy = parseFloat(org[1]) || 0;
        const step = new DOMMatrix()
          .translate(node.offsetLeft || 0, node.offsetTop || 0)
          .translate(ox, oy).multiply(t).translate(-ox, -oy);
        m = step.multiply(m);
        node = node.offsetParent;
      }
      return m;
    } catch (e){ return null; }
  }

  function measuredPoint(sx, sy){
    const m = viewMatrix(feed);
    if (!m) return null;
    try{
      const p = m.inverse().transformPoint(new DOMPoint(sx, sy));
      return { x: p.x / (feed.offsetWidth || 1), y: p.y / (feed.offsetHeight || 1) };
    } catch (e){ return null; }
  }

  /* the mirror's own mapping, turned around (it is affine, so three corners give the inverse) */
  function mirrorPoint(sx, sy){
    const o = project(0, 0), bx = project(1, 0), by = project(0, 1);
    const ux = bx.x - o.x, uy = bx.y - o.y, vx = by.x - o.x, vy = by.y - o.y;
    const uu = ux * ux + uy * uy || 1, vv = vx * vx + vy * vy || 1;
    const dx = sx - o.x, dy = sy - o.y;
    return { x: (dx * ux + dy * uy) / uu, y: (dx * vx + dy * vy) / vv };
  }

  function rectPoint(sx, sy){
    const r = feed.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: 1 - (sx - r.left) / r.width, y: (sy - r.top) / r.height };
  }

  function framePoint(sx, sy){
    if (mapMode === 'measured'){ const p = measuredPoint(sx, sy); if (p) return p; }
    if (mapMode === 'mirror')   return mirrorPoint(sx, sy);
    const p = rectPoint(sx, sy);
    return p || mirrorPoint(sx, sy);
  }

  function calibrate(){
    mapMode = 'measured';
    const r = feed.getBoundingClientRect();
    if (!r.width || !r.height || !feed.videoWidth) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const ok = p => p && Math.abs(p.x - 0.5) < 0.06 && Math.abs(p.y - 0.5) < 0.06;
    if (ok(measuredPoint(cx, cy))) return;
    mapMode = 'mirror';
    if (ok(mirrorPoint(cx, cy))) return;
    mapMode = 'rect';
  }

  /* ---------- the area: two clicks, and nothing else ---------- */
  function beginPick(){
    if (!feed.videoWidth){ waitForCamera(); return; }
    st.mode = 'pick';
    st.area = null; st.aspect = 1;
    st.bg = null; st.bgSum = null; st.looks = 0;
    st.frames = []; st.firstGrey = st.lastGrey = null;
    st.run++;
    corner = null;
    ptEl.hidden = true; boxEl.hidden = true;
    pickEl.hidden = false;
    hintEl.textContent = 'pinch two spots — they are opposite corners of the area';
    calibrate();
    setPill('pick the area', 'busy');
    setNote('pinch two spots on the glass: the rectangle between them is the area to scan');
    setPercent(0);
    setPct('');
    syncButtons();
  }

  function paintBox(x0, y0, x1, y1){
    const l = Math.min(x0, x1), t = Math.min(y0, y1);
    boxEl.style.left = l + 'px'; boxEl.style.top = t + 'px';
    boxEl.style.width = Math.abs(x1 - x0) + 'px';
    boxEl.style.height = Math.abs(y1 - y0) + 'px';
    boxEl.hidden = false;
  }

  /* a point the hand tracker gives (the stage's own layout, turned 90° in portrait) → the
     point on the screen this layer is fixed to */
  function toScreen(p){
    const sr = stage.getBoundingClientRect();
    const turned = stage.offsetWidth && stage.offsetHeight &&
      Math.abs(sr.width - stage.offsetHeight) < 2 && Math.abs(sr.height - stage.offsetWidth) < 2;
    return turned ? { x: p.y, y: window.innerHeight - p.x } : { x: p.x, y: p.y };
  }

  /* one corner: a dot on the first, the rectangle between the two on the second */
  function placeCorner(x, y){
    if (st.mode !== 'pick') return;
    if (!corner){
      corner = { x, y };
      ptEl.style.left = x + 'px'; ptEl.style.top = y + 'px'; ptEl.hidden = false;
      paintBox(x, y, x, y);
      hintEl.textContent = 'now the opposite corner';
      setNote('now pinch the opposite corner');
      return;
    }
    if (Math.abs(x - corner.x) < PICK_MIN || Math.abs(y - corner.y) < PICK_MIN){
      setNote('that is the same spot — pinch the opposite corner, further away');
      return;
    }
    const a = corner, b = { x, y };
    paintBox(a.x, a.y, b.x, b.y);
    setArea(a, b);
  }

  pickEl.addEventListener('pointerdown', e => {
    if (st.mode !== 'pick') return;
    e.preventDefault();
    placeCorner(e.clientX, e.clientY);
  });

  pickEl.addEventListener('pointermove', e => {
    if (st.mode !== 'pick' || !corner) return;
    paintBox(corner.x, corner.y, e.clientX, e.clientY);
  });

  function setArea(a, b){
    const p = framePoint(a.x, a.y), r = framePoint(b.x, b.y);
    if (!p || !r){ setNote('cannot place that — the camera picture is not ready'); return; }
    const nx = Math.max(0, Math.min(1, Math.min(p.x, r.x)));
    const ny = Math.max(0, Math.min(1, Math.min(p.y, r.y)));
    const nx2 = Math.max(0, Math.min(1, Math.max(p.x, r.x)));
    const ny2 = Math.max(0, Math.min(1, Math.max(p.y, r.y)));
    const nw = nx2 - nx, nh = ny2 - ny;
    if (nw < 0.06 || nh < 0.06){
      corner = null; ptEl.hidden = true; boxEl.hidden = true;
      pickEl.hidden = false;
      hintEl.textContent = 'pinch two spots — they are opposite corners of the area';
      setNote('that area is outside the camera\'s picture — pinch inside the picture');
      return;
    }
    st.area = { nx, ny, nw, nh };
    const vw = feed.videoWidth || 1, vh = feed.videoHeight || 1;
    st.aspect = (nh * vh) / Math.max(1, nw * vw);
    pickEl.hidden = true;
    hintEl.textContent = '';
    beginBackground();
  }

  /* ---------- the background: one empty second, then the empty area is photographed ---------- */
  function beginBackground(){
    st.mode = 'bg';
    st.bg = null; st.bgSum = null; st.looks = 0;
    st.bgStartAt = now() + BG_WAIT_MS;
    st.bgLookAt = 0;
    st.frames = []; st.firstGrey = st.lastGrey = null;
    setPill('the background', 'busy');
    setNote('leave the area empty for a second…');
    setPercent(0);
    syncButtons();
    flash('AREA SET');
  }

  function readArea(){
    const a = st.area;
    if (!a || !feed.videoWidth) return null;
    try{
      wcx.drawImage(feed, a.nx * feed.videoWidth, a.ny * feed.videoHeight,
                    a.nw * feed.videoWidth, a.nh * feed.videoHeight, 0, 0, M, M);
      return wcx.getImageData(0, 0, M, M).data;
    } catch (e){ return null; }
  }

  function tickBg(t){
    if (t < st.bgStartAt){
      setPercent((1 - (st.bgStartAt - t) / BG_WAIT_MS) * 0.85);
      return;
    }
    if (t - st.bgLookAt < BG_GAP_MS) return;
    st.bgLookAt = t;
    const px = readArea();
    if (!px) return;
    if (!st.bgSum) st.bgSum = new Float32Array(M * M * 3);
    st.looks++;
    for (let i = 0; i < M * M; i++){
      const s = i * 4, d = i * 3;
      st.bgSum[d] += px[s]; st.bgSum[d + 1] += px[s + 1]; st.bgSum[d + 2] += px[s + 2];
    }
    setPercent(0.85 + 0.15 * st.looks / BG_LOOKS);
    if (st.looks < BG_LOOKS) return;
    st.bg = new Uint8Array(M * M * 3);
    for (let i = 0; i < st.bg.length; i++) st.bg[i] = Math.round(st.bgSum[i] / st.looks);
    st.bgSum = null;
    beginScan();
  }

  /* ---------- the look: whatever is not the background is the object ---------- */
  function look(){
    if (!st.bg || !st.area) return { ok: false, why: 'the background is not there yet' };
    const px = readArea();
    if (!px) return { ok: false, why: 'the camera picture is not ready' };
    const n = M * M, bg = st.bg;
    let fg = 0;
    for (let i = 0; i < n; i++){
      const s = i * 4, b = i * 3;
      const d = (Math.abs(px[s] - bg[b]) + Math.abs(px[s + 1] - bg[b + 1]) +
                 Math.abs(px[s + 2] - bg[b + 2])) / 3;
      if (d > DIFF_ON){ raw[i] = 1; fg++; } else raw[i] = 0;
    }
    if (fg < n * MIN_FILL) return { ok: false, why: 'put the object in the area — nothing there yet' };
    if (fg > n * MAX_FILL) return { ok: false, why: 'too much in the area — was it empty?' };

    /* 3×3 majority: a speck of sensor noise is not an object */
    for (let y = 0; y < M; y++){
      for (let x = 0; x < M; x++){
        let c = 0;
        for (let dy = -1; dy <= 1; dy++){
          const yy = Math.min(M - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++){
            const xx = Math.min(M - 1, Math.max(0, x + dx));
            c += raw[yy * M + xx];
          }
        }
        major[y * M + x] = c >= 5 ? 1 : 0;
      }
    }

    /* the biggest blob is the object */
    labels.fill(0);
    let lab = 0, bestLab = 0, bestArea = 0;
    for (let s = 0; s < n; s++){
      if (!major[s] || labels[s]) continue;
      lab++;
      let top = 0, size = 0;
      stack[top++] = s; labels[s] = lab;
      while (top){
        const i = stack[--top];
        const x = i % M, y = (i - x) / M;
        size++;
        if (x > 0     && major[i - 1] && !labels[i - 1]){ labels[i - 1] = lab; stack[top++] = i - 1; }
        if (x < M - 1 && major[i + 1] && !labels[i + 1]){ labels[i + 1] = lab; stack[top++] = i + 1; }
        if (y > 0     && major[i - M] && !labels[i - M]){ labels[i - M] = lab; stack[top++] = i - M; }
        if (y < M - 1 && major[i + M] && !labels[i + M]){ labels[i + M] = lab; stack[top++] = i + M; }
      }
      if (size > bestArea){ bestArea = size; bestLab = lab; }
    }
    if (bestArea < n * MIN_FILL) return { ok: false, why: 'put the object in the area — nothing there yet' };
    for (let i = 0; i < n; i++) out[i] = labels[i] === bestLab ? 1 : 0;

    /* fill the holes: a flood from the edge of the frame cannot reach them */
    seen.fill(0);
    let top = 0;
    const push = i => { if (!out[i] && !seen[i]){ seen[i] = 1; stack[top++] = i; } };
    for (let x = 0; x < M; x++){ push(x); push((M - 1) * M + x); }
    for (let y = 0; y < M; y++){ push(y * M); push(y * M + M - 1); }
    while (top){
      const i = stack[--top];
      const x = i % M, y = (i - x) / M;
      if (x > 0)     push(i - 1);
      if (x < M - 1) push(i + 1);
      if (y > 0)     push(i - M);
      if (y < M - 1) push(i + M);
    }
    for (let i = 0; i < n; i++) if (!out[i] && !seen[i]) out[i] = 1;

    /* a pixel of slack all round: a hand turning is never exact */
    for (let y = 0; y < M; y++){
      for (let x = 0; x < M; x++){
        let v = 0;
        for (let dy = -1; dy <= 1 && !v; dy++){
          const yy = Math.min(M - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++){
            const xx = Math.min(M - 1, Math.max(0, x + dx));
            if (out[yy * M + xx]){ v = 1; break; }
          }
        }
        dil[y * M + x] = v;
      }
    }

    let fill = 0, edge = 0;
    for (let y = 0; y < M; y++){
      for (let x = 0; x < M; x++){
        if (!dil[y * M + x]) continue;
        fill++;
        if (x === 0 || y === 0 || x === M - 1 || y === M - 1) edge++;
      }
    }
    return { ok: true, px, fill: fill / n, touches: edge > 3, mask: dil };
  }

  function descriptor(px){
    const g = new Float32Array(DESC * DESC);
    const block = M / DESC;
    for (let dy = 0; dy < DESC; dy++){
      for (let dx = 0; dx < DESC; dx++){
        let sum = 0;
        for (let y = 0; y < block; y++){
          const row = (dy * block + y) * M;
          for (let x = 0; x < block; x++){
            const s = (row + dx * block + x) * 4;
            sum += px[s] * 0.299 + px[s + 1] * 0.587 + px[s + 2] * 0.114;
          }
        }
        g[dy * DESC + dx] = sum / (block * block) / 255;
      }
    }
    return g;
  }

  /* ---------- the scan: keep every look that shows a new side of the object ---------- */
  function beginScan(){
    st.mode = 'scan';
    st.lookAt = 0; st.keepAt = 0;
    setPill('scanning', 'busy');
    setNote('put the object in the area and turn it slowly — all the way round');
    setPercent(0);
    setPct('0 / ' + TARGET_FRAMES);
    syncButtons();
    flash('PUT THE OBJECT IN THE AREA');
  }

  function tickScan(t){
    if (t - st.lookAt < LOOK_MS) return;
    st.lookAt = t;
    const lk = look();
    if (!lk.ok){ setNote(lk.why, false); return; }
    if (lk.touches){ setNote('keep the whole object inside the area', true); return; }
    if (t - st.keepAt < REQ_MS) return;

    const grey = descriptor(lk.px);
    const sharp = laplacianVar(grey) * 65025;
    if (sharp < SHARP_MIN){
      setNote('too soft (' + Math.round(sharp) + ') — turn it more slowly', true);
      return;
    }
    const novel = st.lastGrey ? meanDiff(grey, st.lastGrey) : 1;
    if (st.lastGrey && novel < NOVEL_MIN){ setNote('turn it a little further…', false); return; }
    const back = st.firstGrey ? meanDiff(grey, st.firstGrey) : 1;

    const col = new Uint8Array(M * M * 3);
    for (let i = 0; i < M * M; i++){
      const s = i * 4, d = i * 3;
      col[d] = lk.px[s]; col[d + 1] = lk.px[s + 1]; col[d + 2] = lk.px[s + 2];
    }
    st.frames.push({ mask: dil.slice(), col });
    if (!st.firstGrey) st.firstGrey = grey;
    st.lastGrey = grey;
    st.keepAt = t;
    setPercent(st.frames.length / TARGET_FRAMES);
    setPct(st.frames.length + ' / ' + TARGET_FRAMES);
    setNote(st.frames.length + (st.frames.length === 1 ? ' view' : ' views') + ' kept — keep turning');

    if (st.frames.length >= TARGET_FRAMES) return buildModel('enough views');
    if (st.frames.length >= MIN_FRAMES && back < RETURN_MAX) return buildModel('full turn');
  }

  function finishNow(){
    if (st.mode !== 'scan') return;
    if (st.frames.length < MIN_FRAMES){
      setNote('only ' + st.frames.length + ' views so far — turn it a little further', true);
      return;
    }
    buildModel('by hand');
  }

  /* ---------- the model ---------- */
  function buildModel(why){
    if (st.mode !== 'scan') return;
    st.mode = 'build';
    const token = st.run;
    const frames = st.frames.slice();
    const aspect = st.aspect;
    setPill('building the model', 'busy');
    setNote('carving ' + frames.length + ' views into one shape (' + why + ')…');
    setPercent(1);
    syncButtons();
    flash('BUILDING');
    setTimeout(() => {
      if (!st.open || token !== st.run) return;
      let mesh = null;
      try { mesh = buildHull(frames, aspect); }
      catch (err){
        st.mode = 'failed';
        setPill('no model', 'err');
        setNote((err && err.message) || 'the views did not agree on a shape');
        syncButtons();
        return;
      }
      showModel(mesh);
    }, BUILD_MS);
  }

  function showModel(mesh){
    modelEl.innerHTML = '';
    modelEl.hidden = false;
    viewer = createViewer(modelEl);
    if (!viewer.ok){
      st.mode = 'failed';
      setPill('no 3D', 'err');
      setNote(viewer.why || 'the viewer would not start');
      syncButtons();
      return;
    }
    viewer.loadMesh(mesh);
    st.mode = 'view';
    setPill('your model');
    setNote(mesh.faces + ' faces from ' + st.frames.length + ' views — it turns in front of you');
    setPct('');
    setPercent(1);
    syncButtons();
    flash('MODEL READY');
  }

  function dropModel(){
    if (viewer){ viewer.destroy(); viewer = null; }
    modelEl.innerHTML = '';
    modelEl.hidden = true;
  }

  /* ---------- open / close / new scan ---------- */
  function waitForCamera(){
    st.mode = 'idle';
    setPill('waiting for the camera…', 'busy');
    setNote('the mirror is still starting its camera');
    syncButtons();
    const t0 = now();
    const tick = () => {
      if (!st.open || st.mode !== 'idle') return;
      if (feed.videoWidth) return beginPick();
      if (now() - t0 > 8000){
        setPill('no camera', 'err');
        setNote('the mirror has no camera picture — reload SAM and try again', true);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function open(){
    if (st.open) return;
    st.open = true;
    root.hidden = false;
    flash('SCANNER');
    setPill('starting…', 'busy');
    setNote('');
    setPercent(0);
    if (!raf) raf = requestAnimationFrame(loop);
    if (feed.videoWidth) beginPick(); else waitForCamera();
  }

  function close(){
    if (!st.open) return;
    st.open = false;
    root.hidden = true;
    if (raf){ cancelAnimationFrame(raf); raf = 0; }
    dropModel();
    pickEl.hidden = true; boxEl.hidden = true; ptEl.hidden = true;
    corner = null;
    st.run++;
    st.mode = 'idle'; st.area = null; st.aspect = 1;
    st.bg = null; st.bgSum = null; st.looks = 0;
    st.frames = []; st.firstGrey = st.lastGrey = null;
    flash('SCANNER OFF');
  }

  function restart(){
    dropModel();
    st.frames = []; st.firstGrey = st.lastGrey = null;
    beginPick();
  }

  function loop(t){
    if (!st.open) return;
    raf = requestAnimationFrame(loop);
    if (st.mode === 'bg') tickBg(t);
    else if (st.mode === 'scan') tickScan(t);
  }

  /* ---------- the buttons (a pointer clicks them; a pinch is offered the same buttons) ---------- */
  closeBtn.addEventListener('click', e => { e.stopPropagation(); close(); });
  finishBtn.addEventListener('click', e => { e.stopPropagation(); finishNow(); });
  againBtn.addEventListener('click', e => { e.stopPropagation(); restart(); });
  root.addEventListener('pointerdown', e => e.stopPropagation());

  /* the mirror's stage is turned 90° in portrait, so a box has to be read in its coordinates */
  function stageBox(el){
    const r = el.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    const turned = stage.offsetWidth && stage.offsetHeight &&
      Math.abs(sr.width - stage.offsetHeight) < 2 && Math.abs(sr.height - stage.offsetWidth) < 2;
    if (!turned) return { left: r.left, top: r.top, width: r.width, height: r.height };
    const wh = window.innerHeight;
    return { left: wh - r.bottom, top: r.left, width: r.height, height: r.width };
  }

  function targets(){
    if (!st.open) return [];
    const out = [];
    const add = (el, item) => {
      if (!el || el.hidden || !el.offsetWidth) return;
      const b = stageBox(el);
      out.push({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                 rw: Math.max(12, b.width / 2), rh: Math.max(10, b.height / 2), item });
    };
    add(closeBtn,  { name: 'SCANNER: CLOSE', draggable: false, press(){ close(); } });
    add(finishBtn, { name: 'SCANNER: FINISH', draggable: false, press(){ finishNow(); } });
    add(againBtn,  { name: 'SCANNER: NEW SCAN', draggable: false, press(){ restart(); } });
    // while picking, the whole glass is the target: a pinch anywhere is a corner, and the
    // scanner's own buttons above still win over it
    if (st.mode === 'pick' && handPoint){
      const w = stage.offsetWidth || 1, h = stage.offsetHeight || 1;
      out.push({ x: w / 2, y: h / 2, rw: w / 2, rh: h / 2,
        item: { name: 'SCANNER: AREA', draggable: false, press(hand){
          if (st.mode !== 'pick' || !hand) return;
          const p = handPoint(hand);
          if (!p) return;
          const s = toScreen(p);
          placeCorner(s.x, s.y);
        } } });
    }
    return out;
  }

  return {
    el: root,
    open, close,
    layout(){ /* the layer is fixed to the window: nothing to lay out */ },
    targets,
    get isOpen(){ return st.open; },
    get mode(){ return st.mode; },
    get frames(){ return st.frames.length; },
    _st: st,          // for a debug readout
  };
}
