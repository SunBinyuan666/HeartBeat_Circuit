import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import content from '../../backend/content/lesson1.json' with { type: 'json' }
import pcbContent from '../../backend/content/lesson1-pcb.json' with { type: 'json' }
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

// 参考板比第一课多 C4、C5，这里只留课程的 10 个元件。
const lamp = only('U1', 'C1', 'C2', 'C3', 'C6', 'R1', 'R2', 'D1', 'SW1', 'J2')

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
      XINDONG_FAKE_STORED: '',
      XINDONG_FAKE_PCB_NONEMPTY: '',
      XINDONG_FAKE_PCB_ROUTE_FAIL: '',
      XINDONG_FAKE_PCB_DRC: '',
      XINDONG_FAKE_ORDER_UNDEFINED: '',
      XINDONG_FAKE_EXPORT: '',
      XINDONG_FAKE_ORDER_CN: '',
      XINDONG_FAKE_EXTERNAL: '',
      XINDONG_FAKE_FOLDER: '',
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
  // 打开先问想做什么板，第一课从「看一个例子」进去。
  const example = page.getByRole('button', { name: '看一个例子', exact: true })
  if (!extra.XINDONG_CUSTOM && (await example.isVisible())) await example.click()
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
    async until(check, message, limit = 15000) {
      const at = Date.now()
      while (!(await check(await t.read()))) {
        assert.ok(Date.now() - at < limit, `${message} ${JSON.stringify((await t.read()).lesson.error)}`)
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
    // 电路板的每个画面都要看得见主按钮。寄到哪里是并列的两个选择，没有主次。
    async pcbLook(name) {
      await t.both(name)
      const main = page.locator('.foot').locator('button.primary, button.route')
      assert.ok(await main.first().isVisible(), `${name} 没有主按钮`)
    },
    pcb: async () => (await t.read()).lesson.pcb,
    issue: async () =>
      page
        .locator('.dock')
        .getByText((await t.pcb()).issues[0].title)
        .first()
        .waitFor(),
    // 没做成的时候小芯不能笑。
    sad: () => page.locator('.dock .face.sad').waitFor(),
    done: async () => (await t.pcb()).steps.filter((s) => s.done).map((s) => s.id),
    // 导出、上传资料、打开网页、打开文件夹，没点过就都是空的。
    calls: () =>
      Promise.all(['EXPORT', 'ORDER_CN', 'EXTERNAL', 'FOLDER'].map((n) => t.get(`XINDONG_FAKE_${n}`))),
    // 图已经画好，走到整图检查通过。
    async drawnBoard() {
      await t.save({ ai: 'off' })
      await page.getByText('我自己画', { exact: true }).click()
      await t.click('看看方案')
      await page.getByText('当前工程').click()
      await t.click('开始画')
      await t.click('检查整张图')
      await t.text('点灯板画完了，检查通过')
    },
    async made(step) {
      await t.until(
        (s) => !s.lesson.busy && s.lesson.pcb.steps.find((v) => v.id === step).done,
        `${step} 没有做完`,
      )
    },
    async close() {
      assert.deepEqual(errors, [])
      await app.close()
    },
  }
  return t
}

const none = ['', '', '', '']
const flows = {
  // 核心回归：AI 帮我画，一题不答也能从白纸做到能下单的电路板，嘉立创的视野跟着走。
  async auto(data) {
    const t = await open(data, { XINDONG_FAKE_DRAW_MS: '350' })
    const { page, button, click, text, until } = t
    await t.save({ ai: 'off' })
    await t.both('start')
    await page.getByLabel('想做什么板').fill('ESP32 点灯')
    await page.keyboard.press('Enter')
    await text('我还画不了')
    await page.getByLabel('想做什么板').fill('我想做一个 STM32 点灯板')
    await page.keyboard.press('Enter')
    await text('点灯板方案，10 个元件')
    await page.getByText('新建工程「第一课点灯板」').waitFor()
    await page.getByText('当前工程').getByText('点灯板', { exact: true }).waitFor()
    assert.ok(await page.getByLabel('新建工程「第一课点灯板」').isChecked())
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
    const groups = new Map()
    let paused = false
    let halted = false
    await until(
      async (s) => {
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
        const { pcb } = s.lesson
        if (pcb?.working?.group) groups.set(pcb.working.group, await t.get('XINDONG_FAKE_VIEW'))
        if (!halted && pcb?.working?.group === 'reset') {
          halted = true
          await click('暂停')
          await until((v) => v.lesson.paused && !v.lesson.busy, '做电路板时没有暂停')
          await t.pcbLook('pcb-paused')
          await button('撤销「摆元件」').waitFor()
          assert.equal(await page.getByRole('button', { name: /^撤销/ }).count(), 1, '暂停时能撤原理图')
          await click('继续画')
        }
        return current?.finished && pcb?.step === 'order' && !busy
      },
      '没有做完',
      40000,
    )
    assert.ok(paused && views.size >= 6, `嘉立创视野只变了 ${views.size} 次`)
    assert.ok(halted && groups.size === 6, `只摆了 ${[...groups.keys()]}`)
    assert.ok(new Set(groups.values()).size >= 5, '摆元件时视野没有跟着走')
    const done = await t.read()
    assert.deepEqual(await t.done(), ['board', 'place', 'route', 'pour', 'check'])
    assert.equal(done.lesson.pcb.files, null)
    assert.equal(done.lesson.pcb.ordered, null)
    assert.deepEqual(await t.calls(), none, '没点就导出或下单了')
    await button('生成生产文件').waitFor()
    await t.pcbLook('pcb-auto')
    await button('撤销「铺铜」').waitFor()
    assert.equal(await page.getByRole('button', { name: /^撤销/ }).count(), 1, '下单页能撤原理图')
    assert.deepEqual(await t.calls(), none, '停着的时候导出或下单了')
    await click('看原理图')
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
    await page
      .locator('.dock')
      .getByRole('button', { name: /学习档案$/ })
      .click()
    await text('答错过的题')
    await t.both('archive')
    await page.getByRole('tab', { name: '检查报告' }).click()
    await text('0 处问题')
    await click('返回')
    // 板子上有东西时只能撤电路板，撤空了才轮到原理图。
    const all = page.getByRole('button', { name: /^撤销刚才自动画的全部/ })
    assert.equal(await all.count(), 0, '板子还在就能撤原理图')
    for (let last = await t.pcb(); last.undo; last = await t.pcb()) {
      const { step } = last.undo
      await click(`撤销「${pcbContent.steps[step].title}」`)
      await until((s) => !s.lesson.busy && s.lesson.pcb.undo?.step !== step, `${step} 没有撤销`)
      assert.ok((await t.read()).lesson.current.finished, '撤电路板时动了原理图')
    }
    assert.equal((await t.pcb()).board.parts.length, 0, '电路板没有撤空')
    assert.equal(await all.count(), 0, '电路板页上出现了撤原理图')
    await click('看原理图')
    await click(`撤销刚才自动画的全部 ${(await t.read()).lesson.undo.count} 步`)
    await until((s) => s.lesson.current && !s.lesson.current.finished && !s.lesson.busy, '没有撤销')
    await t.close()
  },

  // 一句话定制整板：说完就画，边画边讲，随时能问、能改、能停，超出范围的不画。
  async custom(data) {
    let t = await open(data, { XINDONG_CUSTOM: '1' })
    const { page, button, click, text, env, get } = t
    const custom = async () => (await t.read()).custom
    const until = (check, message, limit = 20000) =>
      t.until(async (s) => check(s.custom), message, limit)
    const want = page.getByLabel('想做什么板')
    const say = async (value) => {
      await page.getByLabel('问小芯，或者说想改什么').fill(value)
      await click('发送')
    }
    await t.both('custom-home')
    await t.save({ ai: 'off' })
    await want.fill('光敏电阻自动路灯')
    assert.ok(await button('开始画').isDisabled(), '没接 AI 也能开始')
    await text('要先接上 AI')
    await t.save({ ai: 'codex' })

    await want.fill('帮我做 220V 市电调光灯')
    await click('开始画')
    await until((c) => c.status === 'failed', '市电需求没有被拒绝')
    await text('触电危险')
    await t.look('custom-refused-dark')

    await want.fill('')
    await click('光敏电阻自动路灯')
    await click('开始画')
    await until((c) => c.stage === 'parts', '没有开始选件')
    await page.locator('.block').nth(3).waitFor()
    await t.look('custom-parts-dark')
    await until((c) => c.stage === 'draw' && c.focus.block, '没有画原理图')
    await page.locator('.circuit .part').first().waitFor()
    await t.look('custom-draw-dark')
    // 画的时候也能问，不打断画图。
    await say('光敏电阻怎么知道天黑了？')
    await text('天越黑电压越高')
    assert.equal((await custom()).status, 'running')
    await until((c) => c.stage === 'place' && c.focus.block, '没有摆元件')
    await page.locator('.stage .pcb').waitFor()
    await t.look('custom-place-dark')
    await until((c) => c.status === 'done', '没有做完')
    assert.equal((await custom()).checked, true)
    assert.deepEqual(await t.calls(), none, '没点就导出或下单了')
    assert.equal(await page.locator('.part-card').count(), 0, '定制板子时弹了题目')
    await t.both('custom-done')
    await page.getByRole('button', { name: /^布局体检/ }).click()
    await text('不影响导出和下单')
    await t.both('custom-review')
    await click('收起体检')

    // 做完后一块一块讲，电路和电路板可以来回看。
    await click('一块一块讲给我听')
    await text('LDR1 是这一块的主角')
    await click('看电路')
    await page.locator('.circuit .current').first().waitFor({ state: 'attached' })
    await t.both('custom-story')
    await click('接着讲「判断」')
    await text('U1 是这一块的主角')
    await click('看整块')
    await page.locator('.block').nth(3).waitFor()
    await click('19 个元件').catch(() => page.getByRole('button', { name: /个元件$/ }).click())
    await page.locator('.bom').waitFor()
    await page.getByRole('button', { name: /^J2 / }).click()
    await text('立创编号')
    await t.both('custom-part')
    await click('收起清单')

    // 成本：自己焊和工厂贴片分开算，点了才打开商城。
    await page.getByRole('button', { name: /^大概 ¥/ }).click()
    await text('合计')
    const hand = (await custom()).cost
    assert.equal(hand.assembly, 0)
    await t.both('custom-cost')
    await click('工厂贴片')
    await until((c) => c.cost.make === 'factory' && c.cost.assembly > 0, '没有改算贴片费')
    await click('自己焊')
    assert.equal(await get('XINDONG_FAKE_EXTERNAL'), '', '没点就打开了商城')
    await click('到立创商城看准确价格')
    await until((c) => /下单页/.test(c.message), '没有打开立创商城')
    assert.match(await get('XINDONG_FAKE_EXTERNAL'), /szlcsc\.com/)
    await env({ XINDONG_FAKE_EXTERNAL: '' })
    await click('收起价格')
    await click('看电路板')

    // 印自己的字：先在图上预览，点了才写进板子，能换面、换图、擦掉。
    await click('印上自己的字')
    await page.locator('.prints.draft text').first().waitFor()
    assert.equal((await custom()).printed, false, '没点就印上去了')
    await page.getByLabel('印什么字').fill('小明 V1.0 😀')
    await text('表情印不出来')
    assert.ok(await button('印上去').isDisabled())
    await page.getByLabel('印什么字').fill('小明 V1.0')
    await click('爱心')
    await until((c) => c.print?.wish.text === '小明 V1.0' && c.print.view?.stamps.length, '没有预览图案')
    await t.both('custom-print')
    const dots = await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 300
      c.height = 200
      const g = c.getContext('2d')
      g.fillStyle = '#fff'
      g.fillRect(0, 0, 300, 200)
      g.fillStyle = '#123'
      g.fillRect(60, 40, 120, 120)
      return c.toDataURL('image/png').split(',')[1]
    })
    const upload = (name, buffer) =>
      page.getByLabel('选图片').setInputFiles({ name, mimeType: 'image/png', buffer })
    await upload('坏.png', Buffer.from('not an image'))
    await text('这张图打不开')
    await upload('标志.png', Buffer.from(dots, 'base64'))
    await until((c) => c.print?.wish.picture?.h === 80 && c.print.view, '没有读进图片')
    assert.equal((await custom()).print.wish.picture.w, 120)
    await page.getByRole('group', { name: '印在哪一面' }).getByRole('button', { name: '背面' }).click()
    await until((c) => c.print?.view?.side === 'back', '没有换到背面')
    await t.both('custom-print-back')
    await click('印上去')
    await until((c) => c.printed && c.checked, '没有印上去')
    await text('印好了')
    await t.look('custom-printed-dark')
    await click('改板上的字')
    await click('擦掉')
    await until((c) => !c.printed && c.checked, '没有擦掉')
    await click('印上自己的字')
    await page.getByLabel('印什么字').fill('小明 V2.0')
    await until((c) => c.print?.wish.text === '小明 V2.0' && c.print.view, '没有重新预览')
    await click('印上去')
    await until((c) => c.printed && c.checked, '没有再印上去')

    // 用户在嘉立创里拖了元件，面板跟着动，检查作废。
    const x = async () => (await custom()).board.parts.find((p) => p.ref === 'C1').x
    const before = await x()
    await env({ XINDONG_FAKE_BOARD_DRAG: JSON.stringify({ ref: 'C1', dx: 20 }) })
    await until((c) => !c.checked, '拖动后检查没有作废')
    assert.notEqual(await x(), before)
    await env({ XINDONG_FAKE_BOARD_DRAG: JSON.stringify({ ref: 'C1', dx: -20 }) })
    await page.waitForTimeout(300)
    await click('重新检查')
    await until((c) => c.checked, '重新检查没有通过')

    await click('导出生产文件')
    await button('寄到国内').waitFor()
    await t.both('custom-files')
    // 选板子做成什么样，图上的颜色和价格跟着变，不用重新导出。
    const cheap = (await custom()).cost.total
    await page.getByText('板子做成什么样').click()
    await click('蓝色')
    await page.locator('.stage .pcb[data-color=blue]').waitFor()
    await click('沉金')
    await click('10 块')
    await until((c) => c.plate.count === 10 && c.plate.finish === 'gold', '没有记下选择')
    assert.ok((await custom()).cost.total > cheap && (await custom()).files, '价格没变或者文件没了')
    await t.both('custom-plate')
    await click('白色')
    await page.locator('.stage .pcb[data-color=white]').waitFor()
    await t.look('custom-plate-white-dark')
    await click('蓝色')
    await click('寄到海外')
    assert.equal(await get('XINDONG_FAKE_EXTERNAL'), '', '没确认就打开了网页')
    await click('打开下单网页')
    await until((c) => c.ordered === 'global', '没有打开下单网页')
    assert.match(await get('XINDONG_FAKE_EXTERNAL'), /^https:\/\/cart\.jlcpcb\.com/)
    await page.getByRole('checkbox', { name: /PCB Color/ }).check()
    await text('1/10')
    assert.match(await page.locator('.fill').innerText(), /Blue[\s\S]*ENIG[\s\S]*Tented/)
    await t.both('custom-checklist')

    // 点一下换成另一种接口，另建工程重画，检查照样要过。
    await page.getByRole('button', { name: /个元件$/ }).click()
    await page.getByRole('button', { name: /^J1 / }).click()
    const old = (await custom()).plan.parts.find((p) => p.ref === 'J1')
    await page.getByRole('button', { name: `J1 换成 ${old.options[0].lcsc}` }).click()
    await until((c) => c.status === 'running', '没有开始换')
    await until((c) => c.status === 'done', '没有换完')
    assert.equal((await custom()).plan.parts.find((p) => p.ref === 'J1').lcsc, old.options[0].lcsc)
    assert.match((await custom()).changes, /换料 J1/)
    assert.ok((await custom()).printed, '换元件后字没有重新印上')

    // 说一句就能改，改完重新检查。旧的那版留在原来的工程里。
    await env({ XINDONG_FAKE_CHANGE: '供电改成 12V', XINDONG_FAKE_SAY: '可以，稳压要换一下。' })
    await say('我想改成 12V 供电')
    await until((c) => c.status === 'running', '没有开始改')
    await until((c) => c.status === 'done', '没有改完')
    await text('这次改动')
    assert.ok((await custom()).plan.assumptions.includes('供电改成 12V'))
    await env({ XINDONG_FAKE_CHANGE: '' })
    await t.close()

    // 重新打开还在，也能另做一块；画到一半能停。
    t = await open(data, { XINDONG_CUSTOM: '1' })
    await t.text('光敏自动路灯')
    await t.click('做一块新板')
    await t.page.getByLabel('想做什么板').fill('光敏电阻自动路灯')
    await t.click('开始画')
    await t.until((s) => s.custom.stage === 'draw', '没有开始画')
    await t.click('停止')
    await t.until((s) => s.custom.status === 'stopped', '没有停下')
    await t.text('已停下')
    await t.both('custom-stopped')
    await t.click('做一块新板')
    await t.click('看一个例子')
    await t.text('这块板，想怎么画')
    await t.click('定制整块板')
    await t.text('想做一块什么板')
    await t.close()
  },

  // 选不到元件不算失败：停下来问，选了做法接着做；认不准的地方看过才能导出。
  async rescue(data) {
    const t = await open(data, {
      XINDONG_CUSTOM: '1',
      XINDONG_FAKE_STUCK: '1',
      XINDONG_FAKE_CONFIRM: '1',
      XINDONG_FAKE_OPEN_FAIL: '1',
    })
    const { page, button, click, text } = t
    const custom = async () => (await t.read()).custom
    const until = (check, message) => t.until(async (s) => check(s.custom), message, 20000)
    await t.save({ ai: 'codex' })
    const wish = page.getByLabel('想做什么板')
    await wish.fill('光敏电阻自动路灯')
    await click('开始画')
    await text('没把新工程打开')
    // 工程打不开时方案已经定好，都留着，从这里接着做。
    await click('接着做')
    await until((c) => c.stuck?.asks.length, '没有停下来问')
    await text('没有合适的 U1（比较光线强弱）')
    await text('其他元件都选好了')
    await button('去掉这部分功能').waitFor()
    await page.getByPlaceholder('用哪个型号，或者想怎么改').waitFor()
    await t.both('custom-stuck')
    await click('换个做法')
    await until((c) => c.status === 'done', '没有接着做完')
    await text('U1 换成同样引脚的 LM393')
    await text('有 1 处要你看一眼')
    assert.ok(await button('先确认上面 1 处').isDisabled(), '没确认也能导出')
    await t.both('custom-confirm')
    await page.getByLabel(/^C4 的资料没写/).click()
    await text('都看过了')
    await t.look('custom-confirmed-dark')
    await click('导出生产文件')
    await until((c) => c.files, '确认后没有导出')
    assert.equal((await custom()).confirm[0].ok, true)
    await t.close()
  },

  // 起名字、选四层；再把板子放大，只重做电路板，还在同一个工程里。
  async layers(data) {
    const t = await open(data, {
      XINDONG_CUSTOM: '1',
      XINDONG_FAKE_BOARD: '{"layers":null,"size":"bigger"}',
    })
    const { page, button, click, text } = t
    const custom = async () => (await t.read()).custom
    const until = (check, message) => t.until(async (s) => check(s.custom), message, 20000)
    await t.save({ ai: 'codex' })
    await page.getByLabel('想做什么板').fill('光敏电阻自动路灯')
    await page.getByLabel('工程名字').fill('校门口的灯')
    await page
      .getByRole('group', { name: '最多用多少个元件？' })
      .getByRole('button', { name: '100' })
      .click()
    await click('四层')
    await t.look('layers-form-dark')
    await click('开始画')
    await until((c) => c.status === 'done', '四层板没有做完')
    assert.equal((await custom()).board.layers, 4)
    for (const name of ['地层', '电源层']) {
      await click(name)
      await t.look(`layers-${name === '地层' ? 'ground' : 'power'}-light`)
    }
    const before = (await custom()).board.width
    await page.getByLabel('问小芯，或者说想改什么').fill('板子大一点')
    await click('发送')
    await until((c) => c.status === 'running', '没有开始重做电路板')
    await until((c) => c.status === 'done', '重做电路板没有完成')
    assert.ok((await custom()).board.width > before, '板子没有变大')
    assert.ok(await button('导出生产文件').isEnabled())
    await text('检查通过')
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

  // 一起做电路板：六步逐个做，能撤销重做，下单前要再确认。
  async board(data) {
    const t = await open(data, {
      XINDONG_FAKE_CIRCUIT: JSON.stringify(lamp),
      XINDONG_FAKE_PCB_MS: '300',
    })
    const { page, button, click, text, until } = t
    await t.drawnBoard()
    await click('接着做成电路板')
    await click('一起画')
    await until((s) => s.lesson.way === 'together' && !s.lesson.busy, '没有切到一起画')
    await t.pcbLook('pcb-board')
    assert.equal((await t.pcb()).board?.parts.length ?? 0, 0, '没点就开始写了')
    await click('帮我做这步')
    await text('嘉立创会自己把工程存盘')
    await t.pcbLook('pcb-store')
    assert.equal(await t.get('XINDONG_FAKE_STORED'), '', '没同意就存盘了')
    await click('可以存盘')
    await t.made('board')
    const start = (await t.pcb()).board
    assert.equal(start.parts.length, 10)
    assert.equal(start.holes.length, 4)
    assert.ok(start.outline && start.rats.length > 0)
    await click('下一步')

    await button('帮我做这步').waitFor()
    await t.pcbLook('pcb-place')
    await click('为什么这样做')
    await page.getByLabel('拖动电容的距离').fill('12')
    await page.locator('.stage .signal.bad').waitFor()
    await t.pcbLook('pcb-why')
    await click('明白了')
    // 逐组摆放：每组报出位号，面板上的元件和嘉立创的视野一起动。
    const spots = (b) => JSON.stringify(b.parts.map((p) => [p.ref, p.x, p.y, p.rot]))
    async function place() {
      const seen = new Map()
      const moved = new Set()
      await click('帮我做这步')
      await until(async (s) => {
        const { busy, pcb } = s.lesson
        if (pcb.working?.group) {
          seen.set(pcb.working.group, pcb.working.refs)
          moved.add(spots(pcb.board))
        }
        return !busy && pcb.steps[1].done
      }, '没有摆完')
      assert.deepEqual([...seen.keys()], ['mcu', 'decoupling', 'swd', 'reset', 'led', 'boot0'])
      assert.equal([...seen.values()].flat().length, 10)
      assert.ok(moved.size >= 5, `摆放过程只看到 ${moved.size} 个画面`)
      return spots((await t.pcb()).board)
    }
    const placed = await place()
    await click('撤销「摆元件」')
    await until((s) => !s.lesson.busy && !s.lesson.pcb.steps[1].done, '没有撤销')
    assert.equal(spots((await t.pcb()).board), spots(start), '撤销后元件没有回到原位')
    assert.deepEqual(await t.done(), ['board'])
    assert.equal(await place(), placed)

    // 在嘉立创里拖动再转一下 D1，面板上的同一个元件滑过去，飞线跟着变，挪回来又对得上。
    const where = async () => (await page.locator('.pcb [data-ref=D1] .shell').boundingBox()).y
    const lines = () =>
      page.locator('.pcb .rat').evaluateAll((all) => all.map((el) => getComputedStyle(el).d).join())
    await page.waitForTimeout(700)
    const [home, wires] = [await where(), await lines()]
    await t.env({ XINDONG_FAKE_DRAG: JSON.stringify({ ref: 'D1', dy: -120, turn: 90 }) })
    await until((s) => spots(s.lesson.pcb.board) !== placed, '面板没有跟着动')
    const path = []
    for (let i = 0; i < 12; i++) {
      path.push(await where())
      await page.waitForTimeout(40)
    }
    await page.waitForTimeout(300)
    const end = await where()
    assert.ok(end > home + 10, `D1 没有往下移 ${home} ${end}`)
    assert.ok(new Set(path.map(Math.round)).size >= 4, `D1 是跳过去的 ${path}`)
    assert.notEqual(await lines(), wires, '飞线没有跟着变')
    assert.equal(await page.locator('.pcb .rat.fresh').count(), 0, '飞线是重新出现的')
    await t.both('pcb-drag')
    await t.env({ XINDONG_FAKE_DRAG: JSON.stringify({ ref: 'D1', dy: 120, turn: -90 }) })
    await until((s) => spots(s.lesson.pcb.board) === placed, '没有跟着挪回来')
    await click('下一步')

    await t.pcbLook('pcb-route')
    await click('帮我做这步')
    await t.made('route')
    const { board } = await t.pcb()
    assert.ok(board.tracks.length > 0 && board.rats.length === 0)
    await page.getByRole('button', { name: '背面', exact: true }).click()
    await page.locator('.pcb .copper.l1:not(.off)').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: '两面', exact: true }).click()
    await click('下一步')
    await t.pcbLook('pcb-pour')
    await click('帮我做这步')
    await t.made('pour')
    assert.deepEqual((await t.pcb()).board.pours.map((p) => `${p.net}${p.layer}`).sort(), [
      'GND1',
      'GND2',
    ])
    await click('下一步')
    await button('开始检查').waitFor()
    await t.pcbLook('pcb-check')
    await click('开始检查')
    await t.made('check')
    const { measures } = await t.pcb()
    assert.equal(measures.decoupling.length, 3)
    assert.ok(measures.decoupling.every((d) => d.mm <= 3) && measures.power >= 0.5)
    await text('去耦电容离电源脚')
    await t.pcbLook('pcb-passed')
    await click('去下单')

    assert.deepEqual(await t.calls(), none)
    await click('生成生产文件')
    await button('寄到国内').waitFor()
    const files = await page.locator('.order > ul li').allInnerTexts()
    assert.deepEqual(
      files.map((v) => v.trim()),
      ['Gerber.zip', 'BOM.csv', '坐标.csv'],
    )
    assert.deepEqual((await t.calls()).slice(1), none.slice(1), '导出时就下单了')
    await t.pcbLook('pcb-order')
    for (const [where, says] of [
      ['寄到国内', '传到嘉立创'],
      ['寄到海外', 'JLCPCB'],
    ]) {
      await click(where)
      await text(says)
      await t.pcbLook(where === '寄到国内' ? 'pcb-cn' : 'pcb-global')
      assert.deepEqual((await t.calls()).slice(1), none.slice(1), `${where}没确认就触发了`)
      await click('再想想')
      await button(where).waitFor()
      assert.deepEqual((await t.calls()).slice(1), none.slice(1), `${where}取消后仍触发了`)
    }
    await click('寄到海外')
    await click('打开下单网页')
    await until((s) => s.lesson.pcb.ordered === 'global' && !s.lesson.busy, '没有打开海外下单')
    const [, uploaded, url, folder] = await t.calls()
    assert.equal(uploaded, '', '寄到海外不该上传资料')
    assert.equal(url, 'https://cart.jlcpcb.com/quote')
    assert.match(folder, /Gerber\.zip$/)
    await t.pcbLook('pcb-ordered')
    await click('寄到国内')
    await click('打开下单网页')
    await until((s) => s.lesson.pcb.ordered === 'cn' && !s.lesson.busy, '没有打开国内下单')
    assert.equal(new URL(await t.get('XINDONG_FAKE_EXTERNAL')).hostname, 'www.jlc.com')
    await t.pcbLook('pcb-ordered-cn')
    await t.close()
  },

  // 自己做电路板：只检查不代做，点了「帮我做这步」才动手。
  async mine(data) {
    const t = await open(data, { XINDONG_FAKE_CIRCUIT: JSON.stringify(lamp) })
    const { page, button, click, until } = t
    await t.drawnBoard()
    await click('接着做成电路板')
    const check = async () => {
      await click('帮我看看')
      await until((s) => !s.lesson.busy && s.lesson.pcb.issues.length > 0, '没有指出问题')
      await t.issue()
    }
    const help = async (step) => {
      await click('帮我做这步')
      if (step === 'board') await click('可以存盘')
      await t.made(step)
      assert.equal((await t.read()).lesson.way, 'self', '画法被换掉了')
      await click('下一步')
    }
    // 空板只说一句，不把十个元件挨个数落一遍。
    await click('帮我看看')
    await until((s) => !s.lesson.busy && s.lesson.pcb.issues.length > 0, '没有指出问题')
    await t.text('电路板还是空的，先把元件放过来')
    assert.equal(await page.locator('.fix').count(), 0, '空板列出了一串问题')
    assert.equal((await t.pcb()).board.parts.length, 0, '检查时动了板子')
    await t.pcbLook('pcb-self-board')
    await help('board')

    // 刚导入时元件散在板框外，要指出来，还能在嘉立创里定位。
    await check()
    assert.deepEqual(await t.done(), ['board'])
    const { issues } = await t.pcb()
    assert.ok(issues.some((i) => i.id.startsWith('outside')))
    await page.locator('.pcb .chip.fault').first().waitFor()
    await t.pcbLook('pcb-self-place')
    await page
      .locator('.dock')
      .getByRole('button', { name: /在嘉立创里看/ })
      .first()
      .click()
    const wanted = issues.find((i) => i.refs.length).refs[0]
    await until(
      async () => JSON.parse(await t.get('XINDONG_FAKE_LOCATE')).refs?.[0] === wanted,
      '没有定位到电路板上的元件',
    )
    await help('place')
    await check()
    assert.ok((await t.pcb()).issues.some((i) => i.id.startsWith('rats')))
    await help('route')
    await check()
    assert.deepEqual((await t.pcb()).issues.map((i) => i.id).sort(), ['pour1', 'pour2'])
    await help('pour')
    await click('开始检查')
    await t.made('check')
    await click('去下单')
    await button('生成生产文件').waitFor()
    assert.deepEqual(await t.calls(), none)
    await t.close()

    // 多放了元件就不自动摆，说明白，自己摆完照样能检查。
    const extra = await open(join(data, 'extra'), { XINDONG_FAKE_CIRCUIT: JSON.stringify(fixture.raw) })
    await extra.drawnBoard()
    await extra.click('接着做成电路板')
    await extra.click('一起画')
    await extra.click('帮我做这步')
    await extra.click('可以存盘')
    await extra.made('board')
    await extra.click('下一步')
    await extra.click('帮我做这步')
    await extra.text('暂不支持自动摆放')
    await extra.until((s) => !s.lesson.busy, '没有停下')
    assert.ok(await extra.button('帮我做这步').isDisabled())
    await extra.both('pcb-unsupported')
    await extra.click('我做好了')
    await extra.until((s) => !s.lesson.busy && s.lesson.pcb.issues.length > 0, '没有指出问题')
    await extra.issue()
    await extra.close()
  },

  // 做电路板时的意外：板上已有内容、布线失败、违规、断线、下单没拿到网址，以及重开和旧存档。
  async trouble(data) {
    const t = await open(data, {
      XINDONG_FAKE_CIRCUIT: JSON.stringify(lamp),
      XINDONG_FAKE_PCB_NONEMPTY: '1',
      XINDONG_FAKE_PCB_MS: '300',
    })
    const { button, click, text, until } = t
    await t.drawnBoard()
    await click('接着做成电路板')
    await click('一起画')
    await click('帮我做这步')
    await click('可以存盘')
    await text('这张 PCB 里已经有')
    await t.pcbLook('pcb-ask')
    await click('先不做')
    await until((s) => !s.lesson.asking && !s.lesson.busy, '没有停下')
    const kept = (await t.pcb()).board
    assert.equal(kept.parts.length + kept.holes.length, 0, '选了先不做还是写了')
    await click('帮我做这步')
    await click('可以，做吧')
    await t.made('board')
    await click('下一步')

    // 摆到一半断线，连上后重新核对，接着摆。
    await click('帮我做这步')
    await until((s) => s.lesson.pcb?.working?.group === 'swd', '没有摆到下载口')
    await t.env({ XINDONG_FAKE_STATUS: 'red' })
    await text('我看不到嘉立创了')
    await t.pcbLook('pcb-offline')
    await t.env({ XINDONG_FAKE_STATUS: 'green' })
    await until((s) => s.lesson.pcb && !s.lesson.busy, '没有重新连上')
    assert.deepEqual(await t.done(), ['board'])
    assert.equal((await t.pcb()).step, 'place')
    // 上次有没有写完说不准，板上多了没核对过的内容，可以再问一次。
    async function help(step) {
      await click('帮我做这步')
      await until(
        (s) =>
          s.lesson.asking || (!s.lesson.busy && s.lesson.pcb.steps.some((v) => v.id === step && v.done)),
        `${step} 没有做完`,
      )
      if ((await t.read()).lesson.asking) await click('可以，做吧')
      await t.made(step)
    }
    await help('place')
    await click('下一步')

    await t.env({ XINDONG_FAKE_PCB_ROUTE_FAIL: '1' })
    await click('帮我做这步')
    await text('自动布线未完成')
    await until((s) => !s.lesson.busy, '布线失败后没有停下')
    assert.deepEqual(await t.done(), ['board', 'place'])
    assert.equal((await t.pcb()).board.tracks.length, 0)
    await t.sad()
    await t.pcbLook('pcb-route-failed')
    await t.env({ XINDONG_FAKE_PCB_ROUTE_FAIL: '' })
    await help('route')
    await click('下一步')
    await help('pour')
    await click('下一步')

    await t.env({ XINDONG_FAKE_PCB_DRC: '1' })
    await click('开始检查')
    await until((s) => !s.lesson.busy && s.lesson.pcb.issues.length > 0, '违规没有列出来')
    await t.issue()
    await text('靠得太近')
    assert.ok(!(await t.done()).includes('check'))
    await t.pcbLook('pcb-drc')
    await t.env({ XINDONG_FAKE_PCB_DRC: '' })
    await click('改好了，再查一次')
    await t.made('check')
    await click('去下单')
    await click('生成生产文件')
    await t.env({ XINDONG_FAKE_ORDER_UNDEFINED: '1' })
    await click('寄到国内')
    await click('打开下单网页')
    await text('手工上传 Gerber.zip')
    assert.equal((await t.pcb()).ordered, null)
    assert.equal(await t.get('XINDONG_FAKE_EXTERNAL'), '')
    await button('寄到海外').waitFor()
    await t.sad()
    await t.pcbLook('pcb-no-url')
    await t.close()

    // 模拟的板子只在内存里，重开后是空的。存档写着到了下单，也要按板子的实际情况退回去接着做。
    const again = await open(data, { XINDONG_FAKE_CIRCUIT: JSON.stringify(lamp) })
    await again.click('打开看看')
    await again.until((s) => s.lesson.pcb && !s.lesson.busy, '重开后没有接上')
    assert.equal((await again.pcb()).step, 'board')
    assert.deepEqual(await again.done(), [], '没有板子也算完成')
    await again.click('接着做成电路板')
    await again.click('帮我做这步')
    await again.made('board')
    await again.close()

    // 0.9.1 的存档没有 pcb 字段，画完的直接接着做。
    const file = join(data, 'lesson.json')
    const { pcb, ...old } = JSON.parse(await readFile(file, 'utf8'))
    assert.ok(pcb && old.version === 3)
    await writeFile(file, JSON.stringify(old))
    const legacy = await open(data, { XINDONG_FAKE_CIRCUIT: JSON.stringify(lamp) })
    await legacy.click('打开看看')
    await legacy.click('接着做成电路板')
    await legacy.button('帮我做这步').click()
    await legacy.click('可以存盘')
    await legacy.made('board')
    await legacy.close()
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
    await ai({ ...reply, reply: '先看芯片上的字母，再核对每一位数字，慢慢来不着急。', delay: 200 })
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
    // 档位和型号能选，重开设置还在，换来源后各用各的型号。
    await page.getByLabel('设计电路用').selectOption('normal')
    await page.getByText('指定型号').click()
    await page.locator('.models select').selectOption('gpt-fake')
    await until(
      (s) => s.settings.models.codex === 'gpt-fake' && s.settings.design === 'normal',
      '型号没有保存',
    )
    await page.getByText('现在是 gpt-fake').waitFor()
    await t.both('settings-model')
    await page.getByLabel('小芯的 AI 来源').selectOption('claude')
    await page.getByText('指定型号').click()
    await page
      .locator('.models select')
      .getByRole('option', { name: /Sonnet/ })
      .waitFor({ state: 'attached' })
    assert.equal(await page.locator('.models select').inputValue(), '')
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
