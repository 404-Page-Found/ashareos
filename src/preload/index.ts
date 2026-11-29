import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, IPC_EVENTS } from '../shared/ipc';
import type { AshareosBridge } from '../shared/ipc';

// The renderer never sees ipcRenderer: it gets two functions restricted to the known channels.
const bridge: AshareosBridge = {
  invoke(channel, ...args) {
    if (!(IPC_CHANNELS as readonly string[]).includes(channel)) {
      return Promise.reject(new Error(`unknown IPC channel: ${String(channel)}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  on(event, listener) {
    if (!(IPC_EVENTS as readonly string[]).includes(event)) throw new Error(`unknown IPC event: ${String(event)}`);
    const wrapped = (_event: IpcRendererEvent, payload: never) => listener(payload);
    ipcRenderer.on(event, wrapped);
    return () => {
      ipcRenderer.removeListener(event, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('ashareos', bridge);
