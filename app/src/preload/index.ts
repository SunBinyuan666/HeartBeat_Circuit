import { contextBridge, ipcRenderer as ipc } from 'electron'
import type { Panel, State } from '../shared/types'

const api: Panel = {
  lesson: (event) => ipc.send('lesson', event),
  read: () => ipc.invoke('read'),
  subscribe(listener) {
    const receive = (_: Electron.IpcRendererEvent, state: State) => listener(state)
    ipc.on('state', receive)
    return () => ipc.removeListener('state', receive)
  },
  save: (settings) => ipc.invoke('save', settings),
  openEda: () => ipc.invoke('openEda'),
  minimize: () => ipc.send('minimize'),
  toggle: () => ipc.send('toggle'),
  dock: () => ipc.send('dock'),
  makeRoom: () => ipc.send('makeRoom'),
  close: () => ipc.send('close'),
}
contextBridge.exposeInMainWorld('panel', api)
