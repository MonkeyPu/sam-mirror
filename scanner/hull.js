/* SAM — Scanner · the visual hull (the model itself)

   Nothing leaves the tab and no server is involved: the shape is carved out of the masks that
   capture.js kept, right here in the browser.

   The object turns in front of a camera that does not move, so every frame is the object seen
   from one side — known only by its outline. A point in space can belong to the object only if
   it is inside EVERY outline it would appear in: each frame throws away every voxel outside
   that frame's mask. What is left is the visual hull, a decent model of anything that is not
   too concave.

   The frames are one full turn, so frame i is the object turned 2π·i / N. The area the user
   picked is the turning envelope: X and Z span its width, Y its height (aspect kept, so a tall
   area gives a tall model — world units are the area's own pixels).

   Voxels become a mesh through surface nets (smooth, closed, no tables), the field's own
   gradient gives the normals, and every vertex is painted from the frame that saw it most
   squarely. Coordinates handed back are centred and scaled to a ±0.5 box, the way the viewer
   wants every model to look the same size.
*/

const GX = 64;                 // voxels across the area's width
const GZ = 64;                 // and its depth
const MIN_SOLID = 24;          // fewer voxels than this and there is no object

export function buildHull(frames, aspect){
  const N = frames.length;
  if (!N || N < 3) throw new Error('not enough views to build a model');
  const M = Math.round(Math.sqrt(frames[0].mask.length));
  const a = Math.max(0.3, Math.min(3, aspect || 1));          // area height / width
  const GY = Math.max(16, Math.min(112, Math.round(GX * a)));

  /* ---------- 1 · carve: keep only what every outline explains ---------- */
  const occ = new Uint8Array(GX * GY * GZ).fill(1);
  const colX = new Int16Array(GX * GZ);
  const rowY = new Int16Array(GY);

  for (let fi = 0; fi < N; fi++){
    const mask = frames[fi].mask;
    const th = 2 * Math.PI * fi / N, c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < GZ; k++){
      const Z = -1 + 2 * (k + 0.5) / GZ;
      for (let i = 0; i < GX; i++){
        const X = -1 + 2 * (i + 0.5) / GX;
        const mx = Math.floor((0.5 + 0.5 * (X * c + Z * s)) * M);
        colX[k * GX + i] = (mx >= 0 && mx < M) ? mx : -1;
      }
    }
    for (let j = 0; j < GY; j++){
      const Y = -a + 2 * a * (j + 0.5) / GY;
      const my = Math.floor((0.5 - 0.5 * (Y / a)) * M);
      rowY[j] = (my >= 0 && my < M) ? my * M : -1;
    }
    for (let j = 0; j < GY; j++){
      const row = rowY[j], base = j * GZ * GX;
      for (let k = 0; k < GZ; k++){
        const o = base + k * GX, ck = k * GX;
        for (let i = 0; i < GX; i++){
          if (!occ[o + i]) continue;
          const mx = colX[ck + i];
          if (row < 0 || mx < 0 || !mask[row + mx]) occ[o + i] = 0;
        }
      }
    }
  }

  let solid = 0;
  for (let i = 0; i < occ.length; i++) if (occ[i]) solid++;
  if (solid < MIN_SOLID)
    throw new Error('the views did not agree on a shape — scan again with the object wholly ' +
                    'inside the area');

  /* ---------- 2 · a smooth field to cut the surface out of ---------- */
  const NX = GX + 2, NY = GY + 2, NZ = GZ + 2;               // one empty layer all round
  const at = (x, y, z) => (y * NZ + z) * NX + x;
  const F = new Float32Array(NX * NY * NZ);
  for (let j = 0; j < GY; j++)
    for (let k = 0; k < GZ; k++)
      for (let i = 0; i < GX; i++)
        F[at(i + 1, j + 1, k + 1)] = occ[(j * GZ + k) * GX + i];

  const S = new Float32Array(NX * NY * NZ);
  for (let y = 1; y < NY - 1; y++)
    for (let z = 1; z < NZ - 1; z++)
      for (let x = 1; x < NX - 1; x++){
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (let dx = -1; dx <= 1; dx++) sum += F[at(x + dx, y + dy, z + dz)];
        S[at(x, y, z)] = sum / 27;
      }

  const sAt = (x, y, z) => S[at(x, y, z)];

  /* the field, read at any point inside the grid (trilinear) */
  function sampleField(gx, gy, gz){
    const x0 = Math.max(0, Math.min(NX - 2, Math.floor(gx)));
    const y0 = Math.max(0, Math.min(NY - 2, Math.floor(gy)));
    const z0 = Math.max(0, Math.min(NZ - 2, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - x0));
    const fy = Math.max(0, Math.min(1, gy - y0));
    const fz = Math.max(0, Math.min(1, gz - z0));
    const c00 = sAt(x0,     y0,     z0)     * (1 - fx) + sAt(x0 + 1, y0,     z0)     * fx;
    const c10 = sAt(x0,     y0 + 1, z0)     * (1 - fx) + sAt(x0 + 1, y0 + 1, z0)     * fx;
    const c01 = sAt(x0,     y0,     z0 + 1) * (1 - fx) + sAt(x0 + 1, y0,     z0 + 1) * fx;
    const c11 = sAt(x0,     y0 + 1, z0 + 1) * (1 - fx) + sAt(x0 + 1, y0 + 1, z0 + 1) * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    return c0 * (1 - fz) + c1 * fz;
  }

  /* ---------- 3 · surface nets: one vertex per crossed cell, one quad per crossed edge ---------- */
  const CX = NX - 1, CY = NY - 1, CZ = NZ - 1;
  const cell = new Int32Array(CX * CY * CZ).fill(-1);
  const cellAt = (x, y, z) => (y * CZ + z) * CX + x;
  const CORNER = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
  const EDGE = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  const ISO = 0.5;
  const gv = new Float32Array(8);
  const gpos = [];

  for (let y = 0; y < CY; y++)
    for (let z = 0; z < CZ; z++)
      for (let x = 0; x < CX; x++){
        let inside = 0;
        for (let ci = 0; ci < 8; ci++){
          const o = CORNER[ci];
          const val = sAt(x + o[0], y + o[1], z + o[2]);
          gv[ci] = val;
          if (val >= ISO) inside++;
        }
        if (!inside || inside === 8) continue;
        let sx = 0, sy = 0, sz = 0, hits = 0;
        for (let e = 0; e < 12; e++){
          const a1 = EDGE[e][0], b1 = EDGE[e][1];
          const va = gv[a1], vb = gv[b1];
          if ((va >= ISO) === (vb >= ISO)) continue;
          const t = (ISO - va) / (vb - va);
          const oa = CORNER[a1], ob = CORNER[b1];
          sx += oa[0] + (ob[0] - oa[0]) * t;
          sy += oa[1] + (ob[1] - oa[1]) * t;
          sz += oa[2] + (ob[2] - oa[2]) * t;
          hits++;
        }
        cell[cellAt(x, y, z)] = gpos.length / 3;
        gpos.push(x + sx / hits, y + sy / hits, z + sz / hits);
      }

  const nv = gpos.length / 3;
  if (!nv) throw new Error('the shape had no surface to draw');

  const tri = [];
  const quad = (c1, c2, c3, c4, flip) => {
    if (c1 < 0 || c2 < 0 || c3 < 0 || c4 < 0) return;
    if (flip) tri.push(c1, c3, c2, c1, c4, c3);
    else      tri.push(c1, c2, c3, c1, c3, c4);
  };

  /* edges along X */
  for (let y = 1; y < NY - 1; y++)
    for (let z = 1; z < NZ - 1; z++)
      for (let x = 0; x < NX - 1; x++){
        const lo = sAt(x, y, z) >= ISO, hi = sAt(x + 1, y, z) >= ISO;
        if (lo === hi) continue;
        quad(cell[cellAt(x, y - 1, z - 1)], cell[cellAt(x, y, z - 1)],
             cell[cellAt(x, y, z)],         cell[cellAt(x, y - 1, z)], lo);
      }
  /* edges along Y */
  for (let y = 0; y < NY - 1; y++)
    for (let x = 1; x < NX - 1; x++)
      for (let z = 1; z < NZ - 1; z++){
        const lo = sAt(x, y, z) >= ISO, hi = sAt(x, y + 1, z) >= ISO;
        if (lo === hi) continue;
        quad(cell[cellAt(x - 1, y, z - 1)], cell[cellAt(x, y, z - 1)],
             cell[cellAt(x, y, z)],         cell[cellAt(x - 1, y, z)], lo);
      }
  /* edges along Z */
  for (let z = 0; z < NZ - 1; z++)
    for (let y = 1; y < NY - 1; y++)
      for (let x = 1; x < NX - 1; x++){
        const lo = sAt(x, y, z) >= ISO, hi = sAt(x, y, z + 1) >= ISO;
        if (lo === hi) continue;
        quad(cell[cellAt(x - 1, y - 1, z)], cell[cellAt(x, y - 1, z)],
             cell[cellAt(x, y, z)],         cell[cellAt(x - 1, y, z)], lo);
      }

  if (!tri.length) throw new Error('the shape had no surface to draw');

  /* ---------- 4 · normals from the field's own gradient ---------- */
  const nrm = new Float32Array(nv * 3);
  const E = 0.75;
  for (let v = 0; v < nv; v++){
    const gx = gpos[v * 3], gy = gpos[v * 3 + 1], gz = gpos[v * 3 + 2];
    let nx = -(sampleField(gx + E, gy, gz) - sampleField(gx - E, gy, gz));
    let ny = -(sampleField(gx, gy + E, gz) - sampleField(gx, gy - E, gz));
    let nz = -(sampleField(gx, gy, gz + E) - sampleField(gx, gy, gz - E));
    const len = Math.hypot(nx, ny, nz) || 1;
    nrm[v * 3] = nx / len; nrm[v * 3 + 1] = ny / len; nrm[v * 3 + 2] = nz / len;
  }

  /* ---------- 5 · world positions and the colour of every vertex ---------- */
  const pos = new Float32Array(nv * 3);
  const col = new Uint8Array(nv * 3);

  const cs = new Float32Array(N), sn = new Float32Array(N);
  for (let i = 0; i < N; i++){
    const th = 2 * Math.PI * i / N;
    cs[i] = Math.cos(th); sn[i] = Math.sin(th);
  }

  /* the average of the object's pixels: what a vertex wears when no view saw it clean */
  let mr = 0, mg = 0, mb = 0, mc = 0;
  for (const f of frames){
    const m = f.mask, c = f.col;
    for (let i = 0; i < m.length; i++){
      if (!m[i]) continue;
      const p = i * 3;
      mr += c[p]; mg += c[p + 1]; mb += c[p + 2]; mc++;
    }
  }
  const fr = mc ? Math.round(mr / mc) : 178;
  const fg = mc ? Math.round(mg / mc) : 190;
  const fb = mc ? Math.round(mb / mc) : 200;

  for (let v = 0; v < nv; v++){
    const X = -1 + 2 * (gpos[v * 3]     - 0.5) / GX;
    const Y = -a + 2 * a * (gpos[v * 3 + 1] - 0.5) / GY;
    const Z = -1 + 2 * (gpos[v * 3 + 2] - 0.5) / GZ;
    pos[v * 3] = X; pos[v * 3 + 1] = Y; pos[v * 3 + 2] = Z;

    const nx = nrm[v * 3], nz = nrm[v * 3 + 2];
    let best = -Infinity, r = fr, g = fg, b = fb;
    for (let i = 0; i < N; i++){
      /* how squarely frame i looks at this vertex: 1 facing the camera, -1 turned away */
      const face = nx * sn[i] - nz * cs[i];
      if (face <= best) continue;
      const Xr = X * cs[i] + Z * sn[i];
      const mx = Math.floor((0.5 + 0.5 * Xr) * M);
      const my = Math.floor((0.5 - 0.5 * (Y / a)) * M);
      if (mx < 0 || mx >= M || my < 0 || my >= M) continue;
      const mi = my * M + mx;
      if (!frames[i].mask[mi]) continue;
      best = face;
      const p = mi * 3;
      r = frames[i].col[p]; g = frames[i].col[p + 1]; b = frames[i].col[p + 2];
    }
    col[v * 3] = r; col[v * 3 + 1] = g; col[v * 3 + 2] = b;
  }

  /* ---------- 6 · centre it and fit it into ±0.5, so every model shows the same size ---------- */
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0; i < pos.length; i += 3){
    if (pos[i]     < minx) minx = pos[i];     if (pos[i]     > maxx) maxx = pos[i];
    if (pos[i + 1] < miny) miny = pos[i + 1]; if (pos[i + 1] > maxy) maxy = pos[i + 1];
    if (pos[i + 2] < minz) minz = pos[i + 2]; if (pos[i + 2] > maxz) maxz = pos[i + 2];
  }
  const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2, cz = (minz + maxz) / 2;
  const k = 1 / (Math.max(maxx - minx, maxy - miny, maxz - minz) || 1);
  for (let i = 0; i < pos.length; i += 3){
    pos[i]     = (pos[i]     - cx) * k;
    pos[i + 1] = (pos[i + 1] - cy) * k;
    pos[i + 2] = (pos[i + 2] - cz) * k;
  }

  return { positions: pos, normals: nrm, colors: col, indices: Uint32Array.from(tri),
           verts: nv, faces: tri.length / 3 };
}
