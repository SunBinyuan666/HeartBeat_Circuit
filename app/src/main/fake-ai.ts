import { setTimeout as delay } from 'node:timers/promises'
import type { Provider } from '../../../backend/src/ai/provider.ts'

export const fakeAI: Provider = async ({ signal, onText }) => {
  try {
    const raw = process.env.XINDONG_FAKE_AI
    const config = raw
      ? JSON.parse(raw)
      : { reply: '一起看看这一步吧！', emotion: 'happy', action: 'none' }
    const { reply, emotion, action, reason } = config
    if (reason) return { ok: false, reason }
    const value = { reply, emotion, action }
    if (config.delay > 0) {
      let text = '{"reply":"'
      for (const ch of reply) {
        await delay(config.delay, undefined, { signal })
        text += JSON.stringify(ch).slice(1, -1)
        onText?.(text)
      }
    }
    onText?.(JSON.stringify(value))
    return { ok: true, value }
  } catch {
    return { ok: false, reason: signal?.aborted ? 'aborted' : 'invalid_output' }
  }
}
