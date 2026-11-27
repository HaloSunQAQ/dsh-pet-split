/**
 * 影子层 preload：只开三条单向通道（配置 / 生成分身 / 清空），渲染端没有任何主进程能力。
 * @module dsh-pet-split/runtime/preload
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petSplit', {
  onConfig: (cb) => ipcRenderer.on('pet-split:config', (_e, cfg) => cb(cfg)),
  onSpawn: (cb) => ipcRenderer.on('pet-split:spawn', (_e, fish) => cb(fish)),
  onClear: (cb) => ipcRenderer.on('pet-split:clear', () => cb()),
});
