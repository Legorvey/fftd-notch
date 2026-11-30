export type CameraLifecycleState =
  | 'idle'
  | 'requesting'
  | 'starting'
  | 'active'
  | 'stopping'
  | 'failed';

export type CameraErrorCode =
  | 'InsecureContext'
  | 'Unsupported'
  | 'NotAllowedError'
  | 'NotReadableError'
  | 'NotFoundError'
  | 'OverconstrainedError'
  | 'AbortError'
  | 'SecurityError'
  | 'StreamReadinessError'
  | 'TrackEndedError'
  | 'UnexpectedError';

export interface CameraErrorInfo {
  code: CameraErrorCode;
  title: string;
  message: string;
  hint: string;
  technical: {
    name: string;
    message: string;
    constraint?: string;
  };
}

class CodedCameraError extends Error {
  readonly code: CameraErrorCode;
  readonly constraint?: string;

  constructor(code: CameraErrorCode, message: string, constraint?: string) {
    super(message);
    this.name = code;
    this.code = code;
    this.constraint = constraint;
  }
}

function readErrorName(err: unknown): string {
  if (err instanceof Error) return err.name;
  if (err && typeof err === 'object' && 'name' in err) {
    return String((err as { name: unknown }).name);
  }
  return '';
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore individual track stop errors during cleanup.
      }
    }
  } catch {
    // Ignore getTracks errors on invalid streams.
  }
}

export function classifyCameraError(err: unknown, locale: 'en' | 'id'): CameraErrorInfo {
  const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const rawName = readErrorName(err) || 'Error';
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof errObj?.message === 'string'
        ? errObj.message
        : String(err ?? 'Unknown camera error');
  const rawConstraint =
    typeof errObj?.constraint === 'string' && errObj.constraint.trim().length > 0
      ? errObj.constraint
      : undefined;

  const technical = {
    name: rawName,
    message: rawMessage || 'No details available',
    ...(rawConstraint ? { constraint: rawConstraint } : {}),
  };

  if ((err instanceof CodedCameraError && err.code === 'InsecureContext') || rawName === 'InsecureContext') {
    return {
      code: 'InsecureContext',
      title: locale === 'en' ? 'Secure connection required' : 'Koneksi aman diperlukan',
      message:
        locale === 'en'
          ? 'Live camera access requires HTTPS or localhost.'
          : 'Akses kamera web memerlukan koneksi HTTPS atau localhost.',
      hint:
        locale === 'en'
          ? 'Open the app via https:// or http://localhost, or upload a photo instead.'
          : 'Buka aplikasi melalui https:// atau http://localhost, atau unggah foto sebagai gantinya.',
      technical,
    };
  }

  if ((err instanceof CodedCameraError && err.code === 'Unsupported') || rawName === 'Unsupported') {
    return {
      code: 'Unsupported',
      title: locale === 'en' ? 'Camera API unavailable' : 'API kamera tidak tersedia',
      message:
        locale === 'en'
          ? 'This browser does not expose camera capture (navigator.mediaDevices.getUserMedia).'
          : 'Browser ini tidak mendukung akses kamera web (navigator.mediaDevices.getUserMedia).',
      hint:
        locale === 'en'
          ? 'Use Upload Photo to process an image locally.'
          : 'Gunakan unggah foto untuk memproses gambar secara lokal.',
      technical,
    };
  }

  if ((err instanceof CodedCameraError && err.code === 'StreamReadinessError') || rawName === 'StreamReadinessError') {
    return {
      code: 'StreamReadinessError',
      title: locale === 'en' ? 'Camera stream did not start' : 'Aliran kamera gagal dimulai',
      message:
        locale === 'en'
          ? 'Permission was granted, but the camera did not deliver live video frames in time.'
          : 'Izin kamera diberikan, tetapi perangkat belum mengirimkan frame video tepat waktu.',
      hint:
        locale === 'en'
          ? 'Close other apps using the camera (Zoom, Discord, OBS, Windows Camera), click Retry, or upload a photo.'
          : 'Tutup aplikasi lain yang memakai kamera (Zoom, Discord, OBS, Windows Camera), klik Coba lagi, atau unggah foto.',
      technical,
    };
  }

  if ((err instanceof CodedCameraError && err.code === 'TrackEndedError') || rawName === 'TrackEndedError') {
    return {
      code: 'TrackEndedError',
      title: locale === 'en' ? 'Camera disconnected' : 'Kamera terputus',
      message:
        locale === 'en'
          ? 'The active camera stream ended or was disconnected.'
          : 'Aliran kamera aktif terputus atau dihentikan oleh sistem.',
      hint:
        locale === 'en'
          ? 'Check the camera connection or another app taking over, then click Retry Camera.'
          : 'Periksa sambungan kamera atau aplikasi lain yang mengambil alih, lalu klik Coba lagi.',
      technical,
    };
  }

  if (rawName === 'NotAllowedError' || rawName === 'PermissionDeniedError') {
    return {
      code: 'NotAllowedError',
      title: locale === 'en' ? 'Camera permission denied' : 'Izin kamera ditolak',
      message:
        locale === 'en'
          ? 'Browser or OS privacy settings blocked camera access for this site.'
          : 'Pengaturan privasi browser atau sistem operasi memblokir akses kamera untuk situs ini.',
      hint:
        locale === 'en'
          ? 'Allow camera access in your browser address bar icon and Windows Privacy → Camera settings, then retry.'
          : 'Izinkan akses kamera pada ikon bilah alamat browser dan Pengaturan Privasi Kamera Windows, lalu coba lagi.',
      technical,
    };
  }

  if (rawName === 'NotReadableError' || rawName === 'TrackStartError') {
    return {
      code: 'NotReadableError',
      title: locale === 'en' ? 'Camera is busy or unreadable' : 'Kamera sedang digunakan atau tidak dapat dibaca',
      message:
        locale === 'en'
          ? 'The camera hardware could not be opened, often because another app or driver holds a lock.'
          : 'Perangkat keras kamera tidak dapat dibuka, biasanya karena sedang dipakai aplikasi lain atau terkunci driver.',
      hint:
        locale === 'en'
          ? 'Close Zoom, Discord, OBS, or Windows Camera, or restart Firefox, then click Retry.'
          : 'Tutup Zoom, Discord, OBS, atau Windows Camera, atau mulai ulang Firefox, lalu klik Coba lagi.',
      technical,
    };
  }

  if (rawName === 'NotFoundError' || rawName === 'DevicesNotFoundError') {
    return {
      code: 'NotFoundError',
      title: locale === 'en' ? 'No camera found' : 'Perangkat kamera tidak ditemukan',
      message:
        locale === 'en'
          ? 'No active camera device was detected by the browser.'
          : 'Tidak ada perangkat kamera aktif yang terdeteksi oleh browser.',
      hint:
        locale === 'en'
          ? 'Connect or enable a camera, or use Upload Photo to process an image locally.'
          : 'Sambungkan atau aktifkan kamera, atau unggah foto perangkat untuk diproses lokal.',
      technical,
    };
  }

  if (rawName === 'OverconstrainedError' || rawName === 'ConstraintNotSatisfiedError') {
    return {
      code: 'OverconstrainedError',
      title: locale === 'en' ? 'Unsupported camera settings' : 'Pengaturan kamera tidak didukung',
      message:
        locale === 'en'
          ? 'The camera rejected the requested resolution or facing mode, even after basic fallback.'
          : 'Kamera menolak resolusi atau arah kamera yang diminta, termasuk setelah fallback dasar.',
      hint:
        locale === 'en'
          ? 'Try flipping camera or upload a photo instead.'
          : 'Coba ganti kamera atau unggah foto perangkat sebagai gantinya.',
      technical,
    };
  }

  if (rawName === 'AbortError') {
    return {
      code: 'AbortError',
      title: locale === 'en' ? 'Camera startup interrupted' : 'Pembukaan kamera terhenti',
      message:
        locale === 'en'
          ? 'The browser or OS interrupted camera initialization before it could finish.'
          : 'Browser atau sistem operasi menghentikan inisialisasi kamera sebelum selesai.',
      hint:
        locale === 'en'
          ? 'Click Retry to try opening the camera again, or upload a photo.'
          : 'Klik Coba lagi untuk membuka kamera kembali, atau unggah foto.',
      technical,
    };
  }

  if (rawName === 'SecurityError') {
    return {
      code: 'SecurityError',
      title: locale === 'en' ? 'Camera blocked by security policy' : 'Kamera diblokir kebijakan keamanan',
      message:
        locale === 'en'
          ? 'The current context or browser Permissions-Policy does not allow camera capture.'
          : 'Konteks halaman atau kebijakan keamanan browser tidak mengizinkan akses kamera.',
      hint:
        locale === 'en'
          ? 'Open directly over HTTPS/localhost outside embedded frames, or upload a photo.'
          : 'Buka langsung melalui HTTPS/localhost di luar frame tersemat, atau unggah foto.',
      technical,
    };
  }

  return {
    code: 'UnexpectedError',
    title: locale === 'en' ? 'Camera failed to start' : 'Kamera gagal diaktifkan',
    message:
      locale === 'en'
        ? 'An unexpected error occurred while starting the camera.'
        : 'Terjadi galat tak terduga saat mengaktifkan kamera.',
    hint:
      locale === 'en'
        ? 'Inspect technical details below, retry camera, or upload a photo.'
        : 'Lihat detail teknis di bawah, klik Coba lagi, atau unggah foto.',
    technical,
  };
}

export async function requestCameraStream(options: {
  facingMode?: 'environment' | 'user';
  idealWidth?: number;
  idealHeight?: number;
}): Promise<{ stream: MediaStream; usedFallback: boolean }> {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    throw new CodedCameraError(
      'InsecureContext',
      'window.isSecureContext is false; getUserMedia requires HTTPS or localhost.',
    );
  }
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new CodedCameraError(
      'Unsupported',
      'navigator.mediaDevices.getUserMedia is unavailable in this environment.',
    );
  }

  const videoConstraints: MediaTrackConstraints = {};
  if (options.facingMode) {
    videoConstraints.facingMode = { ideal: options.facingMode };
  }
  if (options.idealWidth) {
    videoConstraints.width = { ideal: options.idealWidth };
  }
  if (options.idealHeight) {
    videoConstraints.height = { ideal: options.idealHeight };
  }

  const hasSpecificConstraints = Object.keys(videoConstraints).length > 0;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: hasSpecificConstraints ? videoConstraints : true,
      audio: false,
    });
    return { stream, usedFallback: false };
  } catch (err) {
    const name = readErrorName(err);
    const shouldFallback =
      hasSpecificConstraints &&
      (name === 'OverconstrainedError' ||
        name === 'ConstraintNotSatisfiedError' ||
        name === 'TypeError' ||
        name === 'NotFoundError');

    if (!shouldFallback) {
      throw err;
    }

    const fallbackStream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: false,
    });
    return { stream: fallbackStream, usedFallback: true };
  }
}

function getVideoTracksSafe(stream: MediaStream): MediaStreamTrack[] {
  if (typeof stream.getVideoTracks === 'function') {
    return stream.getVideoTracks();
  }
  if (typeof stream.getTracks === 'function') {
    return stream.getTracks();
  }
  return [];
}

function isVideoReady(video: HTMLVideoElement): boolean {
  return video.readyState >= 2 && video.videoWidth >= 16 && video.videoHeight >= 16;
}

export async function attachAndVerifyVideoStream(
  video: HTMLVideoElement,
  stream: MediaStream,
  isCancelled: () => boolean,
  timeoutMs = 5000,
): Promise<void> {
  const tracks = getVideoTracksSafe(stream);
  if (tracks.length === 0 || tracks.every((t) => t.readyState === 'ended')) {
    throw new CodedCameraError(
      'StreamReadinessError',
      'MediaStream has no live video track.',
    );
  }

  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;

  const playPromise = video.play?.();
  if (playPromise !== undefined) {
    await playPromise;
  }

  if (isCancelled()) return;
  if (isVideoReady(video)) return;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timerId: number | null = null;
    let pollId: number | null = null;

    const cleanup = () => {
      if (timerId !== null) window.clearTimeout(timerId);
      if (pollId !== null) window.clearInterval(pollId);
      video.removeEventListener('loadedmetadata', check);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('canplay', check);
      video.removeEventListener('playing', check);
      for (const track of tracks) {
        track.removeEventListener?.('ended', onTrackEnded);
      }
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };

    const check = () => {
      if (isCancelled()) {
        finish();
        return;
      }
      if (isVideoReady(video)) {
        finish();
      }
    };

    const onTrackEnded = () => {
      finish(
        new CodedCameraError(
          'TrackEndedError',
          'Video track ended before delivering frames.',
        ),
      );
    };

    video.addEventListener('loadedmetadata', check);
    video.addEventListener('loadeddata', check);
    video.addEventListener('canplay', check);
    video.addEventListener('playing', check);
    for (const track of tracks) {
      track.addEventListener?.('ended', onTrackEnded);
    }

    pollId = window.setInterval(check, 80);
    timerId = window.setTimeout(() => {
      if (isCancelled()) {
        finish();
      } else if (isVideoReady(video)) {
        finish();
      } else {
        finish(
          new CodedCameraError(
            'StreamReadinessError',
            `Video dimensions (${video.videoWidth}x${video.videoHeight}) or readyState (${video.readyState}) did not become ready within ${timeoutMs}ms.`,
          ),
        );
      }
    }, timeoutMs);
  });
}

export function subscribeTrackEnded(
  stream: MediaStream,
  onEnded: (trackLabel: string) => void,
): () => void {
  const tracks = getVideoTracksSafe(stream);
  const cleanups: Array<() => void> = [];

  for (const track of tracks) {
    if (typeof track.addEventListener !== 'function') continue;
    const handler = () => {
      onEnded(track.label || 'video');
    };
    track.addEventListener('ended', handler);
    cleanups.push(() => {
      track.removeEventListener?.('ended', handler);
    });
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}
