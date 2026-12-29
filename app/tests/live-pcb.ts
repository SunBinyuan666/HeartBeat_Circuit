// 真机验收第一课的电路板部分：新建练习工程，让 AI 从白纸做到检查通过，导出生产文件，再逐步撤销。
// 绝不下单：不点下单按钮，也不调用 getPcbOrderUrl，打开网页的入口在脚本里被换成只记录。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { _electron } from 'playwright-core'
import template from '../../backend/content/practice.json' with { type: 'json' }
import { buildCircuit } from '../../backend/src/circuit.ts'
import { EdaAdapter } from '../../backend/src/eda/adapter.ts'
import { projectInfo } from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, listSessions } from '../../backend/src/eda/session.ts'
import { removeLater, sweep } from './leftover.ts'
import { record } from './record.ts'

type Pad = { number: string; net: string; x: number; y: number }
type Box = [number, number, number, number]
type Board = {
  type: number
  parts: { ref: string; box: Box; pads: Pad[] }[]
  loose: number
  outlines: number
  tracks: number
  vias: number
  pours: string[]
  rats: number
}
type View = { kind: string; box: number[]; ok: boolean }

// 自己读一遍板子，不用面板的读板代码，两边对得上才可信。单位 mil。
const readBoard = `
const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo()
if (doc?.documentType !== 3) return {type:doc?.documentType ?? null}
const parts = [], own = new Set()
for (const c of await eda.pcb_PrimitiveComponent.getAll()) {
  const b = await eda.pcb_Primitive.getPrimitivesBBox([c.getState_PrimitiveId()])
  const pads = await c.getAllPins()
  for (const p of pads) own.add(p.getState_PrimitiveId())
  parts.push({ref:c.getState_Designator(), box:[b.minX,b.minY,b.maxX,b.maxY],
    pads:pads.map(p => ({number:String(p.getState_PadNumber()), net:p.getState_Net() || '', x:p.getState_X(), y:p.getState_Y()}))})
}
const pads = await eda.pcb_PrimitivePad.getAll()
return {type:3, parts, loose:pads.filter(p => !own.has(p.getState_PrimitiveId())).length,
  outlines:(await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11).length,
  tracks:(await eda.pcb_PrimitiveLine.getAll()).filter(p => [1,2].includes(p.getState_Layer())).length,
  vias:(await eda.pcb_PrimitiveVia.getAll()).length,
  pours:(await eda.pcb_PrimitivePour.getAll()).map(p => p.getState_Net() + p.getState_Layer()).sort(),
  rats:(await eda.pcb_Document.getRatlines()).items.length}`
// 4.1.140 在 PCB 页调用 zoomTo() 必定报错，读不到当前视野。
// 改为在测试窗口里记下每次缩放请求的范围和返回值，画面有没有跟上再看录屏。
const watchViews = `
if (globalThis.__xdViews) return true
const log = globalThis.__xdViews = []
for (const [owner, kind] of [[eda.dmt_EditorControl,'zoomToRegion'],[eda.pcb_Document,'zoomToBoardOutline']]) {
  const origin = owner[kind]
  owner[kind] = async function (...args) {
    const ok = await origin.apply(this, args)
    log.push({kind, box:args.slice(0,4), ok})
    return ok
  }
}
return true`

const run = promisify(execFile)
await sweep()
const data = await mkdtemp(join(tmpdir(), 'xindong-pcb-'))
await mkdir('.artifacts', { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ ai: 'off' }))
const app = await _electron.launch({
  executablePath: resolve('dist/win-unpacked/芯动回路.exe'),
  args: [`--user-data-dir=${data}`],
})
// 就算面板出错，也不会真的打开下单网页或资源管理器。
await app.evaluate(({ shell }) => {
  const seen: string[] = []
  Object.assign(globalThis, { opened: seen })
  shell.openExternal = async (url) => void seen.push(url)
  shell.showItemInFolder = (path) => void seen.push(path)
})
const page = await app.firstWindow()
page.setDefaultTimeout(30000)
const report: Record<string, unknown> = {}
const button = (name: string) => page.getByRole('button', { name, exact: true })
const shot = (name: string) => page.screenshot({ path: `.artifacts/l1-live-${name}.png` })
const read = () => page.evaluate(() => window.panel.read())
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

// 只认本次新建的文件夹，后面清理也只清它们。
async function own(folder: string) {
  assert.ok(name && folder.startsWith(name) && !old.has(folder), '未能确认新建的目录')
  const dir = resolve(parent, folder)
  assert.equal(dirname(dir), resolve(parent))
  const info = await lstat(dir)
  assert.ok(info.isDirectory() && !info.isSymbolicLink())
  assert.equal(dirname(await realpath(dir)), await realpath(parent))
  return dir
}
async function findSession() {
  const path = join(await own(name), `${name}.eprj3`)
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
async function hashes() {
  const dir = await own(name)
  const files = Object.keys(template).map((f) => (f === 'project.eprj3' ? `${name}.eprj3` : f))
  return Promise.all(
    files.map(async (f) => [
      f,
      createHash('sha256')
        .update(await readFile(join(dir, f)))
        .digest('hex'),
    ]),
  )
}
async function idle(ms = 180000) {
  const at = Date.now()
  await delay(300)
  for (;;) {
    const { lesson } = await read()
    if (!lesson.busy) return lesson
    if (Date.now() - at > ms) throw Error('等面板做完超时')
    await delay(200)
  }
}
async function pcb(action: 'export' | 'undo') {
  await page.evaluate(async (a) => {
    window.panel.pcb(a, (await window.panel.read()).lesson.revision)
  }, action)
  const lesson = await idle()
  assert.equal(lesson.error, '')
  assert.ok(lesson.pcb)
  return lesson.pcb
}
const mm = (a: Pad, b: Pad) => Math.hypot(a.x - b.x, a.y - b.y) * 0.0254
const holds = ({ box: [left, right, top, bottom] }: View, [x1, y1, x2, y2]: Box) =>
  left <= x1 && right >= x2 && Math.min(top, bottom) <= y1 && Math.max(top, bottom) >= y2

try {
  await page.getByRole('button', { name: '看一个例子', exact: true }).click()
  await button('看看方案').click()
  await button('开始画').waitFor()
  const start = Date.now()
  await button('开始画').click()
  let before: Awaited<ReturnType<typeof hashes>> | undefined
  const groups = new Map<string, string[]>()
  let done = ''
  let drawn: typeof before
  for (;;) {
    const { lesson, status } = await read()
    if (lesson.error) throw Error(lesson.error)
    assert.equal(await page.locator('.part-card').count(), 0, '自动画图时弹了题')
    if (
      !before &&
      lesson.busy?.kind === 'auto' &&
      status.kind === 'connected' &&
      lesson.current?.round
    ) {
      assert.equal(status.project, name)
      before = await hashes()
      session = await findSession()
      await invoke(session, watchViews)
      stop = await record(app, name, resolve('.artifacts/l1-live-pcb.mp4'))
    }
    if (lesson.busy?.kind === 'auto' && before) drawn = await hashes()
    const steps = lesson.pcb?.steps.filter((s) => s.done).map((s) => s.id) ?? []
    if (steps.join() !== done) {
      done = steps.join()
      console.log(`${done} · ${Date.now() - start} ms`)
    }
    const working = lesson.pcb?.working
    if (working?.group) groups.set(working.group, working.refs)
    if (lesson.pcb?.step === 'order' && !lesson.busy) break
    if (!lesson.busy && (lesson.pcb?.issues.length || lesson.notice))
      throw Error(lesson.notice || JSON.stringify(lesson.pcb?.issues))
    if (Date.now() - start > 600000) throw Error('自动做板超时')
    await delay(60)
  }
  report.从白纸到检查通过s = Math.round((Date.now() - start) / 1000)
  assert.equal(done, 'board,place,route,pour,check')
  await delay(3000)
  await stop?.()
  await shot('order')

  const lesson = (await read()).lesson
  assert.ok(session && before && lesson.pcb?.measures && lesson.pcb.board)
  assert.equal(lesson.pcb.files, null, '没点就导出了')
  const id = session
  const board = await invoke<Board>(id, readBoard)
  assert.equal(board.type, 3, '嘉立创当前页不是 PCB')
  const views = await invoke<View[]>(id, 'return globalThis.__xdViews')
  assert.equal(groups.size, 6)
  const missed = [...groups].filter(
    ([, refs]) =>
      !views.some(
        (v) =>
          v.kind === 'zoomToRegion' &&
          v.ok &&
          refs.every((ref) => {
            const part = board.parts.find((p) => p.ref === ref)
            return part && holds(v, part.box)
          }),
      ),
  )
  report.缩放请求 = views.length
  assert.deepEqual(
    missed.map(([group]) => group),
    [],
    '有的组没有把视野移过去',
  )
  assert.ok(
    views.every((v) => v.ok),
    '有缩放请求没有成功',
  )
  assert.equal(views.at(-1)?.kind, 'zoomToBoardOutline', '最后没有回到全板')

  // 元件和网络逐脚对原理图。先离开 PCB 页读图，面板也要能认得出还是同一个工程。
  const circuit = buildCircuit(await new EdaAdapter(id).readCircuit())
  assert.equal(circuit.parts.length, 10)
  assert.deepEqual(board.parts.map((p) => p.ref).sort(), circuit.parts.map((p) => p.designator).sort())
  let pins = 0
  for (const part of circuit.parts)
    for (const pin of part.pins) {
      const [net] = circuit.names(circuit.net(pin))
      const pads = board.parts
        .find((p) => p.ref === part.designator)
        ?.pads.filter((p) => p.number === pin.number)
      assert.ok(pads?.length, `${part.designator}.${pin.number} 没有焊盘`)
      if (!net) continue
      pins++
      for (const pad of pads)
        assert.equal(pad.net.toUpperCase(), net, `${part.designator}.${pin.number}`)
    }
  report.核对的引脚 = pins
  assert.ok(pins >= 25)
  assert.deepEqual(board.pours, ['GND1', 'GND2'])
  assert.equal(board.outlines, 1)
  assert.equal(board.loose, 4, '安装孔应当有四个')
  assert.equal(board.rats, 0)
  assert.ok(board.tracks > 0)
  report.走线 = board.tracks
  report.过孔 = board.vias

  const chip = board.parts.find((p) => p.ref === 'U1')
  assert.ok(chip)
  const caps = ['C1', 'C2', 'C3'].flatMap(
    (ref) => board.parts.find((p) => p.ref === ref)?.pads.filter((p) => p.net === '3V3') ?? [],
  )
  const far = ['24', '36', '48'].map((n) => {
    const pin = chip.pads.find((p) => p.number === n)
    assert.ok(pin)
    return Math.min(...caps.map((c) => mm(c, pin)))
  })
  report.去耦距离mm = far.map((v) => Number(v.toFixed(2)))
  report.面板量到的 = lesson.pcb.measures.decoupling
  assert.ok(far.every((v) => v <= 3))
  assert.ok(lesson.pcb.measures.decoupling.every((v) => v.mm <= 3))
  // 读原理图可能切了页，切回来再查。DRC 在没有焊盘时也会通过，所以放在核对之后。
  const drc = await invoke<boolean>(
    id,
    `const pcb = (await eda.dmt_Pcb.getAllPcbsInfo())[0]
    const tab = await eda.dmt_EditorControl.openDocument(pcb.uuid)
    await eda.dmt_EditorControl.waitForDocumentReady(tab)
    await eda.dmt_EditorControl.activateDocument(tab)
    return await eda.pcb_Drc.check(true,false,false)`,
  )
  report.DRC通过 = drc === true
  assert.equal(drc, true)
  // 导入时嘉立创会存原理图，DRC 时会存 PCB。方案页写明了，其他步骤都不该存。
  assert.deepEqual(drawn, before, '画原理图时工程文件被存盘')
  const stored = await hashes()

  await button('生成生产文件').click()
  const { pcb: exported, error } = await idle()
  assert.equal(error, '')
  assert.ok(exported?.files, exported?.message || '没有导出生产文件')
  const folder = await own(`${name}_生产文件`)
  assert.equal(resolve(exported.files.dir), folder)
  assert.deepEqual((await readdir(folder)).sort(), ['BOM.csv', 'Gerber.zip', '坐标.csv'].sort())
  assert.deepEqual(exported.files.missing, [])
  // Windows 自带的 tar 能列 zip。Git 带的那个不行，所以写全路径。
  const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  const list = (await run(tar, ['-tf', join(folder, 'Gerber.zip')])).stdout.trim().split(/\r?\n/)
  report.Gerber = list
  for (const ext of ['GTL', 'GBL', 'GTS', 'GBS', 'GTO', 'GKO', 'DRL'])
    assert.ok(
      list.some((f) => f.toUpperCase().endsWith(`.${ext}`)),
      `Gerber 缺少 ${ext}`,
    )
  // 嘉立创的 CSV 可能是 UTF-16。
  const csv = async (file: string) => {
    const raw = await readFile(join(folder, file))
    return new TextDecoder(raw[0] === 0xff ? 'utf-16le' : 'utf-8').decode(raw)
  }
  const [bom, spots] = [await csv('BOM.csv'), await csv('坐标.csv')]
  for (const part of ['C8734', 'C14663', 'C72044', 'C23228', 'C25804', 'C318884', 'C124378'])
    assert.match(bom, new RegExp(`\\b${part}\\b`), `BOM 缺少 ${part}`)
  for (const { ref } of board.parts) assert.match(spots, new RegExp(`\\b${ref}\\b`), `坐标缺少 ${ref}`)
  assert.deepEqual(await hashes(), stored, '导出时工程文件被存盘')
  await shot('files')

  // 下单页没有撤销按钮，这里直接走接口，和按钮发的是同一条命令。
  const undone = []
  for (let now = (await read()).lesson.pcb; now?.undo; now = await pcb('undo')) {
    undone.push(now.undo.step)
    assert.ok(undone.length <= 20, '撤销停不下来')
  }
  report.撤销顺序 = undone
  report.撤销后的说明 = (await read()).lesson.pcb?.message
  const left = await invoke<Board>(id, readBoard)
  assert.equal(left.type, 3)
  assert.deepEqual(left, {
    type: 3,
    parts: [],
    loose: 0,
    outlines: 0,
    tracks: 0,
    vias: 0,
    pours: [],
    rats: 0,
  })
  await shot('undo')
  assert.equal(buildCircuit(await new EdaAdapter(id).readCircuit()).parts.length, 10, '原理图被动过')
  assert.deepEqual(await hashes(), stored, '撤销时工程文件被存盘')
  const opened = await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
  assert.deepEqual(opened, [], '打开过网页或文件夹')
  assert.equal((await read()).lesson.pcb?.ordered, null)
  report.pass = true
} catch (error) {
  await shot('error').catch(() => {})
  throw error
} finally {
  console.log(JSON.stringify(report, null, 2))
  await writeFile('.artifacts/l1-live-pcb.json', JSON.stringify(report, null, 2))
  await stop?.()
  try {
    await app.close()
    if (name) {
      await closeSession(session ?? (await findSession()), true)
      await removeLater(await own(name))
      const files = await own(`${name}_生产文件`).catch(() => undefined)
      if (files) await removeLater(files)
    }
  } finally {
    await rm(data, { recursive: true, force: true, maxRetries: 5 })
  }
}
