"use strict";
const ORT_DIST = new URL("ort/", location.href).href;
const GH = "https://github.com/facefusion/facefusion-assets/releases/download/";
const DEFAULT_BASES = ["https://huggingface.co/facefusion/models-3.0.0/resolve/main/", GH + "models-3.0.0/"];
const MODELS = {
  scrfd:   { file: "scrfd_2.5g.onnx",        size: 3295067 },
  arcface: { file: "arcface_w600k_r50.onnx", size: 174388474 },
  gfpgan:  { file: "gfpgan_1.4.onnx",        size: 340299087 },
  gpen512: { file: "gpen_bfr_512.onnx",      size: 284340240 },
  gpen1024:{ file: "gpen_bfr_1024.onnx",     size: 285203703 },
  fan:     { file: "2dfan4.onnx",            size: 97904803 },
  xseg:    { file: "xseg_1.onnx",            size: 70324286,
             bases: ["https://huggingface.co/facefusion/models-3.1.0/resolve/main/", GH + "models-3.1.0/"] },
  xseg3:   { file: "xseg_3.onnx",            size: 70327709,
             bases: ["https://huggingface.co/facefusion/models-3.2.0/resolve/main/", GH + "models-3.2.0/"] },
  hyper:   { file: "hyperswap_1a_256.onnx",  size: 402742682,
             bases: ["https://huggingface.co/facefusion/models-3.3.0/resolve/main/", GH + "models-3.3.0/"] }
};
const MAX_SIDE = 1600, CACHE = "faceswap-models-v1", TERMS_VERSION = "2026-11-29", KEY = "fs_terms_accepted";

const $ = id => document.getElementById(id);
const tick = () => new Promise(r => setTimeout(r, 0));
const raf = () => new Promise(r => requestAnimationFrame(r));
const cap = () => window.Capacitor;
const native = () => { try { return !!(cap() && cap().isNativePlatform && cap().isNativePlatform()); } catch (e) { return false; } };
const plugin = n => cap().registerPlugin(n);
const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };

let toastTimer = 0;
function toast(msg, kind) {
  const t = $("toast"); t.textContent = msg; t.className = "show " + (kind || ""); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ""; }, kind === "err" ? 6000 : 3000);
}
const status = t => { $("statusBox").textContent = t; };
function setProg(p, t) { $("bar").style.width = p + "%"; $("pctText").textContent = Math.round(p) + "%"; if (t) status(t); }
function setPhase(n) { for (let i = 1; i <= 4; i++) $("ph" + i).className = i < n ? "done" : i === n ? "act" : ""; }

let cacheWarn = false, busy = false;
let last = { orig: null, result: null, pos: 0 };
// Engine: "cpu" (WASM in a worker, stable) or "gpu" (WebGPU, experimental: much faster on phones whose WebView supports it).
const ENGINE = (() => { try { return localStorage.getItem("fs_engine") === "gpu" && "gpu" in navigator ? "gpu" : "cpu"; } catch (e) { return "cpu"; } })();
try {
  const v = ENGINE === "gpu" ? ".jsep" : "";                      // the JSEP build contains the WebGPU backend
  ort.env.wasm.wasmPaths = { mjs: ORT_DIST + "ort-wasm-simd-threaded" + v + ".mjs", wasm: ORT_DIST + "ort-wasm-simd-threaded" + v + ".wasm" };
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  ort.env.wasm.proxy = ENGINE !== "gpu";                         // WebGPU cannot run in the proxy worker
} catch (e) {}

// ---------- settings persistence ----------
function bindRange(id, valId, key, def) {
  const el = $(id), v = store.get(key); if (v !== null) el.value = v; $(valId).textContent = el.value + "%";
  el.addEventListener("input", () => { $(valId).textContent = el.value + "%"; store.set(key, el.value); });
}
for (const [id, key] of [["boostSel", "fs_boost"], ["enhSel", "fs_enh"]]) { const v = store.get(key); if (v !== null) $(id).value = v; $(id).addEventListener("change", () => store.set(key, $(id).value)); }
bindRange("matchRange", "matchVal", "fs_match"); bindRange("sharpRange", "sharpVal", "fs_sharp"); bindRange("hdRange", "hdVal", "fs_hd");
$("baseUrl").value = store.get("fs_base") || "";
$("engineSel").value = ENGINE; $("engineNote").textContent = ENGINE === "gpu" ? "GPU mode is on. If results look wrong or the app closes, switch back to CPU." : "CPU works on every phone. Try GPU for 2–10× more speed if your phone supports WebGPU.";
$("engineSel").addEventListener("change", () => { store.set("fs_engine", $("engineSel").value); toast("Restarting the AI engine..."); setTimeout(() => location.reload(), 600); });
$("eyeColor").checked = store.get("fs_eye") !== "0"; $("eyeColor").addEventListener("change", () => store.set("fs_eye", $("eyeColor").checked ? "1" : "0"));
$("keepMouth").checked = store.get("fs_mouth") !== "0"; $("keepMouth").addEventListener("change", () => store.set("fs_mouth", $("keepMouth").checked ? "1" : "0"));
$("baseUrl").addEventListener("change", () => { store.set("fs_base", $("baseUrl").value.trim()); checkResources(); });
$("clearBtn").addEventListener("click", async () => {
  try { await caches.delete(CACHE); toast("Model cache cleared. Resources must be downloaded again.", "ok"); checkResources(); } catch (e) { toast("Could not clear cache: " + e.message, "err"); }
});

// ---------- photo pickers (every photo is decoded and copied into memory right away) ----------
let srcItems = [], dstItem = null, resReady = false;
let mode = "photo", vidItem = null;
function refresh() {
  const tgt = mode === "video" ? vidItem : dstItem;
  const ok = srcItems.length && tgt && $("consent").checked && resReady;
  $("goBtn").disabled = busy || !ok;
  $("goBtn").textContent = busy ? "Working..." : !resReady ? "Download AI resources first" : !srcItems.length || !tgt ? (mode === "video" ? "Choose a face photo and a video" : "Choose both photos to start") : !$("consent").checked ? "Tick the permission box to continue" : mode === "video" ? "Swap Faces in Video" : "Swap Faces";
  $("st1").className = srcItems.length ? "on" : ""; $("st2").className = tgt ? "on" : ""; $("st3").className = ok ? "on" : "";
}
function showPick(pickId, items, tag) {
  const pick = $(pickId); pick.querySelectorAll("img,.tag,.badge").forEach(n => n.remove());
  if (!items.length) { pick.classList.remove("has"); pick.querySelector(".ph").hidden = false; return; }
  const im = document.createElement("img"); im.alt = ""; im.src = items[0].thumb; pick.appendChild(im);
  const tg = document.createElement("span"); tg.className = "tag"; tg.textContent = tag; pick.appendChild(tg);
  if (items.length > 1) { const b = document.createElement("span"); b.className = "badge"; b.textContent = items.length + " photos"; pick.appendChild(b); }
  pick.classList.add("has"); pick.querySelector(".ph").hidden = true;
}
function renderSrc() {
  showPick("srcPick", srcItems, "Face to use");
  const strip = $("srcStrip"); strip.innerHTML = "";
  srcItems.forEach((it, i) => {
    const d = document.createElement("div"); d.className = "thumb"; const im = document.createElement("img"); im.alt = ""; im.src = it.thumb; d.appendChild(im);
    const x = document.createElement("button"); x.type = "button"; x.textContent = "✕"; x.setAttribute("aria-label", "Remove photo"); x.onclick = () => { srcItems.splice(i, 1); renderSrc(); refresh(); }; d.appendChild(x); strip.appendChild(d);
  });
  $("srcCount").textContent = srcItems.length ? srcItems.length + " / " + MAX_SRC + " photos of this person" : "";
}
async function ingestFiles(files, max) {
  const out = [], bad = [];
  for (const f of files.slice(0, max)) {
    try { out.push(await ingest(f)); } catch (e) { bad.push(f.name || "photo"); }
  }
  if (bad.length) toast("Could not open: " + bad.join(", ") + ". Use a JPG or PNG photo.", "err");
  return out;
}
$("srcFile").addEventListener("change", async e => {
  const files = Array.from(e.target.files || []); if (!files.length) return;
  const room = MAX_SRC - srcItems.length; if (room <= 0) { toast("Maximum " + MAX_SRC + " photos. Remove one first."); return; }
  status("Loading photos...");
  const add = await ingestFiles(files, room);        // decoded + copied BEFORE the picker value is reset
  e.target.value = "";
  srcItems = srcItems.concat(add); if (files.length > room) toast("Maximum " + MAX_SRC + " photos used.");
  renderSrc(); refresh(); status("Ready.");
});
$("dstFile").addEventListener("change", async e => {
  const f = e.target.files[0]; if (!f) return;
  const r = await ingestFiles([f], 1); e.target.value = ""; if (!r.length) return;
  dstItem = r[0]; showPick("dstPick", [dstItem], "Target"); refresh();
});
$("consent").addEventListener("change", refresh);

// ---------- image loading ----------
async function ingest(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) { bmp = await new Promise((res, rej) => { const im = new Image(), u = URL.createObjectURL(file); im.onload = () => { URL.revokeObjectURL(u); res(im); }; im.onerror = () => rej(new Error("unsupported image")); im.src = u; }); }
  const w0 = bmp.width, h0 = bmp.height; if (!w0 || !h0) throw new Error("empty image");
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w0 * s)); c.height = Math.max(1, Math.round(h0 * s));
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0, c.width, c.height);
  const id = x.getImageData(0, 0, c.width, c.height);
  const ts = Math.min(1, 360 / Math.max(c.width, c.height)), tc = document.createElement("canvas"); tc.width = Math.max(1, Math.round(c.width * ts)); tc.height = Math.max(1, Math.round(c.height * ts));
  tc.getContext("2d").drawImage(c, 0, 0, tc.width, tc.height);
  try { bmp.close && bmp.close(); } catch (e) {}
  return { img: { data: id.data, width: c.width, height: c.height }, thumb: tc.toDataURL("image/jpeg", 0.85) };
}
function imgToCanvas(img, maxW) {
  const s = Math.min(1, (maxW || img.width) / img.width), c = document.createElement("canvas");
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  const t = document.createElement("canvas"); t.width = img.width; t.height = img.height;
  t.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  c.getContext("2d").drawImage(t, 0, 0, c.width, c.height); return c;
}

// ---------- model download + cache ----------
function bases(m) {
  const custom = $("baseUrl").value.trim();
  return (custom ? [custom.endsWith("/") ? custom : custom + "/"] : []).concat(m.bases || DEFAULT_BASES);
}
async function fetchModel(key, onProg) {
  const m = MODELS[key]; let cache = null;
  try { cache = await caches.open(CACHE); } catch (e) {}
  const errors = [];
  for (const base of bases(m)) {
    const url = base + m.file;
    try {
      if (cache) { const hit = await cache.match(url); if (hit) { onProg(1); return await hit.arrayBuffer(); } }
      const resp = await fetch(url);
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      const total = +resp.headers.get("content-length") || m.size;
      const reader = resp.body.getReader(); let buf = new Uint8Array(total), got = 0;
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        if (got + value.length > buf.length) { const nb = new Uint8Array(Math.max(buf.length * 2, got + value.length)); nb.set(buf); buf = nb; }
        buf.set(value, got); got += value.length; onProg(Math.min(1, got / total));
      }
      const out = buf.length === got ? buf : buf.subarray(0, got);
      if (got < m.size * 0.9) throw new Error("incomplete download (" + got + " bytes)");
      if (cache) { try { await cache.put(url, new Response(out, { headers: { "content-type": "application/octet-stream" } })); } catch (e) { cacheWarn = true; } }
      return out.buffer.byteLength === got ? out.buffer : out.slice().buffer;
    } catch (e) { errors.push(url + " -> " + e.message); }
  }
  throw new Error("Model download failed (" + m.file + "). Check your internet connection.\n" + errors.join("\n"));
}
let gpuState = null;                                              // null = unknown, true = usable, false = not available / failed
async function gpuUsable() {
  if (ENGINE !== "gpu") return false;
  if (gpuState === null) {
    try { const ad = navigator.gpu && await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }); gpuState = !!(ad && ad.features && ad.features.has("shader-f16")); }   // the swap model needs 16-bit float shaders
    catch (e) { gpuState = false; }
    if (!gpuState) toast("GPU mode is not supported on this phone, using CPU.", "err");
  }
  return gpuState;
}
const SESS_OPTS = { graphOptimizationLevel: "extended", enableCpuMemArena: false, enableMemPattern: false };
// gpuKey: name of the model, given only for the heavy models (swap + enhancer) that are worth running on the GPU.
// If the GPU cannot create or run the model, it is reloaded on the CPU automatically and the run is repeated.
async function makeSession(buf, gpuKey) {
  const cpu = b => ort.InferenceSession.create(b, Object.assign({ executionProviders: ["wasm"] }, SESS_OPTS));
  if (typeof gpuKey !== "string" || !(await gpuUsable())) return cpu(buf);
  let g;
  try { g = await ort.InferenceSession.create(buf, Object.assign({ executionProviders: ["webgpu"] }, SESS_OPTS)); }
  catch (e) { console.warn("WebGPU session failed, using CPU", e); return cpu(buf); }
  buf = null;
  let c = null;
  const w = {
    onGpu: true,
    async run(feeds) {
      if (!c) { try { return await g.run(feeds); } catch (e) { console.warn("WebGPU run failed, using CPU", e); toast("GPU could not run this model, using CPU.", "err"); w.onGpu = false; try { await g.release(); } catch (_) {} c = await cpu(await fetchModel(gpuKey, () => {})); } }
      return c.run(feeds);
    },
    async release() { try { await (c || g).release(); } catch (e) {} }
  };
  return w;
}
// a swap result that is clearly broken (some phone GPUs give NaN / flat output) -> redo on CPU
function swapLooksBroken(r) {
  const d = r.pred.data; let s = 0, s2 = 0, n = 0, m = 0;
  for (let i = 0; i < d.length; i += 4 * 97) { const v = d[i + 1]; s += v; s2 += v * v; n++; }
  for (let i = 0; i < r.mask.length; i += 97) m += r.mask[i];
  const mean = s / n, sd = Math.sqrt(Math.max(0, s2 / n - mean * mean)), mm = m / Math.ceil(r.mask.length / 97);
  return !(sd > 4 && mm > 0.05 && mm < 0.98);
}

// ---------- AI resources (must be downloaded once before any swap) ----------
const CORE = ["scrfd", "fan", "arcface", "hyper", "xseg", "xseg3", "gpen512"];   // GPEN 512 enhancer: sharper and keeps identity better than GFPGAN (measured)
let hdReady = false;
const mb = b => Math.round(b / 1048576);
async function isCached(key) {
  try { const c = await caches.open(CACHE); for (const base of bases(MODELS[key])) if (await c.match(base + MODELS[key].file)) return true; } catch (e) {}
  return false;
}
function paintRes(msg) {
  const need = CORE.filter(k => !MODELS[k].have).reduce((s, k) => s + MODELS[k].size, 0);
  $("resState").textContent = resReady ? "Ready ✓" : "Not downloaded"; $("resState").className = resReady ? "ok-t" : "bad-t";
  $("resBtn").hidden = resReady; $("resBtn").disabled = busy; $("resBtn").textContent = "Download resources (about " + mb(need) + " MB)";
  $("hdBtn").hidden = !resReady || !!MODELS.gpen1024.have; $("hdBtn").disabled = busy;
  $("hdBtn").textContent = "Download Ultra HD enhancer (GPEN 1024, 272 MB, optional)";
  const uo = $("enhSel").querySelector('option[value="gpen1024"]'); uo.disabled = !MODELS.gpen1024.have;
  if (!MODELS.gpen1024.have && $("enhSel").value === "gpen1024") $("enhSel").value = "gpen512";
  $("hdRange").disabled = !hdReady; $("hdNote").textContent = hdReady ? "Restores skin detail so the face is not blurry." : "Available after the AI resources are downloaded.";
  $("resText").textContent = msg || (resReady ? "Everything needed is stored on your phone. Swaps work offline." : "Download the AI models once (Wi-Fi recommended, keep the app open). You can start swapping when it finishes.");
}
async function checkResources() {
  for (const k of Object.keys(MODELS)) MODELS[k].have = await isCached(k);
  resReady = CORE.every(k => MODELS[k].have); hdReady = !!MODELS.gpen512.have; paintRes(); refresh();
}
async function downloadPack(keys) {
  if (busy) return; busy = true; refresh(); paintRes("Starting download...");
  const todo = keys.filter(k => !MODELS[k].have), total = todo.reduce((s, k) => s + MODELS[k].size, 0); let done = 0;
  $("resTrack").hidden = false; $("resBar").style.width = "0%"; cacheWarn = false;
  try {
    for (const k of todo) {
      const sz = MODELS[k].size;
      await fetchModel(k, p => { $("resBar").style.width = ((done + p * sz) / total * 100).toFixed(1) + "%"; $("resText").textContent = "Downloading " + MODELS[k].file + "... " + mb(done + p * sz) + " / " + mb(total) + " MB"; });
      if (!(await isCached(k))) throw new Error("Not enough free storage to save " + MODELS[k].file + ". Free about 1.5 GB on your phone and tap Download again (finished files are kept).");
      MODELS[k].have = true; done += sz;
    }
    toast("Resources downloaded.", "ok");
  } catch (e) { toast("Download stopped.", "err"); busy = false; await checkResources(); paintRes("Error: " + (e && e.message || e)); $("resTrack").hidden = true; return; }
  busy = false; $("resTrack").hidden = true; await checkResources();
}
$("resBtn").addEventListener("click", () => downloadPack(CORE));
$("hdBtn").addEventListener("click", () => downloadPack(["gpen1024"]));

// ---------- face chooser (when a photo has several faces) ----------
function chooseFaces(img, faces, title, multi) {
  return new Promise((resolve, reject) => {
    const order = faces.map((f, i) => i).sort((a, b) => faces[a].box[0] - faces[b].box[0]);   // left to right
    const c = $("pickCanvas"), s = Math.min(1, 720 / img.width), base = imgToCanvas(img, 720), sel = new Set();
    c.width = base.width; c.height = base.height;
    $("pickTitle").textContent = title; $("pickHint").textContent = multi ? "Tap one or more faces, then confirm." : "Tap the face you want.";
    $("pickAll").hidden = !multi; $("picker").hidden = false;
    const draw = () => {
      const x = c.getContext("2d"); x.drawImage(base, 0, 0);
      order.forEach((fi, n) => {
        const b = faces[fi].box.map(v => v * s), on = sel.has(fi);
        x.lineWidth = Math.max(3, c.width / 200); x.strokeStyle = on ? "#34d399" : "#7c6cff"; x.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        x.fillStyle = on ? "#34d399" : "#7c6cff"; const r = Math.max(13, c.width / 30); x.beginPath(); x.arc(b[0] + r, b[1] + r, r, 0, 7); x.fill();
        x.fillStyle = "#fff"; x.font = "bold " + Math.round(r * 1.1) + "px sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(String(n + 1), b[0] + r, b[1] + r + 1);
      });
      $("pickOk").disabled = sel.size === 0;
    };
    const done = fn => { $("picker").hidden = true; c.onclick = null; $("pickOk").onclick = $("pickAll").onclick = $("pickCancel").onclick = null; fn(); };
    c.onclick = e => {
      const r = c.getBoundingClientRect(), px = (e.clientX - r.left) * c.width / r.width / s, py = (e.clientY - r.top) * c.height / r.height / s;
      let best = -1, area = 1e18;
      faces.forEach((f, i) => { const b = f.box; if (px >= b[0] && px <= b[2] && py >= b[1] && py <= b[3]) { const a = (b[2] - b[0]) * (b[3] - b[1]); if (a < area) { area = a; best = i; } } });
      if (best < 0) return;
      if (multi) { sel.has(best) ? sel.delete(best) : sel.add(best); } else { sel.clear(); sel.add(best); }
      draw();
    };
    $("pickAll").onclick = () => { faces.forEach((f, i) => sel.add(i)); draw(); };
    $("pickOk").onclick = () => done(() => resolve(Array.from(sel).sort((a, b) => faces[a].box[0] - faces[b].box[0])));
    $("pickCancel").onclick = () => done(() => reject(new Error("Cancelled.")));
    draw();
  });
}

// ---------- scan visuals ----------
async function scanAnimate(img, det, label) {
  const sc = $("scanCanvas"); sc.style.display = "block"; const s = Math.min(1, 720 / img.width);
  sc.width = Math.round(img.width * s); sc.height = Math.round(img.height * s);
  const tmp = imgToCanvas(img), x = sc.getContext("2d"), pts = det.kps.map(p => [p[0] * s, p[1] * s]), b = det.box.map(v => v * s);
  const colors = ["#22d3ee", "#22d3ee", "#facc15", "#f87171", "#f87171"], t0 = performance.now(), ms = 900;
  while (true) {
    await raf(); const k = Math.min(1, (performance.now() - t0) / ms), ly = k * sc.height;
    x.drawImage(tmp, 0, 0, sc.width, sc.height);
    x.fillStyle = "rgba(0,0,0,.45)"; x.fillRect(0, ly, sc.width, sc.height - ly);
    const g = x.createLinearGradient(0, ly - 14, 0, ly + 2); g.addColorStop(0, "rgba(34,255,136,0)"); g.addColorStop(1, "rgba(34,255,136,.9)");
    x.fillStyle = g; x.fillRect(0, ly - 14, sc.width, 16);
    if (ly > b[1]) { x.strokeStyle = "#22ff88"; x.lineWidth = 2; x.strokeRect(b[0], b[1], b[2] - b[0], Math.min(ly, b[3]) - b[1]); }
    pts.forEach((p, i) => { if (p[1] <= ly) { x.fillStyle = colors[i]; x.beginPath(); x.arc(p[0], p[1], Math.max(3, sc.width / 140), 0, 7); x.fill(); } });
    x.font = Math.max(13, sc.width / 28) + "px sans-serif"; x.fillStyle = "#fff"; x.strokeStyle = "rgba(0,0,0,.7)"; x.lineWidth = 3; x.textAlign = "left"; x.textBaseline = "alphabetic";
    const txt = label + " scan " + Math.round(k * 100) + "%"; x.strokeText(txt, 10, 24); x.fillText(txt, 10, 24);
    if (k >= 1) break;
  }
}
const MOUTH_OPEN = 0.22, MAX_SRC = 8;
function report(name, d, isSource) {
  const fw = Math.round(d.box[2] - d.box[0]), fh = Math.round(d.box[3] - d.box[1]), a = d.pose, w = [];
  const turn = Math.abs(a.yaw) < 12 ? "facing front" : "turned " + (a.yaw > 0 ? "right" : "left") + " ~" + Math.abs(Math.round(a.yaw)) + "°";
  const ud = Math.abs(a.pitchDev) < 0.1 ? "level" : "strong up/down angle";
  const mouth = a.mouth > MOUTH_OPEN ? "mouth open" : "mouth closed";
  if (d.score < 0.6) w.push("low detection confidence");
  if (fw < 90) w.push("small face (" + fw + "px), result may look soft");
  if (Math.abs(a.roll) > 25) w.push("head is tilted sideways");
  if (Math.abs(a.yaw) > 45) w.push("face is turned a lot; a more frontal photo gives a better result");
  else if (isSource && Math.abs(a.yaw) > 30) w.push("a frontal source photo gives the best likeness");
  if (Math.abs(a.pitchDev) >= 0.15) w.push("strong up/down angle");
  if (!d.lmOk) w.push("fine landmarks unreliable, using basic alignment");
  return "[" + name + "] " + fw + "x" + fh + " px · " + turn + " · " + ud + " · " + mouth + " · tilt " + a.roll.toFixed(0) + "°" + (w.length ? "\n  Note: " + w.join("; ") : "");
}
function explain(e) {
  const m = String(e && e.message || e);
  if (/memory|alloc|out of|RangeError/i.test(m)) return m + "\n\nNot enough RAM. Close other apps and try again, or use a smaller photo / turn HD detail down.";
  return m;
}

async function relAll(s) { for (const x of [].concat(s || [])) { try { await x.release(); } catch (e) {} } }
// ---------- landmarks / masks helpers ----------
async function refineFace(sess, img, f) {
  try {
    const lm = await FS.landmarks68(ort, sess, img, f.box), k5 = FS.kps5From68(lm), bw = f.box[2] - f.box[0];
    const dev = k5.reduce((s, p, i) => s + Math.hypot(p[0] - f.kps[i][0], p[1] - f.kps[i][1]), 0) / 5;
    f.lm = lm; f.lmOk = dev < 0.22 * bw; f.k = f.lmOk ? k5 : f.kps; f.pose = FS.analyzePose(lm);
  } catch (e) { f.lm = null; f.lmOk = false; f.k = f.kps; f.pose = FS.analyzePose(syntheticLm(f.kps)); }
}
function syntheticLm(k) { const p = []; for (let i = 0; i < 68; i++) p.push([0, 0]); const set = (a, b, q) => { for (let i = a; i < b; i++) p[i] = q.slice(); }; set(36, 42, k[0]); set(42, 48, k[1]); p[30] = k[2].slice(); p[48] = k[3].slice(); p[54] = k[4].slice(); for (const i of [60, 61, 62, 63, 64, 65, 66, 67]) p[i] = [(k[3][0] + k[4][0]) / 2, (k[3][1] + k[4][1]) / 2]; return p; }
function keepMouth(cur, orig, lm, faceW) {
  // paste the original (target) inner-mouth back so teeth / tongue of an open mouth stay natural
  const poly = [60, 61, 62, 63, 64, 65, 66, 67].map(i => lm[i]), cx = poly.reduce((s, p) => s + p[0], 0) / 8, cy = poly.reduce((s, p) => s + p[1], 0) / 8;
  const sh = poly.map(p => [cx + (p[0] - cx) * 0.88, cy + (p[1] - cy) * 0.88]);
  const pad = Math.ceil(faceW * 0.2), xs = sh.map(p => p[0]), ys = sh.map(p => p[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
  const x1 = Math.min(cur.width, Math.ceil(Math.max(...xs) + pad)), y1 = Math.min(cur.height, Math.ceil(Math.max(...ys) + pad));
  const w = x1 - x0, h = y1 - y0; if (w < 4 || h < 4) return cur;
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d");
  x.filter = "blur(" + Math.max(1, faceW * 0.018).toFixed(1) + "px)"; x.fillStyle = "#fff"; x.beginPath();
  sh.forEach((p, i) => i ? x.lineTo(p[0] - x0, p[1] - y0) : x.moveTo(p[0] - x0, p[1] - y0)); x.closePath(); x.fill();
  const m = x.getImageData(0, 0, w, h).data, out = new Uint8ClampedArray(cur.data);
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
    const a = m[(yy * w + xx) * 4 + 3] / 255; if (a < 0.01) continue; const i = ((y0 + yy) * cur.width + x0 + xx) * 4;
    for (let k = 0; k < 3; k++) out[i + k] = cur.data[i + k] * (1 - a) + orig.data[i + k] * a;
  }
  return { data: out, width: cur.width, height: cur.height };
}
// Detail level: 1 = 256px swap, 2 = 512px, 3 = 768px ("pixel boost": 4x / 9x the work, more skin detail on big faces)
function boostFor(face) {
  const v = $("boostSel").value, fw = face.box[2] - face.box[0];
  return v === "auto" ? (fw >= 520 ? 3 : fw >= 200 ? 2 : 1) : Math.max(1, Math.min(3, +v || 1));
}
const enhKey = () => ($("enhSel").value === "gpen1024" && MODELS.gpen1024.have) ? "gpen1024" : "gpen512";
const enhSize = key => key === "gpen1024" ? 1024 : 512;
async function faceMask(xsess, img, r) {             // XSeg occlusion mask (256) brought to the crop size of r
  const k = r.size / 256, oc = await FS.occlusion(ort, xsess, img, r.M.map(v => v / k));
  return r.size === 256 ? oc : upMask(oc, r.size);
}
function sourceEyeColor(srcs, faces) {     // iris colour averaged over all source photos
  let L = 0, A = 0, B = 0, n = 0;
  for (let i = 0; i < srcs.length; i++) {
    const f = faces[i], st = FS.eyeColorStats(srcs[i], FS.eyesOf(f.k || f.kps, f.lmOk ? f.lm : null));
    if (st) { L += st.L * st.n; A += st.a * st.n; B += st.b * st.n; n += st.n; }
  }
  return n ? { L: L / n, a: A / n, b: B / n, n } : null;
}
function upMask(m256, size) {
  const o = new Float32Array(size * size), s = 256 / size;
  for (let y = 0; y < size; y++) { const fy = Math.min(255, y * s), y0 = Math.floor(fy), y1 = Math.min(255, y0 + 1), ty = fy - y0;
    for (let x = 0; x < size; x++) { const fx = Math.min(255, x * s), x0 = Math.floor(fx), x1 = Math.min(255, x0 + 1), tx = fx - x0;
      o[y * size + x] = (m256[y0 * 256 + x0] * (1 - tx) + m256[y0 * 256 + x1] * tx) * (1 - ty) + (m256[y1 * 256 + x0] * (1 - tx) + m256[y1 * 256 + x1] * tx) * ty; } }
  return o;
}

// ---------- main swap ----------
async function run() {
  busy = true; refresh(); $("setupArea").hidden = true; $("goBar").hidden = true; $("resultArea").hidden = true; $("progCard").classList.add("on"); $("exprBox").style.display = "none"; $("scanCanvas").style.display = "none";
  $("progCard").scrollIntoView({ behavior: "smooth", block: "start" });
  const hd = hdReady ? +$("hdRange").value / 100 : 0, match = +$("matchRange").value / 100, sharp = +$("sharpRange").value / 100, keepM = $("keepMouth").checked;
  const P = (a, b) => (p, t) => setProg(a + p * (b - a), t);
  let sess = null;
  try {
    setPhase(1); setProg(1, "Loading photos..."); await tick();
    const srcs = srcItems.map(x => x.img), dst = dstItem.img;

    // 1) detect faces
    let buf = await fetchModel("scrfd", p => setProg(1 + p * 3, "Downloading detector... " + Math.round(p * 100) + "%"));
    sess = await makeSession(buf); buf = null;
    setProg(5, "Scanning face(s)..."); await tick();
    const detectFaces = async img => (await FS.detectAll(ort, sess, img)) || (await FS.detectAll(ort, sess, img, 0.3));   // retry with lower threshold
    const srcFaces = [];
    for (let i = 0; i < srcs.length; i++) {
      const all = await detectFaces(srcs[i]);
      if (!all) throw new Error(srcs.length > 1 ? "No face found in source photo " + (i + 1) + "." : "No face found in the source photo. Use a clear photo where the face is visible.");
      let face = all[0];
      if (i === 0 && all.length > 1) face = all[(await chooseFaces(srcs[i], all, "Which face do you want to use?", false))[0]];
      srcFaces.push(face);
    }
    await scanAnimate(srcs[0], srcFaces[0], "SOURCE");
    setProg(9, "Scanning target photo..."); await tick();
    const tAll = await detectFaces(dst); if (!tAll) throw new Error("No face found in the target photo. Try a photo where the face is more visible.");
    let tSel = [0];
    if (tAll.length > 1) tSel = await chooseFaces(dst, tAll, tAll.length + " faces found", true);
    await scanAnimate(dst, tAll[tSel[0]], "TARGET");
    await sess.release(); sess = null;

    // 2) precise landmarks: alignment at any angle, mouth-open + pose analysis
    buf = await fetchModel("fan", P(10, 17)); setProg(17, "Analysing face angle, eyes and mouth..."); await tick();
    sess = await makeSession(buf); buf = null;
    for (let i = 0; i < srcs.length; i++) await refineFace(sess, srcs[i], srcFaces[i]);
    for (const k of tSel) await refineFace(sess, dst, tAll[k]);
    await sess.release(); sess = null;
    $("exprBox").style.display = "block";
    $("exprBox").textContent = report("SOURCE", srcFaces[0], true) + "\n" + tSel.map(k => report("TARGET" + (tSel.length > 1 ? " #" + (k + 1) : ""), tAll[k], false)).join("\n");

    const work = dst;   // face-shape warp removed (v1.5): swap on the original target, then enhance

    // 3) identity (average over all source photos)
    setPhase(2);
    buf = await fetchModel("arcface", P(18, 28)); setProg(28, "Loading identity model..."); await tick();
    sess = await makeSession(buf); buf = null; setProg(30, "Learning the source face..."); await tick();
    const lat = new Float32Array(512);
    for (let i = 0; i < srcs.length; i++) {
      const f = srcFaces[i], w = Math.max(0.3, Math.min(1, f.score)) * (1 - Math.min(0.6, Math.abs(f.pose.yaw) / 100)) * (f.lmOk ? 1 : 0.7);   // frontal, confident photos count more
      const e = await FS.embed(ort, sess, null, srcs[i], f.k); for (let j = 0; j < 512; j++) lat[j] += e[j] * w;
    }
    let n = 0; for (let j = 0; j < 512; j++) n += lat[j] * lat[j]; n = Math.sqrt(n) || 1; for (let j = 0; j < 512; j++) lat[j] /= n;
    await sess.release(); sess = null;

    // 4) swap each selected face
    setPhase(3);
    buf = await fetchModel("hyper", P(32, 54)); setProg(54, "Loading swap model (needs ~1.6 GB RAM)..."); await tick();
    sess = await makeSession(buf, "hyper"); buf = null;
    const swaps = [];
    for (let k = 0; k < tSel.length; k++) {
      const face = tAll[tSel[k]], bst = boostFor(face);
      setProg(56 + 10 * k / tSel.length, "Swapping face " + (k + 1) + " of " + tSel.length + " at " + 256 * bst + " px (can take " + (bst === 1 ? "10–40 s" : bst === 2 ? "40 s – 2 min" : "1–4 min") + ")..."); await tick();
      let r = await FS.swapHyper(ort, sess, work, face.k, lat, bst);
      if (sess.onGpu && swapLooksBroken(r)) {
        toast("GPU gave a bad result, switching to CPU for this swap.", "err"); await sess.release();
        sess = await makeSession(await fetchModel("hyper", () => {})); r = await FS.swapHyper(ort, sess, work, face.k, lat, bst);
      }
      r.pred = FS.sharpen(r.pred, sharp); swaps.push({ r, face });
    }
    await sess.release(); sess = null;

    // 5) smart face mask (keeps hair, hands, glasses, hats from the original)
    setPhase(4);
    buf = await fetchModel("xseg", P(67, 69)); setProg(69, "Finding exact face area and anything in front of it (hands, objects)..."); await tick();
    sess = [await makeSession(buf)]; buf = null;
    buf = await fetchModel("xseg3", P(69, 71)); sess.push(await makeSession(buf)); buf = null;
    for (const s of swaps) { const oc = await faceMask(sess, work, s.r); for (let i = 0; i < oc.length; i++) s.r.mask[i] *= oc[i]; }

    // 6) blend (+ HD restoration)
    setProg(73, "Blending..."); await tick();
    let cur = work;
    for (const s of swaps) cur = { data: FS.pasteHyper(cur, s.r.pred, s.r.mask, s.r.M, s.r.size, { match }), width: dst.width, height: dst.height };
    if (hd > 0) {
      const ek = enhKey(); buf = await fetchModel(ek, P(74, 88)); setProg(88, "Loading HD enhancer (" + (ek === "gpen1024" ? "Ultra 1024" : "GPEN 512") + ")..."); await tick();
      const g = await makeSession(buf, ek); buf = null;
      try {
        for (let k = 0; k < swaps.length; k++) {
          setProg(89 + 6 * k / swaps.length, "Restoring detail " + (k + 1) + " of " + swaps.length + " (10–60 s)..."); await tick();
          const e = await FS.enhance(ort, g, cur, swaps[k].face.k, enhSize(ek));
          e.mask = await faceMask(sess, cur, e);
          cur = { data: FS.pasteHyper(cur, e.pred, e.mask, e.M, e.size, { alpha: hd }), width: dst.width, height: dst.height };
        }
      } finally { await g.release(); }
    }
    await relAll(sess); sess = null;
    // eye colour: give the swapped face the iris colour of the SOURCE (the swap model keeps the target's)
    if ($("eyeColor").checked) {
      const srcEye = sourceEyeColor(srcs, srcFaces);
      if (srcEye) for (const s of swaps) cur = FS.transferEyeColor(cur, FS.eyesOf(s.face.k, s.face.lmOk ? s.face.lm : null), srcEye, 1).img;
    }
    // open mouth: keep the natural inner mouth of the target
    if (keepM) for (const s of swaps) if (s.face.lm && s.face.pose.mouth > MOUTH_OPEN) cur = keepMouth(cur, work, s.face.lm, s.face.box[2] - s.face.box[0]);
    setProg(97, "Finishing..."); await tick();

    // 7) result canvas (+ watermark) and before/after
    const rc = document.createElement("canvas"); rc.width = dst.width; rc.height = dst.height;
    const o = rc.getContext("2d"); o.putImageData(new ImageData(cur.data, dst.width, dst.height), 0, 0);
    const fs = Math.max(12, dst.width / 40); o.font = fs + "px sans-serif"; o.fillStyle = "rgba(255,255,255,.88)"; o.strokeStyle = "rgba(0,0,0,.6)"; o.lineWidth = 3; o.textAlign = "right";
    o.strokeText("AI generated", dst.width - 10, dst.height - 10); o.fillText("AI generated", dst.width - 10, dst.height - 10);
    last = { orig: imgToCanvas(dst), result: rc, pos: 1 };
    setProg(100, "Done!" + (cacheWarn ? " (Not enough storage to cache models; they will download again next time.)" : "")); setPhase(5);
    $("resultArea").hidden = false; const cv = $("resultCanvas"); cv.width = rc.width; cv.height = rc.height;
    $("cmpWrap").scrollIntoView({ behavior: "smooth", block: "center" });
    const t0 = performance.now();
    while (true) { await raf(); const k = Math.min(1, (performance.now() - t0) / 1100); last.pos = 1 - k * k * (3 - 2 * k); drawCmp(); if (k >= 1) break; }
  } catch (e) {
    await relAll(sess);
    $("setupArea").hidden = false; $("goBar").hidden = false;
    if (String(e && e.message) === "Cancelled.") { status("Cancelled."); } else { status("Error: " + explain(e)); toast("Something went wrong. See the message above.", "err"); console.error(e); }
  }
  busy = false; refresh();
}
$("goBtn").addEventListener("click", () => {
  if (location.protocol === "file:") { toast("Open the installed app, not the HTML file directly.", "err"); return; }
  if (typeof ort === "undefined") { toast("AI runtime missing (ort/ort.min.js). Reinstall the app.", "err"); return; }
  if (mode === "video") runVideo(); else run();
});

// ---------- before / after ----------
function drawCmp() {
  const cv = $("resultCanvas"), x = cv.getContext("2d"), w = cv.width, h = cv.height, px = Math.round(w * last.pos);
  x.drawImage(last.result, 0, 0);
  if (px > 0) { x.save(); x.beginPath(); x.rect(0, 0, px, h); x.clip(); x.drawImage(last.orig, 0, 0); x.restore(); }
  if (last.pos > 0 && last.pos < 1) { x.fillStyle = "rgba(255,255,255,.95)"; x.fillRect(px - 2, 0, 4, h); x.beginPath(); x.arc(px, h / 2, Math.max(16, w / 36), 0, 7); x.fill(); x.fillStyle = "#111"; x.font = "bold " + Math.max(14, w / 40) + "px sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText("↔", px, h / 2 + 1); }
}
(() => {
  const w = $("cmpWrap"); let drag = false;
  const set = e => { const r = w.getBoundingClientRect(); last.pos = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); drawCmp(); };
  w.addEventListener("pointerdown", e => { if (!last.result) return; drag = true; w.setPointerCapture(e.pointerId); set(e); });
  w.addEventListener("pointermove", e => { if (drag) set(e); });
  w.addEventListener("pointerup", () => { drag = false; }); w.addEventListener("pointercancel", () => { drag = false; });
})();

// ---------- save / share ----------
const resultBlob = () => new Promise(r => last.result.toBlob(r, "image/png"));
const blobB64 = b => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.onerror = () => rej(new Error("read failed")); fr.readAsDataURL(b); });
const fname = () => "FaceSwapAI_" + new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + ".png";
async function shareNative(b64, name) {
  const w = await plugin("Filesystem").writeFile({ path: name, data: b64, directory: "CACHE" });
  await plugin("Share").share({ title: "Face Mask AI", url: w.uri, dialogTitle: "Share result" });
}
$("saveBtn").addEventListener("click", async () => {
  if (!last.result) return; const btn = $("saveBtn"); btn.disabled = true;
  try {
    const blob = await resultBlob(), name = fname();
    if (native()) {
      const b64 = await blobB64(blob);
      try { const r = await plugin("GallerySaver").saveImage({ data: b64, name }); toast("Saved to Gallery → Pictures/FaceSwapAI", "ok"); }
      catch (e) {
        toast("Gallery save failed, opening Share instead (" + (e && e.message || e) + ")", "err");
        await shareNative(b64, name);
      }
    } else { const a = document.createElement("a"); a.download = name; a.href = URL.createObjectURL(blob); document.body.appendChild(a); a.click(); a.remove(); toast("Download started.", "ok"); }
  } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast("Save failed: " + (e && e.message || e), "err"); }
  btn.disabled = false;
});
$("shareBtn").addEventListener("click", async () => {
  if (!last.result) return;
  try {
    const blob = await resultBlob(), name = fname();
    if (native()) await shareNative(await blobB64(blob), name);
    else if (navigator.canShare && navigator.canShare({ files: [new File([blob], name, { type: "image/png" })] })) await navigator.share({ files: [new File([blob], name, { type: "image/png" })] });
    else toast("Sharing is not supported here. Use Save.");
  } catch (e) { if (!/cancel|abort/i.test(String(e && e.message))) toast("Share failed: " + (e && e.message || e), "err"); }
});
$("againBtn").addEventListener("click", () => {
  $("resultArea").hidden = true; $("progCard").classList.remove("on"); $("setupArea").hidden = false; $("goBar").hidden = false; last = { orig: null, result: null, pos: 0 };
  srcItems = []; dstItem = null; $("srcFile").value = ""; $("dstFile").value = ""; renderSrc(); showPick("dstPick", [], ""); refresh(); window.scrollTo({ top: 0, behavior: "smooth" });
});

// ---------- terms gate, settings, navigation ----------
const accepted = () => store.get(KEY) === TERMS_VERSION;
function showView(v) {
  for (const id of ["gateView", "mainView", "settingsView"]) $(id).hidden = id !== v;
  $("goBar").hidden = v !== "mainView"; window.scrollTo(0, 0);
}
function route() {
  if (!accepted()) return showView("gateView");
  showView(location.hash === "#settings" ? "settingsView" : "mainView");
  const when = store.get(KEY + "_at") || ""; $("acceptedInfo").textContent = "Terms accepted (version " + TERMS_VERSION + ")" + (when ? " on " + when : "") + ".";
}
$("gateCheck").addEventListener("change", e => { $("gateAccept").disabled = !e.target.checked; });
$("gateAccept").addEventListener("click", () => {
  store.set(KEY, TERMS_VERSION); store.set(KEY + "_at", new Date().toISOString().slice(0, 10));
  if (!accepted()) { toast("Storage is blocked, so your acceptance could not be saved.", "err"); return; }
  location.hash = ""; route();
});
async function exitApp() { try { await plugin("App").exitApp(); } catch (e) { toast("Please close the app. It can't be used without accepting the Terms."); } }
$("gateExit").addEventListener("click", exitApp);
$("openSettings").addEventListener("click", () => { location.hash = "#settings"; });
$("backMain").addEventListener("click", () => { location.hash = ""; });
$("withdrawBtn").addEventListener("click", () => { try { localStorage.removeItem(KEY); localStorage.removeItem(KEY + "_at"); } catch (e) {} location.hash = ""; route(); });
window.addEventListener("hashchange", route);
try { if (native()) plugin("App").addListener("backButton", () => { if (!$("picker").hidden) $("pickCancel").click(); else if (location.hash === "#settings") location.hash = ""; else if (!accepted() || !$("resultArea").hidden || busy) exitApp(); else exitApp(); }); } catch (e) {}
route(); refresh(); checkResources();
status(typeof ort === "undefined" ? "AI runtime failed to load." : "Ready.");
