// Sandboxed preloads must be CommonJS — keep this file .cjs even though the
// rest of the app is ESM.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("haven", {
  getState: () => ipcRenderer.invoke("haven:get-state"),
  // The main process pushes a new state whenever something changes.
  onState: (listener) => ipcRenderer.on("haven:state", (_event, state) => listener(state)),
  saveAccount: (payload) => ipcRenderer.invoke("haven:save-account", payload),
  setOption: (key, enabled) => ipcRenderer.invoke("haven:set-option", key, enabled),
  replaceWithHaven: (key) => ipcRenderer.invoke("haven:replace", key),
  action: (name) => ipcRenderer.invoke("haven:action", name),
  reportHeight: (height) => ipcRenderer.send("haven:content-height", height),
});
