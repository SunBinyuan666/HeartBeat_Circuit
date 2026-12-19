import test from 'node:test'
import assert from 'node:assert/strict'
import { createCli, EdaError } from '../src/eda/cli.ts'

test('非零退出仍优先保留信封错误', async () => {
  for (const [stdout, code] of [
    ['bad', 'INVALID_JSON'], ['{}', 'INVALID_ENVELOPE'],
    ['{"ok":false,"error":{"code":"BRIDGE","message":"失败"}}', 'BRIDGE'],
    ['{"ok":true}', 'PROCESS_ERROR']
  ] as const) {
    const cli = createCli({run: async () => ({stdout, exitCode: 1})})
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
    const cli = createCli({run:async () => {throw Object.assign(new Error(),{code})}})
    await assert.rejects(cli([]), error => error instanceof EdaError && error.code === expected)
  }
})