# FFTD Notch — Integrated Platform Architecture (`integration/ultimate-platform`)

## 1. Source Commits & Git History

- **Academic baseline (`main`)**: `98e808802d4c77ca49e1f9da1ee149b4567b1446` (`Legorvey <aditchandrasa1@gmail.com>`)
- **Practical live PWA (`origin/feat/mobile-live-pwa`)**: `827740e762cef67462e73f6fbbacccb1d0f6ad9b` (`Caradhina <trialdyyudisputra17@gmail.com>`)
- **Common ancestor (`merge-base`)**: `98e808802d4c77ca49e1f9da1ee149b4567b1446`
- **Two-parent merge commit**: `b2b01a9` (`merge: integrate feat/mobile-live-pwa baseline preserving academic Restoration Lab and live DSP`)

Both original contributor histories are preserved intact without squashing or force-pushing.

## 2. Core Design: One Platform, Two Experiences

| Experience | Purpose | Primary Pipeline |
|---|---|---|
| **Restoration Lab** (`/lab`) | Understand the technology — scientific FFT 2D analysis, controlled simulation, synthetic sinusoid experiments, theory & Python parity | `Float64` unpadded Cooley-Tukey + Bluestein FFT (`src/dsp/fft.ts`, `src/dsp/notch.ts`, `src/workers/dsp.worker.ts`) |
| **Photo Cleaner** (`/cleaner`) | Use the technology — mobile-first live camera & photo cleanup (`Low Light`, `Anti-Moiré`, `Despeckle`, `Original`) | `Float32` reflect-padded power-of-2 YCbCr FFT, Gaussian/Butterworth notch, Adaptive Wiener, 3×3 Median (`src/dsp/live/*`, `src/workers/liveCamera.worker.ts`) |

## 3. Consolidated Overlaps & Ownership

- **Application Shell & Navigation (`src/App.tsx`, `src/components/Header.tsx`, `src/utils/navigation.ts`)**: Single app root with persistent workspace switcher (`Restoration Lab` / `Photo Cleaner`), URL routing (`/`, `/lab`, `/cleaner`), `popstate` Back/Forward support, and `localStorage` last-workspace persistence (`fftd-notch-last-workspace`) with safe fallback.
- **Controlled Camera Simulation (`src/components/CameraSimulationTab.tsx`)**: Retained exclusively in Restoration Lab (defaulting to controlled sinusoid injection with custom `u`, `v`, `amplitude`, `notchSigma`, `blurSigma` and PSNR/SSIM evaluation), eliminating duplication with Photo Cleaner.
- **Synthetic Experiment (`src/components/SyntheticExperimentTab.tsx`)**: Single canonical Lab implementation; Photo Cleaner links to it rather than duplicating it.
- **Theory & Guide (`src/components/GuideTab.tsx`)**: Single canonical knowledge base covering both static Float64 and live Float32 pipelines, Gaussian vs Butterworth, PSNR/SSIM validity, auto-detection limits, camera/HTTPS requirements, and PWA offline behavior.
- **Safe Image Decoding (`src/utils/imageLoader.ts`)**: Shared pre-decode magic-byte & dimension validation (`MAX_UPLOAD_BYTES = 20 MiB`, `MAX_DECODE_DIMENSION = 8192 px`, `MAX_DECODE_PIXELS = 33.55 MP`, `MAX_PROCESS_DIMENSION = 2048 px`, `objectURL` revocation, and canvas cleanup) powering both grayscale Lab (`loadImageFromFile`) and color Photo Cleaner (`loadRgbaImageFromFile`, `captureRgbaFromVideo`).

## 4. Worker Boundaries & Lifecycle

- **`dsp.worker.ts` / `dspClient.ts`**: Handles static Float64 Lab FFT, notch restoration, synthetic experiments, and controlled camera simulation with latest-wins request coalescing.
- **`liveCamera.worker.ts` / `liveCameraClient.ts`**: Handles real-time Float32 YCbCr frame processing and still captures with worker backpressure (drop-frame guard when busy) and `generation`-guarded `dispose()`.
- Leaving Photo Cleaner, switching tabs, hiding the document (`visibilitychange`), or triggering Freeze-to-Lab stops all `MediaStream` tracks, cancels `requestAnimationFrame`, and disposes the live worker.

## 5. Freeze-to-Lab Handoff Semantics (`src/utils/handoff.ts`)

1. Transfers the **raw, unfiltered** source frame converted to Float64 grayscale alongside original dimensions and resize provenance.
2. When `preset === 'anti-moire'`, `peaksToLabCenters()` converts `NormalizedPeak` (`cyclesX`, `cyclesY`) to unpadded Lab bin coordinates, excludes DC, and deduplicates conjugate-symmetric pairs. `mapLiveSigmaToLab()` scales live padded-FFT sigma to unpadded Lab sigma clamped to `[0.3, 5.0]`.
3. For non-periodic presets (`low-light`, `impulse`, `original`), `centers` is `[]` and `suggestedNotchSigma` is `null`.
4. If Photo Cleaner used Butterworth filtering, Restoration Lab displays an explicit provenance notice explaining that Lab uses Gaussian notch-reject (Float64 unpadded FFT), so transferred peaks serve as a starting point rather than an identical reproduction.
5. Incompatible reference images and PSNR/SSIM metrics are cleared. If Lab already holds an image, a confirmation banner (`Ganti citra di Lab` / `Pertahankan citra saat ini`) prevents silent overwrites.

## 6. Known Limitations & Remaining Manual Verification

- **Physical mobile hardware & real cameras**: Automated browser QA used Chromium with `--use-fake-device-for-media-stream`; physical Android Chrome and iOS Safari hardware cameras, rear/front camera switching on mobile, and touch ergonomics remain to be verified on physical devices.
- **iOS Safari PWA installation**: iOS does not expose `beforeinstallprompt`; installation requires manual *Share → Add to Home Screen*.
- **Offline availability**: Requires at least one successful online visit so the Service Worker (`sw.js`) precaches the app shell, workers, fonts, and sample assets.
