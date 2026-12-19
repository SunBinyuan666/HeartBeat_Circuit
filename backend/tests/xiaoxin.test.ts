import { anthropicProvider } from '../src/ai/providers/anthropic.ts'
import { selectProvider } from '../src/ai/provider.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import Anthropic from '@anthropic-ai/sdk'
import { askXiaoxin } from '../src/ai/xiaoxin.ts'

const input = { goal: '点亮 LED', conclusion: '还缺限流电阻', intention: '我想接 PA5' }
const value = { reply: '想想怎么限制电流？', emotion: 'think', action: 'ask_question' }

test('小芯仅接收本回合三个字段，通过 SDK 格式解析回复', async () => {
  const extra = { ...input, next: '不发送' }
  const result = await askXiaoxin(extra, anthropicProvider({ messages: {
    async parse(params) {
      assert.equal(params.model, 'claude-opus-5-5')
      assert.equal(params.max_tokens, 16000)
      assert.equal(params.output_config.effort, 'low')
      assert.equal('temperature' in params || 'thinking' in params, false)
      assert.deepEqual(JSON.parse(params.messages[0]!.content), input)
      const format = params.output_config.format
      assert.equal(format.type, 'json_schema')
      assert.equal(format.parse(JSON.stringify({ ...value, action: 'pass' })), null)
      return { stop_reason: 'end_turn', parsed_output: format.parse(JSON.stringify(value)) }
    },
  } }))
  assert.deepEqual(result, { ok: true, value })
})

for (const reason of ['refusal', 'max_tokens', 'invalid_output']) {
  test('小芯处理 ' + reason, async () => {
    const result = await askXiaoxin(input, anthropicProvider({ messages: {
      async parse(params) {
        return {
          stop_reason: reason === 'invalid_output' ? 'end_turn' : reason,
          parsed_output: params.output_config.format.parse('{"reply":'),
        }
      },
    } }))
    assert.deepEqual(result, { ok: false, reason })
  })
}

const headers = new Headers()
for (const [reason, error] of [
  ['auth', new Anthropic.AuthenticationError(401, {}, '敏感内容', headers)],
  ['auth', new Anthropic.CredentialsError('敏感内容')],
  ['auth', new Error('Could not resolve authentication method.')],
  ['rate_limit', new Anthropic.RateLimitError(429, {}, '', headers)],
  ['network', new Anthropic.APIConnectionError({})],
  ['network', new Anthropic.APIConnectionTimeoutError()],
  ['bad_request', new Anthropic.BadRequestError(400, {}, '', headers)],
  ['api', new Anthropic.APIError(500, {}, 'missing credentials', headers)],
  ['api', new Error('未知错误')],
] as const) {
  test(error.constructor.name + ' 只返回分类 ' + reason, async () => {
    const result = await askXiaoxin(input, anthropicProvider({ messages: { async parse() { throw error } } }))
    assert.deepEqual(result, { ok: false, reason })
  })
}

test('小芯统一校验 JSON 并隐藏通道异常', async () => {
  assert.deepEqual(await askXiaoxin(input, async () => ({ ok: true, value: { ...value, extra: 1 } })),
    { ok: false, reason: 'invalid_output' })
  assert.deepEqual(await askXiaoxin(input, async () => { throw Error('敏感内容') }),
    { ok: false, reason: 'api' })
})

test('默认 Codex，环境变量可切换 Claude，配置错误直接抛出', async () => {
  const old = process.env.XIAOXIN_PROVIDER
  try {
    delete process.env.XIAOXIN_PROVIDER
    assert.equal(selectProvider(), selectProvider('codex'))
    process.env.XIAOXIN_PROVIDER = 'claude'
    assert.equal(selectProvider(), selectProvider('claude'))
    assert.notEqual(selectProvider(), selectProvider('codex'))
    process.env.XIAOXIN_PROVIDER = 'unknown'
    await assert.rejects(askXiaoxin(input), /XIAOXIN_PROVIDER 只支持 codex 或 claude/)
  } finally {
    if (old === undefined) delete process.env.XIAOXIN_PROVIDER
    else process.env.XIAOXIN_PROVIDER = old
  }
})
