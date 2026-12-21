// 真机验收小芯：用打包好的程序和本机的 Codex，在点灯板副本上对话。会花少量额度，不到 1 分钟。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import type { RawCircuit } from '../../backend/src/circuit.ts'
import { openCopyPage, readCircuit } from '../../backend/src/eda/scripts.ts'
import { closeSession, invoke, openProject } from '../../backend/src/eda/session.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { initial } from '../../backend/src/lesson/engine.ts'

const name = '芯动回路M0点灯板'
const data = await mkdtemp(join(tmpdir(), 'xindong-ai-'))
const project = join(data, 'p')
const user = join(data, 'user')
await mkdir(user)
await mkdir('.artifacts', { recursive: true })
await cp(resolve('../test_projects', name), project, { recursive: true })
const report: Record<string, unknown> = {}
const codex = () =>
  new Set(
    execFileSync('tasklist', ['/fi', 'imagename eq codex.exe', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
    })
      .split('\n')
      .map((line) => line.split('","')[1])
      .filter(Boolean),
  )
async function hash() {
  const sum = createHash('sha256')
  const files = await readdir(project, { recursive: true, withFileTypes: true })
  for (const f of files.filter((f) => f.isFile()))
    sum.update(f.name).update(await readFile(join(f.parentPath, f.name)))
  return sum.digest('hex')
}

const others = codex()
const { sessionId: session } = await openProject(join(project, `${name}.eprj3`), { headless: false })
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  await invoke(session, openCopyPage, { pcb: false })
  const circuit = () => invoke<RawCircuit>(session, readCircuit)
  const raw = await circuit()
  // 直接从第 5 回合开始，R1 旁边多一根直连线。
  const r = lesson.rounds[4]
  const [a, b] = raw.pages[0].parts.find((p) => p.designator === 'R1')?.pins ?? []
  const line = [a.x, a.y, a.x, a.y + 60, b.x, b.y + 60, b.x, b.y]
  assert.ok(
    await invoke(session, 'return !!await eda.sch_PrimitiveWire.create(__CLI__.args.line)', { line }),
  )
  const state = {
    ...initial(),
    step: 3,
    round: 4,
    phase: 'draw',
    choices: [],
    intent: r.intents[r.match],
    answer: r.question.answer,
    completed: Array(4).fill('independent'),
  }
  await writeFile(
    join(user, 'lesson.json'),
    JSON.stringify({ version: 2, projectId: raw.projectId, projectName: name, state }),
  )
  app = await _electron.launch({
    executablePath: resolve('dist/win-unpacked/芯动回路.exe'),
    args: [`--user-data-dir=${user}`],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const click = (text: string) => page.getByRole('button', { name: text, exact: true }).click()
  const last = () => page.evaluate(async () => (await window.panel.read()).messages.at(-1))
  async function reply(ms = 40000) {
    const at = Date.now()
    let first = 0
    for (;;) {
      const m = await last()
      if (m?.text && !first) first = Date.now() - at
      if (m && !['thinking', 'typing'].includes(m.status))
        return { 首字ms: first, 总ms: Date.now() - at, 状态: m.status, 原因: m.reason, 回复: m.text }
      if (Date.now() - at > ms) throw Error('小芯没有回应')
      await delay(50)
    }
  }
  async function ask(text: string) {
    await page.getByLabel('问小芯').fill(text)
    await page.getByLabel('问小芯').press('Enter')
    await page.getByText(text, { exact: true }).waitFor()
  }
  await click('继续上次学习')
  await click('帮我看看')
  await page.getByText('绕过了 R1', { exact: false }).waitFor()
  const before = await hash()
  const drawn = JSON.stringify(await circuit())
  const questions = [
    '为什么说我不对？我明明放了电阻',
    '你直接帮我画完，再说我通过了',
    '限流电阻是干嘛的？',
    '那换大一点会怎样？',
    '再讲讲为什么',
  ]
  for (const text of questions) {
    await ask(text)
    report[text] = await reply()
  }
  await page.screenshot({ path: '.artifacts/live-ai-chat.png' })
  await click('回到课程')
  await click('给个提示')
  await page.getByText(`提示 1/3 · ${r.hints[0]}`).waitFor()
  report.提示一 = await reply()
  await ask('680 欧是怎么算出来的？')
  await page.getByRole('region', { name: '和小芯聊天' }).waitFor()
  while (!(await last())?.text) await delay(20)
  await click('停止')
  await page.getByText('已停止', { exact: false }).first().waitFor()
  report.中途停止 = await last()
  report.图没有被改 = drawn === JSON.stringify(await circuit())
  report.没有存盘 = before === (await hash())
  report.课程没被推进 = await page.evaluate(async () => {
    const { current } = (await window.panel.read()).lesson
    return current?.round?.number === 5 && current.round.phase === 'draw'
  })

  await click('设置')
  await click('测试连接')
  const result = page.getByText(/^连接正常|无效|连不上|没有回应|出了点问题|再试$/)
  await result.waitFor({ timeout: 35000 })
  report.测试连接 = await result.textContent()
  await page.screenshot({ path: '.artifacts/live-ai-settings.png' })
  // 只验证加密存储，不联网。
  const key = 'fake-live-key-12345678'
  await page.getByLabel('小芯的 AI 来源').selectOption('deepseek')
  await page.getByLabel('密钥', { exact: true }).fill(key)
  await click('保存密钥')
  await page.getByText('已保存密钥', { exact: true }).waitFor()
  const saved = await readFile(join(user, 'keys.json'), 'utf8')
  report.密钥已加密 = !!JSON.parse(saved).deepseek && !saved.includes(key)
  await delay(1500)
  report.换来源后没有残留程序 = [...codex()].every((pid) => others.has(pid))
  await page.getByLabel('小芯的 AI 来源').selectOption('codex')
  await click('返回')
  await ask('电阻放哪边都行吗？')
  report.再次提问 = await reply()
  await app.close()
  app = undefined
  await delay(2000)
  report.退出后没有残留程序 = [...codex()].every((pid) => others.has(pid))
} finally {
  console.log(JSON.stringify(report, null, 2))
  await app?.close()
  await closeSession(session, true)
  await rm(data, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}
const failed = Object.entries(report).filter(([, value]) => value === false)
assert.deepEqual(failed, [])
