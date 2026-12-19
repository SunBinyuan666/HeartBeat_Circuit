import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compareConnectivity, hasSeriesResistor, parseJlcNetlist, parseProtel2Netlist } from '../src/circuit/netlist.ts'

const fixture = (name: string) => readFileSync(new URL('./fixtures/blink.' + name, import.meta.url), 'utf8')
const jlc = fixture('jlceda.json')
const protel = fixture('protel2.net')

test('真实点灯板两种网表一致，保留嘉立创未连接引脚', () => {
  const a = parseJlcNetlist(jlc)
  const b = parseProtel2Netlist(protel)
  assert.deepEqual(compareConnectivity(a, b), [])
  assert.deepEqual(a.nets, b.nets)
  assert.equal(a.nets.size, 8)
  assert.equal(a.components.get('U1')?.pins.size, 48)
  assert.equal(a.nets.has(''), false)
  for (const conn of [a, b]) {
    assert.deepEqual(conn.nets.get('PA5'), ['R1.1', 'U1.15'])
    assert.equal(conn.components.get('R1')?.value, '680Ω')
    assert.deepEqual(hasSeriesResistor(conn, 'U1.15', 'D1.2'), {
      connected: true, throughResistor: true, bypassed: false, resistors: ['R1'],
    })
  }
})

test('移走一只脚时列出新旧网络，拒绝同一脚同时归属两网', () => {
  const moved = protel.replace(/^D1-2 .+$/m, '').replace('U1-15 ', 'D1-2 LED-A Input\nU1-15 ')
  const changed = parseProtel2Netlist(moved)
  assert.deepEqual(compareConnectivity(parseJlcNetlist(jlc), changed), ['D1.2 LED_A → PA5'])
  assert.equal(hasSeriesResistor(changed, 'U1.15', 'D1.2').bypassed, true)
  assert.throws(() => parseProtel2Netlist(protel + '\n(\nPA5\nD1-2 LED-A Input\n)'), /D1\.2/)
})

test('带连字符的位号按最后一段拆脚号，报告单脚缺失', () => {
  const renamed = parseProtel2Netlist(protel.replaceAll('D1', 'D-LED-1'))
  assert.deepEqual(renamed.nets.get('LED_A'), ['D-LED-1.2', 'R1.2'])
  const changed = parseProtel2Netlist(protel.replace(/^D1-2 .+$/m, ''))
  assert.deepEqual(compareConnectivity(parseJlcNetlist(jlc), changed), ['D1.2 LED_A → 未连接'])
})

test('短接电阻、直连和悬空都不能判为经过电阻', () => {
  const conn = parseJlcNetlist(jlc)
  for (const id of ['D1', 'R1']) conn.components.get(id)!.pins.get('2')!.net = 'PA5'
  const check = () => hasSeriesResistor(conn, 'U1.15', 'D1.2')
  assert.equal(check().bypassed, true)
  assert.equal(check().throughResistor, false)
  conn.components.delete('R1')
  assert.equal(check().connected, true)
  assert.equal(check().throughResistor, false)
  conn.components.get('D1')!.pins.get('2')!.net = ''
  assert.equal(check().connected, false)
})
