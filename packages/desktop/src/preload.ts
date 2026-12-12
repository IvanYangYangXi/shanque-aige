// 起始页可用的接口（contextIsolation 下通过 contextBridge 暴露）。
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('aige', {
  info: () => ipcRenderer.invoke('aige:info'),
  pickFolder: () => ipcRenderer.invoke('aige:pickFolder'),
  open: (dir: string) => ipcRenderer.invoke('aige:open', dir),
  create: (o: { template: string; name?: string; displayName?: string; dir?: string }) => ipcRenderer.invoke('aige:create', o),
});
