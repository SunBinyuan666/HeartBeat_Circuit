import test from 'node:test'
import assert from 'node:assert/strict'
import { EdaAdapter } from '../src/eda/adapter.ts'
import { createCli } from '../src/eda/cli.ts'
import { sessionForTitle } from '../src/eda/session.ts'

test('同名会话优先可见且有工程的窗口', async () => {
  const rows = ['后台','关闭','主页','工程','其他'].map((sessionId,i)=>({
    sessionId,title:i===4?'B':'A',headless:i===0,status:i===1?'closed':'alive'
  }))
  const cli = createCli({command:'fake', run:async (_,args)=>{
    const value = args[0]==='session' ? rows : args[2]==='主页' ? null : {uuid:'a'}
    return {stdout:JSON.stringify({ok:true,value}),exitCode:0}
  }})
  assert.equal((await sessionForTitle('A',cli)).sessionId,'工程')
  await assert.rejects(sessionForTitle('C',cli),{code:'NO_WINDOW'})
})

test('只读轮询跨分屏未保存状态，保存及关闭工程', async () => {
  let open = true, reads = 0
  const eda = {
    dmt_Project:{getCurrentProjectInfo:()=>open?{uuid:'a',friendlyName:'灯'}:null},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({documentType:1})},
    dmt_Schematic:{getCurrentSchematicPageInfo:()=>({name:'P1'})},
    dmt_EditorControl:{getSplitScreenTree:()=>({children:[
      {tabs:[{title:'P1'}]}, {children:[{tabs:[{title:'PCB',isUnSaved:++reads<3}]}]}
    ]})}
  }
  const cli = createCli({command:'fake', run:async (_,args,code)=>{
    assert.doesNotMatch(code,/getNetlist/)
    const run = new Function('eda','__CLI__','return (async()=>{'+code+'})()')
    const value = await run(eda,{args:JSON.parse(args[args.indexOf('--args')+1]!)})
    return {stdout:JSON.stringify({ok:true,value}),exitCode:0}
  }})
  const adapter = new EdaAdapter('1',cli)
  const first = await adapter.watchStatus()
  assert.deepEqual(first,{projectId:'a',projectName:'灯',documentType:1,pageName:'P1',unsaved:true,unsavedTabs:['PCB']})
  assert.deepEqual(await adapter.watchStatus(first),{...first,unsaved:false,unsavedTabs:[]})
  assert.equal(reads,3)
  open = false
  assert.deepEqual(await adapter.watchStatus(),{projectId:null,projectName:null,documentType:null,pageName:null,unsaved:false,unsavedTabs:[]})
})
