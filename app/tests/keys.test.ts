import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { keys } from '../src/main/keys'

const secret = 'fake-key-for-testing'
const dir = mkdtempSync(join(tmpdir(), 'keys-'))
const file = join(dir, 'keys.json')
const storage = {
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((value: string) => Buffer.from(value).reverse()),
  decryptString: vi.fn((value: Buffer) => value.reverse().toString()),
}

afterAll(() => rmSync(dir, { recursive: true }))
afterEach(() => {
  rmSync(file, { force: true })
  vi.clearAllMocks()
})

test('只保存各家的 base64 密文，重开后各自解密和清除', () => {
  const store = keys(dir, storage)
  expect(store.read('claude')).toBeUndefined()
  expect(store.save('claude', `  ${secret}\n`)).toBe('')
  expect(store.save('deepseek', 'd'.repeat(300))).toBe('')
  const raw = readFileSync(file, 'utf8')
  expect(raw).not.toContain(secret)
  expect(JSON.parse(raw).claude).toBe(Buffer.from(secret).reverse().toString('base64'))
  expect(readdirSync(dir)).toEqual(['keys.json'])
  const next = keys(dir, storage)
  expect(next.read('claude')).toBe(secret)
  expect(next.read('deepseek')).toHaveLength(300)
  expect(next.clear('claude')).toBe('')
  expect(keys(dir, storage).read('claude')).toBeUndefined()
  expect(keys(dir, storage).read('deepseek')).toHaveLength(300)
})

test('严格校验输入，系统不可用或抛错时拒绝保存，错误不含原文', () => {
  const store = keys(dir, storage)
  for (const invalid of [
    undefined,
    12345678,
    '1234567',
    'a'.repeat(301),
    '1234 6789',
    '1234错678',
    '12345678\x7f',
  ]) {
    expect(store.save('claude', invalid)).toContain('ASCII')
  }
  expect(storage.encryptString).not.toHaveBeenCalled()
  storage.isEncryptionAvailable.mockReturnValueOnce(false)
  expect(store.save('claude', secret)).toContain('系统加密不可用')
  storage.encryptString.mockImplementationOnce(() => {
    throw Error(secret)
  })
  expect(store.save('claude', secret)).toBe('系统加密不可用，无法保存密钥。')
  expect(readdirSync(dir)).toEqual([])
  expect(store.save('claude', '!234567~')).toBe('')
  expect(store.read('claude')).toBe('!234567~')
})

test('文件损坏或现有密文解不开时按没有密钥处理', () => {
  writeFileSync(file, '{')
  const store = keys(dir, storage)
  expect(store.read('claude')).toBeUndefined()
  store.save('claude', secret)
  storage.decryptString.mockImplementationOnce(() => {
    throw Error(secret)
  })
  expect(store.read('claude')).toBeUndefined()
  storage.isEncryptionAvailable.mockReturnValueOnce(false)
  expect(store.read('claude')).toBeUndefined()
  expect(store.read('claude')).toBe(secret)
})
