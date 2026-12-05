/* Face swap core: SCRFD detect -> ArcFace embed -> inswapper_128 -> paste back.
   Pure functions, no DOM. Works in the browser (global FS) and in Node (require).
   Images are {data: RGBA bytes, width, height}.
   Models are NON-COMMERCIAL research weights (InsightFace licence). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FS = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const ARC = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
  const template = size => (size === 112 ? ARC : ARC.map(p => [p[0] + 8, p[1]]));

  // least-squares similarity transform src->dst, returns [m00,m01,m02,m10,m11,m12]
  function similarity(src, dst) {
    const n = src.length; let mx = 0, my = 0, dx = 0, dy = 0;
    for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
    mx /= n; my /= n; dx /= n; dy /= n;
    let re = 0, im = 0, den = 0;
    for (let i = 0; i < n; i++) {
      const sx = src[i][0] - mx, sy = src[i][1] - my, tx = dst[i][0] - dx, ty = dst[i][1] - dy;
      re += sx * tx + sy * ty; im += sx * ty - sy * tx; den += sx * sx + sy * sy;
    }
    const a = re / den, b = im / den;
    return [a, -b, dx - (a * mx - b * my), b, a, dy - (b * mx + a * my)];
  }
  function invert(m) {
    const det = m[0] * m[4] - m[1] * m[3];
    const a = m[4] / det, b = -m[1] / det, c = -m[3] / det, d = m[0] / det;
    return [a, b, -(a * m[2] + b * m[5]), c, d, -(c * m[2] + d * m[5])];
  }

  // bilinear sample, zero outside (like cv2 BORDER_CONSTANT 0)
  function sampleZero(img, x, y, o) {
    const w = img.width, h = img.height, d = img.data;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const x1 = x0 + 1, y1 = y0 + 1;
    const in00 = x0 >= 0 && x0 < w && y0 >= 0 && y0 < h, in10 = x1 >= 0 && x1 < w && y0 >= 0 && y0 < h;
    const in01 = x0 >= 0 && x0 < w && y1 >= 0 && y1 < h, in11 = x1 >= 0 && x1 < w && y1 >= 0 && y1 < h;
    const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    for (let c = 0; c < 3; c++) {
      const v00 = in00 ? d[i00 + c] : 0, v10 = in10 ? d[i10 + c] : 0, v01 = in01 ? d[i01 + c] : 0, v11 = in11 ? d[i11 + c] : 0;
      o[c] = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
    }
  }
  // bilinear sample, clamp to edge (cv2 BORDER_REPLICATE)
  function sampleClamp(img, x, y, o) {
    const w = img.width, h = img.height, d = img.data;
    x = Math.min(Math.max(x, 0), w - 1); y = Math.min(Math.max(y, 0), h - 1);
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
    const fx = x - x0, fy = y - y0;
    for (let c = 0; c < 3; c++) {
      const a = d[(y0 * w + x0) * 4 + c], b = d[(y0 * w + x1) * 4 + c], e = d[(y1 * w + x0) * 4 + c], f = d[(y1 * w + x1) * 4 + c];
      o[c] = (a * (1 - fx) + b * fx) * (1 - fy) + (e * (1 - fx) + f * fx) * fy;
    }
  }

  // aligned crop -> CHW float tensor, (v-mean)/std, RGB order
  function cropTensor(img, M, size, mean, std, bgr) {
    const IM = invert(M), out = new Float32Array(3 * size * size), o = [0, 0, 0], plane = size * size;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      sampleZero(img, IM[0] * x + IM[1] * y + IM[2], IM[3] * x + IM[4] * y + IM[5], o);
      const p = y * size + x;
      if (bgr) { out[p] = (o[2] - mean) / std; out[plane + p] = (o[1] - mean) / std; out[2 * plane + p] = (o[0] - mean) / std; }
      else { out[p] = (o[0] - mean) / std; out[plane + p] = (o[1] - mean) / std; out[2 * plane + p] = (o[2] - mean) / std; }
    }
    return out;
  }

  // ---------- detection (SCRFD) ----------
  function nms(boxes, scores, thr) {
    const order = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]), keep = [];
    const area = i => (boxes[i][2] - boxes[i][0] + 1) * (boxes[i][3] - boxes[i][1] + 1);
    while (order.length) {
      const i = order.shift(); keep.push(i);
      for (let k = order.length - 1; k >= 0; k--) {
        const j = order[k];
        const xx1 = Math.max(boxes[i][0], boxes[j][0]), yy1 = Math.max(boxes[i][1], boxes[j][1]);
        const xx2 = Math.min(boxes[i][2], boxes[j][2]), yy2 = Math.min(boxes[i][3], boxes[j][3]);
        const inter = Math.max(0, xx2 - xx1 + 1) * Math.max(0, yy2 - yy1 + 1);
        if (inter / (area(i) + area(j) - inter) > thr) order.splice(k, 1);
      }
    }
    return keep;
  }

  async function detectScale(ort, session, img, thr, size) {
    thr = thr || 0.5; size = size || 640;
    const w = img.width, h = img.height, s = size / Math.max(w, h);
    const nw = Math.round(w * s), nh = Math.round(h * s);
    const pad = (0 - 127.5) / 128, plane = size * size, t = new Float32Array(3 * plane).fill(pad);
    const rx = w / nw, ry = h / nh, o = [0, 0, 0];
    for (let y = 0; y < nh; y++) {
      const sy = (y + 0.5) * ry - 0.5;
      for (let x = 0; x < nw; x++) {
        sampleClamp(img, (x + 0.5) * rx - 0.5, sy, o);
        const p = y * size + x;
        t[p] = (o[0] - 127.5) / 128; t[plane + p] = (o[1] - 127.5) / 128; t[2 * plane + p] = (o[2] - 127.5) / 128;
      }
    }
    const out = await session.run({ input: new ort.Tensor("float32", t, [1, 3, size, size]) });
    const boxes = [], kpss = [], scores = [];
    [8, 16, 32].forEach((stride, k) => {
      const sc = out[String(k)].data, bb = out[String(k + 3)].data, kp = out[String(k + 6)].data, g = size / stride;
      for (let i = 0; i < sc.length; i++) {
        if (sc[i] < thr) continue;
        const cell = i >> 1, cx = (cell % g) * stride, cy = Math.floor(cell / g) * stride;
        boxes.push([cx - bb[i * 4] * stride, cy - bb[i * 4 + 1] * stride, cx + bb[i * 4 + 2] * stride, cy + bb[i * 4 + 3] * stride]);
        const pts = []; for (let j = 0; j < 5; j++) pts.push([cx + kp[i * 10 + j * 2] * stride, cy + kp[i * 10 + j * 2 + 1] * stride]);
        kpss.push(pts); scores.push(sc[i]);
      }
    });
    if (!boxes.length) return null;
    const keep = nms(boxes, scores, 0.4).sort((a, b) => {
      const A = i => (boxes[i][2] - boxes[i][0]) * (boxes[i][3] - boxes[i][1]); return A(b) - A(a);
    });
    return keep.map(i => ({
      kps: kpss[i].map(p => [p[0] / s, p[1] / s]), box: boxes[i].map(v => v / s), score: scores[i], faces: keep.length
    }));
  }
  // Multi-scale search: SCRFD misses very large (close-up) faces at its normal 640px input, so also look at 320 and 160px and merge.
  async function detectAll(ort, session, img, thr, size) {
    const sizes = size ? [size] : [640, 320, 160], all = [];
    for (const sz of sizes) { const r = await detectScale(ort, session, img, thr, sz); if (r) all.push(...r); }
    if (!all.length) return null;
    all.sort((a, b) => b.score - a.score);
    const keep = [], inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const area = b => Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
    for (const f of all) {
      let dup = false;
      for (const k of keep) { const i = inter(f.box, k.box); if (i / (area(f.box) + area(k.box) - i) > 0.35 || i / area(f.box) > 0.6) { dup = true; break; } }   // same face, or a fragment inside a bigger face
      if (!dup) keep.push(f);
    }
    keep.sort((a, b) => area(b.box) - area(a.box));      // biggest face first
    keep.forEach(f => { f.faces = keep.length; });
    return keep;
  }
  async function detect(ort, session, img, thr, size) {
    const all = await detectAll(ort, session, img, thr, size);
    return all ? all[0] : null;   // biggest face
  }

  // ---------- embedding ----------
  async function embed(ort, session, emap, img, kps) {
    const M = similarity(kps, template(112));
    const t = cropTensor(img, M, 112, 127.5, 127.5);
    const out = await session.run({ input: new ort.Tensor("float32", t, [1, 3, 112, 112]) });
    const e = Float32Array.from(out["output"] ? out["output"].data : out[Object.keys(out)[0]].data);
    let n = 0; for (let i = 0; i < 512; i++) n += e[i] * e[i]; n = Math.sqrt(n);
    for (let i = 0; i < 512; i++) e[i] /= n;
    if (!emap) return e;
    const lat = new Float32Array(512);
    for (let i = 0; i < 512; i++) { const v = e[i], row = i * 512; for (let j = 0; j < 512; j++) lat[j] += v * emap[row + j]; }
    let m = 0; for (let j = 0; j < 512; j++) m += lat[j] * lat[j]; m = Math.sqrt(m);
    for (let j = 0; j < 512; j++) lat[j] /= m;
    return lat;
  }

  // ---------- swap ----------
  async function swap(ort, session, img, kps, latent) {
    const M = similarity(kps, template(128));
    const t = cropTensor(img, M, 128, 0, 255);
    const out = await session.run({
      target: new ort.Tensor("float32", t, [1, 3, 128, 128]),
      source: new ort.Tensor("float32", latent, [1, 512])
    });
    const p = (out["output"] || out[Object.keys(out)[0]]).data, plane = 128 * 128;
    const rgba = new Uint8ClampedArray(plane * 4);
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) {
      const v = p[c * plane + i] * 255; rgba[i * 4 + c] = v < 0 ? 0 : v > 255 ? 255 : Math.trunc(v);
    }
    for (let i = 0; i < plane; i++) rgba[i * 4 + 3] = 255;
    return { pred: { data: rgba, width: 128, height: 128 }, M };
  }

  // soft-edged paste of the 128x128 result back into the full image (returns new RGBA bytes)
  function paste(img, pred, M, inset, feather) {
    inset = inset == null ? 8 : inset; feather = feather || 16;
    const w = img.width, h = img.height, out = new Uint8ClampedArray(img.data);
    const IM = invert(M);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    [[0, 0], [127, 0], [0, 127], [127, 127]].forEach(([u, v]) => {
      const x = IM[0] * u + IM[1] * v + IM[2], y = IM[3] * u + IM[4] * v + IM[5];
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    });
    x0 = Math.max(0, Math.floor(x0) - 1); y0 = Math.max(0, Math.floor(y0) - 1);
    x1 = Math.min(w - 1, Math.ceil(x1) + 1); y1 = Math.min(h - 1, Math.ceil(y1) + 1);
    const o = [0, 0, 0];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = M[0] * x + M[1] * y + M[2], v = M[3] * x + M[4] * y + M[5];
      const dEdge = Math.min(u - inset, 127 - inset - u, v - inset, 127 - inset - v);
      if (dEdge <= 0) continue;
      let a = Math.min(1, dEdge / feather); a = a * a * (3 - 2 * a);
      sampleClamp(pred, u, v, o);
      if (match > 0) for (let c = 0; c < 3; c++) o[c] += match * (((o[c] - mp[c]) * kk[c] + mt[c]) - o[c]);
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = a * o[c] + (1 - a) * img.data[i + c];
    }
    return out;
  }

  // light unsharp mask on the 128x128 result (inswapper output is soft)
  function sharpen(pred, amount) {
    if (!amount) return pred;
    const w = pred.width, h = pred.height, src = pred.data, out = new Uint8ClampedArray(src);
    const at = (x, y, c) => src[(Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4 + c];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      const blur = (4 * at(x, y, c) + 2 * (at(x - 1, y, c) + at(x + 1, y, c) + at(x, y - 1, c) + at(x, y + 1, c)) +
        at(x - 1, y - 1, c) + at(x + 1, y - 1, c) + at(x - 1, y + 1, c) + at(x + 1, y + 1, c)) / 16;
      const i = (y * w + x) * 4 + c; out[i] = src[i] + amount * (src[i] - blur);
    }
    return { data: out, width: w, height: h };
  }

  // ---------- 256px swapper (hyperswap_1a_256): no emap, model also returns a face mask ----------
  const T256 = [[0.36167656, 0.40387734], [0.63696719, 0.40235469], [0.50019687, 0.56044219], [0.38710391, 0.72160547], [0.61507734, 0.72034453]]
    .map(p => [p[0] * 256, p[1] * 256]);
  // boost n>1 = "pixel boost": the face is cropped at 256*n px and split into n*n interleaved 256px sub-images
  // (every n-th pixel), each is swapped, then they are woven back together -> a 512/768px swapped face with more detail.
  async function swapHyper(ort, session, img, kps, latent, boost) {
    const n = Math.max(1, Math.min(4, boost | 0 || 1)), size = 256 * n;
    const M = similarity(kps, T256.map(p => [p[0] * n, p[1] * n])), full = cropTensor(img, M, size, 127.5, 127.5);
    const plane = size * size, sp = 256 * 256, rgba = new Uint8ClampedArray(plane * 4), mask = new Float32Array(plane);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const t = new Float32Array(3 * sp);
      for (let c = 0; c < 3; c++) for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) t[c * sp + y * 256 + x] = full[c * plane + (y * n + i) * size + x * n + j];
      const out = await session.run({
        target: new ort.Tensor("float32", t, [1, 3, 256, 256]),
        source: new ort.Tensor("float32", Float32Array.from(latent), [1, 512])   // copy: the worker takes ownership of tensor buffers
      });
      const o = out["output"].data, mk = out["mask"].data;
      for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
        const s = y * 256 + x, d = (y * n + i) * size + x * n + j;
        for (let c = 0; c < 3; c++) rgba[d * 4 + c] = (o[c * sp + s] + 1) * 127.5;
        rgba[d * 4 + 3] = 255; mask[d] = Math.min(1, Math.max(0, mk[s]));
      }
    }
    return { pred: { data: rgba, width: size, height: size }, mask, M, size };
  }
  // ---------- face-shape transfer: warp the target's jaw / cheeks / chin into the SOURCE face shape ----------
  // Thin-plate spline through control points; background, hair and neck are pulled in or pushed out smoothly
  // so the old (target) face outline disappears.
  function tpsFit(from, to) {                    // mapping from -> to
    const n = from.length, N = n + 3, A = [], bx = new Float64Array(N), by = new Float64Array(N);
    const U = (x1, y1, x2, y2) => { const r2 = (x1 - x2) ** 2 + (y1 - y2) ** 2; return r2 > 1e-9 ? r2 * Math.log(r2) : 0; };
    for (let i = 0; i < N; i++) A.push(new Float64Array(N));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i][j] = U(from[i][0], from[i][1], from[j][0], from[j][1]);
      A[i][i] += 1e-3;                                                     // light regularisation
      A[i][n] = A[n][i] = 1; A[i][n + 1] = A[n + 1][i] = from[i][0]; A[i][n + 2] = A[n + 2][i] = from[i][1];
      bx[i] = to[i][0]; by[i] = to[i][1];
    }
    const solve = b => {                                                   // Gaussian elimination with pivoting
      const M = A.map(r => Float64Array.from(r)), v = Float64Array.from(b);
      for (let c = 0; c < N; c++) {
        let p = c; for (let r = c + 1; r < N; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
        [M[c], M[p]] = [M[p], M[c]]; [v[c], v[p]] = [v[p], v[c]];
        const d = M[c][c] || 1e-12;
        for (let r = c + 1; r < N; r++) { const f = M[r][c] / d; if (!f) continue; for (let k = c; k < N; k++) M[r][k] -= f * M[c][k]; v[r] -= f * v[c]; }
      }
      const x = new Float64Array(N);
      for (let r = N - 1; r >= 0; r--) { let s = v[r]; for (let k = r + 1; k < N; k++) s -= M[r][k] * x[k]; x[r] = s / (M[r][r] || 1e-12); }
      return x;
    };
    const wx = solve(bx), wy = solve(by);
    return (x, y) => {
      let sx = wx[n] + wx[n + 1] * x + wx[n + 2] * y, sy = wy[n] + wy[n + 1] * x + wy[n + 2] * y;
      for (let i = 0; i < n; i++) { const r2 = (x - from[i][0]) ** 2 + (y - from[i][1]) ** 2; if (r2 > 1e-9) { const u = r2 * Math.log(r2); sx += wx[i] * u; sy += wy[i] * u; } }
      return [sx, sy];
    };
  }
  const SHAPE_ALIGN = [27, 28, 29, 30, 31, 33, 35, 36, 39, 42, 45];         // stable points: nose + eye corners
  function reshapeFace(img, lmT, lmS, strength) {
    strength = Math.max(0, Math.min(1, strength));
    const M = similarity(SHAPE_ALIGN.map(i => lmS[i]), SHAPE_ALIGN.map(i => lmT[i]));
    const sA = lmS.map(p => [M[0] * p[0] + M[1] * p[1] + M[2], M[3] * p[0] + M[4] * p[1] + M[5]]);
    const xs = lmT.map(p => p[0]), ys = lmT.map(p => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const fw = Math.max(...xs) - Math.min(...xs), fh = Math.max(...ys) - Math.min(...ys), R = Math.max(fw, fh) * 1.05;
    const lim = fw * 0.15, moved = [], newLm = lmT.map(p => p.slice());
    for (let i = 0; i <= 16; i++) {                                         // jaw line 0..16 -> source shape
      let dx = (sA[i][0] - lmT[i][0]) * strength, dy = (sA[i][1] - lmT[i][1]) * strength; const d = Math.hypot(dx, dy);
      if (d > lim) { dx *= lim / d; dy *= lim / d; }
      newLm[i] = [lmT[i][0] + dx, lmT[i][1] + dy]; moved.push(d);
    }
    if (Math.max(...moved) < 0.6) return { img, lm: lmT, changed: false };
    // LOCAL warp: each jaw point pulls only the pixels near it (Gaussian falloff), so hair / background
    // further away never move (the old global TPS warp could leave stripes far from the face).
    const sig = fw * 0.25, cut = sig * 3, cut2 = cut * cut, s2 = 2 * sig * sig, C = 0.8;
    const P = newLm.slice(0, 17), D = lmT.slice(0, 17).map((p, i) => [p[0] - P[i][0], p[1] - P[i][1]]);   // backward displacement
    // eyes / nose / mouth stay where they are: smooth elliptical protection zone
    const ix = [], iy = []; for (let i = 27; i < 68; i++) { ix.push(lmT[i][0]); iy.push(lmT[i][1]); }
    const ecx = (Math.min(...ix) + Math.max(...ix)) / 2, ecy = (Math.min(...iy) + Math.max(...iy)) / 2;
    const erx = (Math.max(...ix) - Math.min(...ix)) / 2 * 1.05, ery = (Math.max(...iy) - Math.min(...iy)) / 2 * 1.05;
    const w = img.width, h = img.height, out = new Uint8ClampedArray(img.data), o = [0, 0, 0];
    const jx = P.map(p => p[0]), jy = P.map(p => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...jx) - cut)), x1 = Math.min(w - 1, Math.ceil(Math.max(...jx) + cut));
    const y0 = Math.max(0, Math.floor(Math.min(...jy) - cut)), y1 = Math.min(h - 1, Math.ceil(Math.max(...jy) + cut));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      let sw = 0, dx = 0, dy = 0;
      for (let i = 0; i < 17; i++) { const r2 = (x - P[i][0]) ** 2 + (y - P[i][1]) ** 2; if (r2 > cut2) continue; const g = Math.exp(-r2 / s2); sw += g; dx += g * D[i][0]; dy += g * D[i][1]; }
      if (sw < 1e-4) continue;
      dx /= sw + C; dy /= sw + C;                                         // smooth falloff, no hard edges
      const e = Math.sqrt(((x - ecx) / erx) ** 2 + ((y - ecy) / ery) ** 2), u = Math.min(1, Math.max(0, (e - 0.85) / 0.6));
      const k = u * u * (3 - 2 * u); dx *= k; dy *= k;
      if (Math.abs(dx) + Math.abs(dy) < 0.02) continue;
      sampleClamp(img, x + dx, y + dy, o); const p = (y * w + x) * 4;
      out[p] = o[0]; out[p + 1] = o[1]; out[p + 2] = o[2];
    }
    return { img: { data: out, width: w, height: h }, lm: newLm, changed: true, maxMove: Math.max(...moved) / fw };
  }

  // ---------- 68-point landmarks (2DFAN4): better alignment at any angle, mouth-open + pose analysis ----------
  async function landmarks68(ort, session, img, box) {
    const bw = box[2] - box[0], bh = box[3] - box[1], sc = 195 / Math.max(1, Math.max(bw, bh));
    const M = [sc, 0, (256 - (box[2] + box[0]) * sc) * 0.5, 0, sc, (256 - (box[3] + box[1]) * sc) * 0.5];
    const t = cropTensor(img, M, 256, 0, 255, true), IM = invert(M);
    const out = await session.run({ input: new ort.Tensor("float32", t, [1, 3, 256, 256]) });
    const lm = out["landmarks"].data, pts = [];
    for (let i = 0; i < 68; i++) { const u = lm[i * 3] / 64 * 256, v = lm[i * 3 + 1] / 64 * 256; pts.push([IM[0] * u + IM[1] * v + IM[2], IM[3] * u + IM[4] * v + IM[5]]); }
    return pts;
  }
  const mean2 = (pts, a, b) => { let x = 0, y = 0; for (let i = a; i < b; i++) { x += pts[i][0]; y += pts[i][1]; } return [x / (b - a), y / (b - a)]; };
  function kps5From68(p) { return [mean2(p, 36, 42), mean2(p, 42, 48), p[30].slice(), p[48].slice(), p[54].slice()]; }
  function analyzePose(p) {
    const le = mean2(p, 36, 42), re = mean2(p, 42, 48), nose = p[30], mid = [(le[0] + re[0]) / 2, (le[1] + re[1]) / 2];
    const ex = re[0] - le[0], ey = re[1] - le[1], io = Math.hypot(ex, ey) || 1, ux = ex / io, uy = ey / io, vx = -uy, vy = ux;
    const roll = Math.atan2(ey, ex) * 180 / Math.PI;
    const r = ((nose[0] - mid[0]) * ux + (nose[1] - mid[1]) * uy) / io;                 // sideways nose offset
    const yaw = Math.sign(r) * Math.asin(Math.min(1, Math.abs(r) / 0.85)) * 180 / Math.PI;
    const mm = [(p[48][0] + p[54][0]) / 2, (p[48][1] + p[54][1]) / 2];
    const dn = ((nose[0] - mid[0]) * vx + (nose[1] - mid[1]) * vy) / io, dm = ((mm[0] - mid[0]) * vx + (mm[1] - mid[1]) * vy) / io;
    const pitchDev = dm > 0.1 ? dn / dm - 0.65 : 0;                                      // 0 = frontal view
    const d = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1]);
    const mouth = ((d(61, 67) + d(62, 66) + d(63, 65)) / 3) / Math.max(1, d(60, 64));    // inner-lip gap / mouth width
    return { roll, yaw, pitchDev, mouth };
  }
  // ---------- occlusion / face-region mask (XSeg): keeps hair, hands, glasses, hats from the original ----------
  function gauss(a, size, sigma) {
    const R = Math.ceil(sigma * 3), k = []; let s = 0; for (let i = -R; i <= R; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); k.push(v); s += v; } for (let i = 0; i < k.length; i++) k[i] /= s;
    const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let v = 0; for (let i = -R; i <= R; i++) v += a[y * size + Math.min(size - 1, Math.max(0, x + i))] * k[i + R]; tmp[y * size + x] = v; }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let v = 0; for (let i = -R; i <= R; i++) v += tmp[Math.min(size - 1, Math.max(0, y + i)) * size + x] * k[i + R]; out[y * size + x] = v; }
    return out;
  }
  // session can be one XSeg model or an array of them: the masks are combined with MIN, so anything that
  // ANY model sees in front of the face (hand, cup, phone, hair, glasses) is kept from the original photo.
  async function occlusion(ort, session, img, M) {
    const list = Array.isArray(session) ? session.filter(Boolean) : [session];
    const t = cropTensor(img, M, 256, 0, 255, true), plane = 256 * 256, m = new Float32Array(plane).fill(1);
    for (const s of list) {
      const nhwc = new Float32Array(plane * 3);                       // fresh buffer per run (the worker takes ownership)
      for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) nhwc[i * 3 + c] = t[c * plane + i];
      const out = await s.run({ input: new ort.Tensor("float32", nhwc, [1, 256, 256, 3]) });
      const o = (out["output"] || out[Object.keys(out)[0]]).data;
      for (let i = 0; i < plane; i++) m[i] = Math.min(m[i], Math.min(1, Math.max(0, o[i])));
    }
    const b = gauss(m, 256, 5); for (let i = 0; i < plane; i++) b[i] = (Math.min(1, Math.max(0.5, b[i])) - 0.5) * 2;
    return b;
  }
  // carry a 256-crop mask from the previous video frame into the current crop (for flicker-free masks)
  function warpMask(prev, Mprev, Mcur, size) {
    const S = size || 256, mx = S - 1, IM = invert(Mcur), out = new Float32Array(S * S);
    for (let v = 0; v < S; v++) for (let u = 0; u < S; u++) {
      const x = IM[0] * u + IM[1] * v + IM[2], y = IM[3] * u + IM[4] * v + IM[5];
      const pu = Mprev[0] * x + Mprev[1] * y + Mprev[2], pv = Mprev[3] * x + Mprev[4] * y + Mprev[5];
      if (pu < 0 || pv < 0 || pu > mx || pv > mx) { out[v * S + u] = -1; continue; }
      const u0 = Math.floor(pu), v0 = Math.floor(pv), u1 = Math.min(mx, u0 + 1), v1 = Math.min(mx, v0 + 1), tu = pu - u0, tv = pv - v0;
      out[v * S + u] = (prev[v0 * S + u0] * (1 - tu) + prev[v0 * S + u1] * tu) * (1 - tv) + (prev[v1 * S + u0] * (1 - tu) + prev[v1 * S + u1] * tu) * tv;
    }
    return out;
  }

  // ---------- face restoration (GFPGAN 1.4, 512px) : removes blur / adds detail ----------
  const TFFHQ = [[0.37691676, 0.46864664], [0.62285697, 0.46912813], [0.50123859, 0.61331904], [0.39308822, 0.72541100], [0.61150205, 0.72490465]].map(p => [p[0] * 512, p[1] * 512]);
  async function enhance(ort, session, img, kps, size) {
    size = size || 512;
    const M = similarity(kps, TFFHQ.map(p => [p[0] * size / 512, p[1] * size / 512])), t = cropTensor(img, M, size, 127.5, 127.5);
    const out = await session.run({ input: new ort.Tensor("float32", t, [1, 3, size, size]) });
    const o = (out["output"] || out[Object.keys(out)[0]]).data, plane = size * size, rgba = new Uint8ClampedArray(plane * 4);
    for (let i = 0; i < plane; i++) { for (let c = 0; c < 3; c++) rgba[i * 4 + c] = (o[c * plane + i] + 1) * 127.5; rgba[i * 4 + 3] = 255; }
    return { pred: { data: rgba, width: size, height: size }, mask: new Float32Array(plane).fill(1), M, size };
  }
  function pasteHyper(img, pred, mask, M, size, opts) {
    const w = img.width, h = img.height, out = new Uint8ClampedArray(img.data), IM = invert(M), mx = size - 1;
    const match = Math.max(0, Math.min(1, (opts && opts.match) || 0));
    // skin-tone / light match: compare swapped crop with the original target crop (inner face area)
    let mp = [0, 0, 0], sp = [1, 1, 1], mt = [0, 0, 0], kk = [1, 1, 1];
    if (match > 0) {
      const A = [0, 0, 0], B = [0, 0, 0], A2 = [0, 0, 0], B2 = [0, 0, 0], p = [0, 0, 0], q = [0, 0, 0]; let n = 0;
      const sc = size / 256, st = Math.max(1, Math.round(4 * sc));
      for (let v = 56 * sc; v < 210 * sc; v += st) for (let u = 56 * sc; u < 200 * sc; u += st) {
        const x = IM[0] * u + IM[1] * v + IM[2], y = IM[3] * u + IM[4] * v + IM[5];
        if (x < 0 || y < 0 || x > w - 1 || y > h - 1) continue;
        sampleClamp(pred, u, v, p); sampleClamp(img, x, y, q); n++;
        for (let c = 0; c < 3; c++) { A[c] += p[c]; A2[c] += p[c] * p[c]; B[c] += q[c]; B2[c] += q[c] * q[c]; }
      }
      if (n > 50) for (let c = 0; c < 3; c++) {
        mp[c] = A[c] / n; mt[c] = B[c] / n;
        const vp = Math.sqrt(Math.max(1, A2[c] / n - mp[c] * mp[c])), vt = Math.sqrt(Math.max(1, B2[c] / n - mt[c] * mt[c]));
        kk[c] = Math.min(1.18, Math.max(0.85, vt / vp));
      }
    }
    const inset = size * 0.07, feather = size * 0.10;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    [[0, 0], [mx, 0], [0, mx], [mx, mx]].forEach(([u, v]) => {
      const x = IM[0] * u + IM[1] * v + IM[2], y = IM[3] * u + IM[4] * v + IM[5];
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    });
    x0 = Math.max(0, Math.floor(x0) - 1); y0 = Math.max(0, Math.floor(y0) - 1);
    x1 = Math.min(w - 1, Math.ceil(x1) + 1); y1 = Math.min(h - 1, Math.ceil(y1) + 1);
    const o = [0, 0, 0];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = M[0] * x + M[1] * y + M[2], v = M[3] * x + M[4] * y + M[5];
      const dEdge = Math.min(u - inset, mx - inset - u, v - inset, mx - inset - v);
      if (dEdge <= 0) continue;
      let a = Math.min(1, dEdge / feather); a = a * a * (3 - 2 * a);
      const uc = Math.min(mx, Math.max(0, u)), vc = Math.min(mx, Math.max(0, v));
      const iu = Math.floor(uc), iv = Math.floor(vc), ju = Math.min(mx, iu + 1), jv = Math.min(mx, iv + 1), fu = uc - iu, fv = vc - iv;
      const mm = (mask[iv * size + iu] * (1 - fu) + mask[iv * size + ju] * fu) * (1 - fv) + (mask[jv * size + iu] * (1 - fu) + mask[jv * size + ju] * fu) * fv;
      a *= mm * ((opts && opts.alpha != null) ? opts.alpha : 1); if (a <= 0.003) continue;
      sampleClamp(pred, u, v, o);
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = a * o[c] + (1 - a) * img.data[i + c];
    }
    return out;
  }

  return { similarity, invert, template, detect, detectAll, enhance, landmarks68, kps5From68, analyzePose, occlusion, warpMask, reshapeFace, embed, swap, swapHyper, pasteHyper, sharpen, paste, cropTensor };
});
