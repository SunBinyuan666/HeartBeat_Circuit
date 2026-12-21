import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import content from '../../backend/content/lesson1.json' with { type: 'json' }
import fixture from '../../backend/tests/fixtures/blink-circuit.json' with { type: 'json' }

const data = await mkdtemp(join(tmpdir(), 'xindong-'))
await mkdir('.artifacts', { recursive: true })
let app, page
async function start() {
  app = await _electron.launch({
    executablePath: electron,
    args: ['--disable-background-networking', '.'],
    timeout: 15000,
    env: {
      ...process.env,
      XINDONG_FAKE_EDA: '1',
      XINDONG_USER_DATA: data,
      XINDONG_FAKE_STATUS: 'green',
    },
  })
  page = await app.firstWindow({ timeout: 10000 })
  page.setDefaultTimeout(5000)
  page.on('pageerror', console.error)
  await page.getByText('嘉立创已连接 · 点灯板').waitFor()
}
const button = (name) => page.getByRole('button', { name, exact: true })
const shot = (name) => page.screenshot({ path: join('.artifacts', `m3-${name}.png`) })
const click = async (name) => button(name).click()
const picture = shot
async function setCircuit(raw, drc = []) {
  await app.evaluate(
    (_, [circuit, items]) => {
      process.env.XINDONG_FAKE_CIRCUIT = circuit
      process.env.XINDONG_FAKE_DRC = items
    },
    [JSON.stringify(raw), JSON.stringify(drc)],
  )
}
async function select(name) {
  await click(name)
  await page.getByRole('button', { name, exact: true, pressed: true }).waitFor()
}
const settings = { 自动检查间隔: '120', 讲解深度: 'advanced', 主题: 'light' }
try {
  await start()
  for (const name of ['进度区', '对话区', '动画区', '行动区'])
    await page.getByRole('region', { name }).waitFor()
  await shot('green')
  await picture('home')
  for (const [color, label, detail] of [
    ['orange', '嘉立创未保存 · 点灯板', '按 Ctrl+S'],
    ['red', '嘉立创未连接', '需要嘉立创EDA'],
  ]) {
    await app.evaluate((_, value) => {
      process.env.XINDONG_FAKE_STATUS = value
    }, color)
    await button(label).click()
    await page.getByText(detail, { exact: false }).waitFor()
    assert.equal(await button('开始第一课').isDisabled(), color === 'red')
    await shot(color)
    await button(label).click()
  }
  await button('设置').click()
  for (const [name, value] of Object.entries(settings)) {
    await page.getByLabel(name).selectOption(value)
    await page.waitForFunction(
      ([name, value]) =>
        Array.from(document.querySelectorAll('label')).some(
          (l) => l.textContent.includes(name) && l.control.value === value,
        ),
      [name, value],
    )
  }
  await page.locator('main[data-theme=light]').waitFor()
  await app.close()
  await start()
  await button('设置').click()
  for (const [name, value] of Object.entries(settings))
    assert.equal(await page.getByLabel(name).inputValue(), value)
  await shot('settings')
  await button('返回').click()
  await app.evaluate(() => {
    process.env.XINDONG_FAKE_STATUS = 'green'
  })
  await click('开始第一课')
  await button('确认选择').waitFor()
  assert.ok(await button('确认选择').isDisabled())
  await picture('needs')
  for (const item of content.steps.needs) await select(item.options[0])
  await click('确认选择')
  await button('确认方案，开始画图').waitFor()
  assert.ok(await button('确认方案，开始画图').isDisabled())
  for (const item of content.steps.modules) {
    await click(item.title)
    await select(item.options[item.answer])
  }
  assert.equal(await page.getByText('答对了！').count(), 5)
  await picture('modules')
  await click('确认方案，开始画图')
  await button('先放主控').waitFor()
  assert.ok(await button('帮我看看').isDisabled())
  await picture('intent')
  await click('先放主控')
  await button('主控 U1').waitFor()
  await picture('ask')
  await click('主控 U1')
  await button('看完了，去画').waitFor()
  assert.ok(await button('帮我看看').isDisabled())
  await picture('watch')
  await button('展开').click()
  await button('原理图').waitFor()
  await page.getByText('猜对了！', { exact: false }).waitFor()
  await shot('expanded')
  await button('检查报告').click()
  await button('学习档案').click()
  await button('收起').click()
  await button('展开').waitFor()
  assert.ok(await button('主控 U1').isDisabled())
  assert.equal(await button('主控 U1').getAttribute('aria-pressed'), 'true')
  await shot('collapsed')
  await click('看完了，去画')
  await page.getByText('下次检查还有', { exact: false }).waitFor()
  assert.ok(await button('帮我看看').isEnabled())
  await picture('draw')
  const wrong = structuredClone(fixture.raw)
  wrong.pages[0].parts.find((p) => p.designator === 'U1').name = 'STM32F407'
  await setCircuit(wrong)
  await app.evaluate(() => {
    process.env.XINDONG_SLOW_READ = '1'
  })
  for (let i = 1; i <= 3; i++) {
    const revision = await page.evaluate(async () => (await window.panel.read()).lesson.revision)
    await click('帮我看看')
    if (i === 1) {
      await page.getByText('正在看你画…').waitFor()
      await picture('check')
      await app.evaluate(() => {
        process.env.XINDONG_SLOW_READ = '0'
      })
    }
    // waitForFunction 不会等异步条件，所以自己轮询。
    const at = Date.now()
    while (
      (await page.evaluate(async () => (await window.panel.read()).lesson.revision)) <
      revision + 2
    ) {
      assert.ok(Date.now() - at < 5000, '检查没有结果')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (i === 1) await picture('wrong')
  }
  await click('示范这一步')
  await page.getByText('「示范这一步」还在做', { exact: false }).waitFor()
  await picture('help')
  await setCircuit(fixture.raw)
  await click('帮我看看')
  await button('下一回合').waitFor()
  await page.getByText('型号也对！', { exact: false }).waitFor()
  await button('下一回合').hover()
  const colors = await button('下一回合').evaluate((el) => {
    const s = getComputedStyle(el)
    return [s.color, s.backgroundColor]
  })
  assert.notEqual(colors[0], colors[1])
  await picture('passed')
  await app.close()
  await start()
  await click('继续上次学习')
  await button('下一回合').waitFor()
  await picture('resume')
  await setCircuit(fixture.raw)
  for (const r of content.rounds.slice(1)) {
    await click('下一回合')
    await click(r.intents[r.match])
    await click(r.question.options[r.question.answer])
    await click('看完了，去画')
    await click('帮我看看')
    await page.getByText(r.praise, { exact: false }).waitFor()
    await picture(r.id)
  }
  await click('进入找问题')
  await button('运行规则检查').waitFor()
  const file = join(data, 'lesson.json')
  const step4 = await readFile(file)
  const faults = structuredClone(fixture.raw)
  const p = faults.pages[0]
  p.parts = p.parts.filter((part) => part.designator !== 'R1')
  p.wires = p.wires.filter((w) => ![245, 450].includes(w.points[0][1]))
  p.wires.push({
    primitiveId: 'direct',
    net: null,
    points: [
      [465, 395],
      [980, 592],
    ],
  })
  await setCircuit(faults, [{ type: 'warn', rule: 'FLOAT', primitives: [] }])
  await click('运行规则检查')
  await page.getByText('发现 3 处问题').waitFor()
  await page.getByText('另有 1 条嘉立创提醒，不影响通过').waitFor()
  for (const name of ['1. 检查灯的限流支路', '2. 拉低启动脚', '3. 检查下载口']) await click(name)
  await picture('issues')
  await click('展开')
  await click('检查报告')
  await page.getByText('3 处问题 · 1 条嘉立创提醒', { exact: false }).waitFor()
  await picture('report')
  await click('收起')
  await click('继续')
  for (const rule of ['R01', 'R02', 'R06']) {
    const item = content.steps.questions[rule]
    await select(item.options[item.answer])
  }
  await picture('think')
  await click('继续')
  await button('我修好了').waitFor()
  await picture('fix')
  p.parts = fixture.raw.pages[0].parts
  p.wires.pop()
  await setCircuit(faults)
  await click('我修好了')
  await click('复检')
  await page.getByText('还剩 2 处').waitFor()
  await picture('remaining')
  await setCircuit(fixture.raw)
  await click('我修好了')
  await click('复检')
  await page.getByText('解释你的设计').waitFor()
  await picture('explain')
  const final = content.steps.explain
  await click(final.options[final.answer])
  await page.getByText('第一课完成 · 检查通过').waitFor()
  await picture('finished')
  await click('展开')
  await click('学习档案')
  await page.getByText('放主控 · 用了提示', { exact: false }).waitFor()
  await page.getByText('下载口 · 独立完成', { exact: false }).waitFor()
  await picture('archive')
  await app.close()
  await writeFile(file, step4)
  await start()
  await setCircuit(fixture.raw)
  await click('继续上次学习')
  await click('运行规则检查')
  await page.getByText('解释你的设计').waitFor()
  await click(final.options[0])
  await page.getByText(final.wrong).waitFor()
  await picture('direct')
} finally {
  await app?.close()
  await rm(data, { recursive: true, force: true, maxRetries: 3 })
}
