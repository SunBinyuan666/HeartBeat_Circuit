import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { watchSaves, type SaveEvent } from '../src/eda/save-watcher.ts'

test('重叠写入和异常结束后延迟到达的事件只更新基线，随后恢复通知', async t => {
  const root = mkdtempSync(join(tmpdir(), 'heartbeat-'))
  const page = join(root, '点灯.esch2')
  writeFileSync(page, '原始')
  const events: SaveEvent[] = []
  const watcher = watchSaves(root, event => events.push(event))
  t.after(() => {
    watcher.close()
    rmSync(root, { recursive: true, force: true })
  })
  const gate = Promise.withResolvers<void>()
  const pending = watcher.ignoreOwnWrites(async () => {
    await gate.promise
    throw Error('读取失败')
  })
  assert.equal(await watcher.ignoreOwnWrites(async () => 42), 42)
  await delay(900)
  writeFileSync(page, '仍在读取')
  await delay(450)
  gate.resolve()
  await assert.rejects(pending, /读取失败/)
  await delay(650)
  writeFileSync(page, '延迟写入')
  await delay(500)
  assert.equal(events.length, 0)
  utimesSync(page, new Date(), new Date(Date.now() + 5000))
  await t.waitFor(() => assert.equal(events.length, 1), { timeout: 3000 })
  assert.equal(events[0]?.contentChanged, false)
})

test('递归监听按文件合并保存，保留仅修改时间变化的事件，关闭后停止通知', async t => {
  const root = mkdtempSync(join(tmpdir(), 'heartbeat-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sch = join('sch', '原理图', '点灯.esch2')
  const pcb = join('pcb', '板.epcb2')
  mkdirSync(join(root, 'sch', '原理图'), { recursive: true })
  mkdirSync(join(root, 'pcb'))
  const page = join(root, sch)
  writeFileSync(page, '原始')
  const events: SaveEvent[] = []
  const watcher = watchSaves(root, event => events.push(event))
  t.after(() => watcher.close())
  const start = Date.now()
  utimesSync(page, new Date(), new Date(start + 5000))
  writeFileSync(join(root, '点灯.eprj3'), '忽略')
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(root, pcb), String(i))
    await delay(45)
  }
  await t.waitFor(() => assert.ok(events.length >= 2), { timeout: 3000 })
  await delay(400)
  assert.equal(events.length, 2)
  assert.ok(events.every(e => e.at >= start && e.at <= Date.now()))
  assert.deepEqual(events.map(({ kind, file, contentChanged }) => [kind, file, contentChanged]).sort(), [
    ['pcb', pcb, true], ['schematic', sch, false],
  ])

  writeFileSync(page, '原始')
  utimesSync(page, new Date(), new Date(start + 5000))
  await delay(450)
  assert.equal(events.length, 2)

  unlinkSync(page)
  await delay(450)
  writeFileSync(page, '替换')
  await t.waitFor(() => assert.ok(events.length >= 3), { timeout: 3000 })
  assert.equal(events[2]?.contentChanged, true)
  writeFileSync(page, '关闭前')
  await delay(60)
  watcher.close()
  await delay(450)
  assert.equal(events.length, 3)
})
test('同一防抖期内后到的自写通知不会覆盖学生保存', async t => {
  const root = mkdtempSync(join(tmpdir(), 'heartbeat-'))
  const page = join(root, '点灯.esch2')
  writeFileSync(page, '原始')
  const events: SaveEvent[] = []
  const watcher = watchSaves(root, event => events.push(event))
  t.after(() => {
    watcher.close()
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(page, '学生保存')
  await delay(100)
  await watcher.ignoreOwnWrites(async () => writeFileSync(page, '自写'))
  await t.waitFor(() => assert.equal(events.length, 1), { timeout: 2000 })
  assert.equal(events[0]?.contentChanged, true)
})
