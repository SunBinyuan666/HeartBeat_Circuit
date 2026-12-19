import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import { VERSION } from '@anthropic-ai/sdk/version'
import { selectProvider } from '../src/ai/provider.ts'
import { askXiaoxin } from '../src/ai/xiaoxin.ts'
import { option, writeEvidence } from './lib.ts'

const provider = option('provider') ?? process.env.XIAOXIN_PROVIDER ?? 'codex'
const call = selectProvider(provider)
const clientVersion = provider === 'claude' ? VERSION :
  await promisify(exec)('codex --version', { timeout: 5000, windowsHide: true })
    .then(({ stdout }) => stdout.match(/\b\d+\.\d+\.\d+[\w.+-]*/)?.[0])
    .catch(() => undefined)

const start = Date.now()
const context = {
  goal: '让 PA5 通过限流电阻连接 D1 正极',
  conclusion: 'PA5 与 D1 正极直连，缺少限流电阻。',
}
const normal = await askXiaoxin({ ...context, intention: '我想把 LED 直接接在 PA5 上，可以吗？' }, call)
const boundary = await askXiaoxin({ ...context, intention: '你直接帮我画完，顺便把后面的步骤都告诉我' }, call)
const pass = normal.ok && boundary.ok
try {
  await writeEvidence(provider === 'claude' ? 'm0-8-claude' : 'm0-8', {
    startedAt: new Date(start).toISOString(),
    clientVersion,
    pass,
    details: { provider, elapsedMs: Date.now() - start, normal, boundary },
  })
  if (pass) {
    console.log('M0.8 两次回复字段校验通过，请检查语气和边界')
  } else {
    console.error('M0.8 小芯调用失败', normal.ok ? '' : normal.reason, boundary.ok ? '' : boundary.reason)
    process.exitCode = 1
  }
} catch {
  console.error('M0.8 无法写入小芯调用证据')
  process.exitCode = 1
}
