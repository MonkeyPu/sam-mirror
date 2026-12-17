/* SAM — Scanner · detection (stage 2)

   Finds the object in the middle of the camera's view and puts a box around it, then watches
   whether that box stays put: the box has to hold for STABLE_MS (3 s) before the scan starts.

   No model, no network: the camera stands still on the mirror, so the frame before the object
   was there IS the background. Every look at the video is compared with a slowly-learning
   background model; whatever differs is foreground, split into connected blobs, and the biggest
   blob nearest the centre is the object. The look reads the camera's own (unflipped) frame —
   the flip is only in the stylesheet on the way to the glass.

   Returns, on every look:
     ok        an object is in the frame
     box       {x,y,w,h} in 0..1 of the UNFLIPPED video frame
     stableMs  how long the box has held (centre within STAB_MOVE, sides within STAB_SIZE)
     locked    stableMs >= STABLE_MS — the caller starts scanning
*/

const AW        = 128;      // analysis width in px; the height follows the feed's aspect
const BG_WARM   = 14;       // frames averaged into the background model before it is trusted
const BG_LEARN  = 0.05;     // how fast the background follows slow light changes
const DIFF_ON   = 26;       // mean |ΔRGB| (0..255) that counts as "not background"
const MIN_AREA  = 0.012;    // smallest object worth outlining, as a share of the frame
const MAX_AREA  = 0.72;     // biggest (more than this and the background model is wrong)
const PAD       = 0.015;    // the outline clears the object by this much
const STAB_MOVE = 0.04;     // box centre may drift this much of the frame and still count as held
const STAB_SIZE = 0.14;     // box sides may change by this ratio and still count as held
const LOST_MS   = 420;      // a gap shorter than this does not restart the hold
export const STABLE_MS = 3000;

const empty = () => ({ ok:false, box:null, area:0, stableMs:0, locked:false, warm:false });

export function createDetector(){
  const cv = document.createElement('canvas');
  const cx = cv.getContext('2d', { willReadFrequently: true });
  let aw = 0, ah = 0, bg = null, warm = 0;
  let mask = null, labels = null, stack = null;
  let smooth = null, refBox = null, stableSince = 0, lastSeen = 0;
  let out = empty();

  function setup(vw, vh){
    aw = AW;
    ah = Math.max(40, Math.round(AW * vh / Math.max(1, vw)));
    cv.width = aw; cv.height = ah;
    bg     = new Float32Array(aw * ah * 3);
    mask   = new Uint8Array(aw * ah);
    labels = new Int32Array(aw * ah);
    stack  = new Int32Array(aw * ah);
    reset();
  }

  function reset(){
    warm = 0; smooth = null; refBox = null; stableSince = 0; lastSeen = 0;
    if (bg) bg.fill(0);
    out = empty();
  }

  /* the background has to be learnt again when it has gone stale (a light switched on, the
     mirror was moved) — a frame that is nearly all foreground is that case */
  function rebase(px, n){
    for (let i = 0; i < n; i++){
      const j = i * 3, p = i * 4;
      bg[j]   += (px[p]   - bg[j])   * 0.5;
      bg[j+1] += (px[p+1] - bg[j+1]) * 0.5;
      bg[j+2] += (px[p+2] - bg[j+2]) * 0.5;
    }
    smooth = null; refBox = null; stableSince = 0;
  }

  function tick(video, now){
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return out;
    if (!bg || Math.abs(aw / ah - vw / vh) > 0.02) setup(vw, vh);

    cx.drawImage(video, 0, 0, aw, ah);
    const px = cx.getImageData(0, 0, aw, ah).data;
    const n = aw * ah;

    if (warm < BG_WARM){                  // first frames: learn what empty looks like
      const k = 1 / (warm + 1);
      for (let i = 0; i < n; i++){
        const j = i * 3, p = i * 4;
        bg[j]   += (px[p]   - bg[j])   * k;
        bg[j+1] += (px[p+1] - bg[j+1]) * k;
        bg[j+2] += (px[p+2] - bg[j+2]) * k;
      }
      warm++;
      out = empty(); out.warm = true;
      return out;
    }

    let fg = 0;
    for (let i = 0; i < n; i++){
      const j = i * 3, p = i * 4;
      const d = (Math.abs(px[p]   - bg[j]) +
                 Math.abs(px[p+1] - bg[j+1]) +
                 Math.abs(px[p+2] - bg[j+2])) / 3;
      if (d > DIFF_ON){ mask[i] = 1; fg++; }
      else {
        mask[i] = 0;
        if (d < DIFF_ON * 0.5){           // only the quiet pixels teach the background
          bg[j]   += (px[p]   - bg[j])   * BG_LEARN;
          bg[j+1] += (px[p+1] - bg[j+1]) * BG_LEARN;
          bg[j+2] += (px[p+2] - bg[j+2]) * BG_LEARN;
        }
      }
    }
    if (fg > n * 0.8){ rebase(px, n); out = empty(); return out; }

    /* connected blobs: the biggest one near the centre is the object */
    labels.fill(0);
    let lab = 0, best = null, bestScore = 0;
    for (let s = 0; s < n; s++){
      if (!mask[s] || labels[s]) continue;
      lab++;
      let top = 0; stack[top++] = s; labels[s] = lab;
      let area = 0, minx = aw, maxx = -1, miny = ah, maxy = -1, sx = 0, sy = 0;
      while (top){
        const i = stack[--top];
        const x = i % aw, y = (i - x) / aw;
        area++; sx += x; sy += y;
        if (x < minx) minx = x;
        if (x > maxx) maxx = x;
        if (y < miny) miny = y;
        if (y > maxy) maxy = y;
        if (x > 0      && mask[i - 1]  && !labels[i - 1]){  labels[i - 1]  = lab; stack[top++] = i - 1; }
        if (x < aw - 1 && mask[i + 1]  && !labels[i + 1]){  labels[i + 1]  = lab; stack[top++] = i + 1; }
        if (y > 0      && mask[i - aw] && !labels[i - aw]){ labels[i - aw] = lab; stack[top++] = i - aw; }
        if (y < ah - 1 && mask[i + aw] && !labels[i + aw]){ labels[i + aw] = lab; stack[top++] = i + aw; }
      }
      const frac = area / n;
      if (frac < MIN_AREA || frac > MAX_AREA) continue;
      const cxn = (sx / area) / aw, cyn = (sy / area) / ah;
      const dist = Math.hypot(cxn - 0.5, cyn - 0.5);
      const score = frac * (1.25 - Math.min(1, dist * 1.6));
      if (score > bestScore){ bestScore = score; best = { minx, miny, maxx, maxy, area }; }
    }

    if (!best){                           // nothing in the frame but the background
      if (now - lastSeen > LOST_MS){ refBox = null; stableSince = 0; smooth = null; }
      const held = refBox ? Math.max(0, Math.min(STABLE_MS, now - stableSince)) : 0;
      out = { ok:false, box:null, area:0, stableMs:held, locked:false, warm:false };
      return out;
    }

    const raw = {
      x: Math.max(0, best.minx / aw - PAD),
      y: Math.max(0, best.miny / ah - PAD),
      w: Math.min(1, (best.maxx - best.minx + 1) / aw + PAD * 2),
      h: Math.min(1, (best.maxy - best.miny + 1) / ah + PAD * 2),
    };
    if (!smooth) smooth = { ...raw };
    else {
      const k = 0.35;
      smooth = {
        x: smooth.x + (raw.x - smooth.x) * k, y: smooth.y + (raw.y - smooth.y) * k,
        w: smooth.w + (raw.w - smooth.w) * k, h: smooth.h + (raw.h - smooth.h) * k,
      };
    }

    /* has the box held still? centre drift and side change both have to stay small */
    let held = false;
    if (refBox){
      const cx0 = smooth.x + smooth.w / 2, cy0 = smooth.y + smooth.h / 2;
      const rx  = refBox.x + refBox.w / 2, ry  = refBox.y + refBox.h / 2;
      held = Math.abs(cx0 - rx) < STAB_MOVE && Math.abs(cy0 - ry) < STAB_MOVE &&
             Math.abs(smooth.w / Math.max(1e-6, refBox.w) - 1) < STAB_SIZE &&
             Math.abs(smooth.h / Math.max(1e-6, refBox.h) - 1) < STAB_SIZE;
    }
    if (!held){ refBox = { ...smooth }; stableSince = now; }
    lastSeen = now;

    const stableMs = now - stableSince;
    out = { ok:true, box:{ ...smooth }, area:best.area / n, stableMs, locked:stableMs >= STABLE_MS, warm:false };
    return out;
  }

  return { tick, reset };
}
