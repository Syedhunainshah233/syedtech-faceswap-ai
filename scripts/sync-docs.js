// Builds docs/ (GitHub Pages) from www/legal so the policy pages have public URLs.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const from = path.join(root, "www", "legal"), to = path.join(root, "docs");
fs.mkdirSync(to, { recursive: true });
for (const f of fs.readdirSync(from)) {
  let t = fs.readFileSync(path.join(from, f), "utf8");
  if (f.endsWith(".html")) t = t.replace(/<!--BACK-->[\s\S]*?<!--\/BACK-->/, '<a class="back" href="index.html">← Home</a>');
  fs.writeFileSync(path.join(to, f), t);
}
const repo = process.env.GITHUB_REPOSITORY || "Syedhunainshah233/syedtech-faceswap-ai";
const apk = `https://github.com/${repo}/releases/latest/download/FaceSwapAI-SyedTechDeveloper.apk`;
fs.writeFileSync(path.join(to, "index.html"), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Face Mask AI — SyedTechDeveloper</title><link rel="stylesheet" href="legal.css"></head><body>
<h1>Face Mask AI</h1><p class="meta">Developer: <b>SyedTechDeveloper</b></p>
<p>On-device face-swap app for Android. Photos are processed on your phone and never uploaded.</p>
<div class="box"><b>Use responsibly:</b> only with your own face or with clear permission. No crime, fraud, impersonation or harassment. Personal, non-commercial use only (the AI models are research-licensed).</div>
<h2>Download</h2>
<p><a href="${apk}"><b>⬇ Download APK (Android)</b></a><br><span class="meta">Debug build for personal testing. Allow “install unknown apps”. First swap downloads about 580 MB of models.</span></p>
<h2>Legal</h2>
<ul><li><a href="terms.html">Terms &amp; Conditions</a></li><li><a href="privacy.html">Privacy Policy</a></li><li><a href="licenses.html">Model &amp; open-source licenses</a></li></ul>
<h2>Source</h2><p><a href="https://github.com/${repo}">github.com/${repo}</a></p>
</body></html>`);
fs.writeFileSync(path.join(to, ".nojekyll"), "");
console.log("docs/ updated");
