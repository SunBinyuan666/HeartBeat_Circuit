// 真机走课：在点灯板副本上走完第一课，验证三种检查触发、连续三次、恢复进度和“检查不存盘”。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { _electron, type Page } from 'playwright-core'
import { editAndSave, openCopyPage, saveSchematic } from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, openProject } from '../../backend/src/eda/session.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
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
const place = (device: string, designator: string) =>
  invoke<string>(
    session,
    `const {device,designator} = __CLI__.args
const projectId = (await eda.dmt_Project.getCurrentProjectInfo()).uuid
for (let i = 0; ; i++) {
  try {
    const r = await eda.sch_SourcePrimitiveComponent.add({projectId,schematicName:'Schematic1',pageName:'P1',
      libraryUuid:'0819f05c4eef4c71ace90d822a990e87',name:device,x:1600,y:400,designator,rotation:0,mirror:false})
    if (!r.ok) throw Error(JSON.stringify(r))
    return r.value.primitiveId
  } catch (e) {
    if (i >= 8 || !String(e).includes('库列表尚未初始化完成')) throw e
    await new Promise(r => setTimeout(r,500))
  }
}`,
    { device, designator },
  )
const remove = (id: string) =>
  invoke(session, 'return await eda.sch_PrimitiveComponent.delete(__CLI__.args.id)', { id })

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
  const parts = await invoke<{ id: string; designator: string }[]>(
    session,
    'return (await eda.sch_PrimitiveComponent.getAll(undefined,true)).map(p=>({id:p.getState_PrimitiveId(),designator:p.getState_Designator?.()}))',
  )
  await remove(parts.find((p) => p.designator === 'U1')?.id ?? '')
  await invoke(session, saveSchematic)
  await start()
  await page.evaluate(async () => {
    const { settings } = await window.panel.read()
    await window.panel.save({ ...settings, interval: '30' })
  })
  await click('开始第一课')
  for (const item of lesson.steps.needs) await click(item.options[0])
  await click('确认选择')
  for (const item of lesson.steps.modules) {
    await click(item.title)
    await click(item.options[item.answer])
  }
  await click('确认方案，开始画图')
  await click('先放主控')
  await click('主控 U1')
  await click('看完了，去画')

  const wrong = await place('STM32F103RCT6', 'U1')
  await invoke(session, saveSchematic)
  await delay(1500)
  // 画布改动只留在编辑器里，正好用来确认检查不会替学生存盘。
  const wire = `return !!await eda.sch_PrimitiveWire.create([1200,700,1250,700],'M2_WIRE')`
  assert.ok(await invoke(session, wire))
  await page.getByRole('button', { name: `嘉立创未保存 · ${name}`, exact: true }).waitFor()
  const before = await hash()
  await delay(1500)
  report.对照不检查时文件不变 = before === (await hash())
  report.点帮我看看ms = await checked(() => click('帮我看看'))
  await text('型号有点不同')
  await delay(1500)
  report.检查没有存盘 = before === (await hash())
  report.原理图保存触发ms = await checked(() => invoke(session, saveSchematic))
  report.第二次还没出示范 = (await page.getByRole('button', { name: '示范这一步' }).count()) === 0

  const uuid = await invoke<string>(session, openCopyPage, { pcb: true })
  report.PCB保存触发ms = await checked(async () => {
    // 先让面板看到“未保存”，再保存，和学生手动操作的节奏一样。
    await invoke(session, `return !!await eda.pcb_PrimitiveLine.create('',1,2000,2100,2300,2100,10)`)
    await delay(800)
    await invoke(session, editAndSave, { pcb: true, uuid })
  })
  await page.getByRole('button', { name: '示范这一步', exact: true }).waitFor()
  report.连续三次出现示范 = true
  await shot('help')

  report.定时触发ms = await checked(() => {}, 40000)
  await invoke(session, openCopyPage, { pcb: false })
  await remove(wrong)
  await place('STM32F103C8T6', 'U1')
  await click('帮我看看')
  await text('主控到位啦')
  await shot('passed')

  await app?.close()
  await start()
  await click('继续上次学习')
  await text('主控到位啦')
  report.重开后回到原位 = true
  for (const r of lesson.rounds.slice(1)) {
    await click('下一回合')
    await click(r.intents[r.match])
    await click(r.question.options[r.question.answer])
    await click('看完了，去画')
    await click('帮我看看')
    await text(r.praise)
  }
  await click('进入找问题')
  await click('运行规则检查')
  for (const item of lesson.steps.issues) await click(item.title)
  await click('继续')
  for (const item of lesson.steps.issues) await click(item.options[item.answer])
  await click('继续')
  await click('我修好了')
  await click('复检')
  await text('第一课完成 · 示例复检')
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
