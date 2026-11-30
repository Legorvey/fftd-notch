import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // Prompt/passive activation avoids interrupting active camera capture or discarding unsaved work.
      registerType: 'prompt',
      // Use external script registration to stay strictly compliant with vercel.json CSP (script-src 'self').
      injectRegister: 'script',
      includeAssets: [
        'favicon.svg',
        'apple-touch-icon.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'samples/camera.png',
        'samples/camera_periodic.png',
        'samples/boy_noisy.pgm',
      ],
      manifest: {
        name: 'FFTD Notch — Restoration Lab & Photo Cleaner',
        short_name: 'FFTD Notch',
        description:
          'Local browser image restoration platform combining the FFT 2D scientific Restoration Lab and real-time Photo Cleaner.',
        theme_color: '#090b0e',
        background_color: '#090b0e',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          {
            name: 'Restoration Lab',
            short_name: 'Lab',
            url: '/lab',
          },
          {
            name: 'Photo Cleaner',
            short_name: 'Cleaner',
            url: '/cleaner',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,pgm}'],
        globIgnores: ['**/samples/lenna.pgm'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/(?:assets|samples)\//, /\/[^/?]+\.[^/]+$/],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
});
