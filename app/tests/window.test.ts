import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'

test('主进程校验来源，移动只跟随一次，拖出暂停，腾位置需要点击', async () => {
  vi.useFakeTimers()
  const area = { x: 0, y: 0, width: 1600, height: 900 }
  let frame = { ...area }
  const events = new EventEmitter()
  const ipc = new EventEmitter()
  const openExternal = vi.fn(async () => {})
  const handlers = new Map<string, (event: object, ...args: unknown[]) => unknown>()
  const dispose = vi.fn()
  const createProvider = vi.fn(() =>
    Object.assign(
      async () => ({
        ok: true,
        value: { reply: '看看芯片的型号吧！', action: 'none', emotion: 'happy' },
      }),
      { dispose },
    ),
  )
  vi.doMock('../../backend/src/ai/provider.ts', () => ({ createProvider }))
  const web = Object.assign(new EventEmitter(), {
    mainFrame: { url: '' },
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  })
  let minimized = false
  const win = Object.assign(events, {
    webContents: web,
    loadURL: (url: string) => {
      web.mainFrame.url = url
    },
    setBounds: vi.fn(),
    isDestroyed: () => false,
    isMinimized: () => minimized,
    isFocused: () => false,
    moveTop: vi.fn(),
    showInactive: vi.fn(),
    minimize: vi.fn(() => {
      minimized = true
    }),
    restore: vi.fn(() => {
      minimized = false
    }),
    getBounds: () => area,
  })
  const exe = 'G:\\立创\\lceda-pro.exe'
  const native = {
    topWindow: () => ({ id: 1, title: 'EDA', exe }),
    minimized: vi.fn(() => false),
    bounds: () => frame,
    foreground: vi.fn(() => 1),
    makeRoom: vi.fn(),
  }
  const display = () => ({ workArea: area })
  const identity = (_: unknown, r: unknown) => r
  const edaLocator = {
    setWindow: vi.fn(),
    find: vi.fn(async () => exe),
    remember: vi.fn(),
    forget: vi.fn(),
  }
  const poll = vi.fn()
  const spawn = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    queueMicrotask(() => child.emit('spawn'))
    return child
  })
  vi.doMock('node:child_process', () => ({ spawn }))
  vi.doMock('../../backend/src/locate.ts', () => ({ edaLocator }))
  vi.doMock('../src/main/windows', () => native)
  vi.doMock('../src/main/eda-monitor', () => ({ monitor: () => poll }))
  vi.doMock('electron', () => ({
    safeStorage: {},
    shell: { openExternal },
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      requestSingleInstanceLock: () => true,
      whenReady: async () => {},
      getVersion: () => '0.0.0',
      getPath: () => '.',
    }),
    BrowserWindow: function BrowserWindow() {
      return win
    },
    screen: {
      getDisplayMatching: display,
      getPrimaryDisplay: display,
      screenToDipRect: identity,
      dipToScreenRect: identity,
    },
    ipcMain: Object.assign(ipc, { handle: handlers.set.bind(handlers) }),
  }))
  try {
    await import('../src/main/index')
    const trusted = { sender: web, senderFrame: web.mainFrame }
    const other = { ...trusted, senderFrame: { ...web.mainFrame } }
    expect(edaLocator.setWindow).toHaveBeenCalledWith(exe)
    expect(edaLocator.setWindow).toHaveBeenCalledBefore(poll)
    expect(await handlers.get('openEda')?.(trusted)).toBe(true)
    expect(edaLocator.find).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledWith(exe, [], { detached: true, shell: false, stdio: 'ignore' })
    expect(edaLocator.remember).toHaveBeenCalledWith(exe)
    spawn.mockImplementationOnce(() => {
      throw Object.assign(Error(), { code: 'ENOENT' })
    })
    expect(await handlers.get('openEda')?.(trusted)).toBe(false)
    expect(edaLocator.forget).toHaveBeenCalledWith(exe)
    ipc.emit('openManual', other, 'datasheet', 64)
    ipc.emit('openManual', trusted, 'datasheet', 64, 'extra')
    for (const args of [
      ['datasheet', 16],
      ['hardware', 64],
      ['datasheet', '64'],
      ['datasheet', 64.1],
      ['datasheet', 99],
      ['constructor', 64],
      ['https://www.st.com/', 64],
      [['datasheet'], 64],
    ])
      ipc.emit('openManual', trusted, ...args)
    expect(openExternal).not.toHaveBeenCalled()
    ipc.emit('openManual', trusted, 'datasheet', 64)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      'https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=64',
    )
    const testAI = handlers.get('testAI')
    expect(testAI?.(other)).toBeNull()
    expect(testAI?.(trusted, 1)).toBeNull()
    expect(handlers.get('saveKey')?.(other, 'claude', 'unused')).toBe('无效请求')
    expect(handlers.get('clearKey')?.(trusted, 'codex')).toBe('无效请求')
    ipc.emit('ask', other, '问题')
    ipc.emit('ask', trusted, {})
    expect(createProvider).not.toHaveBeenCalled()
    const pending = testAI?.(trusted)
    ipc.emit('stopTest', other)
    ipc.emit('stopTest', trusted, 1)
    expect(await pending).toEqual({ ok: true, passed: 4, total: 4, failed: [] })
    const stopped = testAI?.(trusted)
    ipc.emit('stopTest', trusted)
    expect(await stopped).toBeNull()
    // 聊天和设计的档位不同，各用一路。
    expect(createProvider).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(500)
    expect(win.setBounds).toHaveBeenCalledTimes(1)
    expect(win.moveTop).toHaveBeenCalledTimes(1)
    ipc.emit('makeRoom', { ...trusted, senderFrame: { ...web.mainFrame } })
    ipc.emit('makeRoom', trusted, 1)
    expect(native.makeRoom).not.toHaveBeenCalled()
    ipc.emit('makeRoom', trusted)
    expect(native.makeRoom).toHaveBeenCalledWith(1, { ...area, width: 1200 })
    frame = { ...area, width: 1000 }
    vi.advanceTimersByTime(100)
    expect(win.setBounds).toHaveBeenLastCalledWith({ ...area, x: 1000, width: 400 })
    win.emit('will-move')
    frame = { ...area, width: 900 }
    vi.advanceTimersByTime(500)
    expect(win.setBounds).toHaveBeenCalledTimes(2)
    ipc.emit('dock', trusted)
    expect(win.setBounds).toHaveBeenLastCalledWith({ ...area, x: 900, width: 400 })
    ipc.emit('toggle', trusted)
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 80, y: 45, width: 1440, height: 810 })
    ipc.emit('toggle', trusted)
    native.minimized.mockReturnValue(true)
    vi.advanceTimersByTime(100)
    expect(win.minimize).toHaveBeenCalledOnce()
    native.minimized.mockReturnValue(false)
    vi.advanceTimersByTime(100)
    expect(win.restore).toHaveBeenCalledOnce()

    // 嘉立创一直最小化时，用户点开面板要能留住，并停在屏幕右侧。
    native.minimized.mockReturnValue(true)
    vi.advanceTimersByTime(100)
    expect(win.minimize).toHaveBeenCalledTimes(2)
    minimized = false
    vi.advanceTimersByTime(2000)
    expect(win.minimize).toHaveBeenCalledTimes(2)
    expect(win.setBounds).toHaveBeenLastCalledWith({ ...area, x: 1200, width: 400 })
    // 用户自己收起的面板，嘉立创恢复或移动都不能把它弹出来。
    minimized = true
    native.minimized.mockReturnValue(false)
    frame = { ...area, width: 700 }
    const placed = win.setBounds.mock.calls.length
    vi.advanceTimersByTime(500)
    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.setBounds).toHaveBeenCalledTimes(placed)
  } finally {
    win.emit('closed')
    vi.useRealTimers()
  }
  expect(dispose).toHaveBeenCalledTimes(2)
})
