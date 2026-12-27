import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import content from '../../backend/content/lesson1.json' with { type: 'json' }
import fixture from '../../backend/tests/fixtures/blink-circuit.json' with { type: 'json' }

// 全程使用模拟的嘉立创和模拟的 AI，不碰真实工程。几条流程各开一个程序，同时跑。
await mkdir('.artifacts', { recursive: true })
const blank = { ...fixture.raw, pages: [{ id: 'P1', parts: [], ports: [], wires: [] }] }
const reply = { reply: '电阻能管住电流。', emotion: 'happy', action: 'none' }
const only = (...refs) => {
  const raw = structuredClone(fixture.raw)
  const p = raw.pages[0]
  p.parts = p.parts.filter((v) => refs.includes(v.designator))
  const pins = new Set(p.parts.flatMap((v) => v.pins.map((q) => `${q.x},${q.y}`)))
  p.wires = p.wires.filter((w) => w.points.some((q) => pins.has(q.join(','))))
  return raw
}

async function open(data, extra = {}) {
  const app = await _electron.launch({
    executablePath: electron,
    args: ['--disable-background-networking', '.'],
    timeout: 20000,
    env: {
      ...process.env,
      XINDONG_FAKE_EDA: '1',
      XINDONG_FAKE_AI: JSON.stringify(reply),
      XINDONG_FAKE_DRAW_ERROR: '',
      XINDONG_FAKE_CIRCUIT: '',
      XINDONG_FAKE_DRC: '[]',
      XINDONG_FAKE_LOCATE: '',
      XINDONG_FAKE_LOCATE_ERROR: '',
      XINDONG_FAKE_MANUAL: '',
      XINDONG_FAKE_VIEW: '',
      XINDONG_SLOW_READ: '0',
      XINDONG_USER_DATA: data,
      XINDONG_FAKE_STATUS: 'green',
      ...extra,
    },
  })
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.locator('main').waitFor()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const t = {
    app,
    page,
    button,
    errors,
    text: (value) => page.getByText(value, { exact: false }).first().waitFor(),
    click: (name) => button(name).click(),
    read: () => page.evaluate(() => window.panel.read()),
    env: (values) => app.evaluate((_, v) => void Object.assign(process.env, v), values),
    get: (name) => app.evaluate((_, key) => process.env[key], name),
    drawn: async () =>
      JSON.parse((await t.get('XINDONG_FAKE_CIRCUIT')) || '{"pages":[{"parts":[]}]}').pages[0],
    circuit: (raw, drc = []) =>
      t.env({ XINDONG_FAKE_CIRCUIT: JSON.stringify(raw), XINDONG_FAKE_DRC: JSON.stringify(drc) }),
    async until(check, message) {
      const at = Date.now()
      while (!(await check(await t.read()))) {
        assert.ok(Date.now() - at < 15000, `${message} ${JSON.stringify((await t.read()).lesson.error)}`)
        await page.waitForTimeout(40)
      }
    },
    async save(values) {
      const { settings } = await t.read()
      await page.evaluate((v) => window.panel.save(v), { ...settings, ...values })
      await t.until((s) => Object.entries(values).every(([k, v]) => s.settings[k] === v), '设置没有保存')
    },
    // 360 宽下没有横向溢出，主操作完整可见，画布留得下电路。
    async look(name) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 760))
      await page.waitForFunction(() => innerWidth === 360)
      await page.waitForTimeout(350)
      const bad = await page.evaluate(() => {
        const wide = [
          document.documentElement,
          ...document.querySelectorAll('main, header, .top, .dock, .feed, .foot, .page, .actions'),
        ].filter((el) => el.scrollWidth > el.clientWidth + 1)
        const cut = [...document.querySelectorAll('.foot button, .foot input, .ways button')].filter(
          (el) => {
            const r = el.getBoundingClientRect()
            return r.width && (r.right > innerWidth || r.bottom > innerHeight || r.left < 0)
          },
        )
        return [...wide, ...cut].map((el) => `${el.tagName}.${el.className}`)
      })
      assert.deepEqual(bad, [], name)
      assert.ok(
        (await page.locator('.lesson:not([hidden]) button.primary').count()) <= 1,
        `${name} 主按钮`,
      )
      await page.screenshot({ path: `.artifacts/v9-${name}.png` })
    },
    async both(name) {
      for (const theme of ['light', 'dark']) {
        await t.save({ theme })
        await page.locator(`main[data-theme=${theme}]`).waitFor()
        await t.look(`${name}-${theme}`)
      }
    },
    async close() {
      assert.deepEqual(errors, [])
      await app.close()
    },
  }
  return t
}

const flows = {
  // 核心回归：AI 帮我画，一题不答也能画完并通过检查，嘉立创的视野跟着走。
  async auto(data) {
    const t = await open(data, { XINDONG_FAKE_DRAW_MS: '350' })
    const { page, click, text, until } = t
    await t.save({ ai: 'off' })
    await t.both('start')
    await page.getByLabel('想做什么板').fill('ESP32 点灯')
    await page.keyboard.press('Enter')
    await text('我还画不了')
    await page.getByLabel('想做什么板').fill('我想做一个 STM32 点灯板')
    await page.keyboard.press('Enter')
    await text('点灯板方案，10 个元件')
    await page.getByText('新建练习工程').waitFor()
    await page.getByText('当前工程').getByText('点灯板', { exact: true }).waitFor()
    assert.ok(await page.getByLabel('新建练习工程').isChecked())
    await click('改一改')
    const other = content.steps.needs[1]
    await click(other.options[1 - other.lesson])
    await text('这块板还不支持')
    await click(other.options[other.lesson])
    await click('改一改')
    await t.both('plan')
    assert.equal((await t.drawn()).parts.length, 0)

    await click('开始画')
    const views = new Set()
    let paused = false
    await until(async (s) => {
      const { busy, current } = s.lesson
      assert.equal(await page.locator('.part-card').count(), 0, '自动画图时不弹题')
      if (busy?.drawing) views.add(await t.get('XINDONG_FAKE_VIEW'))
      if (!paused && current?.round?.goal === 'led' && busy?.drawing) {
        paused = true
        await page.locator('.tag').waitFor()
        await t.look('drawing-dark')
        await click('暂停')
        await until((v) => v.lesson.paused, '没有暂停')
        await t.both('paused')
        await click('继续画')
      }
      return current?.finished
    }, '没有画完')
    assert.ok(paused && views.size >= 6, `嘉立创视野只变了 ${views.size} 次`)
    const done = await t.read()
    assert.equal(done.lesson.report.issues.length, 0)
    assert.ok(done.lesson.current.quizzes.every((q) => !q.answered))
    assert.equal((await t.drawn()).parts.length, 10)
    await text('点灯板画完了，检查通过')
    await page.locator('.stage .lit').waitFor()
    await t.both('done')

    // 跳过的题画完后逐题回顾，每道题都有动画，答错也不影响结果。
    const total = done.lesson.current.later.length
    await click(`回顾 ${total} 道题`)
    for (let i = 0; i < total; i++) {
      await page.locator('.stage .scene').last().waitFor()
      const card = page.locator('.part-card')
      const label = await page.locator('.stage .scene').last().getAttribute('aria-label')
      await card.nth(i % (await card.count())).focus()
      await page.keyboard.press('Enter')
      await until((s) => s.lesson.current.later.length === total - 1 - i, '作答没有记下')
      assert.ok(label)
      if (i === 1) await t.both('review')
      await click(i === total - 1 ? '学完了' : '下一题')
    }
    assert.ok((await t.read()).lesson.archive.mistakes.length > 0)
    await click('看学习档案')
    await text('答错过的题')
    await t.both('archive')
    await page.getByRole('tab', { name: '检查报告' }).click()
    await text('0 处问题')
    await click('返回')
    await click(`撤销刚才自动画的全部 ${(await t.read()).lesson.undo.count} 步`)
    await until((s) => s.lesson.current && !s.lesson.current.finished && !s.lesson.busy, '没有撤销')
    await t.close()
  },

  // 一起画：题目可跳过，视野跟着讲解走，三种方式随时切换，断线重连不丢进度。
  async together(data) {
    const t = await open(data)
    const { page, click, text, until } = t
    await page.getByText('一起画', { exact: true }).click()
    await click('看看方案')
    await click('开始画')
    await page.locator('.part-card').first().waitFor()
    await t.both('pick')
    await page.locator('.part-card').nth(1).click()
    await text(content.rounds[0].question.wrong)
    await t.look('wrong-dark')
    await click('继续画')
    assert.equal((await t.read()).lesson.current.round.phase, 'draw')
    await click('给个提示')
    await text('提示 1/3')
    await click('为什么这样接')
    await click('明白了')
    await click('帮我画这步')
    await click('下一步')
    // 不答，直接画。
    await page.locator('.part-card').first().waitFor()
    await click('直接帮我画')
    await click('下一步')
    await click('稍后再学')
    await until(
      async () => JSON.parse(await t.get('XINDONG_FAKE_LOCATE')).primitiveIds.length === 1,
      '视野没跟上',
    )
    const before = await t.get('XINDONG_FAKE_VIEW')
    await click('为什么这样接')
    await page.getByRole('button', { name: '拿掉电容' }).click()
    await page.locator('.signal.bad').waitFor()
    await click('明白了')
    assert.equal(await t.get('XINDONG_FAKE_VIEW'), before)

    // 断线：说清楚，连上后接着画。
    await t.env({ XINDONG_FAKE_STATUS: 'red' })
    await text('我看不到嘉立创了')
    await t.both('offline')
    await t.env({ XINDONG_FAKE_STATUS: 'green' })
    await page.locator('.dock').getByRole('button', { name: '帮我画这步' }).waitFor()
    await click('帮我画这步')
    await click('下一步')

    // 题目开着也能直接换画法，换过去就收起题目。挑一步画，再切回来，进度都在。
    await page.locator('.part-card').first().waitFor()
    await click('我自己画')
    await page.locator('.part-card').first().waitFor({ state: 'detached' })
    await until((s) => s.lesson.way === 'self' && !s.lesson.checking, '没有切到自己画')
    await page.getByRole('button', { name: /^限流电阻/ }).click()
    await text(content.rounds[4].task)
    await t.both('self')
    await click('一起画')
    await until((s) => s.lesson.way === 'together' && s.lesson.completed.length === 3, '进度变了')
    await click('稍后再学').catch(() => {})

    // 画失败要说明白，图保持原样。
    const parts = (await t.drawn()).parts.length
    await t.env({ XINDONG_FAKE_DRAW_ERROR: '1' })
    await click('帮我画这步')
    await page.getByRole('alert').first().waitFor()
    await t.both('failed')
    assert.equal((await t.drawn()).parts.length, parts)
    await t.env({ XINDONG_FAKE_DRAW_ERROR: '' })
    await click('AI 帮我画')
    await until((s) => s.lesson.busy?.drawing, '没有开始自动画')
    await click('停止')
    await until((s) => !s.lesson.busy, '没有停下')
    assert.ok(!(await t.read()).lesson.current.finished)
    const { undo, completed } = (await t.read()).lesson
    await click(`撤销「${undo.title}」`)
    await until((s) => !s.lesson.busy && s.lesson.completed.length === completed.length - 1, '没有撤销')
    await t.close()

    // 重新打开：告诉用户上次画到哪里，第一次写入前先确认工程。
    const again = await open(data, { XINDONG_FAKE_CIRCUIT: JSON.stringify(only('U1')) })
    await again.text('上次画到')
    await again.both('resume')
    await again.click('接着画')
    await again.text('另一个工程')
    await again.click('改用这个工程')
    await again.until((s) => s.lesson.current.round && !s.lesson.mismatch, '没有换工程')
    await again.click('稍后再学').catch(() => {})
    await again.click('帮我画这步')
    await again.text('我要画进工程')
    await again.both('confirm')
    await again.click('先不画')
    assert.equal((await again.drawn()).parts.length, 1)
    await again.click('帮我画这步')
    await again.click('可以，画吧')
    await again.until((s) => s.lesson.undo, '确认后没有画')
    await again.close()
  },

  // 自己画：检查、问题标号、定位、修好后复查，用户画的线先问再换。
  async self(data) {
    const t = await open(data, { XINDONG_FAKE_CIRCUIT: JSON.stringify(blank) })
    const { page, click, text, until } = t
    await page.getByText('我自己画', { exact: true }).click()
    await click('看看方案')
    await page.getByText('当前工程').click()
    await click('开始画')
    await until((s) => s.lesson.current?.free, '没有进入自己画')
    assert.equal(await page.locator('.part-card').count(), 0)
    await t.circuit(only('U1', 'J2', 'R2'))
    await click('帮我看看')
    await page.getByRole('button', { name: '下载口 已画对' }).waitFor()

    const faults = structuredClone(fixture.raw)
    const p = faults.pages[0]
    p.wires.push({
      primitiveId: 'mine',
      net: null,
      points: [
        [465, 395],
        [980, 592],
      ],
    })
    await t.circuit(faults)
    await click('帮我看看')
    await page.getByRole('button', { name: /^限流电阻 有问题/ }).click()
    await page.locator('.line.fault').first().waitFor()
    await t.both('problem')
    await click('帮我画这步')
    await text('得先换掉图上的')
    await t.both('replace')
    await click('先不画')
    assert.ok((await t.drawn()).wires.some((w) => w.primitiveId === 'mine'))

    await t.circuit(fixture.raw)
    await click('帮我看看')
    await page.getByRole('button', { name: '限流电阻 已画对' }).waitFor()
    await page.getByRole('button', { name: '在嘉立创里看 D1' }).click()
    const d1 = fixture.raw.pages[0].parts.find((v) => v.designator === 'D1').primitiveId
    await until(
      async () => JSON.parse(await t.get('XINDONG_FAKE_LOCATE')).primitiveIds[0] === d1,
      '没有定位',
    )

    // 整图检查：只有检查通过才算完成。
    const drc = [{ type: 'error', rule: 'OVERLAP', primitives: [] }]
    await t.circuit(fixture.raw, drc)
    await click('检查整张图')
    await until((s) => s.lesson.current.step === 6, '问题没有列出来')
    await t.both('fixes')
    assert.equal(await page.locator('.completion').count(), 0)
    await click('考考我')
    await page.locator('.part-card').first().click()
    await page.locator('.dock .primary').click()
    await t.circuit(fixture.raw)
    await click('改好了，再查一次')
    await text('点灯板画完了，检查通过')
    await t.close()
  },

  // 设置、聊天和密钥。
  async settings(data) {
    let t = await open(data)
    for (const [status, label, detail] of [
      ['orange', '嘉立创未保存 · 点灯板', '按 Ctrl+S'],
      ['red', '嘉立创未连接', '需要嘉立创EDA'],
      ['green', '嘉立创已连接 · 点灯板', '版本'],
    ]) {
      await t.env({ XINDONG_FAKE_STATUS: status })
      await t.click(label)
      await t.text(detail)
      await t.click(label)
    }
    await t.click('设置')
    const chosen = {
      自动检查间隔: '120',
      讲解深度: 'advanced',
      主题: 'light',
      提问频率: 'off',
      动画强度: 'off',
    }
    for (const [name, value] of Object.entries(chosen)) await t.page.getByLabel(name).selectOption(value)
    await t.until((s) => s.settings.motion === 'off' && s.settings.theme === 'light', '设置没有保存')
    await t.close()
    t = await open(data)
    const { page, click, text, until } = t
    await click('设置')
    for (const [name, value] of Object.entries(chosen))
      assert.equal(await page.getByLabel(name).inputValue(), value)
    await t.both('settings')
    await click('返回')
    await page.getByText('一起画', { exact: true }).click()
    await click('看看方案')
    await click('开始画')
    await page.locator('.dock').getByRole('button', { name: '帮我画这步' }).waitFor()
    assert.equal(await page.locator('.part-card').count(), 0, '关闭提问后不弹题')
    await click('帮我画这步')
    await page.getByRole('button', { name: '下一步' }).waitFor()
    // 短淡入结束后，不再有任何动画。
    await until(
      () => page.evaluate(() => document.getAnimations().every((a) => a.playState !== 'running')),
      '关闭动画后仍有动画',
    )
    await t.save({ motion: 'full' })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.locator('main[data-motion=off]').waitFor()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.locator('main[data-motion=full]').waitFor()

    const chat = page.getByLabel('问小芯')
    const panel = page.getByRole('region', { name: '和小芯聊天' })
    const last = panel.locator('.exchange').last()
    const ask = async (value) => {
      await chat.fill(value)
      await chat.press('Enter')
    }
    const ai = (value) => t.env({ XINDONG_FAKE_AI: JSON.stringify(value) })
    await ask('限流电阻是干嘛的？')
    await last.getByText(reply.reply).waitFor()
    await ai({ ...reply, reply: '阻值越大，灯越暗。' })
    await ask('那换大一点呢？')
    await last.getByText('阻值越大，灯越暗。').waitFor()
    assert.equal(JSON.parse(await t.get('XINDONG_LAST_ASK')).history.length, 1)
    await t.both('chat')
    await ai({ ...reply, reply: '先看芯片上的字母，再核对每一位数字，慢慢来不着急。', delay: 60 })
    await chat.fill('在哪里找型号？')
    await chat.dispatchEvent('compositionstart')
    await chat.press('Enter')
    assert.equal(await chat.inputValue(), '在哪里找型号？')
    await chat.dispatchEvent('compositionend')
    await chat.press('Enter')
    await last.getByText(/^先看芯片/).waitFor()
    await click('停止')
    await last.getByText('已停止').waitFor()
    await ai({ reason: 'auth' })
    await ask('还在吗？')
    const login = 'Codex 还没登录。请打开 Codex 登录 ChatGPT 账号，再点「测试连接」'
    await last.getByText(`小芯掉线了，${login}`).waitFor()
    await click('去设置')
    await page.getByRole('option', { name: 'Codex', exact: true }).waitFor({ state: 'attached' })
    await click('测试连接')
    await page.locator('.ai-settings [role=status]').getByText(login).waitFor()
    await page.getByLabel('小芯的 AI 来源').selectOption('claude')
    const key = 'fake-m4-key-12345678'
    const field = page.getByLabel('密钥', { exact: true })
    assert.equal(await field.getAttribute('type'), 'password')
    await field.fill(key)
    await click('保存密钥')
    await page.getByText('已保存密钥', { exact: true }).waitFor()
    assert.ok(!JSON.stringify(await t.read()).includes(key))
    assert.ok(!(await page.content()).includes(key))
    for (const file of ['settings.json', 'keys.json', 'lesson.json'])
      assert.ok(!(await readFile(join(data, file), 'utf8')).includes(key))
    await ai(reply)
    await click('测试连接')
    await text('连接正常，边界测试 4/4 通过')
    await click('清除密钥')
    await page.getByText('已保存密钥', { exact: true }).waitFor({ state: 'hidden' })
    await until((s) => !s.hasKey, '密钥没有清除')
    await click('返回')
    await page.keyboard.press('Escape')

    // 展开后画布占大头。
    await click('展开')
    await page.locator('main[data-expanded]').waitFor()
    await page.waitForTimeout(400)
    const [stage, dock] = await page.evaluate(() =>
      ['.stage', '.dock'].map((s) => document.querySelector(s).getBoundingClientRect().width),
    )
    assert.ok(stage > dock, '展开后画布应当更大')
    await page.screenshot({ path: '.artifacts/v9-expanded.png' })
    await t.close()

    // 0.8.0 的存档能接着用，并留有备份。
    const old = {
      free: false,
      work: [],
      report: null,
      step: 3,
      round: 1,
      phase: 'intent',
      choices: [],
      opened: [],
      scanned: false,
      intent: '',
      answer: null,
      hints: 0,
      demo: false,
      token: 0,
      count: 0,
      problem: '',
      message: '',
      quiet: false,
      mode: 'independent',
      completed: ['independent'],
      mistakes: [],
      firstCorrect: [],
    }
    await writeFile(
      join(data, 'lesson.json'),
      JSON.stringify({ version: 2, projectId: 'fake', projectName: '点灯板', state: old }),
    )
    t = await open(data, { XINDONG_FAKE_CIRCUIT: JSON.stringify(only('U1')) })
    await t.text('上次画到「接电源」')
    await t.click('接着画')
    await t.until((s) => s.lesson.current?.round?.goal === 'power', '旧存档没有接上')
    JSON.parse(await readFile(join(data, 'lesson.v2.json'), 'utf8'))
    await t.close()
  },
}

const chosen = process.argv.slice(2)
const results = await Promise.allSettled(
  Object.entries(flows)
    .filter(([name]) => !chosen.length || chosen.includes(name))
    .map(async ([name, run]) => {
      const data = await mkdtemp(join(tmpdir(), `xindong-${name}-`))
      const at = Date.now()
      try {
        await run(data)
        console.log(`${name} 通过，${Math.round((Date.now() - at) / 1000)} 秒`)
      } catch (error) {
        console.error(`${name} 失败`, error)
        throw error
      } finally {
        await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {})
      }
    }),
)
process.exit(results.some((r) => r.status === 'rejected') ? 1 : 0)
