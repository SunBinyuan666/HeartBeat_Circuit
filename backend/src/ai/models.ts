import type { Vendor } from './provider.ts'

export const levels = ['fast', 'normal', 'careful'] as const
export type Level = typeof levels[number]
export type Tuning = { model: string; effort: 'low' | 'medium' | 'high' | null; timeoutMs: number }

// 自动时按档位选型号。用户指定了型号，就只用档位的强度。DeepSeek 只有关、低、高、最高四种强度，null 是关掉思考。
const auto: Record<Vendor, Record<Level, [string, Tuning['effort']]>> = {
  codex: { fast: ['gpt-6.3-astra', 'low'], normal: ['gpt-6.3-astra', 'medium'], careful: ['gpt-6.3-astra', 'high'] },
  claude: { fast: ['claude-opus-5-5', 'low'], normal: ['claude-opus-5-5', 'medium'], careful: ['claude-opus-5-5', 'high'] },
  deepseek: { fast: ['deepseek-flash', null], normal: ['deepseek-flash', 'low'], careful: ['deepseek-v4-pro', 'high'] },
}
const wait: Record<Level, number> = { fast: 60_000, normal: 120_000, careful: 180_000 }

export function tune(vendor: Vendor, level: Level = 'fast', model = ''): Tuning {
  const [first, effort] = auto[vendor][level]
  return { model: model || first, effort, timeoutMs: wait[level] }
}

export type Model = { id: string; name: string }
// Codex 的型号随账号不同，由 codexModels 现查。
export const known: Record<Exclude<Vendor, 'codex'>, Model[]> = {
  claude: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5，便宜一半' }],
  deepseek: [{ id: 'deepseek-flash', name: 'Flash，便宜' }, { id: 'deepseek-v4-pro', name: 'V4 Pro，更强更贵' }],
}
