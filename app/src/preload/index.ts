import { contextBridge, ipcRenderer as ipc } from 'electron'
import type { Panel, State } from '../shared/types'

const api: Panel = {
  custom: (action) => ipc.send('custom', action),
  pcb: (action, revision) => ipc.send('pcb', { action, revision }),
  begin: (way, target, revision) => ipc.send('begin', { way, target, revision }),
  way: (way, revision) => ipc.send('way', { way, revision }),
  ask: (text) => ipc.send('ask', text),
  stop: () => ipc.send('stop'),
  retry: (id) => ipc.send('retry', id),
  saveKey: (vendor, key) => ipc.invoke('saveKey', vendor, key),
  clearKey: (vendor) => ipc.invoke('clearKey', vendor),
  testAI: () => ipc.invoke('testAI'),
  models: () => ipc.invoke('models'),
  stopTest: () => ipc.send('stopTest'),
  demo: (action, revision) => ipc.send(`demo:${action}`, { revision }),
  locate: (key) => ipc.send('locate', key),
  copyRef: () => ipc.send('copyRef'),
  lesson: (event) => ipc.send('lesson', event),
  read: () => ipc.invoke('read'),
  subscribe(listener) {
    const receive = (_: Electron.IpcRendererEvent, state: State) => listener(state)
    ipc.on('state', receive)
    return () => ipc.removeListener('state', receive)
  },
  save: (settings) => ipc.invoke('save', settings),
  openEda: () => ipc.invoke('openEda'),
  openManual: (key, page) => ipc.send('openManual', key, page),
  minimize: () => ipc.send('minimize'),
  toggle: () => ipc.send('toggle'),
  dock: () => ipc.send('dock'),
  makeRoom: () => ipc.send('makeRoom'),
  close: () => ipc.send('close'),
}
contextBridge.exposeInMainWorld('panel', api)
