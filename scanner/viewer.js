/* SAM — Scanner · model viewer (stage 5)

   A small WebGL viewer for the OBJ + MTL + texture COLMAP writes. It is deliberately not
   Three.js: the mirror runs with no internet and a 600 kB library is a lot to carry for one
   textured mesh. What it needs is an orbit camera, a texture and a headlight — that is
   all this is.

   The model turns by itself (the mirror is touched with pinches, not with a cursor), and
   nudge()/zoom()/reset() let the scanner's own pinch buttons move it.
*/

const FOV   = 40 * Math.PI / 180;
const DIST  = 2.35;          // camera distance at zoom 1, for a model normalised to ±0.5
const SPIN  = 0.5;           // rad/s of the idle turn

/* ---------- small 4×4 helpers (column-major, as WebGL wants them) ---------- */
function perspective(aspect, near, far){
  const f = 1 / Math.tan(FOV / 2), nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}
function multiply(a, b){
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
                     a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function modelView(yaw, pitch, dist, scale){
  const cy = Math.cos(yaw),  sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const R00 = cy,      R01 = 0,  R02 = sy;
  const R10 = sp * sy, R11 = cp, R12 = -sp * cy;
  const R20 = -cp * sy, R21 = sp, R22 = cp * cy;
  const s = scale;
  return new Float32Array([
    R00 * s, R10 * s, R20 * s, 0,
    R01 * s, R11 * s, R21 * s, 0,
    R02 * s, R12 * s, R22 * s, 0,
    0, 0, -dist, 1,
  ]);
}

/* ---------- OBJ → one interleaved triangle buffer (pos3 · nrm3 · uv2) ---------- */
function parseOBJ(text){
  const V = [], T = [], tri = [];
  for (const raw of text.split('\n')){
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const p = line.split(/\s+/);
    if (p[0] === 'v'){
      V.push(+p[1], +p[2], +p[3]);
    } else if (p[0] === 'vt'){
      T.push(+p[1], +p[2]);
    } else if (p[0] === 'f'){
      const idx = [];
      for (let i = 1; i < p.length; i++){
        const q = p[i].split('/');
        const vi = parseInt(q[0], 10);
        if (!isFinite(vi)) continue;
        const ti = q.length > 1 && q[1] ? parseInt(q[1], 10) : NaN;
        idx.push([vi > 0 ? vi - 1 : (V.length / 3) + vi,
                  isFinite(ti) ? (ti > 0 ? ti - 1 : (T.length / 2) + ti) : -1]);
      }
      for (let i = 1; i + 1 < idx.length; i++) tri.push(idx[0], idx[i], idx[i + 1]);
    }
  }
  const verts = V.length / 3;
  if (!verts || !tri.length) return null;

  /* fit the model into a ±0.5 box so every scan lands at the same size in the viewer */
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0; i < V.length; i += 3){
    if (V[i]     < minx) minx = V[i];     if (V[i]     > maxx) maxx = V[i];
    if (V[i + 1] < miny) miny = V[i + 1]; if (V[i + 1] > maxy) maxy = V[i + 1];
    if (V[i + 2] < minz) minz = V[i + 2]; if (V[i + 2] > maxz) maxz = V[i + 2];
  }
  const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2, cz = (minz + maxz) / 2;
  const extent = Math.max(maxx - minx, maxy - miny, maxz - minz) || 1;
  const k = 1 / extent;

  const data = new Float32Array(tri.length * 8);
  let o = 0;
  for (const [vi, ti] of tri){
    const ax = (V[vi * 3] - cx) * k, ay = (V[vi * 3 + 1] - cy) * k, az = (V[vi * 3 + 2] - cz) * k;
    data[o++] = ax; data[o++] = ay; data[o++] = az;
    data[o++] = 0;  data[o++] = 0;  data[o++] = 1;              // patched below
    data[o++] = ti >= 0 ? T[ti * 2]     : 0;
    data[o++] = ti >= 0 ? 1 - T[ti * 2 + 1] : 0;
  }
  /* flat normals, one per triangle */
  for (let t = 0; t < data.length; t += 24){
    const ax = data[t + 8],  ay = data[t + 9],  az = data[t + 10];
    const bx = data[t + 16], by = data[t + 17], bz = data[t + 18];
    const cx2 = data[t],     cy2 = data[t + 1], cz2 = data[t + 2];
    const ux = cx2 - ax, uy = cy2 - ay, uz = cz2 - az;
    const vx = bx - ax,  vy = by - ay,  vz = bz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (let i = 0; i < 3; i++){
      data[t + i * 8 + 3] = nx;
      data[t + i * 8 + 4] = ny;
      data[t + i * 8 + 5] = nz;
    }
  }
  return { data, count: tri.length, verts, faces: tri.length / 3 };
}

const VS = `
attribute vec3 aPos; attribute vec3 aNrm; attribute vec2 aUv;
uniform mat4 uMV, uP;
varying vec3 vN; varying vec2 vUv;
void main(){
  vN = mat3(uMV) * aNrm;
  vUv = aUv;
  gl_Position = uP * uMV * vec4(aPos, 1.0);
}`;
const FS = `
precision mediump float;
uniform sampler2D uTex; uniform float uHasTex;
varying vec3 vN; varying vec2 vUv;
void main(){
  vec3 n = normalize(vN);
  vec3 l = normalize(vec3(0.35, 0.65, 1.0));
  float d = max(dot(n, l), 0.0);
  float back = max(dot(-n, l), 0.0) * 0.25;
  float shade = 0.34 + 0.72 * d + back;
  vec3 c = uHasTex > 0.5 ? texture2D(uTex, vUv).rgb : vec3(0.72, 0.78, 0.84);
  gl_FragColor = vec4(c * shade, 1.0);
}`;

function shader(gl, type, src){
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
    throw new Error('shader: ' + gl.getShaderInfoLog(s));
  return s;
}

export function createViewer(host){
  const cv = document.createElement('canvas');
  cv.className = 'sc-canvas';
  host.appendChild(cv);
  const gl = cv.getContext('webgl', { antialias: true, alpha: true, preserveDrawingBuffer: true }) ||
             cv.getContext('experimental-webgl');
  if (!gl) return { ok: false, why: 'this browser has no WebGL, so the model cannot be shown' };

  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    return { ok: false, why: 'the viewer shader would not build' };
  gl.useProgram(prog);

  const loc = {
    pos: gl.getAttribLocation(prog, 'aPos'),
    nrm: gl.getAttribLocation(prog, 'aNrm'),
    uv:  gl.getAttribLocation(prog, 'aUv'),
    mv:  gl.getUniformLocation(prog, 'uMV'),
    p:   gl.getUniformLocation(prog, 'uP'),
    tex: gl.getUniformLocation(prog, 'uTex'),
    has: gl.getUniformLocation(prog, 'uHasTex'),
  };

  const buf = gl.createBuffer();
  const tex = gl.createTexture();
  let texture = null, triangles = 0, verts = 0, faces = 0;
  let yaw = 0.6, pitch = 0.35, zoom = 1, spin = true;
  let running = false, raf = 0, last = 0, alive = true;

  function sizeCanvas(){
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(host.clientWidth * dpr));
    const h = Math.max(1, Math.round(host.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h){ cv.width = w; cv.height = h; }
    gl.viewport(0, 0, cv.width, cv.height);
  }

  async function loadTexture(url){
    if (!url) return null;
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function draw(){
    sizeCanvas();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!triangles) return;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    const aspect = cv.width / Math.max(1, cv.height);
    const mv = modelView(yaw, pitch, DIST / zoom, 1);
    const per = perspective(aspect, 0.05, 40);

    gl.uniformMatrix4fv(loc.mv, false, mv);
    gl.uniformMatrix4fv(loc.p, false, per);

    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = 8 * 4;
    gl.enableVertexAttribArray(loc.pos);
    gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc.nrm);
    gl.vertexAttribPointer(loc.nrm, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(loc.uv);
    gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, stride, 24);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc.tex, 0);
    gl.uniform1f(loc.has, texture ? 1 : 0);

    gl.drawArrays(gl.TRIANGLES, 0, triangles);
  }

  function loop(now){
    if (!alive || !running) return;
    raf = requestAnimationFrame(loop);
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    if (spin) yaw += dt * SPIN;
    draw();
  }

  function start(){
    if (running || !alive) return;
    running = true; last = 0;
    raf = requestAnimationFrame(loop);
  }
  function stop(){ running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }

  async function load({ objUrl, texUrl }){
    const r = await fetch(objUrl, { cache: 'no-store' });
    if (!r.ok) throw new Error('the model file could not be read (' + r.status + ')');
    const mesh = parseOBJ(await r.text());
    if (!mesh) throw new Error('the model file holds no triangles');
    triangles = mesh.count; verts = mesh.verts; faces = mesh.faces;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);

    const img = await loadTexture(texUrl);
    texture = null;
    if (img){
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      const pot = (img.width & (img.width - 1)) === 0 && (img.height & (img.height - 1)) === 0;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, pot ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (pot) gl.generateMipmap(gl.TEXTURE_2D);
      texture = img;
    }
    yaw = 0.6; pitch = 0.35; zoom = 1;
    draw();
    start();
    return { verts, faces };
  }

  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => { if (alive && running) draw(); }).observe(host);

  return {
    ok: true,
    load,
    start, stop,
    nudge(dy){ yaw += dy; draw(); },
    zoomBy(f){ zoom = Math.max(0.5, Math.min(3.5, zoom * f)); draw(); },
    reset(){ yaw = 0.6; pitch = 0.35; zoom = 1; draw(); },
    spin(on){ spin = !!on; },
    snapshot(){ try { return cv.toDataURL('image/jpeg', 0.8); } catch (e){ return null; } },
    destroy(){
      alive = false; stop();
      try { gl.deleteBuffer(buf); gl.deleteTexture(tex); } catch (e){}
      if (cv.parentNode) cv.parentNode.removeChild(cv);
    },
  };
}
