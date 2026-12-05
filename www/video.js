"use strict";
// ================= VIDEO MODE (up to 10 s, no sound) =================
// Frames are read from the video one by one, the chosen face is tracked and swapped in every frame,
// and the frames are encoded straight into an MP4 file (WebCodecs + mp4-muxer). Nothing is uploaded.
const VID_MAX_SEC = 10;
let vStop = false, vLast = null;

function setMode(m) {
  if (busy) return;
  mode = m;
  $("modePhoto").className = m === "photo" ? "on" : ""; $("modeVideo").className = m === "video" ? "on" : "";
  $("dstPick").hidden = m === "video"; $("vidPick").hidden = m !== "video"; $("vidOpts").hidden = m !== "video";
  $("resultArea").hidden = true; $("vResultArea").hidden = true;
  refresh(); estimate();
}
$("modePhoto").addEventListener("click", () => setMode("photo"));
$("modeVideo").addEventListener("click", () => setMode("video"));
for (const id of ["fpsSel", "resSel", "vidHd", "vBoostSel"]) $(id).addEventListener("change", estimate);

function waitMeta(v) {
  return new Promise((res, rej) => {
    if (v.readyState >= 1) return res(v);
    const ok = () => { done(); res(v); }, bad = () => { done(); rej(new Error("This video format cannot be read on this phone. Try an MP4 (H.264) video.")); };
    const to = setTimeout(bad, 15000);
    function done() { clearTimeout(to); v.removeEventListener("loadedmetadata", ok); v.removeEventListener("error", bad); }
    v.addEventListener("loadedmetadata", ok); v.addEventListener("error", bad);
  });
}
function seekTo(v, t) {
  return new Promise(res => {
    const on = () => { done(); res(); }, to = setTimeout(on, 5000);
    function done() { clearTimeout(to); v.removeEventListener("seeked", on); }
    v.addEventListener("seeked", on); v.currentTime = t;
  });
}
function grab(v, maxSide) {
  const s = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
  const w = Math.max(2, Math.round(v.videoWidth * s / 2) * 2), h = Math.max(2, Math.round(v.videoHeight * s / 2) * 2);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(v, 0, 0, w, h);
  return { data: x.getImageData(0, 0, w, h).data, width: w, height: h };
}
function newVideoEl(url) { const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url; return v; }

$("vidFile").addEventListener("change", async e => {
  const f = e.target.files[0]; if (!f) return;
  if (vidItem && vidItem.url) URL.revokeObjectURL(vidItem.url);
  vidItem = null; const url = URL.createObjectURL(f);
  try {
    status("Reading video...");
    const v = newVideoEl(url); await waitMeta(v);
    const full = isFinite(v.duration) && v.duration > 0 ? v.duration : VID_MAX_SEC;
    await seekTo(v, Math.min(0.1, full / 2));
    if (!v.videoWidth) throw new Error("This video format cannot be read on this phone. Try an MP4 (H.264) video.");
    const t = grab(v, 360), c = document.createElement("canvas"); c.width = t.width; c.height = t.height;
    c.getContext("2d").putImageData(new ImageData(t.data, t.width, t.height), 0, 0);
    const vh = Math.min(v.videoWidth, v.videoHeight), q = vh >= 2160 ? "4K" : vh >= 1080 ? "1080p" : vh >= 720 ? "720p" : vh + "p";
    vidItem = { url, full, dur: Math.min(VID_MAX_SEC, full), w: v.videoWidth, h: v.videoHeight, thumb: c.toDataURL("image/jpeg", 0.85) };
    v.removeAttribute("src"); v.load();
    showPick("vidPick", [vidItem], q + " · " + vidItem.dur.toFixed(1) + " s");
    if (full > VID_MAX_SEC + 0.05) toast("The video is " + full.toFixed(0) + " s long. Only the first 10 seconds will be used.");
    status("Ready.");
  } catch (err) {
    URL.revokeObjectURL(url); showPick("vidPick", [], ""); toast(String(err && err.message || err), "err"); status("Ready.");
  }
  refresh(); estimate();
});

function fmtTime(s) { s = Math.max(0, Math.round(s)); return s >= 60 ? Math.floor(s / 60) + " min " + (s % 60) + " s" : s + " s"; }
function estimate() {
  if (mode !== "video") return;
  if (!vidItem) { $("vidEst").textContent = "Longer videos are cut to the first 10 seconds. Sound is removed."; return; }
  const fps = +$("fpsSel").value, n = Math.max(1, Math.floor(vidItem.dur * fps));
  const per = ((+$("resSel").value > 1280 ? 8 : 6) + ($("vidHd").checked ? 8 : 0)) * (+$("vBoostSel").value === 2 ? 3 : 1) * (ENGINE === "gpu" ? 0.4 : 1);   // seconds per frame, measured ~6 s at 720p on a single CPU thread
  $("vidEst").textContent = n + " frames to process. Rough time on a phone: " + fmtTime(n * per) + " – " + fmtTime(n * per * 2.5) + ". Keep the app open and the screen on.";
}

// ---------- encoder: MP4 via WebCodecs (H.264, else VP9); fallback WebM via MediaRecorder ----------
async function makeEncoder(w, h, fps) {
  if (typeof VideoEncoder !== "undefined" && typeof Mp4Muxer !== "undefined") {
    const cands = [["avc", "avc1.640028"], ["avc", "avc1.4d0028"], ["avc", "avc1.42001f"], ["vp9", "vp09.00.10.08"]];
    for (const [mc, codec] of cands) {
      const cfg = { codec, width: w, height: h, bitrate: Math.round(Math.min(16e6, Math.max(2e6, w * h * fps * 0.15))), framerate: fps };
      if (mc === "avc") cfg.avc = { format: "avc" };
      try { const s = await VideoEncoder.isConfigSupported(cfg); if (!s.supported) continue; } catch (e) { continue; }
      const target = new Mp4Muxer.ArrayBufferTarget();
      const muxer = new Mp4Muxer.Muxer({ target, video: { codec: mc, width: w, height: h, frameRate: fps }, fastStart: "in-memory" });
      let err = null;
      const enc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } });
      enc.configure(cfg);
      return {
        kind: "mp4", codec,
        async add(canvas, i) {
          if (err) throw err;
          const f = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
          enc.encode(f, { keyFrame: i % (fps * 2) === 0 }); f.close();
          while (enc.encodeQueueSize > 3) await new Promise(r => setTimeout(r, 10));
        },
        async finish() { await enc.flush(); if (err) throw err; muxer.finalize(); enc.close(); return new Blob([target.buffer], { type: "video/mp4" }); },
        close() { try { enc.close(); } catch (e) {} }
      };
    }
  }
  if (typeof MediaRecorder === "undefined") throw new Error("This phone cannot create video files in the app.");
  const frames = [];
  return {
    kind: "webm", codec: "MediaRecorder",
    async add(canvas) { frames.push(await new Promise(r => canvas.toBlob(r, "image/jpeg", 0.92))); },
    async finish() {
      const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d");
      const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(m => MediaRecorder.isTypeSupported(m)) || "";
      const rec = new MediaRecorder(c.captureStream(fps), mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : {}), chunks = [];
      rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise(r => { rec.onstop = r; });
      rec.start();
      for (const b of frames) { const bmp = await createImageBitmap(b); x.drawImage(bmp, 0, 0); bmp.close && bmp.close(); await new Promise(r => setTimeout(r, 1000 / fps)); }
      await new Promise(r => setTimeout(r, 300)); rec.stop(); await stopped;
      return new Blob(chunks, { type: "video/webm" });
    },
    close() {}
  };
}
function watermark(ctx, w, h) {
  const fs = Math.max(12, w / 40); ctx.font = fs + "px sans-serif"; ctx.fillStyle = "rgba(255,255,255,.88)"; ctx.strokeStyle = "rgba(0,0,0,.6)"; ctx.lineWidth = 3; ctx.textAlign = "right"; ctx.textBaseline = "alphabetic";
  ctx.strokeText("AI generated", w - 10, h - 10); ctx.fillText("AI generated", w - 10, h - 10);
}
const center = b => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
async function rel(s) { for (const x of [].concat(s || [])) { try { await x.release(); } catch (e) {} } }

// ---------- main video swap ----------
async function runVideo() {
  busy = true; vStop = false; refresh();
  $("setupArea").hidden = true; $("goBar").hidden = true; $("resultArea").hidden = true; $("vResultArea").hidden = true;
  $("progCard").classList.add("on"); $("exprBox").style.display = "none"; $("scanCanvas").style.display = "none"; $("stopBtn").hidden = false;
  $("progCard").scrollIntoView({ behavior: "smooth", block: "start" });
  const fps = +$("fpsSel").value, maxSide = +$("resSel").value, match = +$("matchRange").value / 100, sharp = +$("sharpRange").value / 100;
  const hd = $("vidHd").checked && hdReady ? Math.max(0.4, +$("hdRange").value / 100) : 0;
  let det = null, sess = null, hyper = null, xs = null, gf = null, enc = null;
  const v = newVideoEl(vidItem.url);
  try {
    setPhase(1); setProg(1, "Opening video..."); await waitMeta(v);
    const dur = Math.min(VID_MAX_SEC, isFinite(v.duration) && v.duration > 0 ? v.duration : VID_MAX_SEC), N = Math.max(1, Math.floor(dur * fps));
    let buf = await fetchModel("scrfd", () => {}); det = await makeSession(buf); buf = null;
    setProg(2, "Scanning the source face..."); await tick();
    const srcs = srcItems.map(x => x.img), srcFaces = [];
    for (let i = 0; i < srcs.length; i++) {
      const all = (await FS.detectAll(ort, det, srcs[i])) || (await FS.detectAll(ort, det, srcs[i], 0.3));
      if (!all) throw new Error("No face found in source photo " + (i + 1) + ".");
      let f = all[0]; if (i === 0 && all.length > 1) f = all[(await chooseFaces(srcs[i], all, "Which face do you want to use?", false))[0]];
      srcFaces.push(f);
    }
    setProg(3, "Scanning the first frame..."); await seekTo(v, 0.001);
    const f0 = grab(v, maxSide);
    const first = (await FS.detectAll(ort, det, f0)) || (await FS.detectAll(ort, det, f0, 0.3));
    if (!first) throw new Error("No face found at the start of the video. Use a video where the face is visible in the first frame.");
    let track = first[0]; if (first.length > 1) track = first[(await chooseFaces(f0, first, "Which face in the video should be replaced?", false))[0]];

    setProg(4, "Analysing the source face..."); buf = await fetchModel("fan", () => {}); sess = await makeSession(buf); buf = null;
    for (let i = 0; i < srcs.length; i++) await refineFace(sess, srcs[i], srcFaces[i]);
    await rel(sess); sess = null;

    setPhase(2); setProg(6, "Learning the source face..."); buf = await fetchModel("arcface", () => {}); sess = await makeSession(buf); buf = null;
    const lat = new Float32Array(512);
    for (let i = 0; i < srcs.length; i++) {
      const f = srcFaces[i], w = Math.max(0.3, Math.min(1, f.score)) * (1 - Math.min(0.6, Math.abs(f.pose.yaw) / 100)) * (f.lmOk ? 1 : 0.7);
      const e = await FS.embed(ort, sess, null, srcs[i], f.k); for (let j = 0; j < 512; j++) lat[j] += e[j] * w;
    }
    let nn = 0; for (let j = 0; j < 512; j++) nn += lat[j] * lat[j]; nn = Math.sqrt(nn) || 1; for (let j = 0; j < 512; j++) lat[j] /= nn;
    await rel(sess); sess = null;

    const srcEye = $("eyeColor").checked ? sourceEyeColor(srcs, srcFaces) : null;
    setPhase(3); setProg(8, "Loading swap models (needs about 2 GB RAM)..."); await tick();
    buf = await fetchModel("hyper", () => {}); hyper = await makeSession(buf, "hyper"); buf = null;
    buf = await fetchModel("xseg", () => {}); xs = [await makeSession(buf)]; buf = null;
    buf = await fetchModel("xseg3", () => {}); xs.push(await makeSession(buf)); buf = null;
    const ek = enhKey(); if (hd) { setProg(10, "Loading HD enhancer..."); buf = await fetchModel(ek, () => {}); gf = await makeSession(buf, ek); buf = null; }
    const vBoost = +$("vBoostSel").value || 1;

    enc = await makeEncoder(f0.width, f0.height, fps);
    const out = document.createElement("canvas"); out.width = f0.width; out.height = f0.height; const octx = out.getContext("2d");
    const sc = $("scanCanvas"), ps = Math.min(1, 480 / f0.width); sc.width = Math.round(f0.width * ps); sc.height = Math.round(f0.height * ps); sc.style.display = "block";
    const sctx = sc.getContext("2d");
    // One-Euro filter on the 5 landmarks (in face-width units): kills jitter when still, follows fast moves
    const oe = { x: null, dx: null, t: 0 }, MINC = 1.0, BETA = 8, DC = 1.0, Te = 1 / fps;
    const alphaOf = fc => 1 / (1 + 1 / (2 * Math.PI * fc * Te));
    function smooth(k, fw) {
      const z = k.flat().map(v => v / fw);
      if (!oe.x) { oe.x = z; oe.dx = z.map(() => 0); return k; }
      const ad = alphaOf(DC), nx = [];
      for (let j = 0; j < z.length; j++) {
        const d = (z[j] - oe.x[j]) / Te; oe.dx[j] = oe.dx[j] + ad * (d - oe.dx[j]);
        const a = alphaOf(MINC + BETA * Math.abs(oe.dx[j])); nx.push(oe.x[j] + a * (z[j] - oe.x[j]));
      }
      oe.x = nx; const out = []; for (let j = 0; j < 5; j++) out.push([nx[j * 2] * fw, nx[j * 2 + 1] * fw]); return out;
    }
    const resetTrack = () => { oe.x = null; vel = null; lastK = null; prevMask = null; prevM = null; };
    let vel = null, lastK = null, coast = 0, prevMask = null, prevM = null, swapped = 0, held = 0; const COAST = Math.max(3, Math.round(fps * 0.6));
    const t0 = performance.now();
    for (let i = 0; i < N; i++) {
      if (vStop) throw new Error("Stopped.");
      let frame = f0; if (i > 0) { await seekTo(v, Math.min(dur - 0.01, i / fps)); frame = grab(v, maxSide); }
      const tw = track.box[2] - track.box[0], tc = center(track.box);
      const pick = all => { let best = null, bd = 1e9; for (const f of all || []) { const c = center(f.box), d = Math.hypot(c[0] - tc[0], c[1] - tc[1]); if (d < bd) { bd = d; best = f; } } return bd <= tw * (1 + 0.5 * coast) ? best : null; };
      let face = pick(await FS.detectAll(ort, det, frame));
      if (!face) face = pick(await FS.detectAll(ort, det, frame, 0.25));                 // hand / blur in front: try harder
      let k = null;
      if (face) {
        track = face; coast = 0;
        const raw = face.kps;
        if (lastK) vel = raw.map((p, j) => [p[0] - lastK[j][0], p[1] - lastK[j][1]]);
        k = smooth(raw, tw); lastK = raw;
      } else if (lastK && coast < COAST) {                                          // face hidden for a moment: keep swapping
        coast++; const damp = Math.pow(0.6, coast);
        const pred = lastK.map((p, j) => vel ? [p[0] + vel[j][0] * damp, p[1] + vel[j][1] * damp] : p.slice());
        lastK = pred; k = smooth(pred, tw); held++;
        const dx = pred[2][0] - (track.kps ? track.kps[2][0] : pred[2][0]), dy = pred[2][1] - (track.kps ? track.kps[2][1] : pred[2][1]);
        track = { box: [track.box[0] + dx, track.box[1] + dy, track.box[2] + dx, track.box[3] + dy], kps: pred };
      } else resetTrack();
      let img = frame;
      if (k) {
        let r = await FS.swapHyper(ort, hyper, frame, k, lat, vBoost);
        if (hyper.onGpu && swapLooksBroken(r)) { toast("GPU gave a bad result, switching to CPU.", "err"); await rel(hyper); hyper = await makeSession(await fetchModel("hyper", () => {})); r = await FS.swapHyper(ort, hyper, frame, k, lat, vBoost); }
        r.pred = FS.sharpen(r.pred, sharp);
        const oc = await faceMask(xs, frame, r);
        const m = new Float32Array(oc.length); for (let j = 0; j < oc.length; j++) m[j] = r.mask[j] * oc[j];
        if (prevMask && prevMask.length === r.mask.length) {                                                                 // temporal smoothing of the mask
          const w = FS.warpMask(prevMask, prevM, r.M, r.size);
          for (let j = 0; j < m.length; j++) if (w[j] >= 0) m[j] = 0.72 * m[j] + 0.28 * w[j];
        }
        prevMask = m; prevM = r.M; r.mask = m;
        img = { data: FS.pasteHyper(frame, r.pred, r.mask, r.M, r.size, { match }), width: frame.width, height: frame.height };
        if (gf) {
          const e = await FS.enhance(ort, gf, img, k, enhSize(ek));
          e.mask = await faceMask(xs, img, e);
          img = { data: FS.pasteHyper(img, e.pred, e.mask, e.M, e.size, { alpha: hd }), width: frame.width, height: frame.height };
        }
        if (srcEye) img = FS.transferEyeColor(img, FS.eyesOf(k, null), srcEye, 1).img;
        swapped++;
      }
      octx.putImageData(new ImageData(img.data, img.width, img.height), 0, 0); watermark(octx, out.width, out.height);
      await enc.add(out, i);
      sctx.drawImage(out, 0, 0, sc.width, sc.height);
      const el = (performance.now() - t0) / 1000, left = el / (i + 1) * (N - i - 1);
      setProg(12 + 85 * (i + 1) / N, "Frame " + (i + 1) + " / " + N + " · about " + fmtTime(left) + " left"); await tick();
    }
    setPhase(4); setProg(98, "Creating the video file..."); await tick();
    for (const s of [hyper, xs, gf, det]) await rel(s); hyper = xs = gf = det = null;
    const blob = await enc.finish(); enc = null;
    if (vLast && vLast.url) URL.revokeObjectURL(vLast.url);
    vLast = { blob, url: URL.createObjectURL(blob), ext: blob.type === "video/mp4" ? "mp4" : "webm" };
    $("resultVideo").src = vLast.url;
    $("vInfo").textContent = N + " frames · " + fps + " fps · " + out.width + "×" + out.height + " · face replaced in " + swapped + " of " + N + " frames · " + (blob.size / 1048576).toFixed(1) + " MB";
    setProg(100, "Done!" + (swapped < N ? " (In " + (N - swapped) + " frames no face was found, those frames are unchanged.)" : "")); setPhase(5);
    $("vResultArea").hidden = false; $("vResultArea").scrollIntoView({ behavior: "smooth", block: "start" });
    try { await $("resultVideo").play(); } catch (e) {}
  } catch (e) {
    for (const s of [sess, hyper, xs, gf, det]) await rel(s);
    if (enc) enc.close();
    $("setupArea").hidden = false; $("goBar").hidden = false;
    const m = String(e && e.message || e);
    if (m === "Cancelled." || m === "Stopped.") status(m); else { status("Error: " + explain(e)); toast("Something went wrong. See the message above.", "err"); console.error(e); }
  } finally {
    $("stopBtn").hidden = true; v.removeAttribute("src"); try { v.load(); } catch (e) {}
  }
  busy = false; refresh();
}
$("stopBtn").addEventListener("click", () => { vStop = true; status("Stopping after this frame..."); });

// ---------- save / share video ----------
const vName = () => "FaceMaskAI_" + new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "." + vLast.ext;
$("vSaveBtn").addEventListener("click", async () => {
  if (!vLast) return; const btn = $("vSaveBtn"); btn.disabled = true;
  try {
    const name = vName();
    if (native()) {
      try {
        const G = plugin("GallerySaver"), { id } = await G.beginVideo({ name, mime: vLast.blob.type });
        const CH = 768 * 1024;
        for (let o = 0; o < vLast.blob.size; o += CH) { await G.appendVideo({ id, data: await blobB64(vLast.blob.slice(o, o + CH)) }); btn.textContent = "Saving... " + Math.min(100, Math.round((o + CH) / vLast.blob.size * 100)) + "%"; }
        await G.finishVideo({ id }); toast("Saved to Gallery → Movies/FaceMaskAI", "ok");
      } catch (e) { toast("Gallery save failed, opening Share instead (" + (e && e.message || e) + ")", "err"); await shareVideoNative(name); }
    } else { const a = document.createElement("a"); a.download = name; a.href = vLast.url; document.body.appendChild(a); a.click(); a.remove(); toast("Download started.", "ok"); }
  } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast("Save failed: " + (e && e.message || e), "err"); }
  btn.textContent = "⬇ Save video to Gallery"; btn.disabled = false;
});
async function shareVideoNative(name) {
  const F = plugin("Filesystem"), CH = 768 * 1024; let uri = null;
  for (let o = 0; o < vLast.blob.size; o += CH) {
    const data = await blobB64(vLast.blob.slice(o, o + CH));
    if (o === 0) uri = (await F.writeFile({ path: name, data, directory: "CACHE" })).uri; else await F.appendFile({ path: name, data, directory: "CACHE" });
  }
  await plugin("Share").share({ title: "Face Mask AI", url: uri, dialogTitle: "Share video" });
}
$("vShareBtn").addEventListener("click", async () => {
  if (!vLast) return;
  try {
    if (native()) await shareVideoNative(vName());
    else { const f = new File([vLast.blob], vName(), { type: vLast.blob.type }); if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f] }); else toast("Sharing is not supported here. Use Save."); }
  } catch (e) { if (!/cancel|abort/i.test(String(e && e.message))) toast("Share failed: " + (e && e.message || e), "err"); }
});
$("vAgainBtn").addEventListener("click", () => {
  $("vResultArea").hidden = true; $("progCard").classList.remove("on"); $("setupArea").hidden = false; $("goBar").hidden = false;
  $("resultVideo").removeAttribute("src"); if (vLast) { URL.revokeObjectURL(vLast.url); vLast = null; }
  if (vidItem) URL.revokeObjectURL(vidItem.url); vidItem = null; $("vidFile").value = ""; showPick("vidPick", [], "");
  refresh(); estimate(); window.scrollTo({ top: 0, behavior: "smooth" });
});
estimate();
