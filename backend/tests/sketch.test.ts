import assert from 'node:assert/strict'
import {test} from 'node:test'
import {sketch} from '../src/lesson/sketch.ts'
import {board} from './board.ts'

test('按接线认槽位，换位号、调换顺序，多余元件不重复占位',()=>{
  const b=board()
  const lamp=b.part('D1'), pull=b.part('R2'), limit=b.part('R1'), rc=b.part('C6')
  lamp.designator='LED30'
  pull.designator='R1'
  limit.designator='R2'
  rc.designator='C10'
  b.page.parts.reverse()
  const {parts}=sketch(b.circuit())
  assert.equal(parts.D1.ref,'LED30')
  assert.deepEqual(parts.D1.ids,[lamp.primitiveId])
  assert.equal(parts.R1.ref,'R2')
  assert.equal(parts.R2.ref,'R1')
  assert.equal(parts.C6.ref,'C10')
  assert.equal(new Set(Object.values(parts).flatMap(p=>p.ids)).size,10)
})

test('旁路线存在才显示，接反取回合的原始问题，删除灯后两端都变虚',()=>{
  const b=board()
  b.join('R1.1','R1.2')
  const s=sketch(b.circuit())
  assert.ok(s.links.bypass?.problem && s.links.bypass.on)
  assert.deepEqual(s.goals.resistor,b.goal('resistor'))
  b.page.wires.pop()
  b.cut('D1.C')
  b.move('D1.A','C1.2')
  const reversed=sketch(b.circuit())
  assert.deepEqual(reversed.goals.led,b.goal('led'))
  assert.equal(reversed.goals.led.status,'problem')
  assert.ok(!reversed.links.bypass && !reversed.links.cathode.on)
  b.remove('D1')
  const removed=sketch(b.circuit())
  assert.ok(!removed.parts.D1.present && !removed.links.anode.on && !removed.links.cathode.on)
})

test('BOOT0 直接接地不虚构电阻，单个断脚不影响其它连线',()=>{
  const b=board()
  b.remove('R2')
  b.move('U1.BOOT0','C1.2')
  b.cut('U1.VBAT')
  b.cut('J2.3')
  const s=sketch(b.circuit())
  assert.equal(s.goals.boot0.status,'pass')
  assert.ok(!s.parts.R2.present && s.links.boot.on && s.links.pull.on)
  assert.ok(!s.links.supply.on && s.links.ground.on)
  assert.ok(!s.links.pa14.on && s.links.pa13.on)
})

test('复位短接地不占用去耦电容，断开一端仍显示另一端接地',()=>{
  const b=board()
  b.join('U1.NRST','C1.2')
  const short=sketch(b.circuit())
  assert.equal(short.goals.reset.status,'problem')
  assert.equal(short.parts.C6.ref,'C6')
  assert.ok(short.parts.C3.present && short.links.c3High.on)
  b.page.wires.pop()
  b.cut('C6.1')
  b.cut('R2.1')
  const open=sketch(b.circuit())
  assert.ok(open.parts.C6.present && !open.links.reset.on && open.links.resetGround.on)
  assert.ok(open.parts.R2.present && !open.links.boot.on && open.links.pull.on)
})
