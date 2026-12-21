// 真机走课：在点灯板副本上走完第一课，验证三种检查触发、连续三次、恢复进度和“检查不存盘”。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { _electron, type Page } from 'playwright-core'
import { buildCircuit, type RawCircuit } from '../../backend/src/circuit.ts'
import {
  createFault,
  editAndSave,
  openCopyPage,
  readCircuit,
  saveSchematic,
} from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, openProject } from '../../backend/src/eda/session.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { checkGoal } from '../../backend/src/lesson/goals.ts'
import { topWindow } from '../src/main/windows.ts'

const name = '芯动回路M0点灯板'
const data = await mkdtemp(join(tmpdir(), 'xindong-lesson-'))
const project = join(data, 'p')
await mkdir('.artifacts', { recursive: true })
await cp(resolve('../test_projects', name), project, { recursive: true })
const report: Record<string, unknown> = {}

async function hash() {
  const sum = createHash('sha256')
  const files = await readdir(project, { recursive: true, withFileTypes: true })
  for (const f of files.filter((f) => f.isFile()))
    sum.update(f.name).update(await readFile(join(f.parentPath, f.name)))
  return sum.digest('hex')
}
type Wire = RawCircuit['pages'][number]['wires'][number]
const circuit = () => invoke<RawCircuit>(session, readCircuit)
async function wiresAt(designator: string, name: string) {
  const { parts, wires } = (await circuit()).pages[0]
  const pin = parts
    .find((p) => p.designator === designator)
    ?.pins.find((q) => q.name === name || q.number === name)
  assert.ok(pin, `${designator}.${name}`)
  return { pin, wires: wires.filter((w) => w.points.some(([x, y]) => x === pin.x && y === pin.y)) }
}
// 都走画布接口，和学生动手一样只留在编辑器里，不会自动存盘。
const erase = (id: string) =>
  invoke(session, 'return await eda.sch_PrimitiveWire.delete(__CLI__.args.id)', { id })
async function draw(points: number[][], net?: string) {
  assert.ok(
    await invoke(
      session,
      'const {line,net} = __CLI__.args; return !!await eda.sch_PrimitiveWire.create(line,net)',
      { line: points.flat(), net },
    ),
  )
}
const redraw = (w: Wire) => draw(w.points, w.net ?? undefined)

const { sessionId: session } = await openProject(join(project, `${name}.eprj3`), { headless: false })
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let page!: Page
async function start() {
  app = await _electron.launch({
    executablePath: electron as unknown as string,
    args: ['.'],
    env: { ...process.env, XINDONG_USER_DATA: join(data, 'user') } as Record<string, string>,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.getByRole('button', { name: new RegExp(`^嘉立创(已连接|未保存) · ${name}$`) }).waitFor()
}
const click = (text: string) => page.getByRole('button', { name: text, exact: true }).click()
const token = () => page.evaluate(async () => (await window.panel.read()).lesson.revision)
const text = (value: string) => page.getByText(value, { exact: false }).first().waitFor()
const shot = (value: string) => page.screenshot({ path: `.artifacts/live-${value}.png` })
// waitForFunction 不会等异步条件，所以自己轮询。
async function scanned(after: number) {
  const at = Date.now()
  while (
    ((await page.evaluate(async () => (await window.panel.read()).lesson.report?.at)) ?? 0) <= after
  ) {
    if (Date.now() - at > 20000) throw Error('整图检查没有结果')
    await delay(100)
  }
}
// 一次检查会先进入“正在看”，再给出结果，所以版本号加二。
async function checked(run: () => unknown, ms = 10000) {
  const before = await token()
  const at = Date.now()
  await run()
  while ((await token()) < before + 2) {
    if (Date.now() - at > ms) return null
    await delay(50)
  }
  return Date.now() - at
}

try {
  const at = Date.now()
  while (!topWindow()?.title.startsWith(name)) {
    if (Date.now() - at > 15000) throw Error('没有找到测试窗口')
    await delay(100)
  }
  await invoke(session, openCopyPage, { pcb: false })
  await start()
  await page.evaluate(async () => {
    const { settings } = await window.panel.read()
    await window.panel.save({ ...settings, interval: '30', ai: 'off' })
  })
  await click('开始第一课')
  for (const item of lesson.steps.needs) await click(item.options[item.lesson])
  await text('需求摘要')
  await click('确认选择')
  for (const item of lesson.steps.modules) {
    await click(item.title)
    await click(item.options[item.answer])
  }
  await page.locator('tbody tr').nth(7).waitFor()
  assert.equal(await page.locator('tbody tr').count(), 8)
  await click('确认方案，开始画图')
  async function draft(r: (typeof lesson.rounds)[number]) {
    await click(r.intents[r.match])
    await click(r.question.options[r.question.answer])
    await click('看完了，去画')
  }
  for (const r of lesson.rounds.slice(0, 4)) {
    // 第 2 回合停在 PCB 页检查，确认那里也读得到导线。
    if (r.goal === 'power') await invoke(session, openCopyPage, { pcb: true })
    // 副本已经画好，进入画图时应当直接通过。
    await draft(r)
    await text(r.praise)
    if (r.goal === 'power') await invoke(session, openCopyPage, { pcb: false })
    await click('下一回合')
  }
  report.PCB页能判断接线 = true

  // 第 5 回合：R1 已经串上，进入画图前补一条直连线把它绕过去。
  const fifth = lesson.rounds[4]
  await click(fifth.intents[fifth.match])
  await click(fifth.question.options[fifth.question.answer])
  await page.locator('output').getByText('1.91 mA').waitFor()
  const a = (await wiresAt('R1', '1')).pin
  const b = (await wiresAt('R1', '2')).pin
  const line = [
    [a.x, a.y],
    [a.x, a.y + 60],
    [b.x, b.y + 60],
    [b.x, b.y],
  ]
  const bridge = async () => {
    const old = new Set((await circuit()).pages[0].wires.map((w) => w.primitiveId))
    await draw(line)
    // 画布会把相接的导线并成一根，所以要记下原来的，删掉旁路后补回去。
    const next = (await circuit()).pages[0].wires
    return { added: next.filter((w) => !old.has(w.primitiveId)), all: next }
  }
  const good = (await circuit()).pages[0].wires
  async function restore() {
    for (const w of (await circuit()).pages[0].wires) {
      const same = good.find((g) => g.primitiveId === w.primitiveId)
      if (JSON.stringify(same) !== JSON.stringify(w)) await erase(w.primitiveId)
    }
    const left = new Set((await circuit()).pages[0].wires.map((w) => w.primitiveId))
    for (const w of good) if (!left.has(w.primitiveId)) await redraw(w)
  }
  await bridge()
  await page.getByRole('button', { name: `嘉立创未保存 · ${name}`, exact: true }).waitFor()
  await click('看完了，去画')
  await page.getByText(fifth.task, { exact: true }).waitFor()
  const before = await hash()
  report.点帮我看看ms = await checked(() => click('帮我看看'))
  await text('绕过了 R1')
  const found = checkGoal('resistor', buildCircuit(await circuit()))
  const shorted = await wiresAt('R1', '1')
  report.指出旁路线 =
    found.status === 'problem' &&
    found.id === 'bypass' &&
    shorted.wires.some((w) => found.primitiveIds.includes(w.primitiveId))
  assert.ok(found.status === 'problem')
  await page.locator('.action [role=status] .locate').click()
  const selected = async () =>
    invoke<string[]>(
      session,
      // 选中列表里的导线换了编号，还按拐角拆段，按起点对回原编号。
      `const wires = await eda.sch_PrimitiveWire.getAll()
      const has = (w, [x, y]) => w.getState_Line().some((v, i, line) => i % 2 === 0 && v === x && line[i + 1] === y)
      const ids = (await eda.sch_SelectControl.getAllSelectedPrimitives()).filter(p => p.getState_PrimitiveType() !== 'Attribute')
        .map(p => p.getState_PrimitiveType() === 'Wire' ? wires.find(w => has(w, p.getState_Line())).getState_PrimitiveId() : p.getState_PrimitiveId())
      return [...new Set(ids)]`,
    )
  const expected = [...new Set(found.primitiveIds)].sort()
  const startLocate = Date.now()
  while (JSON.stringify((await selected()).sort()) !== JSON.stringify(expected)) {
    if (Date.now() - startLocate > 15000) throw Error('定位旁路后选中集合不符')
    await delay(200)
  }
  report.旁路选中集合 = expected
  await delay(1500)
  assert.equal((await page.evaluate(() => window.panel.read())).lesson.location, undefined)
  report.检查没有存盘 = before === (await hash())
  report.原理图保存触发ms = await checked(() => invoke(session, saveSchematic))
  const demo = page.getByRole('button', { name: '示范这一步', exact: true })
  report.第二次可示范 = await demo.isEnabled()
  const uuid = await invoke<string>(session, openCopyPage, { pcb: true })
  // 先让面板看到“未保存”，再保存，和学生手动操作的节奏一样。
  await invoke(session, `return !!await eda.pcb_PrimitiveLine.create('',1,2000,2100,2300,2100,10)`)
  await page.getByRole('button', { name: `嘉立创未保存 · ${name}`, exact: true }).waitFor()
  await delay(800)
  // 准备动作不算时间，只量从保存到出结果。
  report.PCB保存触发ms = await checked(() => invoke(session, editAndSave, { pcb: true, uuid }))
  await demo.waitFor()
  report.连续三次仍可示范 = await demo.isEnabled()
  await shot('bypass')
  report.定时触发ms = await checked(() => {}, 40000)
  await invoke(session, openCopyPage, { pcb: false })
  await restore()
  await click('帮我看看')
  await text(lesson.rounds[4].praise)

  await app?.close()
  await start()
  await click('继续上次学习')
  await text(lesson.rounds[4].praise)
  report.重开后回到原位 = true
  for (const r of lesson.rounds.slice(5)) {
    await click('下一回合')
    await draft(r)
    await text(r.praise)
  }
  // 切到自由画图，真实工程里八项都应当打勾。
  await click('我想自己连着画')
  await page.getByRole('group', { name: '自由画图清单' }).waitFor()
  assert.equal(await page.locator('.checklist .pass').count(), 8)
  report.自由画图八项全对 = true
  await shot('free')
  await click('进入找问题')

  // 综合题：旁路、BOOT0 悬空、下载时钟断开，再叠两颗电阻触发嘉立创的致命错误。
  await bridge()
  const { wires: boot } = await wiresAt('R2', '2')
  const { wires: clock } = await wiresAt('J2', '3')
  for (const w of [...boot, ...clock]) await erase(w.primitiveId)
  await delay(800)
  const dirty = await hash()
  await invoke(session, openCopyPage, { pcb: true })
  await click('运行规则检查')
  await text('先切回原理图页')
  report.PCB页提示切回 = true
  await invoke(session, openCopyPage, { pcb: false })
  await click('运行规则检查')
  const issues = async () =>
    page.evaluate(async () => (await window.panel.read()).lesson.report?.issues.map((i) => i.id))
  await scanned(0)
  report.问题清单 = await issues()
  assert.equal((await issues())?.length, 3)
  await delay(1000)
  report.整图检查没有存盘 = dirty === (await hash())
  await shot('issues')
  const cards = await page.evaluate(async () => (await window.panel.read()).lesson.report?.issues ?? [])
  for (const [i] of cards.entries())
    await page.getByRole('button', { name: `${i + 1}. ${cards[i].title}`, exact: true }).click()
  await click('继续')
  for (const rule of new Set(cards.map((i) => i.rule))) {
    const q = lesson.steps.questions[rule]
    await click(q.options[q.answer])
  }
  await click('继续')
  await restore()
  await invoke(session, createFault, { kind: 'overlap' })
  async function again() {
    const at = (await page.evaluate(async () => (await window.panel.read()).lesson.report?.at)) ?? 0
    await click('我修好了')
    await click('复检')
    await scanned(at)
  }
  await again()
  report.叠放元件由DRC拦下 = await issues()
  assert.ok((await issues())?.length && (await issues())?.every((i) => i.startsWith('DRC:OVERLAPPIN')))
  await shot('drc')
  for (const p of (await circuit()).pages[0].parts.filter((p) => /^R[89]$/.test(p.designator ?? '')))
    await invoke(session, 'return await eda.sch_PrimitiveComponent.delete(__CLI__.args.id)', {
      id: p.primitiveId,
    })
  await again()
  assert.deepEqual(await issues(), [])
  await click(lesson.steps.explain.options[lesson.steps.explain.answer])
  await text('第一课完成')
  await shot('finished')
  report.走完七步 = true
  const failed = Object.entries(report).filter(([, value]) => value === null || value === false)
  assert.deepEqual(failed, [])
  report.pass = true
} catch (error) {
  await page?.screenshot({ path: '.artifacts/live-error.png' }).catch(() => {})
  throw error
} finally {
  console.log(JSON.stringify(report, null, 2))
  await writeFile('.artifacts/live-lesson.json', JSON.stringify(report, null, 2))
  await app?.close()
  await closeSession(session, true)
  await rm(data, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}
