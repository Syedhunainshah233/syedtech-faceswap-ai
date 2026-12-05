// Copies the ONNX Runtime (wasm-only build) into www/ort so the app works without a CDN.
const fs = require("fs"), path = require("path");
const src = path.join(__dirname, "..", "node_modules", "onnxruntime-web", "dist");
const dst = path.join(__dirname, "..", "www", "ort");
fs.mkdirSync(dst, { recursive: true });
const files = ["ort.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"];
for (const f of files) {
  if (!fs.existsSync(path.join(src, f))) throw new Error("missing " + f + " in onnxruntime-web/dist");
  fs.copyFileSync(path.join(src, f), path.join(dst, f));
  console.log("copied", f);
}

// Capacitor JS runtime (needed so Capacitor.registerPlugin works in this bundler-less app)
fs.copyFileSync(path.join(__dirname, "..", "node_modules", "@capacitor", "core", "dist", "capacitor.js"), path.join(__dirname, "..", "www", "capacitor-core.js"));
console.log("copied capacitor-core.js");
// MP4 muxer for video export (MIT, Vanilagy)
fs.copyFileSync(path.join(__dirname, "..", "node_modules", "mp4-muxer", "build", "mp4-muxer.js"), path.join(__dirname, "..", "www", "mp4-muxer.js"));
console.log("copied mp4-muxer.js");
