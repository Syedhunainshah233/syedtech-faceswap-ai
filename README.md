# Face Mask AI — by SyedTechDeveloper

On-device Android face-swap app (Capacitor + ONNX Runtime Web). Photos never leave the phone.

**Pipeline:** SCRFD (face + 5 landmarks) → ArcFace (identity) → hyperswap 256px (swap) → soft-masked paste back, with an "AI generated" mark on every result.

## Included
- **Video mode:** swap a face in videos up to 10 s (any resolution in, 720p/1080p MP4 out, no sound), face tracking, saved to Movies/FaceMaskAI
- Terms & Conditions acceptance screen on first launch (no crime / no swapping faces without permission / no impersonation, etc.)
- Settings → Terms & Conditions, Privacy Policy, Licenses, withdraw acceptance, sharpen, model URL, clear cache, About (developer: SyedTechDeveloper)
- `www/legal/` — the policy pages (bundled inside the app) · `docs/` — same pages for GitHub Pages
- GitHub Actions workflow that builds the APK for you

## Get the APK (no Android Studio needed)
1. Create a new GitHub repository (suggested name: `syedtech-faceswap-ai`) and upload/push all files of this folder.
2. Open the repo → **Actions** → **Build APK** → **Run workflow** (it also runs on every push to `main`).
3. Wait ~8–15 minutes, open the finished run, download the artifact **FaceSwapAI-apk** (zip) and unzip it.
4. Copy `FaceSwapAI-SyedTechDeveloper.apk` to the phone, tap it, allow "install unknown apps".

This is a *debug-signed* APK for personal testing.

## Public policy pages (optional)
Repo → Settings → Pages → Source: **GitHub Actions**. Then run the **Publish legal pages** workflow. URLs: `https://<your-username>.github.io/<repo>/terms.html` and `/privacy.html`.

## First run on the phone
Accept the Terms → pick source and target photos → tick the consent box → Scan + Swap. The first swap downloads ~580 MB of models (Wi-Fi!) and caches them. Needs about 1.6 GB free RAM while swapping; CPU takes roughly 10–40 s.

## Test on a PC (optional)
Do **not** double-click `www/index.html` (browsers block Workers/WASM on `file://`). Instead run `python -m http.server 8000` in the repo folder and open `http://localhost:8000/www/`.

## Local build (optional)
```
npm ci && npm run prepare:www && npx cap add android && npx cap sync android
cd android && ./gradlew assembleDebug      # needs JDK 21 + Android SDK 36
```

## ⚠ Licenses
App code: MIT. The AI models are **non-commercial / research-only** (InsightFace, hyperswap). Use for personal testing only — no Play Store, no selling. See `THIRD_PARTY_NOTICES.md`.

## Responsible use
Only use faces that are yours or whose owners clearly agreed. Never use for crime, fraud, harassment, impersonation or misleading content. See the Terms.
