import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { Provider, Reason } from '../provider.ts'

function request({ system, user, schema }: Parameters<Provider>[0]) {
  const format = zodOutputFormat(schema)
  return {
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    system,
    messages: [{ role: 'user' as const, content: user }],
    output_config: {
      effort: 'low' as const,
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

type Client = {
  messages: {
    parse(params: ReturnType<typeof request>): Promise<{ stop_reason: string | null; parsed_output: unknown }>
  }
}

function classify(error: unknown): Reason {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.CredentialsError
    || error instanceof Anthropic.PermissionDeniedError) return 'auth'
  if (error instanceof Anthropic.RateLimitError) return 'rate_limit'
  if (error instanceof Anthropic.APIConnectionError) return 'network'
  if (error instanceof Anthropic.BadRequestError) return 'bad_request'
  if (error instanceof Anthropic.APIError) return 'api'
  if (error instanceof Error && /could not resolve authentication|missing credentials|no credentials|expected .*apiKey/i.test(error.message)) return 'auth'
  return 'api'
}

export function anthropicProvider(client?: Client): Provider {
  return async input => {
    try {
      const sdk: Client = client ?? new Anthropic()
      const { stop_reason, parsed_output } = await sdk.messages.parse(request(input))
      if (stop_reason === 'refusal' || stop_reason === 'max_tokens') return { ok: false, reason: stop_reason }
      return { ok: true, value: parsed_output }
    } catch (error) {
      return { ok: false, reason: classify(error) }
    }
  }
}
