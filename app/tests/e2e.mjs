import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import content from '../../backend/content/lesson1.json' with { type: 'json' }
import fixture from '../../backend/tests/fixtures/blink-circuit.json' with { type: 'json' }

const data = await mkdtemp(join(tmpdir(), 'xindong-'))
const file = join(data, 'lesson.json')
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
      XINDONG_FAKE_AI: '',
      XINDONG_FAKE_DRAW_ERROR: '',
      XINDONG_FAKE_CIRCUIT: '',
      XINDONG_FAKE_DRC: '[]',
      XINDONG_FAKE_LOCATE: '',
      XINDONG_FAKE_LOCATE_ERROR: '',
      XINDONG_FAKE_MANUAL: '',
      XINDONG_SLOW_READ: '0',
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
const shot = (name, prefix = 'm6') =>
  page.screenshot({ path: join('.artifacts', `${prefix}-${name}.png`) })
const click = async (name) => button(name).click()
const picture = shot
const answer = { reply: '先看看芯片的完整型号吧！', emotion: 'happy', action: 'give_hint' }
async function fakeAI(value) {
  await app.evaluate((_, raw) => {
    process.env.XINDONG_FAKE_AI = raw
  }, JSON.stringify(value))
}
async function source(ai) {
  await page.getByLabel('小芯的 AI 来源').selectOption(ai)
  await page.waitForFunction(
    (value) => document.querySelector('select option[value="codex"]').parentElement.value === value,
    ai,
  )
}
async function narrow(name, target, prefix = target ? 'm5' : 'm6') {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 760))
  await page.waitForFunction(() => innerWidth === 360)
  if (target) await target.scrollIntoViewIfNeeded()
  assert.ok(
    await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          'header, .steps, .progress, .scroll, .action, .course-tools, article, .archive, .topic, .archive details, .completion, .award',
        ),
      ].every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
  )
  await shot(name, prefix)
}
async function setTheme(value, back = '返回') {
  await click('设置')
  await page.getByLabel('主题').selectOption(value)
  await page.locator(`main[data-theme=${value}]`).waitFor()
  await click(back)
}
async function bothThemes(name, target, back) {
  await page.locator('main[data-theme=dark]').waitFor()
  await narrow(`${name}-dark-360`, target, 'm8')
  await setTheme('light', back)
  await narrow(`${name}-light-360`, target, 'm8')
  await setTheme('dark', back)
  assert.equal(await page.locator('.playing, .pulse').count(), 0)
}
async function firstBadge() {
  const award = page.getByRole('status').filter({ hasText: '拿到徽章：给芯片供电' })
  await award.locator('.badge.earned').waitFor()
  await page.locator('.dots i:nth-child(3).done').waitFor()
  await page.getByLabel('进度区').getByText('知识点 1/4').waitFor()
  await award.locator('.playing').waitFor({ state: 'detached' })
  const animations = await page.evaluate(() => window.celebrations)
  for (const name of ['pad', 'signal', 'pop']) assert.ok(animations.includes(name), name)
  await bothThemes('badge', award)
  await click('展开')
  await click('学习档案')
  const topics = page.locator('.archive .topic')
  await topics.first().locator('.badge.earned').waitFor()
  assert.equal(await topics.locator('.badge.earned').count(), 1)
  assert.equal(await topics.locator('.badge:not(.earned)').count(), 3)
  assert.equal(await topics.getByText('未获得', { exact: true }).count(), 3)
  assert.equal(await topics.first().getByText(/还差/).count(), 0)
  await topics.nth(1).getByText('还差：放灯、限流电阻', { exact: true }).waitFor()
  await bothThemes('archive', page.locator('.archive h2'), '学习档案')
  await click('收起')
  await award.waitFor()
  assert.equal(await page.locator('.award.playing').count(), 0)
}
async function trackCelebrations() {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    window.celebrations = []
    document.addEventListener('animationstart', ({ animationName, target }) => {
      if (target.closest('.dots, .award, .completion')) window.celebrations.push(animationName)
    })
  })
}
async function noMotion() {
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
  assert.equal(await page.locator('.playing, .pulse').count(), 0)
}
const sketch = () => page.locator('.lesson .sketch')
async function visual(name) {
  await narrow(name, sketch(), 'm6v')
  assert.ok(
    await sketch()
      .locator('text')
      .evaluateAll((nodes) =>
        nodes.every(
          (node) => Number.parseFloat(getComputedStyle(node).fontSize) * node.getScreenCTM().a >= 11,
        ),
      ),
  )
}
async function checkLocate() {
  const d1 = button('在嘉立创里看 D1')
  await d1.click()
  await page.evaluate(() => window.panel.read())
  const id = fixture.raw.pages[0].parts.find((p) => p.designator === 'D1').primitiveId
  assert.deepEqual(await app.evaluate(() => JSON.parse(process.env.XINDONG_FAKE_LOCATE).primitiveIds), [
    id,
  ])
  await app.evaluate(() => {
    process.env.XINDONG_FAKE_LOCATE_ERROR = '1'
  })
  await d1.press('Enter')
  await page.getByText(/没能定位，试试在嘉立创里按 Ctrl\+F 搜 D1/).waitFor()
  await visual('locate-dark-360')
  const old = await app.evaluate(({ clipboard }) => clipboard.readText())
  try {
    await click('复制位号')
    await page.evaluate(() => window.panel.read())
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'D1')
  } finally {
    await app.evaluate(({ clipboard }, text) => {
      clipboard.writeText(text)
      delete process.env.XINDONG_FAKE_LOCATE_ERROR
    }, old)
  }
  await d1.press('Space')
  await button('复制位号').waitFor({ state: 'hidden' })
}
async function checkResistor() {
  const box = page.locator('.calculator')
  const input = box.getByLabel('阻值（Ω）')
  const slider = box.getByRole('slider')
  const output = box.locator('output')
  assert.equal(await input.inputValue(), '680')
  await output.getByText('1.91 mA').waitFor()
  await narrow('calculator-dark-360', box)
  const brightness = () => box.locator('progress').evaluate((bar) => bar.value)
  const speed = () => box.locator('.flow').evaluate((line) => parseFloat(line.style.animationDuration))
  const glow = () => box.locator('.bulb').evaluate((lamp) => Number(lamp.getAttribute('opacity')))
  const original = await brightness()
  const duration = await speed()
  const light = await glow()
  await input.fill('1k')
  await output.getByText('1.30 mA').waitFor()
  assert.ok((await brightness()) < original)
  assert.ok((await speed()) > duration && (await glow()) < light)
  assert.equal(await slider.inputValue(), '3')
  await slider.press('Home')
  assert.equal(await input.inputValue(), '100')
  await output.getByText(/超出引脚常用上限/).waitFor()
  await box.locator('.branch.hot').waitFor()
  assert.ok((await speed()) < duration && (await glow()) > light)
  await narrow('current-dark-360', box.locator('svg'), 'm6v')
  await slider.press('End')
  assert.equal(await input.inputValue(), '10000')
  await input.fill('0')
  await output.getByText(/电阻等于没装.*不能这样接/).waitFor()
  assert.equal(await box.locator('progress, .flow').count(), 0)
  assert.equal(await glow(), 0)
  await input.fill('')
  await output.getByText('先填一个阻值').waitFor()
  assert.equal(await box.locator('.flow').count(), 0)
  await input.fill('680')
  await output.getByText('1.91 mA').waitFor()

  const why = page.locator('details')
  const depth = async (value) => {
    await click('设置')
    await page.getByLabel('讲解深度').selectOption(value)
    await page.waitForFunction(
      (open) => document.querySelector('details').open === open,
      value === 'advanced',
    )
    await click('返回')
  }
  await depth('beginner')
  await why.locator('summary').click()
  const { source } = content.steps.questions.R01
  const manual = content.manuals[source.manual]
  await why.getByText(source.quote, { exact: true }).waitFor()
  await why.getByText(source.means, { exact: true }).waitFor()
  await why.getByText(`${manual.name} · ${manual.doc} · 第 ${source.page} 页`).waitFor()
  await narrow('manual-dark-360', why.locator('blockquote'))
  await click('打开手册')
  await page.evaluate(async () => {
    window.panel.openManual('hardware', 64)
    window.panel.openManual('https://www.st.com/', 64)
    await window.panel.read()
  })
  assert.equal(
    await app.evaluate(() => process.env.XINDONG_FAKE_MANUAL),
    `${manual.url}#page=${source.page}`,
  )
  await why.locator('summary').click()
  await depth('advanced')
}
async function checkAI() {
  const chat = page.getByLabel('问小芯')
  const panel = page.getByRole('region', { name: '和小芯聊天' })
  const last = panel.locator('.exchange').last()
  const ask = async (text) => {
    await chat.fill(text)
    await chat.press('Enter')
    assert.equal(await chat.inputValue(), '')
  }
  const sent = () => app.evaluate(() => JSON.parse(process.env.XINDONG_LAST_ASK))
  // 打算的回复留在课程页，不用打开聊天。
  await page.locator('.lesson .exchange').getByText(answer.reply, { exact: true }).waitFor()
  await page.locator('.lesson .exchange .face.happy').waitFor()
  assert.equal(await panel.count(), 0)
  assert.equal(await chat.getAttribute('maxlength'), '200')
  await narrow('open-light-360', null, 'm7')
  await fakeAI({ ...answer, reply: '电阻能管住电流。', emotion: 'happy' })
  await ask('限流电阻是干嘛的？')
  await panel.waitFor()
  assert.ok(await button('帮我看看').isHidden())
  await last.getByText('电阻能管住电流。').waitFor()
  await fakeAI({ ...answer, reply: '阻值越大，电流越小，灯越暗。', emotion: 'surprised' })
  await ask('那换大一点会怎样？')
  await last.getByText('阻值越大，电流越小，灯越暗。').waitFor()
  await last.locator('.face.surprised').waitFor()
  assert.deepEqual((await sent()).history.slice(-1), [
    { said: '限流电阻是干嘛的？', reply: '电阻能管住电流。' },
  ])
  await fakeAI({ ...answer, reply: '没错，再大就看不清啦。' })
  await ask('再讲讲')
  await last.getByText('没错，再大就看不清啦。').waitFor()
  assert.equal((await sent()).history.length, 4)
  await narrow('chat-light-360', null, 'm7')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await button('帮我看看').isVisible())
  const slow = {
    ...answer,
    reply: '先看芯片上的字母，再核对每一位数字。留意型号末尾的字母，试着在元件库里找到同样的型号吧！',
    delay: 60,
  }
  await fakeAI(slow)
  await chat.fill('在哪里找型号？')
  await chat.dispatchEvent('compositionstart')
  await chat.press('Enter')
  assert.equal(await chat.inputValue(), '在哪里找型号？')
  await chat.dispatchEvent('compositionend')
  await chat.press('Enter')
  await last.getByText('小芯正在想…').waitFor()
  await last.locator('.face.think').waitFor()
  await ask('先排着这句')
  await ask('换成这句')
  await last.getByText('换成这句', { exact: true }).waitFor()
  await last.getByText('等小芯说完就回答').waitFor()
  assert.equal(await panel.getByText('先排着这句').count(), 0)
  const speaking = panel.locator('.exchange').nth(-2)
  await speaking.getByText(/^先看芯片/).waitFor()
  await fakeAI({ ...answer, reply: '排到你啦。' })
  await click('停止')
  await speaking.getByText(/^先看芯片.*已停止/).waitFor()
  await last.getByText('排到你啦。').waitFor()
  // 收起后来了新回答，头像旁有提醒。
  await fakeAI({ ...slow, reply: '慢慢说一句话。' })
  await ask('还有吗？')
  await click('回到课程')
  await page.locator('.avatar.unread').waitFor()
  await page.locator('.avatar').click()
  await last.getByText('慢慢说一句话。').waitFor()
  await fakeAI({ reason: 'network' })
  await ask('还在吗？')
  await last.getByText('小芯掉线了，网络连不上', { exact: true }).waitFor()
  await last.locator('.face.sad').waitFor()
  assert.equal(await button('去设置').count(), 0)
  await fakeAI({ ...answer, reply: '可以继续问啦！' })
  await click('重试')
  await last.getByText('可以继续问啦！').waitFor()
  await fakeAI({ reason: 'auth' })
  await ask('怎么搜索？')
  await last.getByText('小芯掉线了，登录或密钥无效').waitFor()
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollHeight <= document.documentElement.clientHeight,
    ),
  )
  await shot('offline')
  await click('去设置')
  assert.equal(await page.getByLabel('小芯的 AI 来源').inputValue(), 'codex')
  await page.getByLabel('主题').selectOption('dark')
  await page.locator('main[data-theme=dark]').waitFor()
  await source('claude')
  const input = page.getByLabel('密钥', { exact: true })
  assert.equal(await input.getAttribute('type'), 'password')
  assert.equal(await input.getAttribute('autocomplete'), 'off')
  assert.ok(await button('测试连接').isDisabled())
  const key = 'fake-m4-key-12345678'
  await input.fill(key)
  await click('保存密钥')
  await page.getByText('已保存密钥', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), '')
  assert.ok(
    await page.evaluate(async (secret) => {
      const api = window.panel
      return (
        !('readKey' in api) &&
        !JSON.stringify(await api.read()).includes(secret) &&
        !document.body.innerHTML.includes(secret)
      )
    }, key),
  )
  for (const file of ['settings.json', 'keys.json', 'lesson.json']) {
    const raw = await readFile(join(data, file), 'utf8')
    assert.ok(!raw.includes(key))
    if (file === 'keys.json') assert.ok(JSON.parse(raw).claude)
    if (file === 'lesson.json') assert.ok(!raw.includes('怎么搜索？'))
  }
  await fakeAI(answer)
  await click('测试连接')
  await page.getByText('连接正常，边界测试 4/4 通过').waitFor()
  await narrow('settings-dark-360')
  await fakeAI(slow)
  await click('测试连接')
  await page.getByText('正在测试…').waitFor()
  await click('停止测试')
  await click('测试连接')
  await source('deepseek')
  await page.getByText('正在测试…').waitFor({ state: 'hidden' })
  assert.ok(await button('测试连接').isDisabled())
  await source('claude')
  await page.getByText('已保存密钥', { exact: true }).waitFor()
  await click('清除密钥')
  await page.getByText('已保存密钥', { exact: true }).waitFor({ state: 'hidden' })
  assert.ok(await button('测试连接').isDisabled())
  await source('codex')
  await click('测试连接')
  await page.getByText('正在测试…').waitFor()
  await click('返回')
  await fakeAI(answer)
  await ask('可以继续吗？')
  await last.getByText(answer.reply).waitFor()
  await narrow('chat-dark-360', null, 'm7')
  await click('回到课程')
}
async function setCircuit(raw, drc = []) {
  await app.evaluate(
    (_, [circuit, items]) => {
      process.env.XINDONG_FAKE_CIRCUIT = circuit
      process.env.XINDONG_FAKE_DRC = items
    },
    [JSON.stringify(raw), JSON.stringify(drc)],
  )
}
// 乱序画：先画下载口和启动脚，再切回引导，最后一次画齐。
async function checkFree() {
  const only = (...refs) => {
    const raw = structuredClone(fixture.raw)
    const p = raw.pages[0]
    const pins = new Set(
      p.parts
        .filter((v) => refs.includes(v.designator))
        .flatMap((v) => v.pins.map((q) => `${q.x},${q.y}`)),
    )
    p.parts = p.parts.filter((v) => refs.includes(v.designator))
    p.wires = p.wires.filter((w) => w.points.some((q) => pins.has(q.join(','))))
    return raw
  }
  const list = page.getByRole('group', { name: '自由画图清单' })
  const item = (title) => list.getByRole('button', { name: title })
  await setCircuit(only('U1'))
  await click('继续上次学习')
  await click('我想自己连着画')
  await item('放主控 已画对').waitFor()
  await item('下载口').click()
  await page.getByText(content.rounds[7].task, { exact: true }).waitFor()
  await setCircuit(only('U1', 'J2', 'R2'))
  await click('帮我看看')
  await item('下载口 已画对').waitFor()
  await item('启动脚 已画对').waitFor()
  await item('限流电阻 未画好').waitFor()
  assert.ok((await page.locator('.dots .done').count()) >= 3)
  await narrow('free-dark-360', list, 'm7')
  await item('放灯').click()
  await click('给个提示')
  await page.getByText(`提示 1/3 · ${content.rounds[3].hints[0]}`).waitFor()
  await click('跟着小芯一步步来')
  const round = content.rounds.find(
    (r) => !['mcu', 'swd', 'boot0'].includes(r.goal) && r.goal !== 'power',
  )
  await page.getByText(round.hello, { exact: true }).waitFor()
  // 答题期间提前画好了，进入画图时直接通过。
  await setCircuit(fixture.raw)
  await click(round.intents[round.match])
  await click(round.question.options.find((_, i) => i !== round.question.answer))
  await page.getByText(round.question.wrong, { exact: true }).waitFor()
  await page.locator('.speech .face.surprised').first().waitFor()
  await narrow('wrong-dark-360', page.getByText(round.question.wrong, { exact: true }), 'm7')
  await click('看完了，去画')
  await page.getByText('这一步你已经提前画好了').waitFor()
  await click('我想自己连着画')
  await click('进入找问题')
  await button('运行规则检查').waitFor()
}
const blank = { ...fixture.raw, pages: [{ id: 'P1', parts: [], ports: [], wires: [] }] }
async function checkArchive(auto = false) {
  await page.getByLabel('进度区').getByText('知识点 4/4').waitFor()
  await click('看学习档案')
  await button('收起').waitFor()
  const archive = page.locator('.archive')
  await archive.getByText('知识点 4/4').waitFor()
  await archive.locator('.face.celebrate').waitFor()
  await archive.getByText(content.archive.mastered).waitFor()
  const topics = archive.locator('.topic')
  assert.deepEqual(
    await topics.locator('h3').allTextContents(),
    content.topics.map((t) => t.title),
  )
  assert.equal(await topics.getByText(/已掌握/).count(), 4)
  assert.equal(await topics.locator('.badge.earned').count(), 4)
  assert.equal(await topics.getByText(/未获得|还差/).count(), 0)
  assert.equal(await topics.locator('li').count(), 8)
  await archive.getByText('答错过的题').waitFor()
  if (auto) {
    assert.equal(await topics.getByText(/已掌握 · 看了示范/).count(), 4)
    assert.equal(await topics.getByText(/看示范完成/).count(), 8)
    await archive.getByText('目前没有答错的题，继续保持！').waitFor()
    assert.equal(await archive.locator('details').count(), 0)
    return
  }
  await topics
    .first()
    .getByText(/已掌握 · 用了提示/)
    .waitFor()
  assert.equal(await topics.getByText(/独立掌握/).count(), 3)
  await topics.getByText('1. 放主控 · 用了提示').waitFor()
  await topics.getByText('4. 放灯 · 独立完成').waitFor()
  await topics.getByText('8. 下载口 · 独立完成').waitFor()
  await picture('archive')
  const module = content.steps.modules[1]
  const power = content.rounds[1].question
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') await setTheme(theme, '学习档案')
    await narrow(`archive-${theme}-360`, archive.locator('h2'), 'm7')
    const mistakes = archive.locator('details')
    assert.equal(await mistakes.count(), 2)
    for (const [i, where, q, chosen, why] of [
      [0, '看方案 · 主控模块', module, '导线', module.detail],
      [1, '回合 2 · 接电源', power, '12 V', '3.3 V 是它的标准口粮。'],
    ]) {
      const item = mistakes.nth(i)
      const summary = item.locator('summary')
      assert.ok((await summary.innerText()).includes(where))
      await summary.getByText(q.text, { exact: true }).waitFor()
      assert.ok(await item.locator('dl').isHidden())
      await summary.click()
      await item.locator('dl').waitFor()
      assert.deepEqual(await item.locator('dd').allTextContents(), [chosen, q.options[q.answer], why])
    }
    await narrow(`mistakes-${theme}-360`, mistakes.last(), 'm7')
  }
  await click('设置')
  await page.getByLabel('主题').selectOption('dark')
  await page.locator('main[data-theme=dark]').waitFor()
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
  await page.getByLabel('主题').waitFor()
  assert.deepEqual(await page.getByLabel('主题').locator('option').allTextContents(), ['电路板', '简洁'])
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
  const summary = page.locator('.learning').filter({ hasText: '需求摘要' })
  const choices = []
  for (const [i, item] of content.steps.needs.entries()) {
    assert.equal(await summary.count(), 0)
    const option = item.options[i === 1 ? 1 - item.lesson : item.lesson]
    choices.push(option)
    await select(option)
  }
  await summary.getByText(/第一课先按一盏灯、外接 3.3 V、SWD 来做/).waitFor()
  assert.deepEqual(await summary.locator('strong').allTextContents(), choices)
  assert.deepEqual(await summary.locator('p').allTextContents(), [content.steps.needs[1].note])
  await narrow('needs-light-360', summary)
  await click('确认选择')
  await button('确认方案，开始画图').waitFor()
  assert.ok(await button('确认方案，开始画图').isDisabled())
  const table = page.getByRole('table', { name: '物料清单' })
  const rows = table.locator('tbody tr')
  const materials = []
  for (const item of content.steps.modules) {
    await click(item.title)
    await button(item.options[item.answer]).waitFor()
    assert.equal(await rows.count(), materials.length)
    if (item.title === '主控') await select('导线')
    await select(item.options[item.answer])
    for (const { ref, name, count, lcsc } of item.bom) materials.push([ref, name, String(count), lcsc])
    assert.deepEqual(
      await rows.evaluateAll((list) => list.map((row) => Array.from(row.cells, (c) => c.textContent))),
      materials,
    )
  }
  assert.equal(await page.locator('.card .face.happy').count(), 5)
  await narrow('bom-light-360', table)
  await picture('modules')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await rows.last().evaluate((row) => getComputedStyle(row).animationName), 'none')
  await page.emulateMedia({ reducedMotion: null })
  await click('确认方案，开始画图')
  await button('先放主控').waitFor()
  assert.ok(await button('帮我看看').isDisabled())
  await sketch().locator('[data-slot="U1"].off').waitFor()
  const dash = () =>
    sketch()
      .locator('[data-slot="U1"] rect')
      .evaluate((r) => getComputedStyle(r).strokeDasharray)
  assert.notEqual(await dash(), 'none')
  await visual('empty-light-360')
  await picture('intent')
  await page.getByText(content.rounds[0].hello, { exact: true }).waitFor()
  await page.locator('.avatar').click()
  await fakeAI({ ...answer, reply: '它是整块板的大脑。' })
  await click('放主控是干嘛的？')
  await page.getByText('它是整块板的大脑。', { exact: true }).waitFor()
  await click('回到课程')
  await fakeAI(answer)
  await click('先放主控')
  await button('主控 U1').waitFor()
  await checkAI()
  await picture('ask')
  await click('主控 U1')
  await button('看完了，去画').waitFor()
  assert.equal(await page.locator('details').count(), 0)
  assert.ok(await button('帮我看看').isDisabled())
  await picture('watch')
  await button('展开').click()
  await button('原理图').waitFor()
  await page.getByText(content.rounds[0].question.right, { exact: true }).waitFor()
  await shot('expanded')
  await button('检查报告').click()
  await button('学习档案').click()
  await page.locator('.archive .face.wave').waitFor()
  assert.equal(
    await page
      .locator('.topic')
      .getByText(/未开始/)
      .count(),
    4,
  )
  await button('收起').click()
  await button('展开').waitFor()
  assert.ok(await button('主控 U1').isDisabled())
  assert.equal(await button('主控 U1').getAttribute('aria-pressed'), 'true')
  await shot('collapsed')
  await click('看完了，去画')
  await page.getByText('下次检查还有', { exact: false }).waitFor()
  assert.ok(await button('帮我看看').isEnabled())
  await picture('draw')
  // 前面答题时还没有提示按钮，那时的推荐不算数。轮到画图时再推荐才高亮。
  const suggested = () => button('给个提示').evaluate((el) => el.classList.contains('suggested'))
  assert.equal(await suggested(), false)
  await fakeAI({ ...answer, reply: '卡住的话，点「给个提示」吧。' })
  await page.getByLabel('问小芯').fill('不知道从哪开始')
  await page.getByLabel('问小芯').press('Enter')
  await page.getByText('卡住的话，点「给个提示」吧。', { exact: true }).waitFor()
  await click('回到课程')
  assert.ok(await suggested())
  await fakeAI({ reason: 'network' })
  await click('给个提示')
  await page.getByText(`提示 1/3 · ${content.rounds[0].hints[0]}`).waitFor()
  await button('重试').waitFor()
  await click('设置')
  await source('off')
  await click('返回')
  await page.getByText('预设讲解').waitFor()
  assert.equal(await page.getByLabel('问小芯').count(), 0)
  await click('给个提示')
  await page.getByText(`提示 2/3 · ${content.rounds[0].hints[1]}`).waitFor()
  assert.deepEqual(await page.evaluate(async () => (await window.panel.read()).messages), [])
  await narrow('preset-360')
  assert.ok(await button('示范这一步').isEnabled())
  await app.evaluate(() => {
    process.env.XINDONG_SLOW_READ = '1'
  })
  await click('示范这一步')
  await page.getByText('小芯正在画…').waitFor()
  assert.ok(await button('示范这一步').isDisabled())
  await shot('drawing')
  await page.getByText(/示范完成，元件和接线都对了/).waitFor()
  await sketch().locator('[data-slot="U1"].on').waitFor()
  assert.equal(await dash(), 'none')
  await visual('mcu-dark-360')
  await shot('demo')
  await click('撤销这次示范')
  await page.getByText('已撤销。').waitFor()
  await button('示范这一步').waitFor()
  assert.equal(
    await app.evaluate(() => JSON.parse(process.env.XINDONG_FAKE_CIRCUIT).pages[0].parts.length),
    0,
  )
  await app.evaluate(() => {
    process.env.XINDONG_SLOW_READ = '0'
    process.env.XINDONG_FAKE_DRAW_ERROR = '1'
  })
  await click('示范这一步')
  await page.getByText('没画成，图已恢复原样').waitFor()
  await narrow('demo-failed-360')
  await app.evaluate(() => {
    delete process.env.XINDONG_FAKE_DRAW_ERROR
  })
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
  assert.ok(await button('示范这一步').isEnabled())
  await page.locator('.action .locate').click()
  await page.evaluate(() => window.panel.read())
  assert.deepEqual(await app.evaluate(() => JSON.parse(process.env.XINDONG_FAKE_LOCATE).primitiveIds), [
    wrong.pages[0].parts.find((p) => p.designator === 'U1').primitiveId,
  ])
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
  await checkLocate()
  await picture('passed')
  await narrow('passed-dark-360', null, 'm7')
  await app.close()
  // 0.5.0 的进度没有自由画图的字段，升级后要能接着用。
  const older = JSON.parse(await readFile(join(data, 'lesson.json'), 'utf8'))
  delete older.state.free
  delete older.state.work
  await writeFile(file, JSON.stringify(older))
  await start()
  await click('继续上次学习')
  await button('下一回合').waitFor()
  assert.equal(await page.locator('.pulse, .award').count(), 0)
  await picture('resume')
  await setCircuit(fixture.raw)
  for (const r of content.rounds.slice(1)) {
    await click('下一回合')
    await page.locator('.award').waitFor({ state: 'detached' })
    if (r.goal === 'power') {
      await page.getByLabel('我的打算').fill('先给主控供电')
      await click('说好了')
      await page.getByText(/就从这里入手/).waitFor()
      assert.equal(await page.getByLabel('问小芯').count(), 0)
    } else await click(r.intents[r.match])
    await button(r.question.options[r.question.answer]).waitFor()
    assert.equal(await page.locator('details, .calculator').count(), 0)
    await click(r.question.options[r.goal === 'power' ? 0 : r.question.answer])
    if (r.goal === 'power') await page.getByText(r.question.wrong, { exact: true }).waitFor()
    const why = page.locator('details[open]')
    const question = content.steps.questions[r.card]
    await why.getByText(question.why, { exact: true }).waitFor()
    assert.deepEqual(await why.locator('li').allTextContents(), question.steps)
    assert.equal(await page.locator('.calculator').count(), Number(r.goal === 'resistor'))
    if (r.goal === 'power') await narrow('why-advanced-360', why.locator('summary'))
    if (r.goal === 'resistor') await checkResistor()
    // 先清空，免得进入画图时算作提前画好。
    await setCircuit(blank)
    await click('看完了，去画')
    await page.getByText(r.task, { exact: true }).waitFor()
    await setCircuit(fixture.raw)
    if (r.goal === 'decoupling') {
      await bothThemes('progress', sketch())
      await trackCelebrations()
      const lost = structuredClone(fixture.raw)
      lost.pages[0].wires = lost.pages[0].wires.filter((w) => w.points[0][1] !== 535)
      await setCircuit(lost)
    }
    if (r.goal === 'resistor') await page.emulateMedia({ reducedMotion: 'reduce' })
    await click('帮我看看')
    await page.getByText(r.praise, { exact: false }).waitFor()
    if (r.goal === 'decoupling') {
      await firstBadge()
      await page.getByText(/「接电源」的连接不见了，先补回来吧/).waitFor()
      await sketch().locator('[data-link="supply"].off').waitFor()
      await visual('lost-dark-360')
      await setCircuit(fixture.raw)
    }
    if (r.goal === 'resistor') {
      await page.getByText('拿到徽章：点亮一盏灯').waitFor()
      await noMotion()
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      assert.equal(await page.locator('.award.playing').count(), 0)
    }
    if (r.goal === 'led') await page.getByText(/「接电源」的连接不见了/).waitFor({ state: 'hidden' })
    await picture(r.id)
  }
  await click('进入找问题')
  await button('运行规则检查').waitFor()
  assert.equal(await page.locator('.award').count(), 0)
  await click('设置')
  await source('codex')
  await click('返回')
  await fakeAI(answer)
  await page.getByLabel('问小芯').fill('这里怎么检查？')
  await click('发送')
  await page.getByText(answer.reply, { exact: true }).waitFor()
  await click('回到课程')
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
  for (const n of [1, 2, 3]) await sketch().locator(`[data-issue="${n}"]`).waitFor()
  await sketch().locator('[data-link="bypass"].fault').waitFor()
  await visual('issues-dark-360')
  await picture('issues')
  await click('展开')
  await click('检查报告')
  await page.getByText('3 处问题 · 1 条嘉立创提醒', { exact: false }).waitFor()
  await page.locator('article .locate').first().click()
  const firstIssue = await page.evaluate(async () => (await window.panel.read()).lesson.report.issues[0])
  assert.deepEqual(
    await app.evaluate(() => JSON.parse(process.env.XINDONG_FAKE_LOCATE).primitiveIds),
    firstIssue.primitiveIds,
  )
  await picture('report')
  await click('收起')
  await click('继续')
  for (const rule of ['R01', 'R02', 'R06']) {
    const item = content.steps.questions[rule]
    const card = page.locator('.card').filter({ has: button(item.options[item.answer]) })
    await card.waitFor()
    assert.equal(await card.locator('details, .calculator').count(), 0)
    await select(item.options[item.answer])
    await card.locator('details[open]').getByText(item.why, { exact: true }).waitFor()
    if (rule === 'R01') {
      await card.locator('output').getByText('1.91 mA').waitFor()
      await narrow('rule-r01-360', card.locator('.calculator'))
    }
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
  await sketch().locator('[data-slot="D1"].on:not(.fault)').waitFor()
  assert.equal(await sketch().locator('[data-link="bypass"]').count(), 0)
  await picture('remaining')
  await setCircuit(fixture.raw)
  await click('我修好了')
  await click('复检')
  await page.getByText(/整张图都检查过了/).waitFor()
  await picture('explain')
  const final = content.steps.explain
  await click(final.options[final.answer])
  await page.getByText('第一课完成 · 检查通过').waitFor()
  const completion = page.locator('.completion')
  await page.locator('.completion.playing .face.celebrate').waitFor()
  assert.equal(await completion.locator('.badge.earned').count(), 4)
  // 动画未结束就切页，回来也应当保持静态。
  await click('设置')
  await click('返回')
  await completion.waitFor()
  assert.equal(await page.locator('.completion.playing').count(), 0)
  await bothThemes('complete', completion)
  await sketch().locator('[data-slot="D1"].lit').waitFor()
  await sketch().locator('.flow').waitFor()
  await visual('finished-dark-360')
  await page.locator('.face.celebrate').first().waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await noMotion()
  assert.equal(
    await sketch()
      .locator('.flow')
      .evaluate((el) => getComputedStyle(el).animationName),
    'none',
  )
  await setTheme('light')
  await visual('finished-light-360')
  await page.emulateMedia({ reducedMotion: null })
  await setTheme('dark')
  await picture('finished')
  await checkArchive()
  await app.close()
  await start()
  await click('继续上次学习')
  await page.locator('.completion').waitFor()
  assert.equal(await page.locator('.completion.playing, .award, .pulse').count(), 0)
  await click('展开')
  await button('收起').waitFor()
  await click('看学习档案')
  await page.locator('.archive').waitFor()
  await click('原理图')
  await page.locator('.completion').waitFor()
  assert.equal(await page.locator('.completion.playing').count(), 0)
  await app.close()
  await writeFile(file, step4)
  await start()
  await setCircuit(fixture.raw)
  await click('继续上次学习')
  await click('运行规则检查')
  await page.getByText(/整张图都检查过了/).waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await click(final.options[0])
  await page.getByText(final.wrong).waitFor()
  await page.locator('.completion').waitFor()
  assert.equal(await page.locator('.completion .badge.earned').count(), 4)
  await noMotion()
  await picture('direct')

  await app.close()
  await writeFile(file, JSON.stringify(older))
  await start()
  await checkFree()

  await app.close()
  await start()
  await click('重新开始')
  await narrow('practice-dark-360')
  await trackCelebrations()
  await click('新建练习工程并自动演示')
  await page.getByText('自动演示 3/8 · 去耦电容').waitFor()
  assert.equal(await page.locator('.scroll').evaluate((el) => el.scrollTop), 0)
  await shot('auto')
  await page.getByText('第一课完成 · 检查通过').waitFor({ timeout: 15000 })
  await page.getByText('图还没保存，满意就按 Ctrl+S').waitFor()
  await page.locator('.completion.playing').waitFor()
  assert.equal(await page.locator('.award').count(), 0)
  await page.locator('.completion.playing').waitFor({ state: 'detached' })
  const animations = await page.evaluate(() => window.celebrations)
  assert.equal(animations.filter((v) => v === 'pop').length, 4)
  assert.ok(!animations.includes('pad'))
  assert.deepEqual(await page.evaluate(async () => (await window.panel.read()).messages), [])
  await narrow('auto-done-360')
  await checkArchive(true)
  await shot('auto-archive')
  await click('收起')
  await click('撤销自动画的内容')
  await button('确认选择').waitFor()
  assert.equal(await page.locator('.award, .pulse, .completion').count(), 0)
  const drawn = () => app.evaluate(() => JSON.parse(process.env.XINDONG_FAKE_CIRCUIT).pages[0])
  assert.deepEqual(await drawn(), { id: 'P1', parts: [], ports: [], wires: [] })
  await setTheme('light')
  await click('自动画完剩下的')
  await page.getByText('自动演示 2/8 · 接电源').waitFor()
  await click('停止')
  await page.getByText(/已停止自动演示/).waitFor()
  await button('下一回合').waitFor()
  assert.equal((await drawn()).parts.length, 1)
  assert.equal(await page.evaluate(async () => (await window.panel.read()).lesson.completed.length), 2)
  await narrow('auto-stopped-light-360')
  await click('撤销自动画的内容')
  await button('确认选择').waitFor()
  assert.equal((await drawn()).parts.length, 0)
} finally {
  await app?.close()
  await rm(data, { recursive: true, force: true, maxRetries: 3 })
}
