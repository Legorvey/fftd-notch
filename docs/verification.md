# Verifikasi & Hasil Pengujian Aktual (Platform Terintegrasi)

Diperbarui: 30 November 2026 (branch `integration/ultimate-platform`).

## 1. Automated Checks

Seluruh perintah berikut dijalankan setelah perubahan kode terakhir:

| Perintah | Hasil | Cakupan |
|---|---|---|
| `npm run typecheck` | **PASS** (exit code 0) | `tsc --noEmit` |
| `npm test` | **PASS** (6 file, **60/60 tes lulus**) | `tests/dsp.test.ts` (11), `tests/worker.test.ts` (9), `tests/liveDsp.test.ts` (10), `tests/handoff.test.ts` (4), `tests/app.test.tsx` (16), `tests/integration.test.tsx` (10) |
| `npm run build` | **PASS** (exit code 0, 2.58s) | Build produksi Vite + `vite-plugin-pwa` ke `dist/` |
| `python -m unittest discover -p "test_*.py"` | **PASS** (7/7 tes lulus, 0.69s) | Referensi Python `test_fft2d.py` & `test_camera_pipeline.py` |

## 2. Verifikasi Output Build & PWA (`dist/`)

- `dist/index.html` (`1.26 kB`): registrasi SW eksternal via `<script id="vite-plugin-pwa:register-sw" src="/registerSW.js">` (tanpa inline script, patuh CSP `script-src 'self'`).
- `dist/manifest.webmanifest` (`747 B`): `name: "FFTD Notch — Restoration Lab & Photo Cleaner"`, `short_name: "FFTD Notch"`, ikon `192x192` (`any`), `512x512` (`any` & `maskable`), dan shortcuts `/lab` serta `/cleaner`.
- `dist/sw.js` (`5.35 kB`) + `dist/workbox-2fbc6a65.js` (`15.03 kB`): mem-precache app shell, seluruh lazy workspace chunks (`PhotoCleanerWorkspace`, `CameraSimulationTab`, `SyntheticExperimentTab`, `GuideTab`), kedua Web Worker (`dsp.worker` dan `liveCamera.worker`), font `.woff2`, dan sampel (`camera.png`, `camera_periodic.png`, `boy_noisy.pgm`), sambil mengecualikan `lenna.pgm` yang tidak dipakai.

## 3. Browser, Fake-Camera & Offline PWA QA (`vite preview` + Chromium Headless)

- **Browser diuji**: Google Chrome (Chromium headless via `playwright-core`) pada `http://localhost:4173/` dengan flag simulasi kamera (`--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`).
- **Error konsol, halaman, & jaringan**: `0` console errors, `0` uncaught page errors, `0` failed requests.
- **Alur teruji end-to-end**:
  - Rute `/` membuka Restoration Lab; memuat sampel `camera_periodic.png`.
  - Beralih ke Photo Cleaner (`/cleaner`), mengaktifkan kamera simulasi, memverifikasi render live (`LIVE 256px · 28 fps / 30 cap`), membuka Signal Analyzer, lalu menjalankan `Analyze in Restoration Lab` → banner konfirmasi overwrite muncul di `/lab` → konfirmasi mengganti citra ke `frozen_camera.png`.
  - Akses langsung `/cleaner` berfungsi normal.
- **Overflow check (`scrollWidth <= innerWidth`)**:
  - `1440×900`, `768×1024`, `390×844`, `320×640` pada **Restoration Lab** maupun **Photo Cleaner** (dengan Signal Analyzer terbuka): **no overflow**.
- **Offline PWA (`context.setOffline(true)`)**:
  - Service Worker aktif (`navigator.serviceWorker.ready === true`); reload offline ke `/lab` dan `/cleaner` berhasil memuat UI penuh.

## 4. Keterbatasan yang Memerlukan Verifikasi Manual

- **Kamera perangkat fisik & switching kamera depan/belakang** di Android Chrome dan iOS Safari (QA otomatis menggunakan fake media stream Chromium).
- **Instalasi PWA fisik**: Android *Install App* dan iOS Safari *Share → Add to Home Screen*.
- **Deployment Vercel Preview**: verifikasi header CSP, `Permissions-Policy`, dan rewrite `/lab` + `/cleaner` pada lingkungan produksi Vercel.
