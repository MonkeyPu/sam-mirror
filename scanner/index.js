/* SAM — Scanner

   A 3D scanner that lives on the mirror itself: no window, no cursor, no keyboard, and no
   server — the model is built in this tab.

     camera.js       getUserMedia, device list, error text
     capture.js      the background, the object's mask in every look, the frames as it turns
     hull.js         the visual hull: voxels carved from the masks, surface nets, vertex colours
     viewer.js       WebGL: the mesh, turning by itself
     library.js      the saved scans, in IndexedDB

   The feed is read UNFLIPPED — masks, hull and colours all see the camera's own picture — and
   the stylesheet flips it on the way to the glass, so the mirror behaves like a mirror.

   What happens, in order:
     1. the camera opens; pinch (or click) two opposite corners of the area to scan
     2. leave the area empty for a second; the empty area is captured as the background
     3. put the object in the area — the scan is already running and tells you to
     4. frames are taken while the object turns; a full turn (or Finish scanning) ends it
     5. the masks are carved into one model in the browser and it turns in front of you
     6. the scan is saved to the library

   Every control — Close, Camera, Redo area, Finish scanning, New scan, Library, and each scan
   in the library — is a pinch target, so nothing here needs a pointer; the two corners of the
   area are placed by a pinch too (a click places them when there is a pointer). */

import { listCameras, openCamera, stopStream, trackInfo, cameraErrorText } from './camera.js';
import { createCapture, BG_WAIT_MS, MIN_FRAMES, TARGET_FRAMES } from './capture.js';
import { buildHull } from './hull.js';
import { createViewer } from './viewer.js';
import * as library from './library.js';

const PICK_MIN = 0.05;    // the two corners have to be this far apart (of the feed)
const PICK_ARM_MS = 250;  // hands open this long before a pinch counts as a corner of the area
const BUILD_MS = 60;      // let the "building" line paint before the hull runs

export function createScanner(opts = {}){
  const stage = opts.stage;
  const boxOf = opts.boxOf || (el => { const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height }; });
  const flash = opts.flash || (() => {});
  const mirrorStream = opts.mirrorStream || (() => null);
  const mirrorVideo  = opts.videoEl || null;      // SAM's own feed, already on the glass
  const project      = opts.project || ((nx, ny) => ({ x: nx, y: ny }));   // frame -> stage px
  const pinching     = opts.pinching || (() => false);   // is a hand pinched right now?
  if (!stage) throw new Error('createScanner needs the #stage element');

  /* ---------- the floating layer on the mirror (no window of its own) ---------- */
  const el = document.createElement('div');
  el.id = 'scan';
  el.innerHTML = `
    <div class="sc-view" data-sc="view">
      <video data-sc="video" playsinline muted autoplay></video>
    </div>
    <div class="sc-pt" data-sc="pt" hidden></div>
    <div class="sc-box" data-sc="box" hidden>
      <i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i>
    </div>
    <div class="sc-vhost" data-sc="vhost" hidden></div>
    <div class="sc-lib" data-sc="lib" hidden>
      <div class="sc-libhead">Saved scans</div>
      <div class="sc-liblist" data-sc="liblist"></div>
    </div>
    <div class="sc-stat">
      <span class="sc-pill" data-sc="pill">starting camera…</span>
      <div class="sc-prog"><i data-sc="bar"></i></div>
      <div class="sc-foot">
        <span class="sc-pct" data-sc="pct">0%</span>
        <span class="sc-note" data-sc="note"></span>
      </div>
    </div>
    <div class="sc-ctl">
      <button class="sc-round" data-sc="close" title="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
             stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
      <button class="sc-btn" data-sc="cam" hidden>Camera</button>
      <button class="sc-btn" data-sc="area" hidden>Redo area</button>
      <button class="sc-btn sc-go" data-sc="go" hidden>Finish scanning</button>
      <button class="sc-btn" data-sc="again" hidden>New scan</button>
      <button class="sc-btn" data-sc="libbtn">Library</button>
    </div>`;
  stage.appendChild(el);

  const q = n => el.querySelector('[data-sc="' + n + '"]');
  const viewEl = q('view'), videoEl = q('video'), boxEl = q('box'), ptEl = q('pt');
  const barEl = q('bar'), pctEl = q('pct'), noteEl = q('note'), pillEl = q('pill');
  const goBtn = q('go'), camBtn = q('cam'), areaBtn = q('area'), againBtn = q('again');
  const closeBtn = q('close'), vhostEl = q('vhost'), libEl = q('lib'), libListEl = q('liblist');

  const cap = createCapture();
  let viewer = null;

  const st = {
    open: false,
    mode: 'idle',       // idle | pick | learn | scan | build | view | failed
    devices: [],
    deviceId: null,
    stream: null,
    own: false,
    ready: false,
    armed: false,       // pick mode: the hands have been open since it opened, so a pinch is meant
    corners: [],
    area: null,         // { nx0, ny0, nx1, ny1, left, top, w, h } — frame + stage pixels
    pickedAt: 0,
    frames: [],
    libOpen: false,
  };

  let raf = 0, lastT = -1, libTargets = [], boxes = [];
  let openSince = 0;                  // when the hands last opened while picking (see loop)

  /* ---------- small painters ---------- */
  function setPill(text, kind){
    if (pillEl.textContent !== text) pillEl.textContent = text;
    pillEl.className = 'sc-pill' + (kind ? ' ' + kind : '');
  }
  function setNote(text, bad){
    if (noteEl.textContent !== text) noteEl.textContent = text;
    noteEl.classList.toggle('bad', !!bad);
  }
  function setPct(text){ if (pctEl.textContent !== text) pctEl.textContent = text; }
  function setProgress(p){
    const v = Math.max(0, Math.min(1, p || 0));
    barEl.style.width = (v * 100).toFixed(1) + '%';
  }
  function setPercent(p){
    setProgress(p);
    setPct(Math.round(Math.max(0, Math.min(1, p)) * 100) + '%');
  }

  function deviceEntry(){
    const info = trackInfo(st.stream);
    const id = st.deviceId || info.deviceId;
    const i = st.devices.findIndex(d => d.id === id);
    const entry = i >= 0 ? st.devices[i] : null;
    const name = (entry && entry.label) || info.label || 'Camera';
    return { id, index: i, name, count: st.devices.length };
  }

  function paintCamera(){
    const d = deviceEntry();
    camBtn.textContent = 'Camera ' + (d.index >= 0 ? d.index + 1 : d.count) + '/' + d.count +
                         ' · ' + d.name;
    syncButtons();
  }

  /* ---------- the camera ---------- */
  /* what the scanner reads: SAM's own feed while it borrows the mirror's camera (so nothing is
     opened twice and the mirror keeps its picture), or its own viewfinder card when the CAM
     button picked a different camera */
  const feed = () => (!st.own && mirrorVideo) ? mirrorVideo : videoEl;

  function dropStream(){
    if (st.own && st.stream) stopStream(st.stream);
    st.stream = null; st.own = false;
    el.classList.remove('own');
    try { videoEl.srcObject = null; } catch (e){}
  }

  async function startCamera(deviceId){
    setPill('starting camera…', 'busy');
    setNote('');
    dropStream();
    st.ready = false;
    st.mode = 'idle';
    syncButtons();

    try {
      st.devices = await listCameras();
      const mirror = mirrorStream();
      const mirrorId = trackInfo(mirror).deviceId;
      const wantMirror = !deviceId ? !!mirror : (mirrorId && deviceId === mirrorId);
      if (wantMirror && mirror && mirrorVideo){ st.stream = mirror; st.own = false; }
      else { st.stream = await openCamera(deviceId); st.own = true; }
      el.classList.toggle('own', st.own);
      if (st.own){
        videoEl.srcObject = st.stream;
        try { await videoEl.play(); } catch (e){}
        await new Promise(res => {
          if (videoEl.videoWidth) return res();
          let done = false;
          const ok = () => { if (!done){ done = true; res(); } };
          videoEl.onloadedmetadata = ok;
          setTimeout(ok, 1500);
        });
      }
      st.ready = true;
      st.devices = await listCameras();      // labels only arrive with the permission
      paintCamera();
      beginPick();
    } catch (err){
      st.mode = 'idle';
      setPill('no camera', 'err');
      setNote(cameraErrorText(err), true);
      syncButtons();
    }
  }

  function cycleCamera(){
    if (st.devices.length < 2) return;
    const i = st.devices.findIndex(d => d.id === st.deviceId);
    const next = st.devices[(i + 1) % st.devices.length];
    st.deviceId = next.id;
    flash('CAMERA ' + (((i < 0 ? 0 : i) + 1) % st.devices.length + 1));
    startCamera(next.id);
  }

  /* ---------- the buttons that mean something right now ---------- */
  function syncButtons(){
    const m = st.mode;
    goBtn.hidden = !(m === 'scan' || m === 'failed');
    goBtn.textContent = m === 'scan' ? 'Finish scanning' : 'Try again';
    againBtn.hidden = m !== 'view';
    camBtn.hidden = !(m === 'pick' && st.devices.length > 1) || st.libOpen;
    areaBtn.hidden = !(m === 'learn' || m === 'scan' || m === 'view' ||
                       m === 'failed') || st.libOpen;
    libBtn.hidden = !(m === 'pick' || m === 'learn' || m === 'scan' ||
                      m === 'view' || m === 'failed' || st.libOpen);
    libBtn.textContent = st.libOpen ? 'Close library' : 'Library';
    layout();
  }

  /* ---------- the area: two corners on the glass -> a rectangle of the camera's frame -------- */
  /* project() is affine — flip and the stage's 90° turn included — so a stage point goes back to
     the frame by measuring it along the frame's own two axes */
  function stageToFrame(px, py){
    const o = project(0, 0), bx = project(1, 0), by = project(0, 1);
    const ux = bx.x - o.x, uy = bx.y - o.y;
    const vx = by.x - o.x, vy = by.y - o.y;
    const uu = ux * ux + uy * uy || 1, vv = vx * vx + vy * vy || 1;
    const dx = px - o.x, dy = py - o.y;
    return { x: (dx * ux + dy * uy) / uu, y: (dx * vx + dy * vy) / vv };
  }

  /* the other way: the frame's rectangle put back on the glass, as the stage moves or turns */
  function areaFromFrame(){
    const a = st.area;
    if (!a) return;
    const p0 = project(a.nx0, a.ny0), p1 = project(a.nx1, a.ny1);
    a.left = Math.min(p0.x, p1.x);
    a.top  = Math.min(p0.y, p1.y);
    a.w = Math.abs(p1.x - p0.x);
    a.h = Math.abs(p1.y - p0.y);
  }

  function frameRectPx(a, vw, vh){
    const x = Math.max(0, Math.round(a.nx0 * vw));
    const y = Math.max(0, Math.round(a.ny0 * vh));
    return {
      x, y,
      w: Math.max(8, Math.min(vw - x, Math.round((a.nx1 - a.nx0) * vw))),
      h: Math.max(8, Math.min(vh - y, Math.round((a.ny1 - a.ny0) * vh))),
    };
  }

  function paintPoint(p){
    ptEl.hidden = false;
    ptEl.style.left = p.x.toFixed(1) + 'px';
    ptEl.style.top  = p.y.toFixed(1) + 'px';
  }

  function paintBox(seen){
    if (!st.area || !st.ready){
      if (!boxEl.hidden) boxEl.hidden = true;
      return;
    }
    boxEl.hidden = false;
    boxEl.classList.remove('pre');
    boxEl.style.left   = st.area.left.toFixed(1) + 'px';
    boxEl.style.top    = st.area.top.toFixed(1) + 'px';
    boxEl.style.width  = st.area.w.toFixed(1) + 'px';
    boxEl.style.height = st.area.h.toFixed(1) + 'px';
    boxEl.classList.toggle('lock', !!seen);
  }

  /* the rectangle forming between the first corner and the pointer, while a pointer is there:
     the second click sets it exactly */
  function paintPreview(a, p){
    const w = Math.abs(p.x - a.x), h = Math.abs(p.y - a.y);
    if (w < 2 || h < 2) return;
    boxEl.hidden = false;
    boxEl.classList.add('pre');
    boxEl.classList.remove('lock');
    boxEl.style.left   = Math.min(a.x, p.x).toFixed(1) + 'px';
    boxEl.style.top    = Math.min(a.y, p.y).toFixed(1) + 'px';
    boxEl.style.width  = w.toFixed(1) + 'px';
    boxEl.style.height = h.toFixed(1) + 'px';
  }

  /* one corner of the area, from a pinch or a click (both in stage pixels) */
  function addPoint(p){
    if (st.mode !== 'pick' || !st.ready || !p) return;
    if (!st.corners.length){
      st.corners = [p];
      st.armed = false; openSince = 0;      // the next corner is a pinch of its own, after the hands open
      paintPoint(p);
      setNote('now the opposite corner of the area');
      layout();
      return;
    }
    const a = st.corners[0];
    const f0 = stageToFrame(a.x, a.y), f1 = stageToFrame(p.x, p.y);
    const nx0 = Math.max(0, Math.min(1, Math.min(f0.x, f1.x)));
    const nx1 = Math.max(0, Math.min(1, Math.max(f0.x, f1.x)));
    const ny0 = Math.max(0, Math.min(1, Math.min(f0.y, f1.y)));
    const ny1 = Math.max(0, Math.min(1, Math.max(f0.y, f1.y)));
    if (nx1 - nx0 < PICK_MIN || ny1 - ny0 < PICK_MIN){
      setNote('pick a spot further away — the area is too small', true);
      return;
    }
    const src = feed();
    const vw = src.videoWidth, vh = src.videoHeight;
    if (!vw || !vh){ setNote('the camera is not ready yet', true); return; }
    st.area = { nx0, ny0, nx1, ny1 };
    areaFromFrame();
    cap.setArea(frameRectPx(st.area, vw, vh));
    ptEl.hidden = true;
    beginLearn();
  }

  /* ---------- 1 · picking the area ---------- */
  function beginPick(note){
    st.mode = 'pick';
    st.armed = false;
    openSince = 0;
    st.corners = [];
    st.area = null;
    st.frames = [];
    cap.reset();
    boxEl.hidden = true;
    ptEl.hidden = true;
    viewEl.classList.remove('model');
    if (viewer) viewer.stop();
    vhostEl.hidden = true;
    setPill('pick the area', 'busy');
    setNote(note || 'click (or pinch) two opposite corners of the area to scan');
    setProgress(0); setPct('');
    syncButtons();
  }

  /* ---------- 2 · the empty area becomes the background ---------- */
  function beginLearn(){
    st.mode = 'learn';
    st.pickedAt = performance.now();
    paintBox(false);
    setPill('area set', 'busy');
    setNote('leave the area empty for a second');
    setProgress(0); setPct('');
    syncButtons();
  }

  /* ---------- 3 · the background is in: the scan runs from here, the object is put in by hand.
     Nothing waits for the app to notice an object — every look is compared with the background
     and whatever is not the background is the object ---------- */
  function beginScan(lk){
    st.mode = 'scan';
    cap.resetFrames();
    paintBox(false);
    setPill('scanning', 'ok');
    setNote('put the object in the area — turning it slowly, all the way round');
    setProgress(0); setPct('0 frames');
    flash('SCANNING');
    syncButtons();
    if (lk){
      const s = cap.offer(feed(), lk, performance.now());
      paintScan(s);
    }
  }

  function paintScan(s){
    setProgress(s.coverage);
    setPct(s.count + (s.count === 1 ? ' frame' : ' frames'));
    if (s.reason) setNote(s.reason);
    else setNote('turn it slowly — ' + s.count + ' of ' + TARGET_FRAMES + ' frames');
  }

  function finishScan(){
    if (st.mode !== 'scan') return;
    const snap = cap.finish();
    if (snap.count < MIN_FRAMES){
      beginScan(null);
      setNote(snap.count
        ? 'only ' + snap.count + ' frames — turn it all the way round'
        : 'nothing was captured — put the object in the area', true);
      return;
    }
    st.frames = snap.frames;
    build();
  }

  /* ---------- 5 · the hull, in this tab ---------- */
  function build(){
    st.mode = 'build';
    boxEl.hidden = true;
    syncButtons();
    setPill('building the model', 'busy');
    setNote('carving ' + st.frames.length + ' views into one shape…');
    setPercent(0.05);
    const frames = st.frames;
    const aspect = st.area ? st.area.h / Math.max(1, st.area.w) : 1;

    setTimeout(() => {
      if (!st.open || st.mode !== 'build') return;
      let mesh;
      try { mesh = buildHull(frames, aspect); }
      catch (err){ return buildFailed((err && err.message) || 'the model could not be built'); }
      setPercent(1);
      st.frames = [];
      showModel(mesh, frames.length, false);
    }, BUILD_MS);
  }

  function buildFailed(text){
    st.mode = 'failed';
    setPill('failed', 'err');
    setNote(text, true);
    setProgress(0); setPct('—');
    syncButtons();
  }

  /* ---------- the model, and the library ---------- */
  function showModel(mesh, nframes, fromLibrary){
    st.mode = 'view';
    boxEl.hidden = true;
    viewEl.classList.add('model');
    vhostEl.hidden = false;
    syncButtons();

    if (!viewer){
      viewer = createViewer(vhostEl);
      if (!viewer.ok){
        setPill('no viewer', 'err');
        setNote(viewer.why || 'this browser cannot show a model', true);
        return;
      }
    }
    viewer.start();
    const info = viewer.loadMesh(mesh);
    if (!info){
      setPill('model failed', 'err');
      setNote('the model has no triangles', true);
      return;
    }
    setPill('model ready', 'ok');
    setPercent(1);
    setNote(info.faces + ' triangles · ' + info.verts + ' vertices · turns by itself');
    flash('MODEL READY');
    if (fromLibrary) return;

    const thumb = viewer.snapshot();
    library.putScan({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: scanName(),
      at: Date.now(),
      frames: nframes || 0,
      faces: info.faces,
      verts: info.verts,
      mesh,
      thumb,
    }).catch(() => { /* the model is on screen; a library that will not write is not fatal */ });
  }

  function scanName(){
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return 'Scan ' + p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' +
           p(d.getHours()) + ':' + p(d.getMinutes());
  }

  async function toggleLibrary(){
    st.libOpen = !st.libOpen;
    libEl.hidden = !st.libOpen;
    if (st.libOpen) await paintLibrary();
    syncButtons();
  }

  async function paintLibrary(){
    libListEl.textContent = '';
    libTargets = [];
    let scans = [];
    try { scans = await library.allScans(); } catch (e){ scans = []; }
    if (!scans.length){
      const row = document.createElement('div');
      row.className = 'sc-libempty';
      row.textContent = 'no scans yet — close this and hold something up to the mirror';
      libListEl.appendChild(row);
      layout();
      return;
    }
    for (const sc of scans){
      const row = document.createElement('div');
      row.className = 'sc-row';
      row.innerHTML =
        '<div class="sc-thumb">' + (sc.thumb ? '<img alt="">' : '') + '</div>' +
        '<div class="sc-rowtxt"><b></b><span></span></div>' +
        '<button class="sc-del" title="Delete">×</button>';
      row.querySelector('b').textContent = sc.name || 'Scan';
      row.querySelector('span').textContent =
        when(sc.at) + (sc.faces ? ' · ' + sc.faces + ' triangles' : '') +
        (sc.frames ? ' · ' + sc.frames + ' frames' : '');
      if (sc.thumb) row.querySelector('img').src = sc.thumb;
      const del = row.querySelector('.sc-del');
      const item = { name: 'SCAN ' + (sc.name || ''), draggable: false, press(){
        openRecord(sc);
      }};
      const delItem = { name: 'DELETE SCAN', draggable: false, press(){
        removeRecord(sc);
      }};
      del.addEventListener('click', e => { e.stopPropagation(); removeRecord(sc); });
      row.addEventListener('click', e => { e.stopPropagation(); openRecord(sc); });
      libListEl.appendChild(row);
      libTargets.push({ row, item });
      libTargets.push({ row: del, item: delItem });
    }
    /* the list is only measurable once it is on screen */
    requestAnimationFrame(layout);
  }

  function when(ms){
    if (!ms) return '';
    const d = new Date(ms), p = n => String(n).padStart(2, '0');
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function openRecord(sc){
    st.libOpen = false;
    libEl.hidden = true;
    if (!sc.mesh) { setNote('that scan has no model in it', true); syncButtons(); return; }
    showModel(sc.mesh, sc.frames, true);
  }

  async function removeRecord(sc){
    try { await library.deleteScan(sc.id); } catch (e){}
    flash('SCAN DELETED');
    if (st.libOpen) await paintLibrary();
    layout();
  }

  /* ---------- the loop that reads the camera ---------- */
  function loop(now){
    raf = requestAnimationFrame(loop);
    if (!st.open || !st.ready) return;
    if (st.mode === 'pick' && !st.armed){
      /* arm the pick the moment the hands are open, so the pinch that pressed the tile in the
         library (or a hand the tracker re-numbered mid-pinch) can never place a corner */
      if (pinching()) openSince = 0;
      else if (!openSince) openSince = now;
      else if (now - openSince >= PICK_ARM_MS){ st.armed = true; layout(); }
    }
    const src = feed();
    if (!src || src.currentTime === lastT) return;
    lastT = src.currentTime;
    if (st.libOpen) return;

    if (st.mode === 'learn'){
      const left = BG_WAIT_MS - (now - st.pickedAt);
      if (left > 0){
        setNote('leave the area empty — capturing it in ' + (left / 1000).toFixed(1) + ' s');
        return;
      }
      const k = cap.bgLook(src);
      setProgress(k);
      setPct('');
      setNote('capturing the empty area…');
      if (k >= 1) beginScan(null);
      return;
    }

    if (st.mode === 'scan'){
      const lk = cap.look(src);
      paintBox(lk.ok);
      if (!lk.ok){
        /* not there yet, or it has left: either way nothing is kept until it is back */
        const had = cap.snapshot().count > 0;
        setNote(had ? (lk.why || 'the object left the area — bring it back')
                    : 'put the object in the area — turning it slowly, all the way round', had);
        return;
      }
      const s = cap.offer(src, lk, now);
      paintScan(s);
      if (s.done) finishScan();
    }
  }

  /* ---------- the pinch targets SAM's hands can press ---------- */
  const T_CLOSE = { name: 'SCANNER CLOSE',  draggable: false, press(){ close(); } };
  const T_CAM   = { name: 'SCANNER CAMERA', draggable: false, press(){ cycleCamera(); } };
  const T_AREA  = { name: 'SCANNER AREA',   draggable: false, press(){ beginPick(); } };
  const T_GO    = { name: 'SCANNER FINISH', draggable: false, press(){
    if (st.mode === 'scan') finishScan();
    else if (st.mode === 'failed' && st.frames.length) build();
    else beginPick();
  }};
  const T_AGAIN = { name: 'SCANNER NEW',    draggable: false, press(){ beginPick(); } };
  const T_LIB   = { name: 'SCANNER LIBRARY', draggable: false, press(){ toggleLibrary(); } };

  /* a pinch anywhere on the glass places one corner of the area; two items, alternating, so the
     press cooldown never swallows the second corner */
  const aim = () => ({
    name: 'SCANNER CORNER',
    draggable: false,
    press(hand){
      if (st.mode !== 'pick' || !hand || !hand.pts) return;
      const a = hand.pts[4], b = hand.pts[8];
      if (!a || !b) return;
      addPoint(project((a.x + b.x) / 2, (a.y + b.y) / 2));
    },
  });
  const T_AIM = [aim(), aim()];

  function layout(){
    boxes = [];
    if (!st.open) return;
    for (const [node, item] of [[closeBtn, T_CLOSE], [goBtn, T_GO], [againBtn, T_AGAIN],
                                [camBtn, T_CAM], [areaBtn, T_AREA], [libBtn, T_LIB]]){
      if (!node || node.hidden) continue;
      const b = boxOf(node);
      if (!b.width || !b.height) continue;
      boxes.push({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                   rw: Math.max(12, b.width / 2), rh: Math.max(10, b.height / 2), item });
    }
    if (st.libOpen) for (const t of libTargets){
      const b = boxOf(t.row);
      if (!b.width || !b.height) continue;
      boxes.push({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                   rw: Math.max(12, b.width / 2), rh: Math.max(10, b.height / 2), item: t.item });
    }
    /* the whole glass is a target while the area is being picked — after the buttons, so a
       button always wins — and only once the hands have opened: opening the scanner from the
       library leaves a pinch closed, and that pinch is not a corner */
    if (st.mode === 'pick' && !st.libOpen && st.ready && st.armed){
      const b = boxOf(el);
      if (b.width && b.height)
        boxes.push({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                     rw: b.width / 2, rh: b.height / 2,
                     item: T_AIM[st.corners.length % 2] });
    }
    if (st.area && st.mode !== 'pick'){ areaFromFrame(); paintBox(false); }
  }

  /* the same two corners with a pointer: a click on the glass */
  function stagePoint(e){
    const r = el.getBoundingClientRect();
    const rotated = el.offsetWidth !== el.offsetHeight &&
                    Math.abs(r.width - el.offsetHeight) < 2 &&
                    Math.abs(r.height - el.offsetWidth) < 2;
    if (rotated) return { x: r.bottom - e.clientY, y: e.clientX - r.left };
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /* ---------- open / close ---------- */
  function open(){
    if (st.open) return;
    st.open = true;
    el.classList.add('open');
    st.libOpen = false; libEl.hidden = true;
    st.mode = 'idle'; st.area = null; st.frames = [];
    st.deviceId = st.deviceId || null;
    setPercent(0);
    syncButtons();
    flash('SCANNER');
    if (!raf) raf = requestAnimationFrame(loop);
    startCamera(st.deviceId);
  }

  function close(){
    if (!st.open) return;
    st.open = false;
    el.classList.remove('open');
    if (raf){ cancelAnimationFrame(raf); raf = 0; }
    if (viewer){ viewer.stop(); viewer.destroy(); viewer = null; }
    vhostEl.innerHTML = '';
    vhostEl.hidden = true;
    viewEl.classList.remove('model');
    boxEl.hidden = true;
    ptEl.hidden = true;
    st.libOpen = false; libEl.hidden = true;
    st.mode = 'idle'; st.area = null; st.corners = []; st.frames = [];
    cap.reset();
    dropStream();
    st.ready = false;
    boxes = []; libTargets = [];
    setProgress(0); setPct('0%');
    flash('SCANNER OFF');
  }

  /* ---------- real touch and click, for when there is a pointer ---------- */
  closeBtn.addEventListener('click', e => { e.stopPropagation(); close(); });
  camBtn.addEventListener('click',   e => { e.stopPropagation(); cycleCamera(); });
  areaBtn.addEventListener('click',  e => { e.stopPropagation(); beginPick(); });
  libBtn.addEventListener('click',   e => { e.stopPropagation(); toggleLibrary(); });
  againBtn.addEventListener('click', e => { e.stopPropagation(); beginPick(); });
  goBtn.addEventListener('click',    e => { e.stopPropagation(); T_GO.press(); });
  el.addEventListener('pointerdown', e => e.stopPropagation());

  stage.addEventListener('pointerdown', e => {
    if (!st.open || st.mode !== 'pick' || !st.ready || st.libOpen) return;
    /* the whole glass places a corner — only a click on a card or a button (the scanner's own,
       or one of SAM's panels) is a click on that thing, not on the picture */
    const t = e.target;
    if (t && t.closest &&
        t.closest('#scan .sc-ctl, #scan .sc-lib, #scan .sc-vhost, #lib, #panel, #sched')) return;
    if (e.button) return;                     // left click, touch and pen only
    addPoint(stagePoint(e));
  });

  /* with a pointer: the rectangle follows the mouse between the two clicks */
  stage.addEventListener('pointermove', e => {
    if (!st.open || st.mode !== 'pick' || !st.ready || st.libOpen) return;
    if (st.corners.length !== 1) return;
    paintPreview(st.corners[0], stagePoint(e));
  });

  window.addEventListener('resize', () => requestAnimationFrame(layout), { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => layout()).observe(el);
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener)
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      st.devices = await listCameras();
      paintCamera();
    });

  return {
    el,
    open,
    close,
    layout,
    targets: () => boxes,
    get isOpen(){ return st.open; },
  };
}
