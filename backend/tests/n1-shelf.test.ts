import assert from 'node:assert/strict'
import test from 'node:test'
import shelf from '../content/shelf.json' with {type:'json'}
import {designBoard,tidyNets,type Event} from '../src/design/agent.ts'
import {known,readDevice,search} from '../src/design/library.ts'
import {draw} from '../src/design/draw.ts'
import {kinds,type Design} from '../src/design/model.ts'
import {planSchema,selectSchema,wiringSchema} from '../src/design/prompts.ts'
import {misfit,verify} from '../src/design/verify.ts'
import {answer,brief,tell} from '../src/design/talk.ts'
import type {Provider} from '../src/ai/provider.ts'
import {fake,plan,wiring} from './n1-fake.ts'


test('常用件表编号不重复，类别有效，电阻都写明阻值',()=>{
  assert.equal(known.size,shelf.length)
  for(const p of shelf){
    assert.match(p.lcsc,/^C\d+$/)
    assert.ok((kinds as readonly string[]).includes(p.kind),p.lcsc+' '+p.kind)
    assert.ok(p.name&&p.use)
    if(p.kind==='resistor') assert.equal(p.props?.Resistance,p.name)
    if(p.kind==='led') assert.match(p.props?.['Voltage - Forward(Vf)']??'',/^\d+(\.\d+)?V$/)
  }
})

test('编号精确取件，补上库里没写的参数和说明',async()=>{
  const rows:any[]=[{uuid:'u',libraryUuid:'l',name:'0603WAF1001T5E',symbolUuid:'s',footprintUuid:'f'}]
  const calls:string[][]=[]
  const eda={projectId:'p',pageId:'g',run:async(code:string,args:object)=>{
    const run=new (Object.getPrototypeOf(async()=>{}).constructor)('eda','__CLI__','setTimeout',code)
    return run({
      dmt_Project:{getCurrentProjectInfo:()=>({uuid:'p'})},
      dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:'g',documentType:1,parentProjectUuid:'p'})},
      sch_Document:{waitForAllDocsConsistent:()=>({ok:true})},
      lib_Device:{getByLcscIds:(ids:string[])=>{calls.push(ids);return rows},search:()=>{throw Error('不该模糊搜索')}}
    },{args},(fn:()=>void)=>fn())
  }}
  const found=await search(eda as any,['c21190'])
  assert.deepEqual(calls,[['C21190']])
  const [c]=[...found.values()][0]!
  assert.equal(c!.lcsc,'C21190')
  assert.equal(c!.props.Resistance,'1kΩ')
  assert.match(c!.description,/0603/)
})

test('点名常用件时不再问 AI 选料，方案和选料都能看到常用件表',async()=>{
  const f=fake('',(s)=>{
    if(s===planSchema) return {...plan,parts:plan.parts.map(p=>p.ref==='R1'?{...p,searches:['C25804']}:p)}
  })
  const name=plan.parts.find(p=>p.ref==='R1')!.searches[0]
  const run=f.eda.run
  f.eda.run=(code,args,ms)=>run('eda.lib_Device.getByLcscIds=()=>eda.lib_Device.search('+JSON.stringify(name)+').slice(2,3)\n'+code,args,ms)
  const events:Event[]=[]
  const r=await designBoard('路灯，电阻用 0603',{...f,onEvent:e=>events.push(e)})
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.equal(r.design.parts.find(p=>p.ref==='R1')!.device.lcsc,'C25804')
  const [first,choose]=f.requests.map(q=>JSON.parse(q.user))
  assert.ok(first.shelf.some((x:string)=>x.startsWith('C25804 resistor 10kΩ')))
  assert.ok(!('R1' in choose.candidates)&&'U1' in choose.candidates)
  const early=events.find(e=>e.plan)!
  assert.equal(events.indexOf(early),1)
  assert.equal(early.plan!.parts.length,plan.parts.length)
})

test('AI 自己的疑问只逼它再想一轮，仍在就留给用户看；查得出的问题必须改完',async()=>{
  let round=0
  const f=fake('',s=>s===wiringSchema?(round++,{...wiring,doubts:['灯板电流没说']}):undefined)
  const r=await designBoard('路灯',f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.equal(round,2)
  assert.deepEqual(r.design.doubts,['灯板电流没说'])
  assert.ok(f.parts.size)
})

test('芯片直接点灯按供电电压算，灌电流和拉电流都查，三极管开关按 0V 算',async()=>{
  const r=await designBoard('路灯',fake())
  assert.ok(r.ok)
  function board(ohms:string,sink:boolean,npn=false){
    const d=structuredClone(r.ok?r.design:null!)
    const led=d.parts.find(p=>p.ref==='LED1')!,res=d.parts.find(p=>p.ref==='R4')!
    res.device.props.Value=ohms
    led.device.props.Vf='2V'
    const anode=led.device.pins.find(p=>p.name==='A')!.number,cathode=led.device.pins.find(p=>p.name!=='A')!.number
    for(const n of d.nets) n.pins=n.pins.filter(p=>!/^(LED1|R4)\./.test(p))
    const [vcc,gnd]=['VCC','GND'].map(n=>d.nets.find(x=>x.name===n)!)
    // U1 换成一只单片机脚，灯接在脚和电源或地之间。
    const chip={...d.parts.find(p=>p.ref==='U1')!,ref:'U9',kind:npn?'transistor' as const:'mcu' as const}
    chip.device={...chip.device,props:{},pins:npn?[{number:'1',name:'B'},{number:'2',name:'E'},{number:'3',name:'C'}]:[{number:'1',name:'PD3'}]} as any
    d.parts.push(chip)
    d.blocks[0]!.refs.push('U9')
    d.nets.push({name:'PIN',kind:'signal',voltage:null,pins:[npn?'U9.3':'U9.1',sink?'LED1.'+cathode:'LED1.'+anode]} as any,
      {name:'MID',kind:'signal',voltage:null,pins:[sink?'LED1.'+anode:'LED1.'+cathode,'R4.1']} as any)
    ;(sink?vcc:gnd)!.pins.push('R4.2')
    if(npn){gnd!.pins.push('U9.2');d.nets.push({name:'BASE',kind:'signal',voltage:null,pins:['U9.1','R1.1']} as any)}
    return verify(d).problems.filter(p=>p.refs.includes('LED1')).map(p=>p.code)
  }
  for(const sink of [false,true]){
    assert.deepEqual(board('1kΩ',sink),[])
    assert.deepEqual(board('10Ω',sink),['led_current'])
  }
  assert.deepEqual(board('1kΩ',true,true),[])
})

test('符号或丝印有错的器件读到引脚就退回，换一个好的接着做',async()=>{
  const led=plan.parts.find(p=>p.ref==='LED1')!.searches[0]!,seen:any[]=[]
  const f=fake('silk',(s,data)=>{
    if(s!==selectSchema) return
    seen.push(data)
    if(!data.rejected.length) return
    // 退回后候选里不再有它。
    for(const list of Object.values<any[]>(data.candidates)) assert.ok(!list.some(c=>c.name===led))
    return {picks:[],again:Object.keys(data.candidates).map(ref=>({ref,searches:['没有这个']})),change:null}
  })
  const r=await designBoard('路灯',f)
  assert.ok(!r.ok)
  assert.equal(r.reason,'selection')
  assert.match(r.message,/LED1、LED2/)
  assert.match(seen[1].rejected[0],/丝印正极/)
  // 没坏的件不重选。
  assert.deepEqual(Object.keys(seen[1].candidates),['LED1','LED2'])
  assert.equal(f.parts.size,0)

  const p=structuredClone(r.design??(await designBoard('路灯',fake()) as any).design).parts[0]
  p.device.props={}
  p.device.pins=[{number:'0',name:'SH'},{number:'1',name:'VBUS'},{number:'0',name:'SH'}]
  assert.deepEqual(misfit(p).map(x=>x.code),['duplicate_pin'])
})

test('夹在两个信号之间的二极管只提醒，极性电容要用户确认',async()=>{
  const r=await designBoard('路灯',fake())
  assert.ok(r.ok)
  function between(kind:'diode'|'capacitor'){
    const d=structuredClone(r.ok?r.design:null!)
    const led=d.parts.find(p=>p.ref==='LED1')!
    d.parts.push({...led,ref:'D9',kind,role:'充电回路',spec:'电解',device:{...led.device,pins:[{number:'1',name:'A'},{number:'2',name:'K'}]}} as any)
    d.blocks[0]!.refs.push('D9')
    d.nets.push(...['1','2'].map(n=>({name:'S'+n,kind:'signal',voltage:null,pins:['D9.'+n,'R9.'+n]})) as any)
    return verify(d)
  }
  const diode=between('diode')
  assert.ok(diode.doubts.some(x=>x.startsWith('D9 ')&&x.includes('焊之前')))
  assert.deepEqual(diode.confirm,[])
  const [c]=between('capacitor').confirm
  assert.equal(c!.ref,'D9')
  assert.match(c!.message,/正极接 S1，负极接 S2/)
})

test('二极管看接法判断方向：并在蜂鸣器两端要反着，串在电源里装反要拦，跨在稳压芯片上的保护管放行',async()=>{
  const made=await designBoard('路灯',fake())
  assert.ok(made.ok)
  function flagged(anode:string,cathode:string,change:(d:Design)=>void=()=>{}){
    const d=structuredClone(made.ok?made.design:null!)
    const led=d.parts.find(p=>p.ref==='LED1')!
    // 角色故意不写「续流」，AI 的措辞不固定。
    d.parts.push({...led,ref:'D9',kind:'diode',role:'蜂鸣器反向尖峰保护',device:{...led.device,props:{},pins:[{number:'1',name:'K'},{number:'2',name:'A'}]}} as any)
    d.blocks[0]!.refs.push('D9')
    d.nets.push({name:'V9',kind:'power',voltage:9,pins:['X1.1','X1.2']},{name:'SIG',kind:'signal',voltage:null,pins:['X1.3','X1.4']} as any)
    change(d)
    for(const [name,pin] of [[anode,'D9.2'],[cathode,'D9.1']] as const) d.nets.find(n=>n.name===name)!.pins.push(pin)
    return verify(d).problems.some(p=>p.code==='polarity'&&p.refs.includes('D9'))
  }
  const buzzer=(d:Design)=>{d.parts.find(p=>p.ref==='J2')!.kind='buzzer'}
  assert.equal(flagged('LAMP_NEG','VCC',buzzer),false)
  assert.equal(flagged('VCC','LAMP_NEG',buzzer),true)
  assert.equal(flagged('V9','VCC'),false)
  assert.equal(flagged('VCC','V9'),true)
  assert.equal(flagged('VCC','GND'),true)
  assert.equal(flagged('GND','SIG'),false)
  assert.equal(flagged('SIG','VCC'),false)
  assert.equal(flagged('VCC','V9',d=>{
    const u=d.parts.find(p=>p.ref==='U1')!
    d.parts.push({...u,ref:'U8',kind:'regulator',device:{...u.device,props:{},pins:[{number:'1',name:'VIN'},{number:'2',name:'VOUT'}]}} as any)
    d.nets.find(n=>n.name==='V9')!.pins.push('U8.1')
    d.nets.find(n=>n.name==='VCC')!.pins.push('U8.2')
  }),false)
})

test('库里只写脚号的继电器和电解电容用核对过的脚名，没核对过的电解退回重选',async()=>{
  for(const lcsc of ['C35449','C30431','C37308']){
    const names=known.get(lcsc)!.pins as Record<string,string>,numbers=Object.keys(names)
    const eda={projectId:'p',pageId:'g',run:async()=>({pins:numbers.map(n=>({number:n,name:n})),pads:numbers.map(n=>({padNumber:n})),source:undefined})}
    const d=await readDevice(eda as any,{uuid:'u',libraryUuid:'l',lcsc,name:lcsc,footprint:'f',description:'',props:{},
      symbol:{uuid:'s',libraryUuid:'l'},package:{uuid:'f',libraryUuid:'l'}} as any)
    assert.deepEqual(Object.fromEntries(d.pins.map(p=>[p.number,p.name])),names)
  }
  const cap=(name:string)=>({ref:'C1',kind:'capacitor',role:'储能',why:'',spec:'100uF 电解',
    device:{name:'电解',props:{},pins:[{number:'1',name:name?'+':'1'},{number:'2',name:name?'-':'2'}]}}) as any
  assert.deepEqual(misfit(cap('')).map(p=>p.code),['polarity_unknown'])
  assert.deepEqual(misfit(cap('有')),[])
})

test('画图时，库里脚名只写编号的按编号核对，脚名真的不同仍要停下',async()=>{
  const made=await designBoard('路灯',fake())
  assert.ok(made.ok)
  // numeric 模式下电解在嘉立创里读回来只有 1、2，设计里是核对过的 + 和 -。
  const f=fake('numeric')
  await draw(made.design,f.eda as any)
  assert.equal(f.parts.size,made.design.parts.length)
  // 找一只改了名也不影响电路检查的脚，确认拦住它的是画图时的核对。
  const wrong=made.design.parts.flatMap(p=>p.device.pins.map((q,i)=>({ref:p.ref,i,q}))).filter(x=>x.q.name!==x.q.number).map(({ref,i})=>{
    const d=structuredClone(made.design)
    d.parts.find(p=>p.ref===ref)!.device.pins[i]!.name='别的脚'
    return {d,ref}
  }).find(x=>!verify(x.d).problems.length)!
  await assert.rejects(draw(wrong.d,fake().eda as any),new RegExp(wrong.ref+' 实际脚号或脚名与设计不一致'))
})

test('格式错了把错处告诉 AI 重写，连错三次才放弃',async()=>{
  const seen:any[]=[]
  const broken=(times:number)=>(s:unknown,data:any)=>{
    if(s!==planSchema) return
    seen.push(data.format)
    return seen.length<=times?{...plan,title:7}:undefined
  }
  const r=await designBoard('路灯',fake('',broken(2)))
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.equal(seen.length,3)
  assert.equal(seen[0],undefined)
  assert.match(seen[1].errors[0],/^title /)
  assert.equal(seen[2].answer.title,7)
  seen.length=0
  const bad=await designBoard('路灯',fake('',broken(9)))
  assert.deepEqual([bad.ok,!bad.ok&&bad.reason,seen.length],[false,'invalid_output',3])
})

test('网络名写法不合格由程序改好，不重名，不动原有的网，也不为它返工',async()=>{
  const net=(name:string)=>({name,kind:'signal' as const,voltage:null,pins:['R1.1','R2.1']})
  const names=(list:string[],previous?:any,removeNets:string[]=[])=>{
    const w=tidyNets({...wiring,nets:list.map(net),removeNets},previous)
    return [w.nets.map(n=>n.name),w.removeNets]
  }
  assert.deepEqual(names(['+3.3V','USB_D+','USB_D-','~RESET','sda','a/b','电源','地'])[0],
    ['+3V3','USB_D+','USB_D_N','N_RESET','SDA','A_B','NET','NET_2'])
  assert.deepEqual(names(['+3.3V','+3V3'])[0],['+3V3_2','+3V3'])
  assert.deepEqual(names(['+5V','+3.3V'],{nets:[{name:'+5V'},{name:'+3V3'}]},['+3V3']),[['+5V','+3V3_2'],['+3V3']])

  let round=0
  const r=await designBoard('路灯',fake('',s=>s===wiringSchema?(round++,
    {...wiring,nets:wiring.nets.map(n=>n.name==='VCC'?{...n,name:'+5.0V'}:n)}):undefined))
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.equal(round,1)
  assert.ok(r.design.nets.some(n=>n.name==='+5V0'))
})

test('讲解只收得到的功能块和网络，回答过滤位号，正在画时不接受改动',async()=>{
  const made=await designBoard('路灯',fake())
  assert.ok(made.ok)
  const d=made.design
  assert.ok(brief(d).nets.some(n=>n.pins.some(p=>/^U1\.\d+\(.+\)$/.test(p))))
  const reply=(value:unknown):Provider=>async()=>({ok:true,value})
  const id=d.blocks[0]!.id
  assert.deepEqual(await tell(d,reply({blocks:[{id,say:' 供电 ',flow:['VCC','没有','GND']},{id:'x',say:'多余',flow:[]}]})),
    {[id]:{say:'供电',flow:['VCC','GND']}})
  assert.deepEqual(await tell(d,async()=>({ok:false,reason:'timeout'})),{})
  assert.deepEqual(await tell(d,reply({乱:1})),{})
  const said={reply:'换成 12V 要动 U1。',emotion:'happy',change:'改成 12V 供电',board:null,refs:['U1','U77']}
  const now={stage:'done',issues:[]}
  const free=await answer(d,'改成 12V',{...now,canChange:true},{provider:reply(said)})
  assert.ok(free.ok)
  assert.deepEqual([free.value.change,free.value.refs],['改成 12V 供电',['U1']])
  const busy=await answer(d,'改成 12V 和四层',{...now,canChange:false},{provider:reply({...said,board:{layers:4,size:null}})})
  assert.ok(busy.ok&&busy.value.change===null&&busy.value.board===null)
  assert.deepEqual(await answer(d,'?',{...now,canChange:true},{provider:reply({...said,reply:' '})}),{ok:false,reason:'invalid_output'})
})

test('小芯把 PCB 指令和电路改动分开，单独重布也保留 board，层数和尺寸必须合法',async()=>{
  const made=await designBoard('路灯',fake())
  assert.ok(made.ok)
  const ask=(said:string,board:unknown,change:string|null=null)=>answer(made.design,said,{stage:'done',issues:[],canChange:true},{
    provider:async({system})=>{
      assert.match(system,/顶层信号、第二层地、第三层电源、底层信号/)
      assert.match(system,/四层打板更贵/)
      assert.match(system,/飞线.*超出板框/)
      assert.match(system,/嘉立创里手动拖动/)
      return {ok:true,value:{reply:'准备调整',emotion:'happy',refs:[],board,change}}
    }
  })
  for(const [said,board,change] of [
    ['重新摆放并布线',{layers:null,size:null},null],['把板框放大',{layers:null,size:'bigger'},null],
    ['改四层并缩小',{layers:4,size:'smaller'},null],['改两层并换电阻',{layers:2,size:null},'换电阻'],
    ['把 R1 放到左上角',null,null]
  ] as const){
    const result=await ask(said,board,change)
    assert.ok(result.ok)
    assert.deepEqual([result.value.board,result.value.change],[board,change])
  }
  for(const board of [{layers:3,size:null},{layers:2,size:'large'},{layers:4}])
    assert.deepEqual(await ask('重新布线',board),{ok:false,reason:'invalid_output'})
})
