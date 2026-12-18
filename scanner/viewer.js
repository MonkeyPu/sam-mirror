/* SAM — Scanner · the model viewer

   A small WebGL viewer for a mesh of triangles with a colour on every vertex. Deliberately not
   Three.js: the mirror runs with no internet and 600 kB is a lot to carry for one model. What
   it needs is an orbit camera, a headlight and one interleaved buffer.

   The model turns by itself (the mirror is touched with pinches, not with a cursor);
   nudge() / zoomBy() / reset() are there if a gesture ever wants to move it.

   loadMesh() takes what hull.js (or a record from the library) hands over:
     { positions: Float32Array(n·3), normals: Float32Array(n·3),
       colors: Uint8Array(n·3), indices: Uint32Array } — 0..255 colour, y up, ±0.5 box.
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

const VS = `
attribute vec3 aPos; attribute vec3 aNrm; attribute vec3 aCol;
uniform mat4 uMV, uP;
varying vec3 vN; varying vec3 vC;
void main(){
  vN = mat3(uMV) * aNrm;
  vC = aCol;
  gl_Position = uP * uMV * vec4(aPos, 1.0);
}`;
const FS = `
precision mediump float;
varying vec3 vN; varying vec3 vC;
void main(){
  vec3 n = normalize(vN);
  vec3 l = normalize(vec3(0.35, 0.65, 1.0));
  float d = max(dot(n, l), 0.0);
  float back = max(dot(-n, l), 0.0) * 0.22;
  float shade = 0.42 + 0.66 * d + back;
  gl_FragColor = vec4(vC * shade, 1.0);
}`;

function shader(gl, type, src){
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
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
    col: gl.getAttribLocation(prog, 'aCol'),
    mv:  gl.getUniformLocation(prog, 'uMV'),
    p:   gl.getUniformLocation(prog, 'uP'),
  };

  const buf = gl.createBuffer();
  let triangles = 0, verts = 0, faces = 0;
  let yaw = 0.6, pitch = 0.35, zoom = 1, spin = true;
  let running = false, raf = 0, last = 0, alive = true;

  function sizeCanvas(){
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(host.clientWidth * dpr));
    const h = Math.max(1, Math.round(host.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h){ cv.width = w; cv.height = h; }
    gl.viewport(0, 0, cv.width, cv.height);
  }

  function draw(){
    sizeCanvas();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!triangles) return;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    const aspect = cv.width / Math.max(1, cv.height);
    gl.uniformMatrix4fv(loc.mv, false, modelView(yaw, pitch, DIST / zoom, 1));
    gl.uniformMatrix4fv(loc.p, false, perspective(aspect, 0.05, 40));

    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = 9 * 4;
    gl.enableVertexAttribArray(loc.pos);
    gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc.nrm);
    gl.vertexAttribPointer(loc.nrm, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(loc.col);
    gl.vertexAttribPointer(loc.col, 3, gl.FLOAT, false, stride, 24);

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

  /* one interleaved buffer: pos3 · nrm3 · col3, the triangles expanded in order */
  function loadMesh(mesh){
    const { positions, normals, colors, indices } = mesh || {};
    if (!positions || !normals || !colors || !indices || !indices.length) return null;
    const n = indices.length;
    const data = new Float32Array(n * 9);
    for (let i = 0; i < n; i++){
      const v = indices[i], o = i * 9;
      data[o]     = positions[v * 3];
      data[o + 1] = positions[v * 3 + 1];
      data[o + 2] = positions[v * 3 + 2];
      data[o + 3] = normals[v * 3];
      data[o + 4] = normals[v * 3 + 1];
      data[o + 5] = normals[v * 3 + 2];
      data[o + 6] = colors[v * 3] / 255;
      data[o + 7] = colors[v * 3 + 1] / 255;
      data[o + 8] = colors[v * 3 + 2] / 255;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    triangles = n;
    verts = positions.length / 3;
    faces = n / 3;
    yaw = 0.6; pitch = 0.35; zoom = 1;
    draw();
    start();
    return { verts, faces };
  }

  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => { if (alive && running) draw(); }).observe(host);

  return {
    ok: true,
    loadMesh,
    start, stop,
    nudge(dy){ yaw += dy; draw(); },
    zoomBy(f){ zoom = Math.max(0.5, Math.min(3.5, zoom * f)); draw(); },
    reset(){ yaw = 0.6; pitch = 0.35; zoom = 1; draw(); },
    spin(on){ spin = !!on; },
    snapshot(){ try { return cv.toDataURL('image/jpeg', 0.8); } catch (e){ return null; } },
    destroy(){
      alive = false; stop();
      try { gl.deleteBuffer(buf); } catch (e){}
      if (cv.parentNode) cv.parentNode.removeChild(cv);
    },
  };
}
