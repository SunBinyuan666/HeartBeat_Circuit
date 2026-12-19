import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { codexProvider } from '../src/ai/providers/codex.ts'
import { askXiaoxin } from '../src/ai/xiaoxin.ts'

const input = { goal: '点亮 LED', conclusion: '缺电阻', intention: '学生文字 & echo %PATH%' }
const value = { reply: '想想怎么限流？', emotion: 'think', action: 'ask_question' }
const message = (text: string, phase?: string) =>
  JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text, phase } })
const done = '{"type":"turn.completed"}'
const final = message(JSON.stringify(value))
const commentary = message('思考中', 'commentary')

test('Codex 隔离工具与输入，只取最后一条回复', async () => {
  let dir = ''
  const result = await askXiaoxin(input, codexProvider(async (args, cwd, stdin, timeout) => {
    dir = cwd
    assert.equal(timeout, 60_000)
    assert.equal(args.join(' '), 'exec --ignore-user-config --ignore-rules -s read-only --skip-git-repo-check '
      + '--ephemeral --color never --json --output-schema schema.json -c model_reasoning_effort=low '
      + '-c web_search=disabled --disable shell_tool --disable unified_exec --disable apps --disable plugins '
      + '--disable hooks --disable multi_agent --disable browser_use --disable computer_use --disable image_generation -')
    assert.match(stdin, /你是小芯/)
    assert.ok(stdin.endsWith(JSON.stringify(input)))
    assert.deepEqual(readdirSync(cwd), ['schema.json'])
    const schema = JSON.parse(readFileSync(join(cwd, 'schema.json'), 'utf8'))
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required, Object.keys(value))
    assert.ok(!('$schema' in schema))
    const stdout = [message('{}'), commentary, '非 JSON', final, done].join('\r\n')
    return { code: 0, stdout, stderr: '' }
  }))
  assert.deepEqual(result, { ok: true, value })
  assert.ok(!existsSync(dir))
})

for (const [reason, stdout, code = 0, stderr = '敏感内容'] of [
  ['auth', '{"type":"turn.failed","error":{"message":"401 敏感内容"}}'],
  ['auth', '', 1, 'Not logged in'],
  ['rate_limit', '{"type":"error","message":"usage limit"}\n' + done],
  ['rate_limit', '', 1, 'HTTP 429'],
  ['network', '{"type":"error","message":"stream disconnected"}'],
  ['network', '', 1, 'network error'],
  ['not_installed', '', 1, "'codex' 不是内部或外部命令"],
  ['not_installed', '', 9009, "'codex' is not recognized as an internal or external command"],
  ['api', final],
  ['api', final + '\n' + done, 1],
  ['api', '{"type":"turn.failed","error":"敏感内容"}\n' + done],
  ['invalid_output', commentary + '\n' + done],
  ['invalid_output', message('{') + '\n' + done],
  ['invalid_output', message('{}') + '\n' + done],
] as const) {
  test('Codex 只返回 ' + reason + ' / ' + (stdout || stderr).slice(0, 35), async () => {
    const result = await askXiaoxin(input, codexProvider(async () => ({ code, stdout, stderr })))
    assert.deepEqual(result, { ok: false, reason })
  })
}

test('识别 GBK 编码的“不是内部或外部命令”', async () => {
  const stderr = Buffer.from('b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1ee', 'hex')
  const result = await askXiaoxin(input, codexProvider(async () => ({ code: 1, stdout: '', stderr })))
  assert.deepEqual(result, { ok: false, reason: 'not_installed' })
})

for (const reason of ['timeout', 'not_installed']) {
  test('Codex 清理临时目录 ' + reason, async () => {
    let dir = ''
    const result = await askXiaoxin(input, codexProvider(async (_, cwd, stdin, timeout) => {
      dir = cwd
      if (reason === 'not_installed') throw Object.assign(Error('敏感内容'), { code: 'ENOENT' })
      return { timedOut: timeout === 10, code: null, stdout: '', stderr: stdin }
    }, 10))
    assert.deepEqual(result, { ok: false, reason })
    assert.ok(dir && !existsSync(dir))
  })
}

test('Codex 重连后正常完成仍算成功', async () => {
  const value = { reply: '想想怎么限流？', emotion: 'think', action: 'ask_question' }
  const stdout = [
    { type: 'error', message: 'Reconnecting... 1/5' },
    { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(value) } },
    { type: 'turn.completed' },
  ].map(event => JSON.stringify(event)).join('\n')
  const provider = codexProvider(async () => ({ code: 0, stdout, stderr: '' }))
  const result = await askXiaoxin({ goal: '点亮 LED', conclusion: '缺限流电阻', intention: '直接接' }, provider)
  assert.deepEqual(result, { ok: true, value })
})
