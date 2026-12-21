// 真机验收：只操作本脚本新开的点灯板副本，不碰已有的嘉立创窗口。
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import koffi from 'koffi'
import { _electron } from 'playwright-core'
import { openCopyPage, saveSchematic } from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, listSessions, openProject } from '../../backend/src/eda/session.ts'
import { monitor } from '../src/main/eda-monitor.ts'
import { bounds, topWindow } from '../src/main/windows.ts'
import type { EdaStatus } from '../src/shared/types.ts'

const user = koffi.load('user32.dll')
const move = user.func('int __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32_t)')
const show = user.func('int __stdcall ShowWindow(intptr_t, int)')
// 否则系统会按缩放比换算坐标，量出来的位置不准。
user.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)')(-4)
const name = '芯动回路M0点灯板'
const data = await mkdtemp(join(tmpdir(), 'xindong-live-'))
const project = join(data, 'p')
await mkdir('.artifacts', { recursive: true })
await cp(resolve('../test_projects', name), project, { recursive: true })
const report: Record<string, unknown> = {}

async function until(check: () => unknown, ms = 15000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > ms) return null
    await delay(40)
  }
  return Date.now() - start
}
async function openEda() {
  const { sessionId } = await openProject(join(project, `${name}.eprj3`), { headless: false })
  const found = await until(() => topWindow()?.title.startsWith(name))
  assert.notEqual(found, null, '没有找到测试窗口')
  const id = topWindow()?.id
  assert.ok(id)
  await invoke(sessionId, openCopyPage, { pcb: false })
  return { sessionId, id }
}
const edit = (session: string, y: number) =>
  invoke(session, `return !!await eda.sch_PrimitiveWire.create([1200,${y},1250,${y}],'M1_${y}')`)

const launch = () =>
  _electron.launch({
    executablePath: electron as unknown as string,
    args: ['.'],
    env: { ...process.env, XINDONG_USER_DATA: join(data, 'user') } as Record<string, string>,
  })

let eda = await openEda()
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  show(eda.id, 9)
  move(eda.id, 0, 100, 60, 1700, 1200, 0x14)
  app = await launch()
  const page = await app.firstWindow()
  const label = (text: string) => page.getByRole('button', { name: text, exact: true })
  const electronApp = app
  const panel = () =>
    electronApp.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return { ...screen.dipToScreenRect(null, win.getBounds()), minimized: win.isMinimized() }
    })
  // 缩放屏上 DIP 与像素互转会有几像素误差。
  async function gap(outside: boolean) {
    const [p, e] = [await panel(), bounds(eda.id)]
    if (!e) return Infinity
    return Math.max(
      Math.abs(outside ? p.x - (e.x + e.width) : p.x + p.width - (e.x + e.width)),
      Math.abs(p.y - Math.max(0, e.y)),
      Math.abs(p.height - e.height),
    )
  }
  const docked = (outside: boolean) => until(async () => (await gap(outside)) <= 5, 5000)

  report.连接耗时ms = await until(() => label(`嘉立创已连接 · ${name}`).count())
  report.初始贴边ms = await docked(true)
  move(eda.id, 0, 240, 130, 1500, 1000, 0x14)
  report.移动缩放后贴边ms = await docked(true)
  await page.screenshot({ path: '.artifacts/live-panel.png' })

  await edit(eda.sessionId, 700)
  report.改动后变橙ms = await until(() => label(`嘉立创未保存 · ${name}`).count())
  await invoke(eda.sessionId, saveSchematic)
  report.保存后变绿ms = await until(() => label(`嘉立创已连接 · ${name}`).count())

  show(eda.id, 3)
  report.最大化后叠在内侧ms = await docked(false)
  await page.getByRole('button', { name: '给面板腾位置' }).click()
  report.腾位置后贴外侧ms = await docked(true)
  const [p, e] = [await panel(), bounds(eda.id)]
  report.腾位置后 = { 嘉立创: e, 面板: p }

  show(eda.id, 6)
  report.最小化跟随ms = await until(async () => (await panel()).minimized, 5000)
  show(eda.id, 9)
  report.恢复跟随ms = await until(async () => !(await panel()).minimized, 5000)

  show(eda.id, 6)
  await until(async () => (await panel()).minimized, 5000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
  await delay(1500)
  report.嘉立创最小化时能点开面板 = (await panel()).minimized ? null : true
  await app.close()
  app = await launch()
  await app.firstWindow()
  await delay(2500)
  report.嘉立创最小化时能启动 = (await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].isMinimized(),
  ))
    ? null
    : true
  show(eda.id, 9)

  await app.close()
  app = undefined

  // 用户可能另开着嘉立创窗口，关闭测试窗口后面板会转去跟随它，所以红色状态只盯测试窗口来测。
  const seen: EdaStatus[] = []
  const tick = monitor(
    () => {
      const win = topWindow()
      return win?.title.startsWith(name) ? win : null
    },
    (s) => seen.push(s),
  )
  const timer = setInterval(() => void tick(), 100)
  const last = () => seen.at(-1)
  try {
    assert.notEqual(await until(() => last()?.kind === 'connected'), null)
    await closeSession(eda.sessionId, true)
    report.关闭后变红ms = await until(() => last()?.kind === 'disconnected')
    eda = await openEda()
    report.重开后变绿ms = await until(() => last()?.kind === 'connected', 25000)
  } finally {
    clearInterval(timer)
  }
  const failed = Object.entries(report).filter(([, value]) => value === null)
  report.pass = failed.length === 0
  assert.deepEqual(failed, [])
} finally {
  console.log(JSON.stringify(report, null, 2))
  await writeFile('.artifacts/live.json', JSON.stringify(report, null, 2))
  await app?.close()
  if ((await listSessions()).some((s) => s.sessionId === eda.sessionId && s.status === 'alive'))
    await closeSession(eda.sessionId, true)
  await rm(data, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}
