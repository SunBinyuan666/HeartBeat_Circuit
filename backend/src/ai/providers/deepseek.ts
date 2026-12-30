import { z } from 'zod'
import { tune, type Tuning } from '../models.ts'
import { messages, type Provider, type Reason } from '../provider.ts'

const errors: Record<number, Reason> = {
  401: 'auth', 402: 'balance', 429: 'rate_limit', 400: 'bad_request', 422: 'bad_request',
}

async function* lines(body: NonNullable<Response['body']>) {
  let pending = ''
  const decoder = new TextDecoder()
  for await (const chunk of body) {
    const parts = (pending + decoder.decode(chunk, { stream: true })).split('\n')
    pending = parts.pop()!
    yield* parts
  }
  yield pending + decoder.decode()
}

function openAICompatible(baseUrl: string) {
  return (key?: string, { model, effort, timeoutMs: usual }: Tuning = tune('deepseek')): Provider => async ({ system, user, history, schema, signal, onText, timeoutMs }) => {
    if (!key?.trim()) return { ok: false, reason: 'auth' }
    if (signal?.aborted) return { ok: false, reason: 'aborted' }
    const timeout = AbortSignal.timeout(timeoutMs ?? usual)
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
    const json = z.toJSONSchema(schema)
    const chat = json.required?.includes('reply')
    const format = '\n仅输出符合以下 schema 的 json' + (chat ? '，reply 放在第一位。' : '') + (json.required?.includes('action') ? '示例：'
      + '{"reply":"先看看这条线吧！","emotion":"think","action":"none"}' : '') + '\n' + JSON.stringify(json)
    try {
      const response = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        signal: stop,
        body: JSON.stringify({
          model, stream: true, // 思考的字数也可能算进上限，留足余量。
          max_tokens: effort ? 64000 : chat ? 2000 : 16000,
          messages: [{ role: 'system', content: system + format }, ...messages(user, history)],
          response_format: { type: 'json_object' }, ...(effort ? { thinking: { type: 'enabled' }, reasoning_effort: effort } : { thinking: { type: 'disabled' } }),
        }),
      })
      if (!response.ok) {
        if (response.status === 400 || response.status === 404) {
          const text = await response.text().catch(() => '')
          if (/model.{0,80}(?:not exist|not found|not supported)/i.test(text)) return { ok: false, reason: 'no_model' }
        } else void response.body?.cancel().catch(() => {})
        return { ok: false, reason: errors[response.status] ?? 'api' }
      }
      if (!response.body) return { ok: false, reason: 'network' }

      let raw = ''
      for await (const line of lines(response.body)) {
        stop.throwIfAborted()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data) continue
        if (data === '[DONE]') {
          try {
            return { ok: true, value: JSON.parse(raw) }
          } catch {
            return { ok: false, reason: 'invalid_output' }
          }
        }
        const choice = JSON.parse(data).choices?.[0]
        if (choice?.finish_reason === 'length') return { ok: false, reason: 'max_tokens' }
        if (choice?.finish_reason === 'content_filter') return { ok: false, reason: 'refusal' }
        const content = choice?.delta?.content
        if (typeof content === 'string' && content) {
          raw += content
          onText?.(raw)
          stop.throwIfAborted()
        }
      }
      return { ok: false, reason: 'network' }
    } catch {
      return { ok: false, reason: timeout.aborted ? 'timeout' : signal?.aborted ? 'aborted' : 'network' }
    }
  }
}

export const deepseekProvider = openAICompatible('https://api.deepseek.com')
