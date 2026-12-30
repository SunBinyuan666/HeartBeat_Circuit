import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { tune, type Tuning } from '../models.ts'
import { messages, type Provider, type Reason } from '../provider.ts'

function request({ system, user, history, schema }: Parameters<Provider>[0], { model, effort }: Tuning) {
  const format = zodOutputFormat(schema)
  return {
    model,
    // 思考也算在上限里。
    max_tokens: effort === 'low' ? 16000 : 48000,
    system,
    messages: messages(user, history),
    output_config: {
      effort: effort ?? 'low' as const,
      format: {
        ...format,
        // SDK 会先解析文本再返回停止原因，拒答或截断时文本可能不是完整 JSON。
        parse(text: string) {
          try {
            return format.parse(text)
          } catch {
            return null
          }
        },
      },
    },
  }
}

function classify(error: unknown): Reason {
  if (error instanceof Anthropic.APIUserAbortError) return 'aborted'
  if (error instanceof Anthropic.NotFoundError) return 'no_model'
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout'
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.CredentialsError
    || error instanceof Anthropic.PermissionDeniedError) return 'auth'
  if (error instanceof Anthropic.RateLimitError) return 'rate_limit'
  if (error instanceof Anthropic.APIConnectionError) return 'network'
  if (error instanceof Anthropic.APIError && error.status === 400) {
    return /credit balance/i.test(error.apiMessage ?? error.message) ? 'balance' : 'bad_request'
  }
  if (error instanceof Anthropic.APIError) return 'api'
  if (error instanceof Error && /could not resolve authentication|missing credentials|no credentials|expected .*apiKey/i.test(error.message)) return 'auth'
  return 'api'
}

export function anthropicProvider(key?: string, tuning: Tuning = tune('claude')): Provider {
  let sdk: Anthropic | undefined
  return async input => {
    if (!key?.trim()) return { ok: false, reason: 'auth' }
    if (input.signal?.aborted) return { ok: false, reason: 'aborted' }
    const timeout = AbortSignal.timeout(input.timeoutMs ?? tuning.timeoutMs)
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
    try {
      sdk ??= new Anthropic({ apiKey: key, timeout: 60_000, maxRetries: 1, logLevel: 'off' })
      const stream = sdk.messages.stream(request(input, tuning), { signal, timeout: input.timeoutMs ?? tuning.timeoutMs })
      stream.on('text', (_, raw) => {
        if (!signal.aborted) input.onText?.(raw)
      })
      const { stop_reason, parsed_output } = await stream.finalMessage()
      if (signal.aborted) return { ok: false, reason: timeout.aborted ? 'timeout' : 'aborted' }
      if (stop_reason === 'refusal' || stop_reason === 'max_tokens') return { ok: false, reason: stop_reason }
      if (parsed_output == null) return { ok: false, reason: 'invalid_output' }
      return { ok: true, value: parsed_output }
    } catch (error) {
      if (signal.aborted) return { ok: false, reason: timeout.aborted ? 'timeout' : 'aborted' }
      return { ok: false, reason: classify(error) }
    }
  }
}
