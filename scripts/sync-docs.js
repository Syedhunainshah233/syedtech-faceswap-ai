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
fs.writeFileSync(path.join(to, "index.html"), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Face Swap AI — Legal</title><link rel="stylesheet" href="legal.css"></head><body>
<h1>Face Swap AI</h1><p class="meta">Developer: <b>SyedTechDeveloper</b></p>
<p>On-device face swap app for personal, non-commercial use.</p>
<ul><li><a href="terms.html">Terms &amp; Conditions</a></li><li><a href="privacy.html">Privacy Policy</a></li><li><a href="licenses.html">Model &amp; open-source licenses</a></li></ul>
</body></html>`);
fs.writeFileSync(path.join(to, ".nojekyll"), "");
console.log("docs/ updated");
