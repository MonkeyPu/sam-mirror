/* SAM — Scanner, v5.0 (2026-12-20) — the scanner app is a 3D model viewer, for now a placeholder

   The iPhone 13 TrueDepth pipeline (scanner/ios/ + scanner/server.py) is paused (T14–T20, see
   the Chest: SAM Scanner Paused), so opening the SCANNER tile loads a real model instead:
   an iPhone 14 Plus (scanner/model/iphone14.glb, textures embedded in the GLB) drawn with
   three.js (vendored in vendor/three/, no CDN).

   · GRAPHICS ON  — the model as it was authored: every texture, colour, metalness and normal map,
                    lit by a studio environment (RoomEnvironment through PMREMGenerator).
   · GRAPHICS OFF — the shape alone, and see-through: a nearly clear blue glass shell under a cyan
                    blue wireframe that draws its own far side too, so the mirror shows through the
                    mesh and nothing of the textures is drawn.

   No cursor input, ever: the two buttons are pinch targets and nothing else — there is not a
   click, pointer or wheel handler in this file or in index.html's mirror.

   The model is moved with the hands: a closed PINCH spins it (horizontal travel = turn around
   the vertical axis, vertical travel = tilt), a whole FIST drags it around the screen, and a
   SECOND closed pinch makes a two-hand size — bring the hands apart to grow it, together to
   shrink it, exactly like a HUD element (the size is damped and eased). Since v5.4 the hand has
   to land ON the model: the pinch/fist point is cast onto the model's own surfaces, so a pinch
   or fist in the empty window does nothing at all. The hands arrive from
   index.html as window-space points (opts.hands), because this layer is fixed to the WINDOW
   and never turns with the mirror's #stage.

   v5.1 (2026-12-20): no black backdrop (it floats on the mirror), the pivot is the model's own
   centre, and the two-hand pinch sizes it.
   v5.2 (2026-12-21): the GRAPHICS OFF shell is see-through (SHELL_OPACITY 0.10, no depth write,
   both sides) and the wireframe draws both sides at 0.80; the click and pointerdown listeners are
   gone — the buttons are pinch targets only.
   v5.3 (2026-12-21): the movement is smoothed and keeps its momentum. The hands set a TARGET
   (want) that the model eases toward (SPIN_SMOOTH / MOVE_SMOOTH), never snapping to it; the
   hand's own speed is measured (VEL_SMOOTH), and when the pinch opens or the fist lets go that
   speed becomes a glide that friction eases out (SPIN_FRICT / THROW_FRICT, capped at SPIN_V_MAX
   and THROW_V_MAX), so letting go mid-turn or throwing it carries on. A pinch or fist that lands
   takes over from where the model is drawn.
   v5.4 (2026-12-21): the hands only react on the model itself — onModel() raycasts the pinch
   point (and the fist's palm) onto the mesh, so a pinch or fist anywhere else in the window is
   ignored; the top status bar is gone (the buttons sit at the top of the window now, the hint at
   the bottom) and the status line only appears on a real failure.
*/

import * as THREE from '../vendor/three/three.module.min.js';
import { GLTFLoader } from '../vendor/three/loaders/GLTFLoader.js';
import { RoomEnvironment } from '../vendor/three/environments/RoomEnvironment.js';

export const SCANNER_VERSION = '5.5';

// resolved from this module, not from the page: works wherever index.html is served from
const MODEL_URL   = new URL('./model/iphone14.glb', import.meta.url).href;
const ROT_YAW_K   = 0.0075;   // rad of turn per window px of horizontal hand travel
const ROT_PITCH_K = 0.0055;   // rad of tilt per window px of vertical hand travel
const PITCH_MAX   = 1.35;     // rad — the phone never turns past flat
const START_YAW   = 0.42;     // rad — it opens turned a little, so it reads as a solid at once
const START_PITCH = 0.10;
// two-hand size, the HUD's own numbers: the travel is damped, the size eases, a slipped pinch
// has a moment of grace, and the model cannot shrink to nothing or grow without end
const SCALE_DAMP   = 0.55;
const SCALE_SMOOTH = 200;     // ms
const SCALE_GRACE  = 160;     // ms
const SCALE_MIN    = 0.3;
const SCALE_MAX    = 4.0;
// v5.3: the model eases toward where the hands ask and, when a pinch opens or a fist lets go,
// the speed they gave it carries on as a glide that friction eases out — momentum is kept
const SPIN_SMOOTH = 60;       // ms — how fast the model catches up with the pinch
const MOVE_SMOOTH = 45;       // ms — the fist drag
const VEL_SMOOTH  = 70;       // ms — the hand's own speed, smoothed so one noisy frame is no throw
const SPIN_FRICT  = 420;      // ms — time constant of the spin glide after the pinch opens
const THROW_FRICT = 300;      // ms — time constant of the glide after a fist throw
const SPIN_V_MAX  = 6;        // rad/s — the fastest a flick can spin it
const THROW_V_MAX = 2500;     // px/s — the fastest it can be thrown
const SPIN_V_MIN  = 0.06;     // rad/s — under this the spin glide is over
const THROW_V_MIN = 14;       // px/s — under this the throw glide is over

const BLUE_SHELL = 0x14317A;  // the glass under the wireframe, GRAPHICS OFF
const BLUE_WIRE  = 0x69F2FF;  // SAM's own ink — the mesh lines
const SHELL_OPACITY = 0.10;   // v5.2: the mesh is see-through — the shell is only a hint of glass
const WIRE_OPACITY  = 0.80;   // the lines carry the shape, far side included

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

  const view = { yaw: START_YAW, pitch: START_PITCH, tx: 0, ty: 0, s: 1 };
  // want is where the hands ask the model to be (it eases toward it, never snaps), and glide is
  // the momentum it keeps after they let go
  const want  = { yaw: START_YAW, pitch: START_PITCH, tx: 0, ty: 0 };
  const glide = { yaw: 0, pitch: 0, tx: 0, ty: 0 };

  /* ---------- the layer */
  const root = el('div');
  root.id = 'scan5';
  root.hidden = true;

  const glCanvas = el('canvas', 'sc-gl');

  // v5.4: the top bar is gone — no "scanner · placeholder model" line. The buttons sit where it
  // was (top centre of the window), the hint sits where the buttons were (bottom), and the
  // status line is kept only for a real failure (no WebGL, the model did not load)
  const ctl = el('div', 'sc-ctl');
  const btnGfx = el('button', 'sc-btn sc-go', 'GRAPHICS · ON');
  const btnClose = el('button', 'sc-round', '✕');
  ctl.append(btnGfx, btnClose);

  const hint = el('div', 'sc-hint', 'pinch the model to spin · two hands to resize · fist to move');
  const pill = el('div', 'sc-note');

  const ver = el('div', 'sc-ver', 'v' + SCANNER_VERSION);

  root.append(glCanvas, ctl, hint, pill, ver);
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

    // v5.2: GRAPHICS OFF is a see-through mesh. The shell is a hint of glass (no depth write, so
    // the wires behind it still draw) and the wireframe draws both sides, far side included, so
    // the mirror shows through the model instead of a solid blue block hiding it.
    gl.blueMat = new THREE.MeshBasicMaterial({
      color: BLUE_SHELL, side: THREE.DoubleSide, transparent: true, opacity: SHELL_OPACITY,
      depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    gl.wireMat = new THREE.MeshBasicMaterial({
      color: BLUE_WIRE, wireframe: true, side: THREE.DoubleSide,
      transparent: true, opacity: WIRE_OPACITY, depthWrite: false,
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
      // the box centre goes to the origin of the spin group, so the model turns about its own
      // centre. Three composes T·R·S, so the translation has to carry the same k as the scale
      // (v5.1: it used to be -centre unscaled, which left the pivot off-centre — it swung round
      // a corner once it was scaled)
      fit.scale.setScalar(k);
      fit.position.copy(centre).multiplyScalar(-k);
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
    gl.spin.scale.setScalar(view.s);
    gl.root.position.set(view.tx * gl.wpp, -view.ty * gl.wpp, 0);
  }

  function clampView(o = view) {
    const mx = Math.max(0, window.innerWidth / 2 - 70);
    const my = Math.max(0, window.innerHeight / 2 - 70);
    o.tx = clamp(o.tx, -mx, mx);
    o.ty = clamp(o.ty, -my, my);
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
  // v5.2: no cursor input at all. The buttons are pinch targets (see targets() below) and carry
  // no click / pointer listeners — SAM is driven by hands and by nothing else.

  function note(msg, bad) {
    st.note = msg; st.noteBad = !!bad;
    // v5.4: nothing is written on the glass unless something is actually wrong
    if (!bad) { pill.textContent = ''; pill.classList.remove('on'); return; }
    pill.textContent = 'scanner · ' + msg;
    pill.classList.add('on');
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
    size: null,            // { i0, i1, s0, d0, ox, oy, out } while two hands size it
    spinV: { yaw: 0, pitch: 0 },   // rad/s the pinch was turning it at
    moveV: { tx: 0, ty: 0 },       // px/s the fist was dragging it at
    spinOn: false, moveOn: false,  // a hand was spinning / dragging this very frame
    t: 0,                  // the last frame's time, for the size easing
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

  // v5.4: the hands only move the model when they actually land ON it. The point is cast through
  // the camera onto the model's own surfaces (a Raycaster over the ~63k triangle mesh, run only
  // when a hand first closes), so a pinch or fist in the empty window does nothing at all
  const ray = new THREE.Raycaster();
  const ndcPt = new THREE.Vector2();
  function onModel(p) {
    if (!gl.ready || !gl.camera || !gl.parts.length) return false;
    ndcPt.set((p.x / window.innerWidth) * 2 - 1, -(p.y / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndcPt, gl.camera);
    for (const part of gl.parts) if (ray.intersectObject(part.mesh, false).length) return true;
    return false;
  }

  function track(now) {
    if (!st.open) return;
    const dt = clamp(now - (held.t || now), 8, 64);
    const secs = dt / 1000;
    held.t = now;
    const hands = handsOf() || [];
    const live = new Set(hands.map(h => h.idx));
    for (const idx of [...held.spin.keys()]) if (!live.has(idx)) held.spin.delete(idx);
    for (const idx of [...held.move.keys()]) if (!live.has(idx)) held.move.delete(idx);

    // what the hands were asking for at the top of this frame: how far they move it across the
    // frame is the speed they are giving it, and on release that speed becomes the glide
    const wasSpin = held.spinOn, wasMove = held.moveOn;
    held.spinOn = held.moveOn = false;
    const p0 = { yaw: want.yaw, pitch: want.pitch, tx: want.tx, ty: want.ty };

    // two closed pinches size it, the way the HUD elements do: the first hand holds, a second
    // closed pinch makes the distance between the two pinch points the handle (damped, eased),
    // and the model rides the point between the hands. Either hand opening drops the size and
    // leaves it where it is
    const sz = held.size;
    if (sz) {
      const a = hands.find(h => h.idx === sz.i0), b = hands.find(h => h.idx === sz.i1);
      if (a && b && a.pinch && b.pinch && !a.fist && !b.fist) {
        sz.out = 0;
        const pa = a.tips, pb = b.tips;
        const d = Math.max(24, Math.hypot(pb.x - pa.x, pb.y - pa.y));
        const wantS = clamp(sz.s0 * Math.pow(d / sz.d0, SCALE_DAMP), SCALE_MIN, SCALE_MAX);
        view.s += (wantS - view.s) * Math.min(1, dt / SCALE_SMOOTH);
        want.tx = (pa.x + pb.x) / 2 - window.innerWidth  / 2 + sz.ox;
        want.ty = (pa.y + pb.y) / 2 - window.innerHeight / 2 + sz.oy;
        clampView(want);
      } else {
        sz.out += dt;
        if (sz.out >= SCALE_GRACE) {
          held.size = null;
          // a hand still pinching spins again from where it is — no jump in the yaw
          for (const h of hands)
            if (h.pinch && !h.fist) {
              held.spin.set(h.idx, { btn: false, x: h.tips.x, y: h.tips.y,
                                     yaw: view.yaw, pitch: view.pitch });
              want.yaw = view.yaw; want.pitch = view.pitch;
              glide.yaw = glide.pitch = 0;
              held.spinV.yaw = held.spinV.pitch = 0;
            }
        }
      }
    }

    for (const h of hands) {
      if (held.size) continue;                   // both hands are taken by the size
      if (h.fist) {                              // a whole fist drags the model around the screen
        held.spin.delete(h.idx);
        const m = held.move.get(h.idx);
        if (!m) {
          // v5.4: the fist has to land on the model — closed in the empty window it drags nothing
          if (onModel(h.palm)) {
            held.move.set(h.idx, { x: h.palm.x, y: h.palm.y, tx: want.tx, ty: want.ty });
            want.yaw = view.yaw; want.pitch = view.pitch;   // the fist takes it from where it is
            glide.yaw = glide.pitch = 0;
            held.spinV.yaw = held.spinV.pitch = 0;
            held.moveV.tx = held.moveV.ty = 0;
          } else {
            held.move.set(h.idx, { off: true });
          }
        } else if (!m.off) {
          want.tx = m.tx + (h.palm.x - m.x);
          want.ty = m.ty + (h.palm.y - m.y);
          clampView(want);
          held.moveOn = true;
        }
        continue;
      }
      held.move.delete(h.idx);

      if (!h.pinch) { held.spin.delete(h.idx); continue; }
      const g = held.spin.get(h.idx);
      if (!g) {
        // a second closed pinch while the first holds the model sizes it; a pinch that lands on
        // a button presses it; a pinch anywhere else in the window does nothing (v5.4) — only a
        // pinch that lands ON the model grabs it
        const onBtn = overButton(h.tips);
        const grab  = !onBtn && onModel(h.tips);
        if (grab) {
          for (const [j, o] of held.spin) {
            if (j === h.idx || o.btn) continue;
            const first = hands.find(t => t.idx === j);
            if (!first || !first.pinch || first.fist) continue;
            const mx = (h.tips.x + first.tips.x) / 2 - window.innerWidth  / 2;
            const my = (h.tips.y + first.tips.y) / 2 - window.innerHeight / 2;
            held.size = { i0: j, i1: h.idx, s0: view.s, out: 0,
                          d0: Math.max(24, Math.hypot(h.tips.x - first.tips.x, h.tips.y - first.tips.y)),
                          ox: want.tx - mx, oy: want.ty - my };
            // sizing settles the spin where it is: the resize is the only thing moving it now
            want.yaw = view.yaw; want.pitch = view.pitch;
            glide.yaw = glide.pitch = glide.tx = glide.ty = 0;
            held.spinV.yaw = held.spinV.pitch = 0;
            held.spin.delete(h.idx);
            break;
          }
        }
        if (held.size) continue;
        held.spin.set(h.idx, { btn: !grab, x: h.tips.x, y: h.tips.y,
                               yaw: view.yaw, pitch: view.pitch });
        if (!grab) continue;   // off the model: ignored for as long as that pinch is held
        // the hand takes over from where the model is drawn — no glide left behind it and no
        // catch-up, so the turn starts from the yaw on screen
        want.yaw = view.yaw; want.pitch = view.pitch;
        glide.yaw = glide.pitch = glide.tx = glide.ty = 0;
        held.spinV.yaw = held.spinV.pitch = 0;
        continue;
      }
      if (g.btn) continue;
      want.yaw = g.yaw + (h.tips.x - g.x) * ROT_YAW_K;
      want.pitch = clamp(g.pitch + (h.tips.y - g.y) * ROT_PITCH_K, -PITCH_MAX, PITCH_MAX);
      held.spinOn = true;
    }

    // ---- the hand's speed: how fast it was moving what it holds, smoothed over a few frames so
    // one noisy detection is not read as a flick
    const kv = Math.min(1, dt / VEL_SMOOTH);
    if (held.spinOn) {
      held.spinV.yaw   += ((want.yaw   - p0.yaw)   / secs - held.spinV.yaw)   * kv;
      held.spinV.pitch += ((want.pitch - p0.pitch) / secs - held.spinV.pitch) * kv;
    } else if (wasSpin) {               // the pinch opened mid-turn: its speed carries on
      glide.yaw   = clamp(held.spinV.yaw,   -SPIN_V_MAX, SPIN_V_MAX);
      glide.pitch = clamp(held.spinV.pitch, -SPIN_V_MAX, SPIN_V_MAX);
      held.spinV.yaw = held.spinV.pitch = 0;
    }
    if (held.moveOn) {
      held.moveV.tx += ((want.tx - p0.tx) / secs - held.moveV.tx) * kv;
      held.moveV.ty += ((want.ty - p0.ty) / secs - held.moveV.ty) * kv;
    } else if (wasMove) {               // the fist opened mid-drag: the model is thrown
      glide.tx = clamp(held.moveV.tx, -THROW_V_MAX, THROW_V_MAX);
      glide.ty = clamp(held.moveV.ty, -THROW_V_MAX, THROW_V_MAX);
      held.moveV.tx = held.moveV.ty = 0;
    }

    // ---- the glide: momentum keeps moving the target on, and friction eases it out
    if (glide.yaw || glide.pitch) {
      want.yaw   += glide.yaw * secs;
      want.pitch  = clamp(want.pitch + glide.pitch * secs, -PITCH_MAX, PITCH_MAX);
      if (Math.abs(want.pitch) >= PITCH_MAX - 1e-4) glide.pitch = 0;
      const f = Math.exp(-dt / SPIN_FRICT);
      glide.yaw *= f; glide.pitch *= f;
      if (Math.abs(glide.yaw)   < SPIN_V_MIN) glide.yaw = 0;
      if (Math.abs(glide.pitch) < SPIN_V_MIN) glide.pitch = 0;
    }
    if (glide.tx || glide.ty) {
      want.tx += glide.tx * secs;
      want.ty += glide.ty * secs;
      clampView(want);
      const f = Math.exp(-dt / THROW_FRICT);
      glide.tx *= f; glide.ty *= f;
      if (Math.abs(glide.tx) < THROW_V_MIN) glide.tx = 0;
      if (Math.abs(glide.ty) < THROW_V_MIN) glide.ty = 0;
    }

    // ---- the ease: the model always travels toward its target, it never snaps to it
    const eS = Math.min(1, dt / SPIN_SMOOTH), eM = Math.min(1, dt / MOVE_SMOOTH);
    view.yaw   += (want.yaw   - view.yaw)   * eS;
    view.pitch += (want.pitch - view.pitch) * eS;
    view.tx    += (want.tx    - view.tx)    * eM;
    view.ty    += (want.ty    - view.ty)    * eM;
    clampView();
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
    held.size = null;
    held.spinV.yaw = held.spinV.pitch = 0;
    held.moveV.tx = held.moveV.ty = 0;
    held.spinOn = held.moveOn = false;
    glide.yaw = glide.pitch = glide.tx = glide.ty = 0;
    want.yaw = view.yaw; want.pitch = view.pitch; want.tx = view.tx; want.ty = view.ty;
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
