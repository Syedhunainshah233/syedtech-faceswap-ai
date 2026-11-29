
"use strict";
const ORT_DIST = new URL("ort/", location.href).href;
const DEFAULT_BASES = [
  "https://huggingface.co/facefusion/models-3.0.0/resolve/main/",
  "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/"
];
const MODELS = {
  scrfd:     { file: "scrfd_2.5g.onnx",          size: 3295067 },
  arcface:   { file: "arcface_w600k_r50.onnx",   size: 174388474 },
  hyper:     { file: "hyperswap_1a_256.onnx",    size: 402742682,
               bases: ["https://huggingface.co/facefusion/models-3.3.0/resolve/main/", "https://github.com/facefusion/facefusion-assets/releases/download/models-3.3.0/"] }
};
const MAX_SIDE = 1600, CACHE = "faceswap-models-v1";

const $ = id => document.getElementById(id);
const tick = () => new Promise(r => setTimeout(r, 0));
const raf = () => new Promise(r => requestAnimationFrame(r));
const status = t => { $("statusBox").textContent = t; };
function setProg(p, t) {
  $("barWrap").style.display = "block"; $("pctText").style.display = "block";
  $("bar").style.width = p + "%"; $("pctText").textContent = Math.round(p) + "%";
  if (t) status(t);
}

let cacheWarn = false, srcFile = null, dstFile = null, lastOriginal = null, lastResultCanvas = null, showingOriginal = false;
try { ort.env.wasm.wasmPaths = { mjs: ORT_DIST + "ort-wasm-simd-threaded.mjs", wasm: ORT_DIST + "ort-wasm-simd-threaded.wasm" }; ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1; ort.env.wasm.proxy = true; /* run inference in a worker so the UI stays responsive */ } catch (e) {}
try { $("baseUrl").value = localStorage.getItem("fs_base") || ""; } catch (e) {}

function refresh() { $("goBtn").disabled = !(srcFile && dstFile && $("consent").checked); }
function bind(inputId, prevId, setter) {
  $(inputId).addEventListener("change", e => {
    const f = e.target.files[0]; if (!f) return;
    $(prevId).src = URL.createObjectURL(f); setter(f); refresh();
  });
}
bind("srcFile", "srcPrev", f => srcFile = f);
bind("dstFile", "dstPrev", f => dstFile = f);
$("consent").addEventListener("change", refresh);
$("sharpRange").addEventListener("input", e => $("sharpVal").textContent = e.target.value);
$("baseUrl").addEventListener("change", () => { try { localStorage.setItem("fs_base", $("baseUrl").value.trim()); } catch (e) {} });
$("clearBtn").addEventListener("click", async () => {
  try { await caches.delete(CACHE); status("Cache saaf ho gaya."); } catch (e) { status("Cache saaf nahi hua: " + e.message); }
});

// ---------- image loading ----------
async function loadImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) {
    bmp = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(file); });
  }
  const w0 = bmp.width, h0 = bmp.height, s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const c = document.createElement("canvas"); c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  const id = c.getContext("2d").getImageData(0, 0, c.width, c.height);
  return { data: id.data, width: c.width, height: c.height };
}

// ---------- model download + cache ----------
function bases(m) {
  const custom = $("baseUrl").value.trim();
  const list = custom ? [custom.endsWith("/") ? custom : custom + "/"] : [];
  return list.concat(m.bases || DEFAULT_BASES);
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
      if (got < m.size * 0.9) throw new Error("file adhoori download hui (" + got + " bytes)");
      if (cache) { try { await cache.put(url, new Response(out, { headers: { "content-type": "application/octet-stream" } })); } catch (e) { cacheWarn = true; } }
      return out.buffer.byteLength === got ? out.buffer : out.slice().buffer;
    } catch (e) { errors.push(url + " -> " + e.message); }
  }
  throw new Error("Model download nahi hua (" + m.file + "):\n" + errors.join("\n"));
}
async function makeSession(buf, providers) {
  return ort.InferenceSession.create(buf, { executionProviders: providers, graphOptimizationLevel: "extended", enableCpuMemArena: false, enableMemPattern: false });
}

// ---------- scan visuals ----------
async function scanAnimate(img, det, label) {
  const sc = $("scanCanvas"), s = Math.min(1, 720 / img.width);
  sc.width = Math.round(img.width * s); sc.height = Math.round(img.height * s);
  const tmp = document.createElement("canvas"); tmp.width = img.width; tmp.height = img.height;
  tmp.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  const x = sc.getContext("2d"), pts = det.kps.map(p => [p[0] * s, p[1] * s]), b = det.box.map(v => v * s);
  const colors = ["#22d3ee", "#22d3ee", "#facc15", "#f87171", "#f87171"], t0 = performance.now(), ms = 1100;
  while (true) {
    await raf(); const k = Math.min(1, (performance.now() - t0) / ms), ly = k * sc.height;
    x.drawImage(tmp, 0, 0, sc.width, sc.height);
    x.fillStyle = "rgba(0,0,0,.45)"; x.fillRect(0, ly, sc.width, sc.height - ly);
    const g = x.createLinearGradient(0, ly - 14, 0, ly + 2); g.addColorStop(0, "rgba(34,255,136,0)"); g.addColorStop(1, "rgba(34,255,136,.9)");
    x.fillStyle = g; x.fillRect(0, ly - 14, sc.width, 16);
    if (ly > b[1]) { x.strokeStyle = "#22ff88"; x.lineWidth = 2; x.strokeRect(b[0], b[1], b[2] - b[0], Math.min(ly, b[3]) - b[1]); }
    pts.forEach((p, i) => { if (p[1] <= ly) { x.fillStyle = colors[i]; x.beginPath(); x.arc(p[0], p[1], Math.max(3, sc.width / 140), 0, 7); x.fill(); } });
    x.font = Math.max(13, sc.width / 28) + "px sans-serif"; x.fillStyle = "#fff"; x.strokeStyle = "rgba(0,0,0,.7)"; x.lineWidth = 3;
    const txt = label + " scan " + Math.round(k * 100) + "%"; x.strokeText(txt, 10, 24); x.fillText(txt, 10, 24);
    if (k >= 1) break;
  }
}
function report(name, img, d) {
  const [le, re, nose] = d.kps, fw = Math.round(d.box[2] - d.box[0]), fh = Math.round(d.box[3] - d.box[1]);
  const roll = Math.atan2(re[1] - le[1], re[0] - le[0]) * 180 / Math.PI;
  const yaw = (nose[0] - le[0]) / (re[0] - le[0]);
  const turn = Math.abs(yaw - 0.5) < 0.12 ? "seedha" : Math.abs(yaw - 0.5) < 0.25 ? "thoda tirchha" : "bohat tirchha";
  const warns = [];
  if (d.score < 0.6) warns.push("detection confidence kam hai");
  if (fw < 90) warns.push("chehra chhota hai (" + fw + "px), result soft aa sakta hai");
  if (Math.abs(roll) > 25) warns.push("sar bohat jhuka hua hai");
  if (Math.abs(yaw - 0.5) >= 0.25) warns.push("chehra bohat tirchha hai");
  if (d.faces > 1) warns.push(d.faces + " chehre mile, sabse bada chuna");
  return "[" + name + "] chehra " + fw + "x" + fh + " px | confidence " + Math.round(d.score * 100) + "% | rukh: " + turn +
    " | jhukav " + roll.toFixed(0) + "°" + (warns.length ? "\n  Dhyan: " + warns.join("; ") : "");
}

// ---------- main ----------
function explain(e) {
  const m = String(e && e.message || e);
  if (/memory|alloc|out of|RangeError/i.test(m)) return m + "\n\nPhone ki RAM kam padi. Baaki tabs/apps band karo, ya 'CPU only' + chhoti photo try karo, ya PC par chalao.";
  return m;
}
$("goBtn").addEventListener("click", async () => {
  if (location.protocol === "file:") { status("Error: index.html ko seedha double-click se (file://) nahi chala sakte, browser Worker/WASM block karta hai.\nPC par test: folder mein terminal kholo -> python -m http.server 8000 -> browser mein http://localhost:8000/www/ kholo.\nPhone par: APK install karo (README)."); return; }
  if (typeof ort === "undefined") { status("Error: ONNX Runtime file (ort/ort.min.js) app mein nahi mili. APK dobara build karo (README dekho) — www/ort folder repo mein hona chahiye."); return; }
  $("goBtn").disabled = true; $("resultCanvas").style.display = "none"; $("dlBtn").style.display = "none"; $("cmpBtn").style.display = "none";
  try {
    setProg(1, "Photos load ho rahi hain..."); await tick();
    const src = await loadImage(srcFile), dst = await loadImage(dstFile);

    // 1) detect (+ scan visuals)
    let buf = await fetchModel("scrfd", p => setProg(2 + p * 4, "Detector download... " + Math.round(p * 100) + "%"));
    let sess = await makeSession(buf, ["wasm"]); buf = null;
    setProg(7, "SOURCE scan ho raha hai..."); await tick();
    const dS = await FS.detect(ort, sess, src); if (!dS) throw new Error("Source photo mein chehra detect nahi hua.");
    await scanAnimate(src, dS, "SOURCE"); const repS = report("SOURCE", src, dS); $("exprBox").textContent = repS;
    setProg(12, "TARGET scan ho raha hai..."); await tick();
    const dT = await FS.detect(ort, sess, dst); if (!dT) throw new Error("Target photo mein chehra detect nahi hua.");
    await scanAnimate(dst, dT, "TARGET"); $("exprBox").textContent = repS + "\n" + report("TARGET", dst, dT);
    await sess.release(); sess = null;

    // 2) identity of the source face
    buf = await fetchModel("arcface", p => setProg(18 + p * 20, "Identity model download... " + Math.round(p * 100) + "%"));
    setProg(38, "Identity model load ho raha hai..."); await tick();
    sess = await makeSession(buf, ["wasm"]); buf = null;
    setProg(40, "Source ka chehra pehchana ja raha hai..."); await tick();
    const latent = await FS.embed(ort, sess, null, src, dS.kps);
    await sess.release(); sess = null;

    // 3) swap
    buf = await fetchModel("hyper", p => setProg(42 + p * 28, "Swap model (256px) download... " + Math.round(p * 100) + "%"));
    setProg(70, "Swap model load ho raha hai (~1.6 GB RAM lagti hai)..."); await tick();
    let r = null, engine = "CPU (WASM)";
    if (!r) {
      if (!sess) sess = await makeSession(buf, ["wasm"]);
      setProg(80, "Swap ho raha hai (CPU, 10-40 sec lag sakte hain)..."); await tick();
      r = await FS.swapHyper(ort, sess, dst, dT.kps, latent);
    }
    buf = null; await sess.release(); sess = null;

    // 4) paste + show
    setProg(92, "Final image ban rahi hai..."); await tick();
    const pred = FS.sharpen(r.pred, $("sharpRange").value / 100);
    const outData = FS.pasteHyper(dst, pred, r.mask, r.M, 256);
    const rc = $("resultCanvas"); rc.width = dst.width; rc.height = dst.height;
    const o = rc.getContext("2d"); o.putImageData(new ImageData(outData, dst.width, dst.height), 0, 0);
    o.font = Math.max(12, dst.width / 40) + "px sans-serif"; o.fillStyle = "rgba(255,255,255,.85)"; o.strokeStyle = "rgba(0,0,0,.6)";
    o.lineWidth = 3; o.textAlign = "right"; o.strokeText("AI generated", dst.width - 10, dst.height - 10); o.fillText("AI generated", dst.width - 10, dst.height - 10);
    lastResultCanvas = document.createElement("canvas"); lastResultCanvas.width = rc.width; lastResultCanvas.height = rc.height; lastResultCanvas.getContext("2d").drawImage(rc, 0, 0);
    const orig = document.createElement("canvas"); orig.width = dst.width; orig.height = dst.height;
    orig.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(dst.data), dst.width, dst.height), 0, 0); lastOriginal = orig; showingOriginal = false;

    setProg(100, "Done (" + engine + "). Result:" + (cacheWarn ? " (storage kam hone ki wajah se models cache nahi hue, agli baar dobara download honge)" : ""));
    rc.style.display = "block";
    const t0 = performance.now();
    while (true) {
      await raf(); const k = Math.min(1, (performance.now() - t0) / 800), w = Math.max(1, rc.width * k);
      o.drawImage(orig, 0, 0); o.drawImage(lastResultCanvas, 0, 0, w, rc.height, 0, 0, w, rc.height);
      if (k < 1) { o.fillStyle = "rgba(34,255,136,.9)"; o.fillRect(w - 2, 0, 3, rc.height); }
      if (k >= 1) break;
    }
    rc.scrollIntoView({ behavior: "smooth", block: "center" });
    $("dlBtn").style.display = "block"; $("cmpBtn").style.display = "block";
  } catch (e) { status("Error: " + explain(e)); console.error(e); }
  refresh();
});

$("cmpBtn").addEventListener("click", () => {
  if (!lastOriginal) return; showingOriginal = !showingOriginal;
  const rc = $("resultCanvas"); rc.getContext("2d").drawImage(showingOriginal ? lastOriginal : lastResultCanvas, 0, 0);
  status(showingOriginal ? "Original (target) dikh raha hai" : "Swap result dikh raha hai");
});
$("dlBtn").addEventListener("click", async () => {
  const blob = await new Promise(r => lastResultCanvas.toBlob(r, "image/png"));
  const P = window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform();
  if (P) {
    try {
      const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
      const name = "faceswap_" + Date.now() + ".png";
      const w = await Capacitor.registerPlugin("Filesystem").writeFile({ path: name, data: b64, directory: "CACHE" });
      await Capacitor.registerPlugin("Share").share({ title: "Face Swap AI result", url: w.uri, dialogTitle: "Save / Share" });
    } catch (e) { if (!/cancel/i.test(String(e && e.message))) status("Save nahi hua: " + (e && e.message || e)); }
    return;
  }
  const a = document.createElement("a"); a.download = "faceswap_result.png"; a.href = URL.createObjectURL(blob); a.click();
});
status(typeof ort === "undefined" ? "onnxruntime load nahi hua (internet check karo)" : "Ready. Dono photos chuno.");

// ---------- terms gate + settings ----------
const TERMS_VERSION = "2026-11-29", KEY = "fs_terms_accepted";
function accepted() { try { return localStorage.getItem(KEY) === TERMS_VERSION; } catch (e) { return false; } }
function showView(v) {
  for (const id of ["gateView", "mainView", "settingsView"]) $(id).hidden = id !== v;
  window.scrollTo(0, 0);
}
function route() {
  if (!accepted()) return showView("gateView");
  showView(location.hash === "#settings" ? "settingsView" : "mainView");
  const when = (() => { try { return localStorage.getItem(KEY + "_at") || ""; } catch (e) { return ""; } })();
  $("acceptedInfo").textContent = "Terms accepted (v" + TERMS_VERSION + ")" + (when ? " on " + when : "");
}
$("gateCheck").addEventListener("change", e => { $("gateAccept").disabled = !e.target.checked; });
$("gateAccept").addEventListener("click", () => {
  try { localStorage.setItem(KEY, TERMS_VERSION); localStorage.setItem(KEY + "_at", new Date().toISOString().slice(0, 10)); } catch (e) {}
  if (!accepted()) { alert("Storage block hai, Terms save nahi ho sake. App settings check karo."); return; }
  location.hash = ""; route();
});
$("gateExit").addEventListener("click", () => {
  const A = window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.App;
  try { if (A && A.exitApp) { A.exitApp(); return; } } catch (e) {}
  status("Terms accept kiye bina app use nahi ho sakti. App band kar do.");
  alert("Terms accept kiye bina app use nahi ho sakti. Please app band kar do.");
});
$("openSettings").addEventListener("click", () => { location.hash = "#settings"; });
$("backMain").addEventListener("click", () => { location.hash = ""; });
$("withdrawBtn").addEventListener("click", () => {
  try { localStorage.removeItem(KEY); localStorage.removeItem(KEY + "_at"); } catch (e) {}
  location.hash = ""; route();
});
window.addEventListener("hashchange", route);
route();
