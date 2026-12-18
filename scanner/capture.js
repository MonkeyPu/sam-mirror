/* SAM — Scanner · frames and masks

   The scanner only ever looks inside the area picked on the glass. Every look reads that area
   from the camera's own (unflipped) picture into one 128×128 canvas, and everything after that
   works on that copy:

     bgLook()   one look at the EMPTY area, averaged into the background
     look()     one look at the area compared with the background: whatever differs is the
                object. The mask is cleaned — 3×3 majority, the biggest blob only, holes filled,
                a pixel of slack — and comes back with its size and whether it touches the frame
     offer()    keeps a frame when the object is sharp, has turned since the last one and sits
                whole inside the area

   A kept frame holds its mask (Uint8, 128×128) and its colour copy (Uint8 RGB, 128×128):
   hull.js carves the shape out of the masks and paints it from the colour copies. The scan
   ends by itself when the object comes round to its first pose, or at TARGET_FRAMES.
*/

export const M = 128;            // the area is read at this size, square
export const BG_WAIT_MS = 1000;  // after the area is picked, wait this long before capturing it
const BG_LOOKS   = 8;            // looks averaged into the background
const DIFF_ON    = 32;           // mean |ΔRGB| (0..255) that counts as "not background"
const MIN_FILL   = 0.004;        // smaller than this share of the area is noise, not an object
const MAX_FILL   = 0.9;          // bigger than this and the background is wrong
const REQ_MS     = 260;          // between looks that may be kept
const SHARP_MIN  = 65;           // Laplacian variance (0..255 scale) that counts as sharp
const NOVEL_MIN  = 0.035;        // mean |Δ grey| (0..1) for "the object turned"
const RETURN_MAX = 0.03;         // closer than this to the first frame = back where it started
const DESC       = 16;           // the descriptor's size in px
export const MIN_FRAMES    = 8;
export const TARGET_FRAMES = 36;

const ZERO = () => new Uint8Array(M * M);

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

export function createCapture(){
  const cv = document.createElement('canvas');
  cv.width = M; cv.height = M;
  const cx = cv.getContext('2d', { willReadFrequently: true });

  const mask  = ZERO();          // raw difference
  const major = ZERO();          // after the 3×3 majority
  const out   = ZERO();          // the object, filled and with a pixel of slack
  const seen  = ZERO();          // flood scratch
  const dil   = ZERO();          // the object with a pixel of slack all round
  const labels = new Int32Array(M * M);
  const stack  = new Int32Array(M * M);

  let area = null;               // {x,y,w,h} in frame pixels
  let bgSum = null;              // Float32Array(M*M*3) while the background is being learnt
  let bg = null;                 // Uint8Array(M*M*3) once it is
  let looks = 0;

  let frames = [], first = null, last = null, lastAt = 0;
  let accepted = 0, rejected = 0, done = false, reason = '';

  function reset(){
    area = null; bgSum = null; bg = null; looks = 0;
    resetFrames();
  }
  function resetFrames(){
    frames = []; first = null; last = null; lastAt = 0;
    accepted = 0; rejected = 0; done = false; reason = '';
  }

  /* the area being watched, in frame pixels */
  function setArea(r){ area = r; bgSum = null; bg = null; looks = 0; resetFrames(); }

  function read(video){
    cx.drawImage(video, area.x, area.y, area.w, area.h, 0, 0, M, M);
    return cx.getImageData(0, 0, M, M).data;
  }

  /* ---------- the background: the empty area, averaged over BG_LOOKS looks ---------- */
  function bgLook(video){
    if (!area) return 0;
    const px = read(video);
    if (!bgSum) bgSum = new Float32Array(M * M * 3);
    looks++;
    for (let i = 0; i < M * M; i++){
      const q = i * 4, b = i * 3;
      bgSum[b]     += px[q];
      bgSum[b + 1] += px[q + 1];
      bgSum[b + 2] += px[q + 2];
    }
    if (looks >= BG_LOOKS){
      bg = new Uint8Array(M * M * 3);
      for (let i = 0; i < bg.length; i++) bg[i] = Math.round(bgSum[i] / looks);
      bgSum = null;
      return 1;
    }
    return looks / BG_LOOKS;
  }
  const hasBackground = () => !!bg;

  /* ---------- one look at the area: is the object there, and where ---------- */
  function look(video){
    if (!bg || !area) return { ok: false, why: 'the area has no background yet' };
    const px = read(video);
    const n = M * M;

    let fg = 0;
    for (let i = 0; i < n; i++){
      const q = i * 4, b = i * 3;
      const d = (Math.abs(px[q]     - bg[b]) +
                 Math.abs(px[q + 1] - bg[b + 1]) +
                 Math.abs(px[q + 2] - bg[b + 2])) / 3;
      if (d > DIFF_ON){ mask[i] = 1; fg++; } else mask[i] = 0;
    }
    if (fg < n * MIN_FILL) return { ok: false, why: 'nothing in the area yet', px };
    if (fg > n * MAX_FILL) return { ok: false, why: 'too much in the area — is it still empty?', px };

    /* 3×3 majority: a speck of sensor noise is not an object */
    for (let y = 0; y < M; y++){
      for (let x = 0; x < M; x++){
        let c = 0;
        for (let dy = -1; dy <= 1; dy++){
          const yy = Math.min(M - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++){
            const xx = Math.min(M - 1, Math.max(0, x + dx));
            c += mask[yy * M + xx];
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
    if (bestArea < n * MIN_FILL) return { ok: false, why: 'nothing in the area yet', px };

    for (let i = 0; i < n; i++) out[i] = labels[i] === bestLab ? 1 : 0;

    /* fill the holes: the flood from the edge of the frame cannot reach them */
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

    /* a pixel of slack all round: hand turning is never exact */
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
    const touches = edge > 3;

    return {
      ok: true,
      mask: dil,
      fill: fill / n,
      touches,
      px,
      why: touches ? 'keep the whole object inside the area' : '',
    };
  }

  /* ---------- keep a frame when it is sharp, new and whole ---------- */
  function offer(video, lk, now){
    if (done || !lk || !lk.ok || !lk.mask) return snapshot();
    if (lk.touches){ rejected++; reason = 'keep the whole object inside the area'; return snapshot(); }
    if (now - lastAt < REQ_MS) return snapshot();
    lastAt = now;

    /* a 16×16 grey descriptor of the whole area: sharpness and "did it turn" */
    const px = lk.px;
    const grey = new Float32Array(DESC * DESC);
    const block = M / DESC;
    for (let dy = 0; dy < DESC; dy++){
      for (let dx = 0; dx < DESC; dx++){
        let sum = 0;
        for (let y = 0; y < block; y++){
          const row = (dy * block + y) * M;
          for (let x = 0; x < block; x++){
            const q = (row + dx * block + x) * 4;
            sum += px[q] * 0.299 + px[q + 1] * 0.587 + px[q + 2] * 0.114;
          }
        }
        grey[dy * DESC + dx] = sum / (block * block) / 255;
      }
    }

    const sharp = laplacianVar(grey) * 65025;
    const novel = last ? meanDiff(grey, last) : 1;
    const back  = first ? meanDiff(grey, first) : 1;

    if (sharp < SHARP_MIN){
      rejected++; reason = 'too soft (' + Math.round(sharp) + ') — turn it more slowly';
      return snapshot();
    }
    if (last && novel < NOVEL_MIN){ rejected++; reason = 'same as the last frame'; return snapshot(); }

    const col = new Uint8Array(M * M * 3);
    for (let i = 0; i < M * M; i++){
      const q = i * 4, b = i * 3;
      col[b] = px[q]; col[b + 1] = px[q + 1]; col[b + 2] = px[q + 2];
    }
    frames.push({ mask: lk.mask.slice(), col });
    if (!first) first = grey;
    last = grey;
    accepted++; reason = '';

    if (frames.length >= TARGET_FRAMES){ done = true; reason = 'enough frames'; }
    else if (frames.length >= MIN_FRAMES && back < RETURN_MAX){
      done = true; reason = 'the object came full circle';
    }
    return snapshot();
  }

  function snapshot(){
    return {
      frames, count: frames.length, accepted, rejected,
      coverage: Math.min(1, frames.length / TARGET_FRAMES),
      done, reason,
    };
  }

  /* the scan was finished by hand: stop, keep what was captured */
  function finish(){ done = true; if (!reason) reason = 'finished by hand'; return snapshot(); }

  return { setArea, reset, resetFrames, bgLook, hasBackground, look, offer, finish, snapshot };
}
