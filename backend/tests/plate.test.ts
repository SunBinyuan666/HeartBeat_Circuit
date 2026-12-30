import assert from 'node:assert/strict'
import test from 'node:test'
import {checklist,isPlate,plain,plateCost,type Plate} from '../src/pcb/plate.ts'

const of=(patch:Partial<Plate>):Plate=>({...plain,...patch})
test('估的打板费和 2026-12-30 在下单页上点出来的价格相差不超过两毛美元',()=>{
  const seen:[Partial<Plate>,number,number,number][]=[
    [{finish:'osp'},60,50,2],[{},60,50,3.2],[{finish:'gold'},60,50,18.9],[{finish:'osp',via:'plug'},60,50,18.57],[{via:'plug'},60,50,19.77],
    [{count:10},60,50,6.2],[{count:10,finish:'gold'},60,50,22.3],[{count:20},60,50,11.2],[{count:20,finish:'gold'},60,50,27.8],
    [{count:20,finish:'osp',via:'plug'},60,50,26.44],[{count:30},60,50,14.2],[{count:30,finish:'gold'},60,50,31.4],
    [{},100,100,3.3],[{count:10},100,100,6.6],[{count:20},100,100,25.3],[{count:30},100,100,35.4],
    [{color:'blue'},60,50,3.2],[{thickness:'0.8'},60,50,3.2],
  ]
  for (const [p,w,h,price] of seen) assert.ok(Math.abs(plateCost(of(p),w,h)!-price)<=0.2,JSON.stringify([p,w,h,plateCost(of(p),w,h),price]))
})
test('超过 100 mm 没核对过价格，写未知',()=>{
  assert.equal(plateCost(plain,101,50),null)
  assert.equal(plateCost(plain,0,50),null)
})
test('清单用网页上的叫法，国内站的尺寸是厘米，国际站是毫米',()=>{
  const at=(to:'cn'|'global',p=plain,smt=false)=>Object.fromEntries(checklist(p,{width:60,height:50.4},to,smt).map(r=>[r.name,r.value]))
  assert.equal(at('cn')['板子尺寸'],'6.00 × 5.04 CM')
  assert.equal(at('global').Dimensions,'60.0 * 50.4 mm')
  assert.deepEqual([at('cn')['阻焊覆盖'],at('cn')['焊盘喷镀'],at('cn')['成品板厚']],['过孔盖油','无铅喷锡','1.6'])
  assert.deepEqual([at('global')['Via Covering'],at('global')['Surface Finish'],at('global')['PCB Thickness']],['Tented','LeadFree HASL','1.6mm'])
  assert.equal(at('cn',of({color:'black'}))['阻焊颜色'],'哑黑色')
  // 白板印白字等于没印。
  assert.equal(at('cn',of({color:'white'}))['字符颜色'],'黑色')
  assert.equal(at('global',of({color:'white'})).Silkscreen,'Black')
  assert.equal(at('cn',plain,true)['是否SMT贴片'],'需要')
})
test('只收认识的选项',()=>{
  assert.ok(isPlate(plain))
  for (const bad of [null,{},of({count:7 as 5}),of({color:'toString' as 'green'}),of({thickness:'9' as '1.6'}),'x']) assert.ok(!isPlate(bad))
})
