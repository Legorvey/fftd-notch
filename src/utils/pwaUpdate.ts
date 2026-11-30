export function registerPwaUpdate(onUpdateReady: (applyUpdate: () => void) => void): () => void {
  if (
    !import.meta.env.PROD ||
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return () => {};
  }

  let disposed = false;
  let reloading = false;
  let waitingWorker: ServiceWorker | null = null;

  const notifyIfWaiting = (reg: ServiceWorkerRegistration) => {
    if (disposed || !reg.waiting) return;
    waitingWorker = reg.waiting;
    onUpdateReady(() => {
      waitingWorker?.postMessage({ type: 'SKIP_WAITING' });
    });
  };

  const onControllerChange = () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  };

  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

  const register = () => {
    if (disposed) return;
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (disposed) return;
        notifyIfWaiting(reg);
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              notifyIfWaiting(reg);
            }
          });
        });
      })
      .catch(() => {
        // Ignore SW registration failures in restricted browsing modes.
      });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }

  return () => {
    disposed = true;
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    window.removeEventListener('load', register);
  };
}
