import type { AshareosBridge } from '../shared/ipc';

declare global {
  interface Window {
    ashareos: AshareosBridge;
  }
}

/** The only way the renderer talks to the main process. */
export const api: AshareosBridge = window.ashareos;
