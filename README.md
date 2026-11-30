<div align="center">

# FFTD Notch — Restoration Lab & Photo Cleaner

**Browser-based 2D FFT Notch Filtering & Real-Time Image Restoration (PWA)**

[![React](https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB)](src/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](src/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white)](vite.config.ts)
[![Vitest](https://img.shields.io/badge/Tested_with-Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)](src/)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)](requirements.txt)
[![Vercel](https://img.shields.io/badge/Deployed_on-Vercel-000000?style=flat-square&logo=vercel&logoColor=white)](vercel.json)

[Overview](#overview) · [Modes](#modes) · [DSP Architecture](#dsp-architecture) · [Run Locally](#run-locally) · [Camera, PWA & Deployment](#camera-pwa--deployment) · [Documentation & Credits](#documentation--credits)

</div>

---

## Overview

**FFTD Notch** is a 100% local, browser-based digital image restoration platform built for the Digital Signal Processing (PSD) course by Group H at Universitas Padjadjaran. It runs entirely client-side as a Progressive Web App (PWA) with no backend or external API calls.

The application combines two workflows in one interface:
1. **Restoration Lab (`/lab`)** — An analytical environment for 2D FFT spectrum inspection, manual/automatic notch-reject filtering, controlled camera simulation, synthetic sinusoid experiments, PSNR/SSIM evaluation against clean references, and numerical parity checks against the Python reference package.
2. **Photo Cleaner (`/cleaner`)** — A mobile-first workflow for live camera capture and photo uploads, supporting **Low Light**, **Anti-Moiré**, **Despeckle**, and **Original** modes, live before/after split view, a **Signal Analyzer**, PNG/Share export, and **Analyze in Restoration Lab** (*Freeze to Lab*).

---

## Modes

### 1. Restoration Lab (`/lab`)
Designed for studying how periodic noise and frequency-domain filtering behave:
- **2D FFT Spectrum Analysis:** Inspects magnitude spectra in `Float64` precision.
- **Notch-Reject Filtering:** Supports both manual notch placement and automatic spectral peak detection (Hann window + MAD Z-score).
- **Controlled Experiments:** Includes synthetic sinusoid generators and PSNR/SSIM metrics against clean reference images.

### 2. Photo Cleaner (`/cleaner`)
Designed for practical, real-time image cleanup on mobile and desktop:
- **Low Light:** Adaptive Wiener filtering + tone lift.
- **Anti-Moiré:** Gaussian/Butterworth notch-reject (`Float32`) with real-time EMA peak tracking, hysteresis, and Lock Pattern.
- **Despeckle:** 3×3 Median spatial filter.
- **Original:** Unfiltered passthrough for direct comparison via the live split slider.

---

## DSP Architecture

| Aspect | Restoration Lab (`Float64`) | Photo Cleaner (`Float32`) |
| :--- | :--- | :--- |
| **Domain & Precision** | Grayscale `Float64` unpadded (Radix-2 Cooley-Tukey & Bluestein) | Color YCbCr BT.601 `Float32` reflect-padded power-of-2 |
| **Periodic Filter** | Gaussian notch-reject + conjugate symmetry | Gaussian & Butterworth (order 1, 2, 4) notch-reject |
| **Spatial Filter** | Gaussian blur reference (`reflect`) | Adaptive Wiener (`Low Light`) & Median 3×3 (`Despeckle`) |
| **Peak Detection** | Spectral candidates & automatic (Hann window + MAD Z-score) | Real-time peak tracking (Hann window + EMA + hysteresis + Lock Pattern) |
| **Execution** | Web Worker (`src/workers/dsp.worker.ts`) | Dedicated Web Worker (`src/workers/liveCamera.worker.ts`) with backpressure |

---

## Run Locally

### Web Application (Vite + React + TypeScript + PWA)

**Prerequisites:** `Node.js >= 20.19.0` and `npm`.

```bash
npm ci
npm run dev
```

Verification and production build commands:

```bash
npm run typecheck   # TypeScript type checking
npm test            # Unit & integration tests (Vitest)
npm run build       # Production build + Service Worker & Web Manifest to dist/
npm run preview     # Preview production build locally
```

### Python Reference Package (Optional / Academic)

**Prerequisites:** `Python >= 3.10`.

```bash
pip install -r requirements.txt
python -m unittest discover -p "test_*.py"
python run_experiment.py
streamlit run app.py
```

---

## Camera, PWA & Deployment

- **Web Camera Access:** Requires a secure context (**HTTPS** or `localhost`). If camera permissions are denied or unavailable, local photo upload remains available.
- **Offline PWA Support:** Built with `vite-plugin-pwa` using external registration (`/registerSW.js`) compliant with `script-src 'self'` CSP. App assets, both Web Workers, local fonts, and built-in samples work offline after the first online visit. On **iOS Safari**, install manually via **Share → Add to Home Screen**.
- **Vercel Deployment:** [`vercel.json`](vercel.json) configures SPA rewrites for `/lab` and `/cleaner`, rewrite exclusions for `sw.js`, `registerSW.js`, and `manifest.webmanifest`, strict security headers (CSP, HSTS, `Permissions-Policy: camera=(self)`), and cache rules.

---

## Documentation & Credits

- [Architecture Integration Report (`docs/integration.md`)](docs/integration.md)
- [Verification & Testing Report (`docs/verification.md`)](docs/verification.md)
- **Academic Attribution:** Digital Signal Processing (PSD) Project — Group H, Universitas Padjadjaran.
- **Repository Contributors (verified from Git history):** `Legorvey` (Restoration Lab & `Float64` scientific architecture) and `Caradhina` (real-time `Float32` Photo Cleaner & PWA foundation).
