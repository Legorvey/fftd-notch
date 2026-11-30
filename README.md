# FFTD Notch — Restoration Lab & Photo Cleaner

**One Platform, Two Experiences.**

FFTD Notch adalah platform restorasi citra digital 100% lokal di browser (proyek PSD Kelompok H, Universitas Padjadjaran) yang menggabungkan dua pengalaman utama dalam satu aplikasi PWA:

1. **Restoration Lab (`/lab`)** — *Understand the technology*: laboratorium ilmiah untuk analisis spektrum FFT 2D (`Float64`), notch-reject filtering manual/otomatis, simulasi kamera terkontrol, eksperimen sinusoid sintetis, evaluasi PSNR/SSIM dengan referensi bersih, serta paritas numerik terhadap paket Python.
2. **Photo Cleaner (`/cleaner`)** — *Use the technology*: alur praktis *mobile-first* untuk kamera live dan unggah foto dengan mode **Low Light** (Adaptive Wiener + tone lift), **Anti-Moiré** (Gaussian/Butterworth Notch `Float32` + EMA peak tracker), **Despeckle** (Median 3×3), **Original**, live split before/after, **Signal Analyzer**, ekspor PNG/Share, dan **Analyze in Restoration Lab** (*Freeze to Lab*).

---

## Arsitektur & Metode DSP

| Aspek | Restoration Lab (`Float64`) | Photo Cleaner (`Float32`) |
|---|---|---|
| **Domain & Presisi** | Grayscale `Float64` unpadded (Radix-2 Cooley-Tukey & Bluestein) | Warna YCbCr BT.601 `Float32` reflect-padded power-of-2 |
| **Filter Periodik** | Gaussian notch-reject + simetri konjugat | Gaussian & Butterworth (orde 1, 2, 4) notch-reject |
| **Filter Spasial** | Gaussian blur pembanding (`reflect`) | Adaptive Wiener (`Low Light`) & Median 3×3 (`Despeckle`) |
| **Deteksi Puncak** | Kandidat spektral & otomatis (jendela Hann + MAD Z-score) | Pelacakan puncak real-time (jendela Hann + EMA + histeresis + Lock Pattern) |
| **Eksekusi** | Web Worker (`src/workers/dsp.worker.ts`) | Web Worker terpisah (`src/workers/liveCamera.worker.ts`) dengan backpressure |

---

## Menjalankan Secara Lokal

### Aplikasi Web (Vite + React + TypeScript + PWA)

Prasyarat: **Node.js >= 20.19.0** dan **npm**.

```bash
npm ci
npm run dev
```

Perintah verifikasi dan build:

```bash
npm run typecheck   # Pemeriksaan tipe TypeScript
npm test            # Unit & integration tests (Vitest)
npm run build       # Build produksi + Service Worker & Web Manifest ke dist/
npm run preview     # Pratinjau build produksi secara lokal
```

### Paket Referensi Python (Opsional / Akademik)

Prasyarat: **Python >= 3.10**.

```bash
pip install -r requirements.txt
python -m unittest discover -p "test_*.py"
python run_experiment.py
streamlit run app.py
```

---

## Persyaratan Kamera, PWA Offline, dan Deployment

- **Akses Kamera Web**: Memerlukan koneksi aman (**HTTPS** atau `localhost`). Jika izin kamera ditolak atau perangkat tidak tersedia, unggah foto lokal tetap tersedia.
- **PWA & Offline**: Menggunakan `vite-plugin-pwa` dengan registrasi eksternal (`/registerSW.js`) yang patuh CSP `script-src 'self'`. Aset aplikasi, kedua Web Worker, font lokal, dan sampel bawaan dapat diakses offline setelah minimal satu kunjungan online pertama. Pada **iOS Safari**, instalasi PWA dilakukan manual melalui menu **Share → Add to Home Screen**.
- **Deploy ke Vercel**: `vercel.json` sudah mengonfigurasi SPA rewrite untuk `/lab` dan `/cleaner`, pengecualian rewrite untuk `sw.js`/`registerSW.js`/`manifest.webmanifest`, header keamanan ketat (CSP, HSTS, `Permissions-Policy: camera=(self)`), serta aturan cache.

---

## Dokumentasi & Atribusi

- [Laporan Integrasi Arsitektur (`docs/integration.md`)](docs/integration.md)
- [Laporan Verifikasi & Pengujian (`docs/verification.md`)](docs/verification.md)
- **Atribusi Akademik**: Proyek Pemrosesan Sinyal Digital Kelompok H, Universitas Padjadjaran.
- **Kontributor Repositori (terverifikasi dari riwayat Git)**: `Legorvey` (Restoration Lab & arsitektur ilmiah `Float64`) dan `Caradhina` (Photo Cleaner real-time `Float32` & fondasi PWA).
