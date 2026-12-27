import test from 'node:test'
import assert from 'node:assert/strict'
import { createCli, EdaError } from '../src/eda/cli.ts'
import { createEdaLocator } from '../src/locate.ts'

test('调用时优先使用窗口路径，窗口关闭后复用成功路径，ENOENT 后回退到 PATH', async () => {
  const window = 'G:\\立创\\lceda-pro.exe'
  const locator = createEdaLocator({ env: { PATH: 'D:\\bin' }, fileTime: () => 1 })
  const calls: string[] = []
  const cli = createCli({ locator, run: async exe => {
    calls.push(exe)
    if (calls.length === 2) throw Object.assign(Error(), { code: 'ENOENT' })
    return { stdout: '{"ok":true}', exitCode: 0 }
  } })
  locator.setWindow(window)
  await cli([])
  locator.setWindow()
  await assert.rejects(cli([]), { code: 'CLI_NOT_FOUND' })
  await cli([])
  assert.deepEqual(calls, [window, window, 'D:\\bin\\lceda-pro.exe'])
})

test('窗口命令失败不覆盖上一次成功的路径', async () => {
  const locator = createEdaLocator({ env: {}, fileTime: () => 1 })
  const previous = 'C:\\原版\\lceda-pro.exe'
  locator.remember(previous)
  locator.setWindow('D:\\新版\\lceda-pro.exe')
  const cli = createCli({ locator, run: async () => ({ stdout: '', exitCode: 1 }) })
  await assert.rejects(cli([]), { code: 'INVALID_JSON' })
  locator.setWindow()
  assert.equal(await locator.find(), previous)
})

test('查不到程序时不执行，注册表命中的路径在 ENOENT 后也会失效', async () => {
  let dir = 'D:\\old'
  let time = 0
  const locator = createEdaLocator({
    env: {}, fileTime: () => 1, now: () => time,
    registry: async () => time ? [{ DisplayName: 'LCEDA', InstallLocation: dir }] : [],
  })
  const cli = createCli({ locator, run: async exe => {
    if (exe.startsWith('D:')) throw Object.assign(Error(), { code: 'ENOENT' })
    return { stdout: JSON.stringify({ ok: true, value: exe }), exitCode: 0 }
  } })
  await assert.rejects(cli([]), { code: 'CLI_NOT_FOUND' })
  time = 30_000
  await assert.rejects(cli([]), { code: 'CLI_NOT_FOUND' })
  dir = 'E:\\new'
  assert.equal(await cli([]), 'E:\\new\\lceda-pro.exe')
})

test('非零退出仍优先保留信封错误', async () => {
  for (const [stdout, code] of [
    ['bad', 'INVALID_JSON'], ['{}', 'INVALID_ENVELOPE'],
    ['{"ok":false,"error":{"code":"BRIDGE","message":"失败"}}', 'BRIDGE'],
    ['{"ok":true}', 'PROCESS_ERROR']
  ] as const) {
    const cli = createCli({command:'fake', run: async () => ({stdout, exitCode: 1})})
    await assert.rejects(cli([]), {name: 'EdaError', code})
  }
})

test('注入命令，解析中文、前置空行和 false 业务值', async () => {
  const cli = createCli({command:'fake', run: async (command,args,stdin,timeout) => {
    assert.deepEqual([command,args,stdin,timeout], ['fake',['invoke'],'芯动',500])
    return {stdout:'\n\r\n{"ok":true,"value":["芯动",false]}',exitCode:0}
  }})
  assert.deepEqual(await cli(['invoke'],'芯动',500), ['芯动',false])
})

test('找不到程序与超时可区分', async () => {
  for (const [code,expected] of [['ENOENT','CLI_NOT_FOUND'],['ETIMEDOUT','TIMEOUT']] as const) {
    const cli = createCli({command:'fake', run:async () => {throw Object.assign(new Error(),{code})}})
    await assert.rejects(cli([]), error => error instanceof EdaError && error.code === expected)
  }
})
