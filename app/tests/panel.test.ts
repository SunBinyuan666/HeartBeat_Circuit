import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { EditorStatus } from '../../backend/src/eda/adapter.ts'
import { monitor } from '../src/main/eda-monitor'
import { dock, parseTitle, pickWindow, roomBounds } from '../src/main/layout'
import { readSettings, saveSettings } from '../src/main/settings'
import type { EdaStatus } from '../src/shared/types'

const area = { x: 0, y: 20, width: 1600, height: 900 }
test('面板贴在外侧，最大化或靠右时叠内', () => {
  expect(dock({ ...area, width: 1200 }, area)).toEqual({
    mode: 'outside',
    bounds: { ...area, x: 1200, width: 400 },
  })
  expect(dock(area, area)).toEqual({ mode: 'overlap', bounds: { ...area, x: 1200, width: 400 } })
  expect(dock({ ...area, x: 300, width: 1200 }, area)).toEqual({
    mode: 'overlap',
    bounds: { ...area, x: 1100, width: 400 },
  })
})
test('缩放取整差一两个单位时仍算放得下，且不越出屏幕', () => {
  const placed = dock({ ...area, width: 1202 }, area)
  expect(placed.mode).toBe('outside')
  expect(placed.bounds.x).toBe(1200)
  expect(dock({ ...area, width: 1210 }, area).mode).toBe('overlap')
})
test('负坐标副屏和矮窗口限制在工作区', () => {
  expect(dock({ x: -1520, y: 910, width: 850, height: 200 }, { ...area, x: -1600 }).bounds).toEqual({
    x: -670,
    y: 720,
    width: 400,
    height: 200,
  })
  expect(dock({ x: 0, y: -10, width: 800, height: 1100 }, area).bounds).toEqual({
    ...area,
    x: 800,
    width: 400,
  })
})
test('腾位置补回不可见边框', () => {
  expect(roomBounds({ ...area, width: 1200 }, area, { x: -8, y: 19, width: 1616, height: 909 })).toEqual(
    { x: -8, y: 19, width: 1216, height: 909 },
  )
})
test('窗口标题仅匹配专业版主页或工程', () => {
  const name = '嘉立创EDA(专业版) - V4.1.128'
  expect(parseTitle(name)).toEqual({ project: null, version: '4.1.128' })
  expect(parseTitle(`测试 | ${name}`)?.project).toBe('测试')
  expect(parseTitle(`${name} - Chrome`)).toBeNull()
  expect(parseTitle(`a${name}`)).toBeNull()
})
test('设置逐项恢复，坏文件回默认，非法写入不破坏已有值', () => {
  const dir = mkdtempSync(join(tmpdir(), 'panel-'))
  try {
    const file = join(dir, 'settings.json')
    const defaults = {
      interval: '60',
      theme: 'dark',
      depth: 'beginner',
      ai: 'codex',
      questions: 'normal',
      motion: 'full',
      chat: 'fast',
      design: 'careful',
      models: { codex: '', claude: '', deepseek: '' },
    }
    expect(readSettings(file)).toEqual(defaults)
    writeFileSync(file, '{')
    expect(readSettings(file)).toEqual(defaults)
    writeFileSync(file, '{"theme":"light","interval":"0"}')
    expect(readSettings(file)).toEqual({ ...defaults, theme: 'light' })
    const old = { interval: 'save', depth: 'advanced', theme: 'light' }
    writeFileSync(file, JSON.stringify(old))
    expect(readSettings(file)).toEqual({ ...defaults, ...old })
    const next = {
      ...defaults,
      ...old,
      ai: 'off',
      questions: 'few',
      motion: 'light',
      design: 'normal',
      models: { ...defaults.models, codex: 'gpt-6.2-sol' },
    }
    saveSettings(file, next)
    expect(readSettings(file)).toEqual(next)
    expect(() => saveSettings(file, { ...next, depth: 'x' })).toThrow()
    expect(() => saveSettings(file, { ...next, ai: 'unknown' })).toThrow()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(next)
    // 型号名只收普通字符，写坏的按自动处理。
    saveSettings(file, { ...next, models: { codex: 'a b"', claude: 3 } })
    expect(readSettings(file).models).toEqual(defaults.models)
    saveSettings(file, { ...next, models: { ...defaults.models, deepseek: 'deepseek-v4-pro' } })
    expect(readSettings(file).models.deepseek).toBe('')
  } finally {
    rmSync(dir, { recursive: true })
  }
})

const data: EditorStatus = {
  projectName: '灯',
  pageName: 'P1',
  documentType: 1,
  projectId: '1',
  unsaved: false,
  unsavedTabs: [],
}
test('没有窗口立即断开，重开连接，未保存变橙，切换标题重新选会话', async () => {
  let title = ''
  const states: EdaStatus[] = []
  const watchStatus = vi
    .fn()
    .mockResolvedValueOnce({ state: data })
    .mockResolvedValueOnce({ state: { ...data, unsaved: true } })
    .mockResolvedValue({ state: data })
  const open = vi.fn(async () => ({ version: '4.1', adapter: { watchStatus } }))
  const tick = monitor(
    () => (title ? { id: 1, title } : null),
    (s) => states.push(s),
    open,
  )
  await tick()
  expect(states.at(-1)).toEqual({ kind: 'disconnected', reason: 'not_running' })
  title = 'A'
  await tick()
  expect(states.at(-1)).toMatchObject({ kind: 'connected', unsaved: false })
  await tick()
  expect(watchStatus).toHaveBeenLastCalledWith(data, undefined)
  expect(states.at(-1)).toMatchObject({ unsaved: true })
  title = 'B'
  await tick()
  expect(open).toHaveBeenLastCalledWith('B')
  expect(watchStatus).toHaveBeenLastCalledWith(undefined, undefined)
})
test('关闭重开时旧轮询作废且绝不并发', async () => {
  let visible = true
  const states: EdaStatus[] = []
  const old = Promise.withResolvers<{ state: EditorStatus }>()
  const watchStatus = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({ state: data })
  const tick = monitor(
    () => (visible ? { id: 1, title: 'A' } : null),
    (s) => states.push(s),
    async () => ({ version: '4.1', adapter: { watchStatus } }),
  )
  const pending = tick()
  await tick()
  visible = false
  await tick()
  expect(states.at(-1)).toEqual({ kind: 'disconnected', reason: 'not_running' })
  visible = true
  await tick()
  expect(watchStatus).toHaveBeenCalledTimes(1)
  old.resolve({ state: { ...data, unsaved: true } })
  await pending
  expect(states.at(-1)).toEqual({ kind: 'connecting' })
  await tick()
  expect(states.at(-1)).toMatchObject({ kind: 'connected', unsaved: false })
})
test.each([
  ['CLI_NOT_FOUND', 'not_installed'],
  ['VERSION_MISMATCH', 'version'],
  ['TIMEOUT', 'error'],
])('错误 %s 按 1、2、5 秒退避', async (code, reason) => {
  let time = 0
  const open = vi.fn().mockRejectedValue({ code })
  const states: EdaStatus[] = []
  const tick = monitor(
    () => ({ id: 1, title: 'A' }),
    (s) => states.push(s),
    open,
    () => time,
  )
  await tick()
  expect(states.at(-1)).toEqual({ kind: 'disconnected', reason })
  for (const delay of [1000, 2000, 5000, 5000]) {
    const count = open.mock.calls.length
    time += delay - 1
    await tick()
    expect(open).toHaveBeenCalledTimes(count)
    time++
    await tick()
    expect(open).toHaveBeenCalledTimes(count + 1)
  }
})

test('选择嘉立创窗口时优先可见的，全部最小化时不跳到别的窗口', () => {
  const a = { id: 1, title: 'a', minimized: false, exe: 'C:\\A\\lceda-pro.exe' }
  const b = { id: 2, title: 'b', minimized: false, exe: 'D:\\B\\lceda-pro.exe' }
  expect(pickWindow([a, b], 2)).toBe(a)
  const hidden = [
    { ...b, minimized: true },
    { ...a, minimized: true },
  ]
  expect(pickWindow(hidden, 1)?.exe).toBe(a.exe)
  expect(pickWindow([hidden[1], b], 1)).toBe(b)
  expect(pickWindow(hidden, 9)?.id).toBe(2)
  expect(pickWindow([])).toBeNull()
})
test('轮询带上跟随要求，读回的电路板交给课程，旧窗口的不要', async () => {
  let title = 'A'
  const raw = { uuid: 'b' }
  const watchStatus = vi.fn().mockResolvedValue({ state: { ...data, board: '1' }, raw })
  const onBoard = vi.fn()
  const tick = monitor(
    () => ({ id: 1, title }),
    vi.fn(),
    async () => ({ version: '4.1', adapter: { watchStatus } }),
    Date.now,
    undefined,
    undefined,
    () => ({ board: true }),
    onBoard,
  )
  await tick()
  expect(watchStatus).toHaveBeenLastCalledWith(undefined, { board: true })
  expect(onBoard).toHaveBeenCalledExactlyOnceWith(raw)
  const late = Promise.withResolvers<object>()
  watchStatus.mockReturnValueOnce(late.promise)
  const pending = tick()
  title = 'B'
  await tick()
  late.resolve({ state: data, raw })
  await pending
  expect(onBoard).toHaveBeenCalledTimes(1)
})
