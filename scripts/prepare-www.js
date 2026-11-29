// Copies the ONNX Runtime (wasm-only build) into www/ort so the app works without a CDN.
const fs = require("fs"), path = require("path");
const src = path.join(__dirname, "..", "node_modules", "onnxruntime-web", "dist");
const dst = path.join(__dirname, "..", "www", "ort");
fs.mkdirSync(dst, { recursive: true });
const files = ["ort.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];
for (const f of files) {
  if (!fs.existsSync(path.join(src, f))) throw new Error("missing " + f + " in onnxruntime-web/dist");
  fs.copyFileSync(path.join(src, f), path.join(dst, f));
  console.log("copied", f);
}
