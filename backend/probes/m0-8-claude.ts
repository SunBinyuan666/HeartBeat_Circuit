import { VERSION } from '@anthropic-ai/sdk/version'
import { askXiaoxin } from '../src/ai/xiaoxin.ts'
import { writeEvidence } from './lib.ts'

const startedAt = new Date().toISOString()
const result = await askXiaoxin({
  goal: '让 PA5 通过限流电阻连接 D1 正极',
  conclusion: 'PA5 与 D1 正极直连，缺少限流电阻。',
  intention: '我想把 LED 直接接在 PA5 上，可以吗？',
})

try {
  await writeEvidence('m0-8', {
    startedAt,
    clientVersion: VERSION,
    pass: result.ok,
    details: result.ok ? result.value : { reason: result.reason },
  })
  if (result.ok) {
    console.log('M0.8 小芯回复、表情和动作字段校验通过')
  } else {
    console.error('M0.8 小芯调用失败，原因 ' + result.reason)
    process.exitCode = 1
  }
} catch {
  console.error('M0.8 无法写入小芯调用证据')
  process.exitCode = 1
}
