import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { choices, type Settings } from '../shared/types'

export function validate(value: unknown, strict = false): Settings {
  const entries = Object.entries(choices).map(([key, options]) => {
    const field = value && typeof value === 'object' ? Reflect.get(value, key) : undefined
    if ((options as readonly string[]).includes(field)) return [key, field]
    if (strict) throw Error('无效设置')
    return [key, options[0]]
  })
  const picked = value && typeof value === 'object' ? Reflect.get(value, 'models') : undefined
  const vendors = choices.ai.filter((v) => v !== 'off')
  const models = vendors.map((vendor) => {
    const id = picked && typeof picked === 'object' ? Reflect.get(picked, vendor) : ''
    // 不再提供 DeepSeek 的 Pro，以前选过的改回自动。
    const usable = typeof id === 'string' && /^[\w.:-]{0,60}$/.test(id) && id !== 'deepseek-v4-pro'
    return [vendor, usable ? id : '']
  })
  return { ...Object.fromEntries(entries), models: Object.fromEntries(models) }
}
export function readSettings(file: string) {
  try {
    return validate(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return validate(null)
  }
}
export function saveSettings(file: string, input: unknown) {
  const settings = validate(input, true)
  writeFileSync(`${file}.tmp`, JSON.stringify(settings))
  renameSync(`${file}.tmp`, file)
  return settings
}
