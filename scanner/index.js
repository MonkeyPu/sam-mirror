/* SAM — Scanner (stage 1: the camera interface)

   The app is opened from the SCANNER tile in the app library. It is its own module so the
   scanning loop, the photogrammetry and the 3D viewer can be added (and changed) without
   touching index.html again:

     stage 1  this file + camera.js — live feed, scan window, status, progress, camera choice
     stage 2  detect.js   — the central object, its boundary, stable frames
     stage 3  capture.js  — frames on rotation, blur/redundancy rejection, coverage
     stage 4  reconstruct.js — COLMAP on the Mac (sparse → dense → mesh → texture)
     stage 5  viewer.js   — Three.js: drag to rotate, pinch / scroll to zoom, reset, fullscreen
     stage 6  library.js  — the saved scans (thumbnail, model, date, name) in IndexedDB

   What this stage really does: it opens a camera, shows the feed unflipped, draws the
   central scanning window, reports the live resolution and camera, lets the camera be
   switched, and reports camera problems in words. It does NOT detect an object, capture
   frames or build a model — the START button stays disabled and the status line says why,
   rather than pretending to scan. */

import { listCameras, openCamera, stopStream, trackInfo, cameraErrorText } from './camera.js';

export function createScanner(opts = {}){
  const stage = opts.stage;
  const boxOf = opts.boxOf || (el => { const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height }; });
  const flash = opts.flash || (() => {});
  const mirrorStream = opts.mirrorStream || (() => null);
  if (!stage) throw new Error('createScanner needs the #stage element');

  /* ---------- the card ---------- */
  const el = document.createElement('div');
  el.id = 'scan';
  el.innerHTML = `
    <div class="sc-top">
      <span class="sc-title">Scanner</span>
      <span class="sc-pill" data-sc="pill">starting camera…</span>
      <button class="sc-round" data-sc="close" title="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
             stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
    <div class="sc-view">
      <video data-sc="video" playsinline muted autoplay></video>
      <div class="sc-area" data-sc="area">
        <i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i>
      </div>
      <div class="sc-reticle"></div>
      <div class="sc-box" data-sc="box" hidden></div>
    </div>
    <div class="sc-prog"><i data-sc="bar"></i></div>
    <div class="sc-foot">
      <span class="sc-pct" data-sc="pct">0%</span>
      <span class="sc-note" data-sc="note">no camera yet</span>
    </div>
    <div class="sc-ctl">
      <button class="sc-btn sc-go" data-sc="go" disabled>Start scanning</button>
      <button class="sc-btn" data-sc="cam" hidden>Camera</button>
    </div>`;
  stage.appendChild(el);

  const q = n => el.querySelector('[data-sc="' + n + '"]');
  const videoEl = q('video'), boxEl = q('box'), barEl = q('bar');
  const pctEl = q('pct'), noteEl = q('note'), pillEl = q('pill');
  const goBtn = q('go'), camBtn = q('cam'), closeBtn = q('close');

  const st = {
    open: false,
    devices: [],        // [{id, label}]
    deviceId: null,     // the camera we asked for (null = whatever the system gives)
    stream: null,
    own: false,         // true when we opened the stream and must stop it on close
    ready: false,
    progress: 0,
  };

  /* ---------- small painters ---------- */
  function setPill(text, kind){
    if (pillEl.textContent !== text) pillEl.textContent = text;
    pillEl.className = 'sc-pill' + (kind ? ' ' + kind : '');
  }
  function setNote(text, bad){
    noteEl.textContent = text;
    noteEl.classList.toggle('bad', !!bad);
  }
  function setProgress(p){
    st.progress = Math.max(0, Math.min(1, p));
    barEl.style.width = (st.progress * 100).toFixed(1) + '%';
    pctEl.textContent = Math.round(st.progress * 100) + '%';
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
    const info = trackInfo(st.stream);
    const d = deviceEntry();
    const res = info.width && info.height ? info.width + '×' + info.height : '';
    if (st.ready){
      setPill('camera live', 'ok');
      setNote((res ? res + ' · ' : '') + d.name +
              ' · object detection and capture are not built yet');
    }
    camBtn.hidden = d.count < 2;
    camBtn.textContent = d.count > 1
      ? 'Camera ' + (d.index >= 0 ? d.index + 1 : d.count) + '/' + d.count + ' · ' + d.name
      : 'Camera';
    layout();
  }

  /* ---------- the camera ---------- */
  function dropStream(){
    if (st.own && st.stream) stopStream(st.stream);
    st.stream = null; st.own = false;
    try { videoEl.srcObject = null; } catch (e){}
  }

  async function startCamera(deviceId){
    setPill('starting camera…', 'busy');
    setNote('');
    dropStream();
    st.ready = false;

    // SAM already holds a camera for the mirror. When the scanner wants that same one, the
    // stream is shared instead of opening the device a second time — which is what iOS
    // Safari makes awkward for a camera that is already in use.
    const mirror = mirrorStream();
    const mirrorId = mirror ? trackInfo(mirror).deviceId : null;
    const wantsMirror = mirror && (!deviceId || deviceId === mirrorId);

    try {
      if (wantsMirror){
        st.stream = mirror; st.own = false; st.deviceId = mirrorId || deviceId || null;
      } else {
        const s = await openCamera(deviceId || st.deviceId || null);
        st.stream = s; st.own = true;
        st.deviceId = trackInfo(s).deviceId || deviceId || null;
      }
      videoEl.srcObject = st.stream;
      try { await videoEl.play(); } catch (e){ /* autoplay refusal just leaves a still frame */ }
      st.ready = true;
      st.devices = await listCameras();       // labels arrive with the permission
      paintCamera();
    } catch (err){
      st.ready = false;
      st.stream = null;
      try { videoEl.srcObject = null; } catch (e){}
      setPill('camera error', 'err');
      setNote(cameraErrorText(err), true);
      camBtn.hidden = true;
      layout();
    }
  }

  function cycleCamera(){
    if (st.devices.length < 2) return;
    const cur = st.deviceId;
    const i = st.devices.findIndex(d => d.id === cur);
    const next = st.devices[(i + 1) % st.devices.length];
    st.deviceId = next.id;
    flash('CAMERA ' + (i === -1 ? 1 : ((i + 1) % st.devices.length) + 1));
    startCamera(next.id).then(layout);
  }

  /* ---------- the pinch targets SAM's hands can press ---------- */
  const T_CLOSE = { name: 'SCANNER CLOSE',  draggable: false, press(){ close(); } };
  const T_CAM   = { name: 'SCANNER CAMERA', draggable: false, press(){ cycleCamera(); } };
  let boxes = [];

  function layout(){
    boxes = [];
    if (!st.open) return;
    // the START control joins this list in stage 3, once there is a capture loop to stop
    for (const [node, item] of [[closeBtn, T_CLOSE], [camBtn, T_CAM]]){
      if (!node || node.hidden) continue;
      const b = boxOf(node);
      boxes.push({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                   rw: Math.max(12, b.width / 2), rh: Math.max(10, b.height / 2), item });
    }
  }

  /* ---------- open / close ---------- */
  function open(){
    if (st.open) return;
    st.open = true;
    el.classList.add('open');
    setProgress(0);
    setPill('starting camera…', 'busy');
    setNote('');
    layout();
    startCamera(st.deviceId).then(layout);
    flash('SCANNER');
  }

  function close(){
    if (!st.open) return;
    st.open = false;
    el.classList.remove('open');
    dropStream();
    st.ready = false;
    boxes = [];
    setProgress(0);
    flash('SCANNER OFF');
  }

  /* ---------- real touch and click on the card's own buttons ---------- */
  closeBtn.addEventListener('click', e => { e.stopPropagation(); close(); });
  camBtn.addEventListener('click',   e => { e.stopPropagation(); cycleCamera(); });
  el.addEventListener('pointerdown', e => e.stopPropagation());

  // the card may change size (a longer camera name) — its pinch boxes follow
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
    /* stage 2/3 will light the START control; nothing calls this yet */
    enableStart(on){ goBtn.disabled = !on; layout(); },
  };
}
