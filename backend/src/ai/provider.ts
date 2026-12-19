import type { z } from 'zod'
import { anthropicProvider } from './providers/anthropic.ts'
import { codexProvider } from './providers/codex.ts'

export type Reason = 'auth' | 'rate_limit' | 'network' | 'bad_request' | 'api'
  | 'refusal' | 'max_tokens' | 'invalid_output' | 'not_installed' | 'timeout'

export type Provider = (request: { system: string; user: string; schema: z.ZodType }) =>
  Promise<{ ok: true; value: unknown } | { ok: false; reason: Reason }>

const codex = codexProvider()
const claude = anthropicProvider()

export function selectProvider(name = process.env.XIAOXIN_PROVIDER ?? 'codex'): Provider {
  switch (name) {
    case 'codex': return codex
    case 'claude': return claude
    default: throw new Error('XIAOXIN_PROVIDER 只支持 codex 或 claude')
  }
}
