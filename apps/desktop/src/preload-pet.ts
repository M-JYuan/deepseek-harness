/** Narrow, isolated bridge. Events never give the renderer access to the IPC sender. */
import { contextBridge, ipcRenderer } from 'electron'
import { PET_IPC, type PetRendererState, type PetWindowBridge } from './pet-ipc.ts'

function subscribe<T>(channel: string, listener: (data: T) => void) {
  const receive = (_event: Electron.IpcRendererEvent, data: T) => { listener(data) }
  ipcRenderer.on(channel, receive)
  return () => { ipcRenderer.off(channel, receive) }
}

if (process.isMainFrame && location.protocol === 'file:') {
  const bridge: PetWindowBridge = {
    initial: () => ipcRenderer.invoke(PET_IPC.getState) as Promise<PetRendererState>,
    send: (request) => { ipcRenderer.send(PET_IPC.request, request) },
    state: listener => subscribe(PET_IPC.stateChanged, listener),
    cursor: listener => subscribe(PET_IPC.cursorUpdate, listener),
    action: listener => subscribe(PET_IPC.actionTrigger, listener),
  }
  contextBridge.exposeInMainWorld('dshDesktopPet', bridge)
}
