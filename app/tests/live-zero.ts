// M7.1 真机验收：新建练习工程，从零走完第一课。每回合像学生一样在画布上画，
// 第 5 回合故意留一根绕过 R1 的线，第 7 回合用一次示范。全程只录练习窗口和面板所在的区域。
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import { EdaAdapter } from '../../backend/src/eda/adapter.ts'
import { projectInfo } from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, listSessions } from '../../backend/src/eda/session.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { planGoal } from '../../backend/src/lesson/plan.ts'
import { bounds, topWindow } from '../src/main/windows.ts'

const video = resolve('.artifacts/m7-live-zero.mp4')
const data = await mkdtemp(join(tmpdir(), 'xindong-zero-'))
await mkdir('.artifacts', { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ ai: 'off', interval: '120' }))
const app = await _electron.launch({
  executablePath: resolve('dist/win-unpacked/芯动回路.exe'),
  args: [`--user-data-dir=${data}`],
})
const page = await app.firstWindow()
page.setDefaultTimeout(30000)
const report: Record<string, unknown> = {}
const button = (name: string) => page.getByRole('button', { name, exact: true })
const click = (name: string) => button(name).click()
const text = (value: string | RegExp) => page.getByText(value).first().waitFor()
const shot = (name: string) => page.screenshot({ path: `.artifacts/m7-zero-${name}.png` })
const parent = join(await app.evaluate(({ app }) => app.getPath('documents')), '芯动回路')
const old = new Set(
  await readdir(parent).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  }),
)
const sessions = new Set((await listSessions()).map((s) => s.sessionId))
let name = '',
  session: string | undefined,
  recorder: ChildProcess | undefined
app.on('console', (message) => {
  const match = /^已新建练习工程 · (芯动回路练习 \d{4}-\d{4}(?:-\d+)?)$/.exec(message.text())
  if (match && !old.has(match[1])) name = match[1]
})

async function directory() {
  assert.ok(name && !old.has(name), '未能确认新建的目录')
  const dir = resolve(parent, name)
  assert.equal(dirname(dir), resolve(parent))
  const info = await lstat(dir)
  assert.ok(info.isDirectory() && !info.isSymbolicLink())
  assert.equal(dirname(await realpath(dir)), await realpath(parent))
  return dir
}
async function findSession() {
  const path = join(await directory(), `${name}.eprj3`)
  const matches = []
  for (const s of await listSessions()) {
    if (s.status !== 'alive' || s.headless || sessions.has(s.sessionId)) continue
    if (!s.title.startsWith(`${name} | `) && (!s.path || resolve(s.path) !== path)) continue
    const project = await invoke<{ friendlyName: string } | null>(s.sessionId, projectInfo)
    if (project?.friendlyName === name) matches.push(s.sessionId)
  }
  assert.equal(matches.length, 1, '未能唯一确定练习工程窗口')
  return matches[0]
}
// 嘉立创窗口和面板的并集，单位是物理像素，和 ffmpeg 一致。
async function record() {
  const eda = topWindow()
  assert.ok(eda, '找不到练习窗口')
  assert.ok(eda.title.startsWith(`${name} | `), '练习窗口不在最前面')
  const a = bounds(eda.id)
  const b = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return screen.dipToScreenRect(win, win.getBounds())
  })
  assert.ok(a)
  const x = Math.max(0, Math.min(a.x, b.x))
  const y = Math.max(0, Math.min(a.y, b.y))
  const w = (Math.max(a.x + a.width, b.x + b.width) - x) & ~1
  const h = (Math.max(a.y + a.height, b.y + b.height) - y) & ~1
  report.录屏区域 = { x, y, w, h }
  recorder = spawn(
    'ffmpeg',
    [
      ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'gdigrab', '-framerate', '8'],
      ...['-offset_x', `${x}`, '-offset_y', `${y}`, '-video_size', `${w}x${h}`, '-i', 'desktop'],
      ...['-vf', 'scale=trunc(iw/4)*2:trunc(ih/4)*2', '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-crf', '30', '-pix_fmt', 'yuv420p', video],
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  )
}
async function stopRecording() {
  if (!recorder || recorder.exitCode !== null) return
  const done = new Promise((resolve) => recorder?.once('exit', resolve))
  recorder.stdin?.end('q')
  await Promise.race([done, delay(10000)])
  if (recorder.exitCode === null) recorder.kill()
}
// 学生画完会把视野拉到图上，录屏才看得见。只改视野，不改图。
const showAll = () =>
  invoke(session as string, 'await eda.dmt_EditorControl.zoomToAllPrimitives(); return true')
// 一次检查会先进入“正在看”，再给出结果，所以版本号加二。
const revision = () => page.evaluate(async () => (await window.panel.read()).lesson.revision)
async function check() {
  const before = await revision()
  await click('帮我看看')
  const at = Date.now()
  while ((await revision()) < before + 2) {
    if (Date.now() - at > 20000) throw Error('检查没有结果')
    await delay(50)
  }
}

try {
  await button('新建练习工程').waitFor()
  const start = Date.now()
  await click('新建练习工程')
  await button('确认选择').waitFor({ timeout: 120000 })
  await delay(1500)
  session = await findSession()
  const adapter = new EdaAdapter(session)
  await record()
  report.新建工程ms = Date.now() - start

  for (const item of lesson.steps.needs) await click(item.options[item.lesson])
  await click('确认选择')
  for (const item of lesson.steps.modules) {
    await click(item.title)
    await click(item.options[item.answer])
  }
  await click('确认方案，开始画图')
  const modes: string[] = []
  for (const [i, r] of lesson.rounds.entries()) {
    await text(r.hello)
    await click(r.intents[r.match])
    await click(r.question.options[r.question.answer])
    await click('看完了，去画')
    await text(r.task)
    if (r.goal === 'reset') {
      await click('示范这一步')
      await text(/示范完成/)
      await showAll()
      modes.push('demo')
    } else {
      const raw = await adapter.readCircuit()
      const planned = planGoal(r.goal, raw)
      assert.ok(planned.ok, `${r.title} 没有画法`)
      await adapter.draw(raw.projectId, planned.plan)
      await showAll()
      if (r.goal === 'resistor') {
        // 学生常见错误：R1 串上了，原来的直连线没删。
        const { parts, wires } = (await adapter.readCircuit()).pages[0]
        const [a, b] = parts.find((p) => p.designator === 'R1')?.pins ?? []
        const ids = new Set(wires.map((w) => w.primitiveId))
        const line = [a.x, a.y, a.x, a.y + 60, b.x, b.y + 60, b.x, b.y]
        await invoke(session, 'return !!await eda.sch_PrimitiveWire.create(__CLI__.args.line)', { line })
        await showAll()
        await check()
        await text('绕过了 R1')
        report.旁路线被指出 = true
        await shot('bypass')
        // 画布会把相接的导线合并，所以删掉新出现的线后按原样补回。
        const now = (await adapter.readCircuit()).pages[0].wires
        for (const w of now.filter((w) => !ids.has(w.primitiveId)))
          await invoke(session, 'return await eda.sch_PrimitiveWire.delete(__CLI__.args.id)', {
            id: w.primitiveId,
          })
        const repair = planGoal(r.goal, await adapter.readCircuit())
        assert.ok(repair.ok)
        if (repair.plan.parts.length || repair.plan.wires.length)
          await adapter.draw(raw.projectId, repair.plan)
      }
      await check()
      modes.push('independent')
    }
    await text(r.praise)
    if (i === 3) await shot('round4')
    await click(i === 7 ? '进入找问题' : '下一回合')
  }
  report.八回合 = modes
  await click('运行规则检查')
  await text(/整张图都检查过了/)
  report.整图检查没有问题 = await page.evaluate(
    async () => (await window.panel.read()).lesson.report?.issues.length === 0,
  )
  const final = lesson.steps.explain
  await click(final.options[final.answer])
  await text('第一课完成 · 检查通过')
  await page.locator('.sketch [data-slot="D1"].lit').waitFor()
  report.灯亮 = true
  await delay(3000)
  await shot('finished')
  await click('展开')
  await click('学习档案')
  await delay(2000)
  await shot('archive')
  const archive = await page.locator('article').innerText()
  report.档案有示范 = archive.includes('看示范完成')
  report.用时s = Math.round((Date.now() - start) / 1000)
  await click('收起')
  const failed = Object.entries(report).filter(([, v]) => v === false)
  assert.deepEqual(failed, [])
  report.pass = true
} catch (error) {
  await shot('error').catch(() => {})
  throw error
} finally {
  console.log(JSON.stringify(report, null, 2))
  await stopRecording()
  try {
    await app.close()
    if (name) {
      await closeSession(session ?? (await findSession()), true)
      await rm(await directory(), { recursive: true, maxRetries: 5, retryDelay: 300 })
    }
  } finally {
    await rm(data, { recursive: true, force: true, maxRetries: 5 })
  }
}
