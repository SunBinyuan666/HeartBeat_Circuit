import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'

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
const shot = (name) => page.screenshot({ path: join('.artifacts', `${name}.png`) })
const settings = { 自动检查间隔: '120', 讲解深度: 'advanced', 主题: 'light' }
try {
  await start()
  for (const name of ['进度区', '对话区', '动画区', '行动区'])
    await page.getByRole('region', { name }).waitFor()
  await shot('green')
  for (const [color, label, detail] of [
    ['orange', '嘉立创未保存 · 点灯板', '按 Ctrl+S'],
    ['red', '嘉立创未连接', '需要嘉立创EDA'],
  ]) {
    await app.evaluate((_, value) => {
      process.env.XINDONG_FAKE_STATUS = value
    }, color)
    await button(label).click()
    await page.getByText(detail, { exact: false }).waitFor()
    assert.equal(await button('帮我看看').isDisabled(), color === 'red')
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
  await button('主控 U1').click()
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
} finally {
  await app?.close()
  await rm(data, { recursive: true, force: true, maxRetries: 3 })
}
