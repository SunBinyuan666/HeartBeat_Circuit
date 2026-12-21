import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, type Rectangle, safeStorage, screen } from 'electron'
import { createProvider } from '../../../backend/src/ai/provider.ts'
import { classifyDrc, type EdaAdapter } from '../../../backend/src/eda/adapter.ts'
import type { EdaStatus, State } from '../shared/types'
import { monitor } from './eda-monitor'
import { fakeAI } from './fake-ai'
import { keys } from './keys'
import { dock } from './layout'
import { controller, storage } from './lesson'
import { readSettings, saveSettings } from './settings'
import * as native from './windows'
import { conversation } from './xiaoxin'

const fake = !app.isPackaged && process.env.XINDONG_FAKE_EDA === '1'
if (!app.isPackaged && process.env.XINDONG_USER_DATA)
  app.setPath('userData', process.env.XINDONG_USER_DATA)

function launch() {
  if (fake) return false
  for (const entry of (process.env.PATH ?? '').split(';')) {
    const dir = entry.trim().replace(/^"|"$/g, '')
    if (!isAbsolute(dir)) continue
    const exe = join(dir, 'lceda-pro.exe')
    try {
      if (!statSync(exe).isFile()) continue
      const child = spawn(exe, [], { detached: true, shell: false, stdio: 'ignore' })
      return new Promise<boolean>((resolve) => {
        child.once('error', () => resolve(false))
        child.once('spawn', () => {
          child.unref()
          resolve(true)
        })
      })
    } catch {}
  }
  return false
}

function start() {
  const file = join(app.getPath('userData'), 'settings.json')
  const vault = keys(app.getPath('userData'), safeStorage)
  let read: EdaAdapter['readCircuit'] | undefined, drc: EdaAdapter['runDrc'] | undefined
  const course = controller(
    storage(app.getPath('userData')),
    async () => {
      if (fake) {
        if (process.env.XINDONG_SLOW_READ === '1')
          await new Promise((resolve) => setTimeout(resolve, 800))
        return {
          ...JSON.parse(process.env.XINDONG_FAKE_CIRCUIT ?? '{"pages":[]}'),
          projectId: 'fake',
        }
      }
      if (!read) throw Error()
      return read()
    },
    send,
    Date.now,
    async () => {
      if (fake) return classifyDrc(JSON.parse(process.env.XINDONG_FAKE_DRC ?? '[]'))
      if (!drc) throw Error()
      return drc()
    },
  )
  const talk = conversation(course.material, send, (vendor) => {
    const key = vendor === 'codex' ? undefined : vault.read(vendor)
    if (vendor !== 'codex' && !key) return async () => ({ ok: false, reason: 'auth' })
    if (!app.isPackaged && (fake || process.env.XINDONG_FAKE_AI !== undefined)) return fakeAI
    return createProvider(vendor, key)
  })
  const state: State = {
    ...course.snapshot(),
    messages: [],
    hasKey: false,
    settings: readSettings(file),
    status: { kind: 'connecting' },
    expanded: false,
    paused: false,
    overlap: false,
  }
  function configureAI() {
    const { ai } = state.settings
    state.hasKey = (ai === 'claude' || ai === 'deepseek') && !!vault.read(ai)
    talk.configure(ai)
  }
  configureAI()
  const win = new BrowserWindow({
    frame: false,
    show: false,
    width: 400,
    minWidth: 360,
    maximizable: false,
    backgroundColor: '#101917',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(import.meta.dirname, '../preload/index.cjs'),
    },
  })
  const web = win.webContents
  const url =
    (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) ||
    pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
  web.on('will-navigate', (event) => event.preventDefault())
  web.on('will-redirect', (event) => event.preventDefault())
  function trusted(
    event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
    args: unknown[],
    count = 0,
  ) {
    return (
      event.sender === web &&
      event.senderFrame === web.mainFrame &&
      event.senderFrame.url === new URL(url).href &&
      args.length === count
    )
  }
  function send() {
    Object.assign(state, course.snapshot())
    state.messages = talk.snapshot()
    if (!win.isDestroyed()) web.send('state', state)
  }
  course.setInterval(state.settings.interval)
  function status(value: EdaStatus) {
    if (JSON.stringify(value) === JSON.stringify(state.status)) return
    state.status = value
    course.connect(value)
    send()
  }
  let target: ReturnType<typeof native.topWindow> = null
  const poll = monitor(
    () => target,
    status,
    undefined,
    Date.now,
    course.save,
    (adapter) => {
      read = adapter.readCircuit?.bind(adapter)
      drc = adapter.runDrc?.bind(adapter)
    },
  )
  let hidden = false,
    front = 0,
    ticks = 0
  let last: Rectangle | undefined
  let seen: { id: number; down: boolean } | undefined
  function place(bounds: Rectangle, overlap = false) {
    if (state.overlap !== overlap) {
      state.overlap = overlap
      send()
    }
    if (
      last &&
      last.x === bounds.x &&
      last.y === bounds.y &&
      last.width === bounds.width &&
      last.height === bounds.height
    )
      return
    win.setBounds(bounds)
    last = bounds
  }
  function follow() {
    const id = target?.id
    const down = !!id && native.minimized(id)
    // 只在嘉立创刚被最小化时跟着收一次。之后用户自己点开面板，就不能再收回去。
    const justMinimized = down && seen?.id === id && !seen.down
    seen = id ? { id, down } : undefined
    if (state.paused) return
    if (justMinimized && !win.isMinimized()) {
      hidden = true
      win.minimize()
      return
    }
    if (hidden && !down) {
      hidden = false
      win.restore()
      last = undefined
    }
    // 收起时不摆位置，否则会把用户收起的面板又弹出来。
    if (win.isMinimized()) return
    hidden = false
    if (!id || down) {
      front = 0
      const area = screen.getPrimaryDisplay().workArea
      place({ ...area, x: area.x + area.width - 400, width: 400 })
      return
    }
    const pixels = native.bounds(id)
    if (!pixels) return
    const eda = screen.screenToDipRect(null, pixels)
    const { bounds, mode } = dock(eda, screen.getDisplayMatching(eda).workArea)
    place(bounds, mode === 'overlap')
    const active = native.foreground() === id
    if (active && front !== id && !win.isFocused()) {
      win.showInactive()
      win.moveTop()
    }
    front = active ? id : 0
  }
  function tick() {
    if (fake) {
      const s = process.env.XINDONG_FAKE_STATUS
      status(
        s === 'red'
          ? { kind: 'disconnected', reason: 'not_running' }
          : {
              kind: 'connected',
              version: '4.1.128',
              project: '点灯板',
              projectId: 'fake',
              page: 'P1',
              unsaved: s === 'orange',
            },
      )
    } else {
      if (ticks++ % 5 === 0) target = native.topWindow(target?.id)
      void poll()
    }
    course.tick()
    follow()
  }
  function attach() {
    state.expanded = state.paused = false
    last = undefined
    follow()
    send()
  }
  win.on('will-move', () => {
    state.paused = true
    state.overlap = false
    send()
  })
  const commands = {
    stop: talk.stop,
    stopTest: talk.stopTest,
    close: () => win.close(),
    minimize: () => win.minimize(),
    dock: attach,
    toggle() {
      if (state.expanded) return attach()
      state.expanded = state.paused = true
      const a = screen.getDisplayMatching(win.getBounds()).workArea
      place({
        x: a.x + Math.round(a.width * 0.05),
        y: a.y + Math.round(a.height * 0.05),
        width: Math.round(a.width * 0.9),
        height: Math.round(a.height * 0.9),
      })
      send()
    },
    makeRoom() {
      if (state.paused || !state.overlap || !target) return
      const pixels = native.bounds(target.id)
      if (!pixels) return
      const area = screen.getDisplayMatching(screen.screenToDipRect(null, pixels)).workArea
      if (area.width > 400)
        native.makeRoom(target.id, screen.dipToScreenRect(null, { ...area, width: area.width - 400 }))
    },
  }
  for (const [name, run] of Object.entries(commands)) {
    ipcMain.on(name, (event, ...args) => {
      if (trusted(event, args)) run()
    })
  }
  ipcMain.on('lesson', (e, ...args) => {
    if (!trusted(e, args, 1)) return
    const action = course.dispatch(args[0])
    if (action?.type === 'intent') void talk.ask('intent', action.text)
    if (action?.type === 'hint') void talk.ask('hint', '')
  })
  ipcMain.on('ask', (e, ...args) => {
    if (trusted(e, args, 1)) void talk.ask('chat', args[0])
  })
  ipcMain.on('retry', (e, ...args) => {
    if (trusted(e, args, 1) && Number.isSafeInteger(args[0])) void talk.retry(args[0])
  })
  for (const method of ['saveKey', 'clearKey'] as const) {
    ipcMain.handle(method, (e, ...args) => {
      const save = method === 'saveKey'
      const { ai } = state.settings
      if (!trusted(e, args, save ? 2 : 1) || args[0] !== ai || (ai !== 'claude' && ai !== 'deepseek'))
        return '无效请求'
      const error = save ? vault.save(ai, args[1]) : vault.clear(ai)
      if (!error) {
        configureAI()
        send()
      }
      return error
    })
  }
  ipcMain.handle('testAI', (e, ...args) => {
    if (!trusted(e, args) || (state.settings.ai !== 'codex' && !state.hasKey)) return null
    return talk.test()
  })
  ipcMain.handle('read', (e, ...args) => {
    if (trusted(e, args)) return state
  })
  ipcMain.handle('openEda', (e, ...args) => trusted(e, args) && launch())
  ipcMain.handle('save', (e, ...args) => {
    if (!trusted(e, args, 1)) throw Error('无效请求')
    const previous = state.settings.ai
    state.settings = saveSettings(file, args[0])
    if (state.settings.ai !== previous) configureAI()
    course.setInterval(state.settings.interval)
    send()
  })
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
  tick()
  const timer = setInterval(tick, 100)
  app.once('before-quit', talk.dispose)
  win.on('closed', () => {
    clearInterval(timer)
    talk.dispose()
  })
  win.once('ready-to-show', () => {
    if (!hidden) win.showInactive()
  })
  void win.loadURL(url)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(start)
}
