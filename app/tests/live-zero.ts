// 真机验收「一起画」：新建练习工程，从零走完第一课。大多数步骤像学生一样在画布上画，
// 第 5 步故意留一根绕过 R1 的线，第 7 步让小芯画。答题有答有跳过。
import assert from 'node:assert/strict'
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
import { removeLater, sweep } from './leftover.ts'
import { record } from './record.ts'

const video = resolve('.artifacts/m7-live-zero.mp4')
await sweep()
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
  stop: (() => Promise<void>) | undefined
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
// 学生画完会把视野拉到图上，录屏才看得见。只改视野，不改图。
const showAll = () =>
  invoke(session as string, 'await eda.dmt_EditorControl.zoomToAllPrimitives(); return true')
// 一次检查会先进入“正在看”，再给出结果，所以版本号加二。
const revision = () => page.evaluate(async () => (await window.panel.read()).lesson.revision)
async function check() {
  const before = await revision()
  await click('我画好了')
  const at = Date.now()
  while ((await revision()) < before + 2) {
    if (Date.now() - at > 20000) throw Error('检查没有结果')
    await delay(50)
  }
}

try {
  await page.getByRole('button', { name: '看一个例子', exact: true }).click()
  await page.getByText('一起画', { exact: true }).click()
  await click('看看方案')
  const start = Date.now()
  await click('开始画')
  await page.locator('.part-card').first().waitFor({ timeout: 120000 })
  await delay(1500)
  session = await findSession()
  const adapter = new EdaAdapter(session)
  stop = await record(app, name, video)
  report.新建工程ms = Date.now() - start

  const modes: string[] = []
  for (const [i, r] of lesson.rounds.entries()) {
    await page.locator('.part-card').first().waitFor()
    if (i % 2 === 0) {
      await page.locator('.part-card').nth(r.question.answer).click()
      await text(r.question.right)
      await delay(1200)
      await click('继续画')
    } else await click('稍后再学')
    await text(r.task)
    if (r.goal === 'reset') {
      await click('帮我画这步')
      await button('下一步').waitFor({ timeout: 60000 })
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
    await click(i === 7 ? '检查整张图' : '下一步')
  }
  report.八回合 = modes
  await text('点灯板画完了，检查通过')
  report.整图检查没有问题 = await page.evaluate(
    async () => (await window.panel.read()).lesson.report?.issues.length === 0,
  )
  await page.locator('.stage .lit').waitFor()
  report.灯亮 = true
  // 四个步骤点了「稍后再学」，开头没问过的选型题也留到这里。
  const left = await page.evaluate(
    async () =>
      (await window.panel.read()).lesson.current?.quizzes.filter((q) => !q.answered).length ?? 0,
  )
  assert.ok(left >= 4)
  await button(`回顾 ${left} 道题`).waitFor()
  await delay(3000)
  await shot('finished')
  await stop()
  report.用时s = Math.round((Date.now() - start) / 1000)
  const failed = Object.entries(report).filter(([, v]) => v === false)
  assert.deepEqual(failed, [])
  report.pass = true
} catch (error) {
  await shot('error').catch(() => {})
  throw error
} finally {
  console.log(JSON.stringify(report, null, 2))
  await stop?.()
  try {
    await app.close()
    if (name) {
      await closeSession(session ?? (await findSession()), true)
      await removeLater(await directory())
    }
  } finally {
    await rm(data, { recursive: true, force: true, maxRetries: 5 })
  }
}
