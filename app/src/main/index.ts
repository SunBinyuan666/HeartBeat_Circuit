import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  type Rectangle,
  safeStorage,
  screen,
  shell,
} from 'electron'
import { known, tune } from '../../../backend/src/ai/models.ts'
import { createProvider, type Vendor } from '../../../backend/src/ai/provider.ts'
import { codexModels } from '../../../backend/src/ai/providers/codex.ts'
import { classifyDrc, EdaAdapter } from '../../../backend/src/eda/adapter.ts'
import {
  backup,
  createPractice,
  openPractice,
  reopenPractice,
} from '../../../backend/src/eda/practice.ts'
import { invoke } from '../../../backend/src/eda/session.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import { edaLocator } from '../../../backend/src/locate.ts'
import { demoActions, type EdaStatus, type Model, type State } from '../shared/types'
import { customBoard, customStorage } from './custom'
import { monitor } from './eda-monitor'
import { fakeAI } from './fake-ai'
import { fakeCustom } from './fake-custom'
import { fakeEda } from './fake-eda'
import { keys } from './keys'
import { dock } from './layout'
import { controller, storage } from './lesson'
import { readSettings, saveSettings } from './settings'
import * as native from './windows'
import { conversation } from './xiaoxin'

const fake = !app.isPackaged && process.env.XINDONG_FAKE_EDA === '1'
if (!app.isPackaged && process.env.XINDONG_USER_DATA)
  app.setPath('userData', process.env.XINDONG_USER_DATA)

async function launch() {
  if (fake) return false
  const exe = await edaLocator.find()
  if (!exe) return false
  try {
    const child = spawn(exe, [], { detached: true, shell: false, stdio: 'ignore' })
    await once(child, 'spawn')
    edaLocator.remember(exe)
    child.unref()
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') edaLocator.forget(exe)
    return false
  }
}

function start() {
  const file = join(app.getPath('userData'), 'settings.json')
  const vault = keys(app.getPath('userData'), safeStorage)
  let adapter: Partial<Pick<EdaAdapter, 'readCircuit' | 'runDrc' | 'draw' | 'undo' | 'locate' | 'pcb'>> =
    {}
  const practicePaths = new Map<string, string>()
  const board = fake ? fakeEda() : undefined
  const store = storage(app.getPath('userData'))
  async function newPractice(name: string, signal: AbortSignal) {
    const parent =
      (!app.isPackaged && process.env.XINDONG_PRACTICE_DIR) || join(app.getPath('documents'), '芯动回路')
    const path = await createPractice(parent, name)
    console.info(`已新建工程 · ${basename(path, '.eprj3')}`)
    signal.throwIfAborted()
    const opened = await openPractice(path)
    practicePaths.set(opened.projectId, path)
    return { opened, path }
  }
  const course = board
    ? controller(
        store,
        board.readCircuit,
        send,
        Date.now,
        async () => classifyDrc(JSON.parse(process.env.XINDONG_FAKE_DRC ?? '[]')),
        board,
        board.locate,
      )
    : controller(
        store,
        async () => {
          if (!adapter.readCircuit) throw Error()
          return adapter.readCircuit()
        },
        send,
        Date.now,
        async () => {
          if (!adapter.runDrc) throw Error()
          return adapter.runDrc()
        },
        {
          practice: async (signal) => (await newPractice('第一课点灯板', signal)).opened,
          pcb: {
            async execute(id, op, before, signal) {
              if (!adapter.pcb) throw Error('嘉立创未连接')
              const result = await adapter.pcb(id, op, before, signal)
              if (op.kind === 'export') result.path = practicePaths.get(id) ?? result.path
              return result
            },
            open: (url) => shell.openExternal(url),
            reveal: (path) => shell.showItemInFolder(path),
          },
          async draw(projectId, plan) {
            if (!adapter.draw) throw Error('嘉立创未连接')
            return adapter.draw(projectId, plan)
          },
          async undo(items) {
            if (!adapter.undo) throw Error()
            return adapter.undo(items)
          },
        },
        async (ids, page, all) => (await adapter.locate?.(ids, page, all)) ?? { located: false },
      )
  type Use = 'chat' | 'design'
  const tuning = (vendor: Vendor, use: Use) =>
    tune(vendor, state.settings[use], state.settings.models[vendor])
  function provider(vendor: Vendor, use: Use = 'chat') {
    const key = vendor === 'codex' ? undefined : vault.read(vendor)
    if (vendor !== 'codex' && !key) return async () => ({ ok: false as const, reason: 'auth' as const })
    if (!app.isPackaged && (fake || process.env.XINDONG_FAKE_AI !== undefined)) return fakeAI
    return createProvider(vendor, key, tuning(vendor, use))
  }
  const talk = conversation(course.material, send, (vendor) => provider(vendor))
  // 设计整块板的请求又长又多，和课堂聊天分开连接。
  type Client = { key: string; ask: ReturnType<typeof provider> }
  const clients: Partial<Record<Use, Client>> = {}
  // 换了型号后，正在画的那块板还在用旧的一路，等它空下来再关。
  let retired: Client[] = []
  const model = board && fakeCustom(process.env)
  function link(
    { projectId, pageId, sessionId }: Awaited<ReturnType<typeof openPractice>>,
    path: string,
  ) {
    return {
      projectId,
      path,
      pcb: new EdaAdapter(sessionId).pcb,
      eda: {
        projectId,
        pageId,
        run: <T>(code: string, args: object, timeoutMs: number) =>
          invoke<T>(sessionId, code, args, timeoutMs),
      },
    }
  }
  const custom = customBoard(
    customStorage(app.getPath('userData'), app.getVersion()),
    model?.ports ?? {
      provider: client,
      async create(name, signal) {
        const { opened, path } = await newPractice(name, signal)
        return link(opened, path)
      },
      async reopen({ path }) {
        const opened = path && (await reopenPractice(path))
        if (!opened) return null
        practicePaths.set(opened.projectId, path)
        return link(opened, path)
      },
      backup,
      current() {
        const { status } = state
        return status.kind === 'connected' && status.projectId && adapter.pcb
          ? { projectId: status.projectId, pcb: adapter.pcb }
          : null
      },
      open: (url) => shell.openExternal(url),
      reveal: (path) => shell.showItemInFolder(path),
      about() {
        const { ai } = state.settings
        return ai === 'off' ? '' : `${ai} ${JSON.stringify(tuning(ai, 'design'))}`
      },
    },
    send,
    model?.engine,
  )
  function client(use: Use) {
    const { ai } = state.settings
    if (ai === 'off') return null
    const key = JSON.stringify([ai, tuning(ai, use)])
    const old = clients[use]
    if (old?.key === key) return old.ask
    if (old) retired.push(old)
    const ask = provider(ai, use)
    clients[use] = { key, ask }
    return ask
  }
  function release() {
    for (const { ask } of retired) if ('dispose' in ask) (ask as { dispose?: () => void }).dispose?.()
    retired = []
  }
  function dropClients() {
    retired.push(...Object.values(clients))
    delete clients.chat
    delete clients.design
    release()
  }
  const state: State = {
    ...course.snapshot(),
    custom: custom.snapshot(),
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
    dropClients()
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
    const next = course.snapshot()
    if (next.lesson.mismatch || next.lesson.courseId !== state.lesson.courseId) talk.clear()
    Object.assign(state, next)
    if (state.lesson.busy) talk.stopTest()
    state.messages = talk.snapshot()
    state.custom = custom.snapshot()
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
    (current) => {
      adapter = current
    },
    () => {
      if (custom.busy()) return { wait: 1500 }
      const { status } = state
      const mine = status.kind === 'connected' && custom.owns(status.projectId ?? null)
      return mine ? { board: true } : course.watching()
    },
    (raw) => {
      if (!custom.observe(raw)) course.observe(raw)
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
    if (board) {
      status(board.status())
      const moved = board.pcb.moved()
      if (moved) course.observe(moved)
      const dragged = model?.moved()
      if (dragged) custom.observe(dragged)
    } else {
      if (ticks++ % 5 === 0) {
        target = native.topWindow(target?.id)
        edaLocator.setWindow(target?.exe)
      }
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
    copyRef() {
      const ref = state.lesson.location?.ref
      if (ref) clipboard.writeText(ref)
    },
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
  for (const name of ['begin', 'way', 'pcb'] as const) {
    ipcMain.on(name, (e, ...args) => {
      if (trusted(e, args, 1) && !custom.busy()) course[name](args[0])
    })
  }
  ipcMain.on('custom', (e, ...args) => {
    if (trusted(e, args, 1) && !state.lesson.busy) custom.act(args[0])
  })
  for (const action of demoActions) {
    ipcMain.on(`demo:${action}`, (e, ...args) => {
      if (trusted(e, args, 1)) course.demo(action, args[0])
    })
  }
  ipcMain.on('locate', (e, ...args) => {
    if (trusted(e, args, 1) && typeof args[0] === 'string') void course.locate(args[0])
  })
  ipcMain.on('lesson', (e, ...args) => {
    if (!trusted(e, args, 1)) return
    const action = course.dispatch(args[0])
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
    if (!trusted(e, args) || state.lesson.busy || (state.settings.ai !== 'codex' && !state.hasKey))
      return null
    const { ai, chat, design } = state.settings
    return talk.test(ai !== 'off' && chat !== design ? (client('design') ?? undefined) : undefined)
  })
  let codexList: Promise<Model[]> | undefined
  ipcMain.handle('models', async (e, ...args): Promise<Model[]> => {
    const { ai } = state.settings
    if (!trusted(e, args) || ai === 'off') return []
    if (ai !== 'codex') return known[ai]
    if (!app.isPackaged && (fake || process.env.XINDONG_FAKE_AI !== undefined))
      return [{ id: 'gpt-fake', name: 'GPT Fake' }]
    codexList ??= codexModels()
    const list = await codexList
    if (!list.length) codexList = undefined
    return list
  })
  ipcMain.handle('read', (e, ...args) => {
    if (trusted(e, args)) return state
  })
  ipcMain.handle('openEda', (e, ...args) => trusted(e, args) && launch())
  ipcMain.on('openManual', (e, ...args) => {
    if (!trusted(e, args, 2)) return
    const [key, page] = args
    if (typeof key !== 'string' || !Object.hasOwn(lesson.manuals, key)) return
    const cited = Object.values(lesson.steps.questions).some(
      ({ source }) => source?.manual === key && source.page === page,
    )
    if (!cited) return
    const target = `${lesson.manuals[key].url}#page=${page}`
    if (fake) process.env.XINDONG_FAKE_MANUAL = target
    else void shell.openExternal(target).catch(() => console.warn('未能打开手册'))
  })
  ipcMain.handle('save', (e, ...args) => {
    if (!trusted(e, args, 1)) throw Error('无效请求')
    const previous = state.settings
    state.settings = saveSettings(file, args[0])
    const now = state.settings
    if (now.ai !== previous.ai) configureAI()
    else if (now.chat !== previous.chat || !isDeepStrictEqual(now.models, previous.models))
      talk.configure(now.ai)
    if (!custom.busy()) release()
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
    course.dispose()
    custom.dispose()
    dropClients()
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
