import type { z } from 'zod'
import { anthropicProvider } from './providers/anthropic.ts'
import { codexProvider } from './providers/codex.ts'
import { deepseekProvider } from './providers/deepseek.ts'

export const vendors = ['codex', 'claude', 'deepseek'] as const
export type Vendor = typeof vendors[number]
export type Reason = 'auth' | 'balance' | 'rate_limit' | 'network' | 'bad_request' | 'api'
  | 'refusal' | 'max_tokens' | 'invalid_output' | 'not_installed' | 'timeout' | 'aborted'

export type History = { said: string; reply: string }[]

export function messages(user: string, history: History = []) {
  return [
    ...history.flatMap(({ said, reply }) => [
      { role: 'user' as const, content: JSON.stringify({ said }) },
      { role: 'assistant' as const, content: JSON.stringify({ reply, emotion: 'think', action: 'none' }) },
    ]),
    { role: 'user' as const, content: user },
  ]
}

export type Provider = (request: {
  system: string
  user: string
  history?: History
  schema: z.ZodType
  signal?: AbortSignal
  timeoutMs?: number
  onText?: (raw: string) => void
}) => Promise<{ ok: true; value: unknown } | { ok: false; reason: Reason }>

export function createProvider(vendor: Vendor, key?: string): Provider & { dispose?: () => void } {
  switch (vendor) {
    case 'codex': return codexProvider()
    case 'claude': return anthropicProvider(key)
    case 'deepseek': return deepseekProvider(key)
  }
}
