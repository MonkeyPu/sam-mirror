/* SAM — Scanner, v5.0 (2026-12-20) — the scanner app is a 3D model viewer, for now a placeholder

   The iPhone 13 TrueDepth pipeline (scanner/ios/ + scanner/server.py) is paused (T14–T20, see
   the Chest: SAM Scanner Paused), so opening the SCANNER tile loads a real model instead:
   an iPhone 14 Plus (scanner/model/iphone14.glb, textures embedded in the GLB) drawn with
   three.js (vendored in vendor/three/, no CDN).

   · GRAPHICS ON  — the model as it was authored: every texture, colour, metalness and normal map,
                    lit by a studio environment (RoomEnvironment through PMREMGenerator).
   · GRAPHICS OFF — the shape alone: a solid blue shell under a cyan blue wireframe, so the mesh
                    reads as a mesh and nothing of the textures is drawn.

   The model is moved with the hands: a closed PINCH spins it (horizontal travel = turn around
   the vertical axis, vertical travel = tilt), a whole FIST drags it around the screen. The hands
   arrive from index.html as window-space points (opts.hands), because this layer is fixed to the
   WINDOW and never turns with the mirror's #stage.
*/

import * as THREE from '../vendor/three/three.module.min.js';
import { GLTFLoader } from '../vendor/three/loaders/GLTFLoader.js';
import { RoomEnvironment } from '../vendor/three/environments/RoomEnvironment.js';

export const SCANNER_VERSION = '5.0';

// resolved from this module, not from the page: works wherever index.html is served from
const MODEL_URL   = new URL('./model/iphone14.glb', import.meta.url).href;
const ROT_YAW_K   = 0.0075;   // rad of turn per window px of horizontal hand travel
const ROT_PITCH_K = 0.0055;   // rad of tilt per window px of vertical hand travel
const PITCH_MAX   = 1.35;     // rad — the phone never turns past flat
const START_YAW   = 0.42;     // rad — it opens turned a little, so it reads as a solid at once
const START_PITCH = 0.10;

const BLUE_SHELL = 0x14317A;  // the solid under the wireframe, GRAPHICS OFF
const BLUE_WIRE  = 0x69F2FF;  // SAM's own ink — the mesh lines

/* ------------------------------------------------------------------ small helpers */
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;

/* ------------------------------------------------------------------ the app */
export function createScanner(opts = {}) {
  const stage = opts.stage;
  const flash = opts.flash || (() => {});
  const handsOf = opts.hands || (() => []);

  const st = {
    open: false,
    gfx: true,             // GRAPHICS: on = textures and colours, off = the blue mesh
    note: '',
    noteBad: false,
  };

  const view = { yaw: START_YAW, pitch: START_PITCH, tx: 0, ty: 0 };

  /* ---------- the layer */
  const root = el('div');
  root.id = 'scan5';
  root.hidden = true;

  const glCanvas = el('canvas', 'sc-gl');

  const bar = el('div', 'sc-bar');
  const pill = el('span', 'sc-pill', 'scanner · placeholder model');
  const hint = el('span', 'sc-hint', 'pinch to spin · fist to move');
  bar.append(pill, hint);

  const ctl = el('div', 'sc-ctl');
  const btnGfx = el('button', 'sc-btn sc-go', 'GRAPHICS · ON');
  const btnClose = el('button', 'sc-round', '✕');
  ctl.append(btnGfx, btnClose);

  const ver = el('div', 'sc-ver', 'v' + SCANNER_VERSION);

  root.append(glCanvas, bar, ctl, ver);
  document.body.append(root);

  /* ---------- three.js: built once, the first time the app opens */
  const gl = {
    loading: false, ready: false,
    renderer: null, scene: null, camera: null,
    root: null,               // moves the model around the screen
    spin: null,               // turns it
    parts: [],                // { mesh, wire, mat } for the GRAPHICS toggle
    blueMat: null, wireMat: null,
    wpp: 0.003,               // world units per window px, at the model's depth
    dist: 4.4,
    raf: 0,
  };

  function buildGL() {
    try {
      gl.renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true,
                                              powerPreference: 'high-performance' });
    } catch (err) {
      note('no WebGL on this device', true);
      return false;
    }
    gl.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    gl.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    gl.renderer.toneMappingExposure = 1.05;
    gl.renderer.outputColorSpace = THREE.SRGBColorSpace;
    gl.renderer.setClearColor(0x000000, 0);

    gl.scene = new THREE.Scene();
    gl.camera = new THREE.PerspectiveCamera(32, 1, 0.01, 100);

    // a studio to reflect: the phone is mostly polished metal and glass, which read as black
    // without something to reflect
    const pmrem = new THREE.PMREMGenerator(gl.renderer);
    gl.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    gl.root = new THREE.Group();
    gl.spin = new THREE.Group();
    gl.spin.rotation.order = 'YXZ';
    gl.root.add(gl.spin);
    gl.scene.add(gl.root);

    gl.blueMat = new THREE.MeshBasicMaterial({
      color: BLUE_SHELL, side: THREE.FrontSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    gl.wireMat = new THREE.MeshBasicMaterial({
      color: BLUE_WIRE, wireframe: true, transparent: true, opacity: 0.55, depthWrite: false,
    });

    gl.ready = true;
    return true;
  }

  function loadModel() {
    if (gl.loading || (gl.ready && gl.spin.children.length)) return;
    if (!gl.ready && !buildGL()) return;
    gl.loading = true;
    note('loading model…');
    new GLTFLoader().load(MODEL_URL, (gltf) => {
      gl.loading = false;
      const model = gltf.scene;
      model.updateMatrixWorld(true);

      // centre the model on the origin and give it a known size (largest side = 2 units)
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const centre = box.getCenter(new THREE.Vector3());
      const k = 2 / Math.max(size.x, size.y, size.z, 1e-6);
      const fit = new THREE.Group();
      fit.add(model);
      fit.position.copy(centre).multiplyScalar(-1);
      fit.scale.setScalar(k);
      gl.spin.add(fit);
      gl.radius = size.length() / 2 * k;

      // one wireframe twin per surface, hidden until GRAPHICS goes off. The surfaces are listed
      // first: a wire added mid-walk would be walked too, and grow a wire of its own
      const surf = [];
      model.traverse(o => { if (o.isMesh) surf.push(o); });
      gl.parts.length = 0;
      for (const o of surf) {
        const wire = new THREE.Mesh(o.geometry, gl.wireMat);
        wire.visible = false;
        wire.frustumCulled = false;
        o.add(wire);
        gl.parts.push({ mesh: o, wire, mat: o.material });
      }
      applyGraphics();
      applyView();
      fitGL();
      note('');
      if (st.open) startLoop();
    }, undefined, () => {
      gl.loading = false;
      note('the model did not load — scanner/model/iphone14.glb is missing', true);
    });
  }

  /* ---------- fitting the camera to the window */
  function fitGL() {
    if (!gl.ready) return;
    const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
    gl.renderer.setSize(w, h, false);
    gl.camera.aspect = w / h;
    const halfV = Math.tan(gl.camera.fov * Math.PI / 360);
    const halfTight = Math.min(halfV, halfV * gl.camera.aspect);   // the tighter of the two axes
    gl.dist = (gl.radius || 1.2) / Math.max(0.05, halfTight) * 1.12;
    gl.camera.position.set(0, 0, gl.dist);
    gl.camera.lookAt(0, 0, 0);
    gl.camera.updateProjectionMatrix();
    gl.wpp = (2 * gl.dist * halfV) / h;      // world units per window pixel at the model's depth
    gl.shown = w + 'x' + h;
    applyView();
  }

  /* ---------- the view: the spin and the offset the hands set */
  function applyView() {
    if (!gl.ready) return;
    gl.spin.rotation.y = view.yaw;
    gl.spin.rotation.x = clamp(view.pitch, -PITCH_MAX, PITCH_MAX);
    gl.root.position.set(view.tx * gl.wpp, -view.ty * gl.wpp, 0);
  }

  function clampView() {
    const mx = Math.max(0, window.innerWidth / 2 - 70);
    const my = Math.max(0, window.innerHeight / 2 - 70);
    view.tx = clamp(view.tx, -mx, mx);
    view.ty = clamp(view.ty, -my, my);
  }

  /* ---------- GRAPHICS: textures and colours, or the blue mesh */
  function applyGraphics() {
    for (const p of gl.parts) {
      p.mesh.material = st.gfx ? p.mat : gl.blueMat;
      p.wire.visible = !st.gfx;
    }
    btnGfx.textContent = st.gfx ? 'GRAPHICS · ON' : 'GRAPHICS · OFF';
  }
  function toggleGraphics() {
    st.gfx = !st.gfx;
    applyGraphics();
  }
  btnGfx.addEventListener('click', (e) => { e.stopPropagation(); toggleGraphics(); });
  btnClose.addEventListener('click', (e) => { e.stopPropagation(); close(); });
  root.addEventListener('pointerdown', (e) => e.stopPropagation());

  function note(msg, bad) {
    st.note = msg; st.noteBad = !!bad;
    if (!msg){ pill.textContent = 'scanner · placeholder model'; pill.classList.remove('bad'); return; }
    pill.textContent = 'scanner · ' + msg;
    pill.classList.toggle('bad', !!bad);
  }

  /* ---------- the render loop, while the app is open */
  function startLoop() {
    if (gl.raf || !gl.ready) return;
    const step = () => {
      gl.raf = requestAnimationFrame(step);
      if (!st.open) return;
      const size = window.innerWidth + 'x' + window.innerHeight;
      if (size !== gl.shown) fitGL();
      gl.renderer.render(gl.scene, gl.camera);
    };
    gl.raf = requestAnimationFrame(step);
  }
  function stopLoop() { cancelAnimationFrame(gl.raf); gl.raf = 0; }
  window.addEventListener('resize', () => { if (st.open) fitGL(); }, { passive: true });

  /* ---------- the hands: a pinch spins, a fist moves --------------------------------
     the points arrive in WINDOW pixels (opts.hands), the same space as this layer */
  const held = {
    spin: new Map(),       // track idx -> { x, y, yaw, pitch } where the pinch landed
    move: new Map(),       // track idx -> { x, y, tx, ty } where the fist closed
  };

  function overButton(tips) {
    const pad = 8;
    for (const b of [btnGfx, btnClose]) {
      const r = b.getBoundingClientRect();
      for (const p of [tips.a, tips.b]) {
        if (p.x >= r.left - pad && p.x <= r.right + pad &&
            p.y >= r.top - pad && p.y <= r.bottom + pad) return true;
      }
    }
    return false;
  }

  function track(now) {
    if (!st.open) return;
    const hands = handsOf() || [];
    const live = new Set(hands.map(h => h.idx));
    for (const idx of [...held.spin.keys()]) if (!live.has(idx)) held.spin.delete(idx);
    for (const idx of [...held.move.keys()]) if (!live.has(idx)) held.move.delete(idx);

    for (const h of hands) {
      if (h.fist) {                              // a whole fist drags the model around the screen
        held.spin.delete(h.idx);
        const m = held.move.get(h.idx);
        if (!m) held.move.set(h.idx, { x: h.palm.x, y: h.palm.y, tx: view.tx, ty: view.ty });
        else {
          view.tx = m.tx + (h.palm.x - m.x);
          view.ty = m.ty + (h.palm.y - m.y);
          clampView();
        }
        continue;
      }
      held.move.delete(h.idx);

      if (!h.pinch) { held.spin.delete(h.idx); continue; }
      const g = held.spin.get(h.idx);
      if (!g) {                                  // a pinch that lands on a button presses it and spins nothing
        held.spin.set(h.idx, { btn: overButton(h.tips), x: h.tips.x, y: h.tips.y,
                               yaw: view.yaw, pitch: view.pitch });
        continue;
      }
      if (g.btn) continue;
      view.yaw = g.yaw + (h.tips.x - g.x) * ROT_YAW_K;
      view.pitch = clamp(g.pitch + (h.tips.y - g.y) * ROT_PITCH_K, -PITCH_MAX, PITCH_MAX);
    }
    applyView();
  }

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
    add(btnGfx,   { name: 'SCANNER: GRAPHICS', draggable: false, press(){ toggleGraphics(); } });
    add(btnClose, { name: 'SCANNER: CLOSE',    draggable: false, press(){ close(); } });
    return out;
  }

  /* ---------- open / close */
  function open() {
    if (st.open) return;
    st.open = true;
    root.hidden = false;
    fitGL();
    loadModel();
    startLoop();
    flash('SCANNER');
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    root.hidden = true;
    stopLoop();
    held.spin.clear();
    held.move.clear();
    flash('SCANNER OFF');
  }

  return {
    el: root,
    open, close,
    layout() {},
    targets, track,
    get isOpen() { return st.open; },
    get graphics() { return st.gfx; },
    _st: st, _gl: gl, _view: view,
  };
}
