// 真机验收「AI 帮我画」：一题不答画完、暂停再继续、整批撤销。只跟踪面板本次创建的练习工程，已有工程和窗口都不动。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import template from '../../backend/content/practice.json' with { type: 'json' }
import { EdaAdapter } from '../../backend/src/eda/adapter.ts'
import { projectInfo } from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, listSessions } from '../../backend/src/eda/session.ts'
import { removeLater, sweep } from './leftover.ts'
import { record } from './record.ts'

async function hashes(dir: string, name: string) {
  const result: Record<string, string> = {}
  for (const file of Object.keys(template)) {
    const path = join(dir, file === 'project.eprj3' ? `${name}.eprj3` : file)
    result[file] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
  }
  return result
}

await sweep()
const data = await mkdtemp(join(tmpdir(), 'xindong-demo-'))
await mkdir('.artifacts', { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ ai: 'off' }))
const app = await _electron.launch({
  executablePath: resolve('dist/win-unpacked/芯动回路.exe'),
  args: [`--user-data-dir=${data}`],
})
const page = await app.firstWindow()
const button = (name: string) => page.getByRole('button', { name, exact: true })
const shot = (name: string) => page.screenshot({ path: `.artifacts/m6-live-${name}.png` })
const parent = join(await app.evaluate(({ app }) => app.getPath('documents')), '芯动回路')
const old = new Set(
  await readdir(parent).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  }),
)
const sessions = new Set((await listSessions()).map((s) => s.sessionId))
let name = '',
  id = ''
let session: string | undefined
let stop: (() => Promise<void>) | undefined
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
  const dir = await directory()
  const path = join(dir, `${name}.eprj3`)
  const matches = []
  for (const s of await listSessions()) {
    if (s.status !== 'alive' || s.headless || sessions.has(s.sessionId)) continue
    if (!s.title.startsWith(`${name} | `) && (!s.path || resolve(s.path) !== path)) continue
    const project = await invoke<{ uuid: string; friendlyName: string } | null>(s.sessionId, projectInfo)
    if (project?.friendlyName === name && (!id || project.uuid === id)) matches.push(s.sessionId)
  }
  assert.equal(matches.length, 1, '未能唯一确定练习工程窗口')
  return matches[0]
}

try {
  await page.getByRole('button', { name: '看一个例子', exact: true }).click()
  await button('看看方案').click()
  await button('开始画').waitFor()
  assert.equal(await page.evaluate(async () => (await window.panel.read()).settings.ai), 'off')
  const start = Date.now()
  await button('开始画').click()
  let before: Record<string, string> | undefined
  let passed = 0
  let paused = false
  for (;;) {
    const { lesson, status } = await page.evaluate(() => window.panel.read())
    const current = lesson.current
    if (lesson.error) throw Error(lesson.error)
    if (lesson.busy?.kind === 'auto' && status.kind === 'connected' && !before) {
      assert.ok(status.projectId)
      id = status.projectId
      assert.equal(status.project, name)
      before = await hashes(await directory(), name)
    }
    const round = current?.round
    assert.equal(await page.locator('.part-card').count(), 0, '自动画图时弹了题')
    if (lesson.completed.length > passed) {
      passed = lesson.completed.length
      console.log(`${passed}/8 · ${Date.now() - start} ms`)
    }
    if (before && !stop && round) stop = await record(app, name, resolve('.artifacts/v9-live-auto.mp4'))
    if (!paused && passed === 3 && lesson.busy?.drawing) {
      paused = true
      await button('暂停').click()
      await button('继续画').waitFor({ timeout: 60000 })
      await shot('paused')
      await delay(1000)
      await button('继续画').click()
      await delay(300)
      continue
    }
    if (current?.finished) break
    if (!lesson.busy && (current || lesson.notice)) throw Error(lesson.notice || '演示提前停止')
    if (Date.now() - start > 480000) throw Error('自动演示超时')
    await delay(40)
  }
  await page.getByText('点灯板画完了，检查通过').waitFor()
  await delay(3000)
  await stop?.()
  console.log(`第一课完成，共 ${Date.now() - start} ms`)
  assert.equal(passed, 8)
  await shot('done')
  session = await findSession()
  const adapter = new EdaAdapter(session)
  const drawn = await adapter.readCircuit()
  assert.equal(drawn.projectId, id)
  assert.ok(drawn.pages.some((p) => p.parts.length && p.wires.length))
  assert.deepEqual(await hashes(await directory(), name), before, '示范时工程文件被存盘')
  await page.getByRole('button', { name: /^撤销刚才自动画的全部/ }).click()
  await delay(500)
  while ((await page.evaluate(() => window.panel.read())).lesson.busy) await delay(100)
  const raw = await adapter.readCircuit()
  assert.equal(raw.projectId, id)
  assert.ok(raw.pages.length)
  for (const p of raw.pages) assert.deepEqual([...p.parts, ...p.wires, ...p.ports], [])
  assert.deepEqual(await hashes(await directory(), name), before, '撤销时工程文件被存盘')
  await shot('undo')
  console.log('磁盘文件未变，撤销后图为空。')
} catch (error) {
  await shot('error').catch(() => {})
  throw error
} finally {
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
