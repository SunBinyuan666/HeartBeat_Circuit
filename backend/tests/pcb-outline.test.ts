import assert from 'node:assert/strict'
import {test} from 'node:test'
import {outline} from '../src/pcb/outline.ts'
import {script} from '../src/pcb/scripts.ts'

// 源数据和外框都来自真实嘉立创 4.1.140，外框已扣掉 5 mil 的半个线宽。
const real:[string,(string|number)[],number[]][]=[
  ['直线板框',[0,0,'L',1240,0,1240,-980,0,-980,0,0],[0,-980,1240,0]],
  ['矩形',['R',100,-100,300,200,0,0],[100,-300,400,-100]],
  ['转过 90° 的矩形',['R',100,-100,300,200,90,0],[100,-100,300,200]],
  ['圆形',['CIRCLE',500,-500,100],[400,-600,600,-400]],
  ['带圆角的板框',[0,0,'L',400,0,'ARC',-90,500,-100,'L',500,-400,0,-400,0,0],[0,-400,500,0]]
]
for(const [name,source,box] of real) test('读板框：'+name,()=>{
  const p=outline(source),xs=p.map(q=>q.x),ys=p.map(q=>q.y)
  for(const [i,v] of [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)].entries())
    assert.ok(Math.abs(v-box[i]!)<0.01,name+' '+v+' '+box[i])
  assert.ok(Math.hypot(p[0]!.x-p.at(-1)!.x,p[0]!.y-p.at(-1)!.y)<0.01)
})
test('圆角向外凸，没画完的线不会被当成闭合',()=>{
  const p=outline([0,0,'L',400,0,'ARC',-90,500,-100])
  assert.ok(p.some(q=>q.x>460 && q.y>-36))
  assert.notDeepEqual(p[0],p.at(-1))
})
test('嵌进嘉立创脚本后仍是能运行的代码，也不再调用空接口',()=>{
  const text=script({kind:'read'})
  assert.doesNotMatch(text,/discretize/)
  assert.doesNotThrow(()=>new Function('return async()=>{'+text+'}'))
})
