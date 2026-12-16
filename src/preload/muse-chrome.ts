import { contextBridge, ipcRenderer } from 'electron'

export interface MuseChromeState {
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  tabs: Array<{ id: string; title: string; url: string; active: boolean }>
}

contextBridge.exposeInMainWorld('museChrome', {
  navigate: (url: string) => ipcRenderer.invoke('muse-chrome:navigate', url),
  newTab: (url?: string) => ipcRenderer.invoke('muse-chrome:new-tab', url ?? ''),
  back: () => ipcRenderer.invoke('muse-chrome:back'),
  forward: () => ipcRenderer.invoke('muse-chrome:forward'),
  reload: () => ipcRenderer.invoke('muse-chrome:reload'),
  selectTab: (id: string) => ipcRenderer.invoke('muse-chrome:select-tab', id),
  closeTab: (id: string) => ipcRenderer.invoke('muse-chrome:close-tab', id),
  onState: (handler: (state: MuseChromeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: MuseChromeState) => handler(state)
    ipcRenderer.on('muse-chrome:state', listener)
    return () => ipcRenderer.removeListener('muse-chrome:state', listener)
  },
})
