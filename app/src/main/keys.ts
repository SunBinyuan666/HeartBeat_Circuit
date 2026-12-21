import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { safeStorage } from 'electron'
import type { KeyVendor } from '../shared/types'

type Storage = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>
const valid = (key: string) => /^[!-~]{8,300}$/.test(key)

export function keys(dir: string, storage: Storage) {
  const file = join(dir, 'keys.json')
  const encrypted: Partial<Record<KeyVendor, string>> = {}
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    for (const vendor of ['claude', 'deepseek'] as const) {
      if (typeof data[vendor] === 'string') encrypted[vendor] = data[vendor]
    }
  } catch {}

  function read(vendor: KeyVendor) {
    const value = encrypted[vendor]
    if (!value) return
    try {
      if (!storage.isEncryptionAvailable()) return
      const key = storage.decryptString(Buffer.from(value, 'base64'))
      if (valid(key)) return key
    } catch {}
  }
  function write(vendor: KeyVendor, value?: string) {
    try {
      const next = { ...encrypted, [vendor]: value }
      writeFileSync(`${file}.tmp`, JSON.stringify(next))
      renameSync(`${file}.tmp`, file)
      encrypted[vendor] = value
      return ''
    } catch {
      return '密钥更新失败，请检查目录权限。'
    }
  }
  function save(vendor: KeyVendor, input: unknown) {
    const key = typeof input === 'string' ? input.trim() : ''
    if (!valid(key)) return '密钥需要 8 到 300 个可见 ASCII 字符。'
    try {
      if (storage.isEncryptionAvailable())
        return write(vendor, storage.encryptString(key).toString('base64'))
    } catch {}
    return '系统加密不可用，无法保存密钥。'
  }
  return { read, save, clear: (vendor: KeyVendor) => write(vendor) }
}
