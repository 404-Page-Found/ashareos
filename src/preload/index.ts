import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, IPC_EVENTS } from '../shared/ipc';
import type { AshareosBridge, IpcEvent, IpcEvents } from '../shared/ipc';

// The renderer never sees ipcRenderer: it gets two functions restricted to the known channels.
const bridge: AshareosBridge = {
  invoke(channel, ...args) {
    if (!(IPC_CHANNELS as readonly string[]).includes(channel)) {
      return Promise.reject(new Error(`unknown IPC channel: ${String(channel)}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  on<E extends IpcEvent>(event: E, listener: (payload: IpcEvents[E]) => void) {
    if (!(IPC_EVENTS as readonly string[]).includes(event)) throw new Error(`unknown IPC event: ${String(event)}`);
    const wrapped = (_event: IpcRendererEvent, payload: IpcEvents[E]) => listener(payload);
    ipcRenderer.on(event, wrapped);
    return () => {
      ipcRenderer.removeListener(event, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('ashareos', bridge);
