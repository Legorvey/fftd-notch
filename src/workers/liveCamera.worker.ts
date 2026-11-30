import { LiveCameraEngine } from './liveCameraProcessor';
import type { LiveWorkerRequest, LiveWorkerResponse } from '../dsp/live/types';

const engine = new LiveCameraEngine();

function collectTransferables(res: LiveWorkerResponse): Transferable[] {
  const list: Transferable[] = [];
  if (res.type === 'frameResult' || res.type === 'captureResult') {
    list.push(res.rgbaBuffer);
    if (res.diagnostics?.spectrumBytes) list.push(res.diagnostics.spectrumBytes.buffer);
    if (res.diagnostics?.radialBefore) list.push(res.diagnostics.radialBefore.buffer);
    if (res.diagnostics?.radialAfter) list.push(res.diagnostics.radialAfter.buffer);
  }
  return list;
}

if (
  typeof self !== 'undefined' &&
  typeof (self as DedicatedWorkerGlobalScope).postMessage === 'function' &&
  typeof window === 'undefined'
) {
  const scope = self as DedicatedWorkerGlobalScope;
  scope.onmessage = (event: MessageEvent<LiveWorkerRequest>) => {
    const response = engine.handleRequest(event.data);
    if (!response) return;
    scope.postMessage(response, collectTransferables(response));
  };
}
