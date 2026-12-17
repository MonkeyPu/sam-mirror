/* SAM — Scanner · capture (stage 3)

   While the object is held in the outline the camera takes a frame every REQ_MS. A frame only
   counts when it is sharp and when the object has actually turned since the last one:

     sharpness   variance of the Laplacian of a 16×16 grey copy of the object — a moving object
                 is a blurred one, and a blurred frame only ruins the reconstruction
     novelty     mean |Δ grey| between that copy and the last accepted one — turning the object
                 changes it, holding it still does not
     full turn   when a frame looks like the FIRST one again (and enough frames are in) the object
                 has come round — the scan finishes by itself

   Frames are kept as JPEG data URLs at the camera's own resolution, so the Mac end sees the
   same picture the mirror did.
*/

const REQ_MS      = 300;    // between looks at the video
const SHARP_MIN   = 65;     // Laplacian variance that counts as sharp
const NOVEL_MIN   = 0.05;   // mean |Δ grey| (0..1) for "the object turned"
const RETURN_MAX  = 0.03;   // closer than this to the first frame = back where it started
const MIN_FRAMES  = 12;     // never finish on a full turn before this many are in
const TARGET_FRAMES = 40;   // or finish when the set is this big, turn or no turn
const DESC        = 16;     // the descriptor's size in px
const QUALITY     = 0.92;   // JPEG quality

function crop(box, vw, vh){
  const x = Math.max(0, Math.round(box.x * vw));
  const y = Math.max(0, Math.round(box.y * vh));
  const w = Math.max(8, Math.min(vw - x, Math.round(box.w * vw)));
  const h = Math.max(8, Math.min(vh - y, Math.round(box.h * vh)));
  return { x, y, w, h };
}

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
  const full  = document.createElement('canvas');
  const fcx   = full.getContext('2d');
  const small = document.createElement('canvas');
  small.width = DESC; small.height = DESC;
  const scx   = small.getContext('2d', { willReadFrequently: true });

  let frames = [];      // JPEG data URLs, in the order they were taken
  let descs  = [];      // 16×16 grey descriptors, 0..1
  let first  = null, last = null, lastAt = 0;
  let done = false, reason = '', looking = 0, accepted = 0, rejected = 0;
  let dims = { w: 0, h: 0 };

  function reset(){
    frames = []; descs = []; first = null; last = null; lastAt = 0;
    done = false; reason = ''; looking = 0; accepted = 0; rejected = 0;
  }

  function snapshot(){
    return {
      frames,
      count: frames.length,
      accepted, rejected, looking,
      coverage: Math.min(1, frames.length / TARGET_FRAMES),
      done, reason, dims,
    };
  }

  /* one look at the video. `box` is the detected object in 0..1 of the unflipped frame. */
  function offer(video, box, now){
    if (done || !box || !video.videoWidth) return snapshot();
    if (now - lastAt < REQ_MS) return snapshot();
    lastAt = now; looking++;

    const vw = video.videoWidth, vh = video.videoHeight;
    dims = { w: vw, h: vh };
    const c = crop(box, vw, vh);

    scx.drawImage(video, c.x, c.y, c.w, c.h, 0, 0, DESC, DESC);
    const px = scx.getImageData(0, 0, DESC, DESC).data;
    const grey = new Float32Array(DESC * DESC);
    for (let i = 0; i < grey.length; i++){
      const p = i * 4;
      grey[i] = (px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114) / 255;
    }

    /* the descriptor is 0..1 grey, SHARP_MIN is on the 0..255 scale the variance is meant in */
    const sharp = laplacianVar(grey) * 65025;
    const novel = last ? meanDiff(grey, last) : 1;
    const back  = first ? meanDiff(grey, first) : 1;

    if (sharp < SHARP_MIN){
      rejected++; reason = 'too soft (' + Math.round(sharp) + ') — turn it more slowly';
      return snapshot();
    }
    if (last && novel < NOVEL_MIN){ rejected++; reason = 'same as the last frame'; return snapshot(); }

    full.width = vw; full.height = vh;
    fcx.drawImage(video, 0, 0, vw, vh);
    frames.push(full.toDataURL('image/jpeg', QUALITY));
    descs.push(grey);
    if (!first) first = grey;
    last = grey;
    accepted++; reason = '';

    if (frames.length >= TARGET_FRAMES){
      done = true; reason = 'enough frames';
    } else if (frames.length >= MIN_FRAMES && back < RETURN_MAX){
      done = true; reason = 'the object came full circle';
    }
    return snapshot();
  }

  /* the scan was finished by hand: stop, keep what has been captured */
  function finish(){ done = true; if (!reason) reason = 'finished by hand'; return snapshot(); }

  /* the object was lost for a long time: what was captured is no use */
  function clear(){ const snap = snapshot(); reset(); return snap; }

  return { reset, offer, finish, clear, snapshot };
}
