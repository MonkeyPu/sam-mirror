/* SAM — Scanner

   A 3D scanner that lives on the mirror itself: no window, no cursor, no keyboard. Everything
   it does is driven by what the camera sees and everything it offers is pressed with the same
   pinch clicking the rest of SAM uses.

     camera.js       getUserMedia, device list, error text          (stage 1)
     detect.js       the object, its outline, the 3-second hold     (stage 2)
     capture.js      frames as it turns, blur/redundancy rejection   (stage 3)
     reconstruct.js  COLMAP on the Mac behind server.py              (stage 4)
     viewer.js       WebGL: orbit, zoom, the textured mesh           (stage 5)
     library.js      the saved scans, in IndexedDB                   (stage 6)

   The feed is read UNFLIPPED — detect, capture and COLMAP all see the camera's own picture —
   and the stylesheet flips it on the way to the glass, so the mirror behaves like a mirror.

   What happens, in order:
     1. the camera opens, the background of the room is learnt for a moment
     2. the object in view gets an outline; the rest of the feed dims
     3. once that outline has held the object for 3 seconds the scan starts by itself
     4. frames are taken while the object turns; a full turn (or Finish scanning) ends it
     5. the frames go to scanner/server.py on this Mac; COLMAP builds the mesh there
     6. the mesh turns in the viewer; the scan is saved to the library

   Every control — Close, Camera, Finish scanning, Library, New scan, and each scan in the
   library — is a pinch target, so nothing here needs a pointer. */

import { listCameras, openCamera, stopStream, trackInfo, cameraErrorText } from './camera.js';
import { createDetector, STABLE_MS } from './detect.js';
import { createCapture } from './capture.js';
import { startScan, scanStatus, deleteScan, fileUrl, reconstructErrorText } from './reconstruct.js';
import { createViewer } from './viewer.js';
import * as library from './library.js';

const POLL_MS = 800;

export function createScanner(opts = {}){
  const stage = opts.stage;
  const boxOf = opts.boxOf || (el => { const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height }; });
  const flash = opts.flash || (() => {});
  const mirrorStream = opts.mirrorStream || (() => null);
  const mirrorVideo  = opts.videoEl || null;      // SAM's own feed, already on the glass
  const project      = opts.project || null;      // frame coords -> stage pixels, as the hands do
  if (!stage) throw new Error('createScanner needs the #stage element');

  /* ---------- the floating layer on the mirror (no window of its own) ---------- */
  const el = document.createElement('div');
  el.id = 'scan';
  el.innerHTML = `
    <div class="sc-view" data-sc="view">
      <video data-sc="video" playsinline muted autoplay></video>
    </div>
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
      <button class="sc-btn sc-go" data-sc="go" hidden>Finish scanning</button>
      <button class="sc-btn" data-sc="again" hidden>New scan</button>
      <button class="sc-btn" data-sc="libbtn">Library</button>
    </div>`;
  stage.appendChild(el);

  const q = n => el.querySelector('[data-sc="' + n + '"]');
  const viewEl = q('view'), videoEl = q('video'), boxEl = q('box');
  const barEl = q('bar'), pctEl = q('pct'), noteEl = q('note'), pillEl = q('pill');
  const goBtn = q('go'), camBtn = q('cam'), libBtn = q('libbtn'), againBtn = q('again');
  const closeBtn = q('close'), vhostEl = q('vhost'), libEl = q('lib'), libListEl = q('liblist');

  const detector = createDetector();
  const cap = createCapture();
  let viewer = null;

  const st = {
    open: false,
    mode: 'idle',       // idle | detect | scan | build | view | failed
    devices: [],
    deviceId: null,
    stream: null,
    own: false,
    ready: false,
    scanId: null,
    frames: [],
    libOpen: false,
  };

  let raf = 0, lastT = -1, pollTimer = 0, libTargets = [], boxes = [];

  /* ---------- small painters ---------- */
  function setPill(text, kind){
    if (pillEl.textContent !== text) pillEl.textContent = text;
    pillEl.className = 'sc-pill' + (kind ? ' ' + kind : '');
  }
  function setNote(text, bad){
    if (noteEl.textContent !== text) noteEl.textContent = text;
    noteEl.classList.toggle('bad', !!bad);
  }
  function setPct(text){ pctEl.textContent = text; }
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
  /* what the detector and the capture read: SAM's own feed while the scanner borrows the mirror's
     camera (so nothing is opened twice and the mirror keeps its picture), or its own viewfinder
     card when the CAM button picked a different camera */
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
      beginDetect();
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
    againBtn.hidden = m !== 'view' && m !== 'failed';
    camBtn.hidden = !(m === 'detect' && st.devices.length > 1) || st.libOpen;
    libBtn.hidden = !(m === 'detect' || m === 'view' || m === 'failed' || st.libOpen);
    libBtn.textContent = st.libOpen ? 'Close library' : 'Library';
    layout();
  }

  /* ---------- the outline over the object ---------- */
  function paintBox(box, locked){
    if (!box || !st.ready){
      if (!boxEl.hidden) boxEl.hidden = true;
      return;
    }
    let left, top, w, h;
    if (!st.own && project){
      /* the picture is SAM's own feed: its two corners go through the very projection the hands
         do, so the outline lands on the object however the feed is turned or flipped */
      const a = project(box.x, box.y), b = project(box.x + box.w, box.y + box.h);
      left = Math.min(a.x, b.x); top = Math.min(a.y, b.y);
      w = Math.abs(b.x - a.x);   h = Math.abs(b.y - a.y);
    } else {
      /* the scanner opened a camera of its own: the whole frame sits in its viewfinder card */
      const src = feed();
      const vw = src.videoWidth || 1280, vh = src.videoHeight || 720;
      const r = boxOf(viewEl);
      const cw = r.width || 1, ch = r.height || 1;
      const s = Math.min(cw / vw, ch / vh);
      const dw = vw * s, dh = vh * s, ox = (cw - dw) / 2, oy = (ch - dh) / 2;
      /* the box is measured on the UNFLIPPED frame; the glass shows the flipped picture */
      left = r.left + ox + (1 - (box.x + box.w)) * dw;
      top  = r.top + oy + box.y * dh;
      w = box.w * dw; h = box.h * dh;
    }
    boxEl.hidden = false;
    boxEl.style.left   = left.toFixed(1) + 'px';
    boxEl.style.top    = top.toFixed(1) + 'px';
    boxEl.style.width  = w.toFixed(1) + 'px';
    boxEl.style.height = h.toFixed(1) + 'px';
    boxEl.classList.toggle('lock', !!locked);
  }

  /* ---------- stage 2: looking for the object ---------- */
  function beginDetect(note){
    st.mode = 'detect';
    st.scanId = null;
    detector.reset();
    cap.reset();
    boxEl.hidden = true;
    viewEl.classList.remove('model');
    if (viewer){ viewer.stop(); }
    vhostEl.hidden = true;
    setPill('looking for an object', 'busy');
    setNote(note || 'hold an object in front of the mirror');
    setProgress(0); setPct('0%');
    syncButtons();
  }

  /* ---------- stage 3: the object is held — start scanning ---------- */
  function beginScan(){
    st.mode = 'scan';
    cap.reset();
    setPill('scanning', 'ok');
    setNote('turn the object slowly and all the way round');
    setProgress(0); setPct('0 frames');
    syncButtons();
    flash('SCANNING');
  }

  /* ---------- stage 4: the frames go to the Mac ---------- */
  function finishScan(){
    if (st.mode !== 'scan') return;
    const snap = cap.finish();
    if (snap.count < 6){
      beginDetect(snap.count === 0
        ? 'nothing was captured — hold the object still until the outline locks'
        : 'only ' + snap.count + ' frames — turn it all the way round');
      return;
    }
    st.frames = snap.frames;
    build(snap.frames);
  }

  async function build(frames){
    st.mode = 'build';
    boxEl.hidden = true;
    syncButtons();
    setPill('building the model', 'busy');
    setNote('sending ' + frames.length + ' frames to the Mac…');
    setProgress(0.02); setPct('0%');

    let id;
    try { id = await startScan(frames); }
    catch (err){ return buildFailed(reconstructErrorText(err)); }
    st.scanId = id;

    const poll = async () => {
      if (!st.open || st.mode !== 'build' || st.scanId !== id) return;
      try {
        const s = await scanStatus(id);
        if (s.state === 'error') return buildFailed(s.message || 'reconstruction failed');
        if (s.state === 'done' && s.model)
          return showModel(id, s.model, frames.length);
        setPercent((s.percent || 0) / 100);
        setNote((s.stage || 'working') + '…');
      } catch (err){
        setNote(reconstructErrorText(err), true);
      }
      pollTimer = setTimeout(poll, POLL_MS);
    };
    poll();
  }

  function buildFailed(text){
    st.mode = 'failed';
    setPill('failed', 'err');
    setNote(text, true);
    setProgress(0); setPct('—');
    syncButtons();
  }

  /* ---------- stages 5 + 6: the model, and the library ---------- */
  async function showModel(id, model, frames){
    st.mode = 'view';
    st.scanId = id;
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
    setPill('model ready', 'ok');
    setNote('loading the model…');
    setPercent(1);

    try {
      const info = await viewer.load({
        objUrl: fileUrl(id, model.obj),
        texUrl: model.tex ? fileUrl(id, model.tex) : null,
      });
      setNote(info.faces + ' triangles · ' + info.verts + ' vertices · turns by itself');
      flash('MODEL READY');
      const thumb = viewer.snapshot();
      try {
        await library.putScan({
          id,
          name: scanName(),
          at: Date.now(),
          frames: frames || 0,
          faces: info.faces,
          verts: info.verts,
          model: { obj: model.obj, mtl: model.mtl || null, tex: model.tex || null },
          thumb,
        });
      } catch (e){ /* the model is on screen; a library that will not write is not fatal */ }
    } catch (err){
      setPill('model failed', 'err');
      setNote('the model could not be shown — ' + ((err && err.message) || 'unknown error'), true);
    }
  }

  function scanName(){
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return 'Scan ' + p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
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
    showModel(sc.id, sc.model, sc.frames);
  }

  async function removeRecord(sc){
    try { await library.deleteScan(sc.id); } catch (e){}
    try { await deleteScan(sc.id); } catch (e){}     // the files on the Mac go too
    flash('SCAN DELETED');
    if (st.libOpen) await paintLibrary();
    layout();
  }

  /* ---------- the loop that reads the camera ---------- */
  function loop(now){
    raf = requestAnimationFrame(loop);
    if (!st.open || !st.ready) return;
    const src = feed();
    if (!src || src.currentTime === lastT) return;
    lastT = src.currentTime;

    if (st.libOpen || st.mode === 'build' || st.mode === 'view' || st.mode === 'failed') return;

    if (st.mode === 'detect'){
      const d = detector.tick(src, now);
      paintBox(d.ok ? d.box : null, false);
      if (d.warm){ setNote('learning the room…'); return; }
      if (!d.ok){ setProgress(0); setPct('0%'); setNote('no object in view — hold one in the middle'); return; }
      const held = Math.min(1, d.stableMs / STABLE_MS);
      setPercent(held);
      const left = Math.max(0, (STABLE_MS - d.stableMs) / 1000);
      setNote(d.stableMs > 200
        ? 'hold it still — ' + left.toFixed(1) + ' s'
        : 'object found — hold it still');
      if (d.locked) beginScan();
      return;
    }

    if (st.mode === 'scan'){
      const d = detector.tick(src, now);
      paintBox(d.ok ? d.box : null, true);
      const c = cap.offer(src, d.ok ? d.box : null, now);
      setProgress(c.coverage);
      setPct(c.count + (c.count === 1 ? ' frame' : ' frames'));
      if (!d.ok) setNote('object lost — bring it back into the outline');
      else if (c.reason) setNote(c.reason);
      else setNote('turn it slowly — ' + c.count + ' frames');
      if (c.done) finishScan();
    }
  }

  /* ---------- the pinch targets SAM's hands can press ---------- */
  const T_CLOSE = { name: 'SCANNER CLOSE',  draggable: false, press(){ close(); } };
  const T_CAM   = { name: 'SCANNER CAMERA', draggable: false, press(){ cycleCamera(); } };
  const T_GO    = { name: 'SCANNER FINISH', draggable: false, press(){
    if (st.mode === 'scan') finishScan();
    else if (st.mode === 'failed' && st.frames && st.frames.length) build(st.frames);
  }};
  const T_AGAIN = { name: 'SCANNER NEW',    draggable: false, press(){ beginDetect(); } };
  const T_LIB   = { name: 'SCANNER LIBRARY', draggable: false, press(){ toggleLibrary(); } };

  function layout(){
    boxes = [];
    if (!st.open) return;
    for (const [node, item] of [[closeBtn, T_CLOSE], [goBtn, T_GO], [againBtn, T_AGAIN],
                                [camBtn, T_CAM], [libBtn, T_LIB]]){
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
  }

  /* ---------- open / close ---------- */
  function open(){
    if (st.open) return;
    st.open = true;
    el.classList.add('open');
    st.libOpen = false; libEl.hidden = true;
    st.mode = 'idle'; st.scanId = null; st.frames = [];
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
    if (pollTimer){ clearTimeout(pollTimer); pollTimer = 0; }
    if (viewer){ viewer.stop(); viewer.destroy(); viewer = null; }
    vhostEl.innerHTML = '';
    vhostEl.hidden = true;
    viewEl.classList.remove('model');
    boxEl.hidden = true;
    st.libOpen = false; libEl.hidden = true;
    st.mode = 'idle'; st.scanId = null; st.frames = [];
    dropStream();
    st.ready = false;
    boxes = []; libTargets = [];
    setProgress(0); setPct('0%');
    flash('SCANNER OFF');
  }

  /* ---------- real touch and click, for when there is a pointer ---------- */
  closeBtn.addEventListener('click', e => { e.stopPropagation(); close(); });
  camBtn.addEventListener('click',   e => { e.stopPropagation(); cycleCamera(); });
  libBtn.addEventListener('click',   e => { e.stopPropagation(); toggleLibrary(); });
  againBtn.addEventListener('click', e => { e.stopPropagation(); beginDetect(); });
  goBtn.addEventListener('click',    e => { e.stopPropagation(); T_GO.press(); });
  el.addEventListener('pointerdown', e => e.stopPropagation());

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
