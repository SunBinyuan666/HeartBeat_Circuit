import assert from 'node:assert/strict'
import type {Provider} from '../src/ai/provider.ts'
import type {Eda} from '../src/design/library.ts'
import {planSchema,repairSchema,selectSchema,wiringSchema} from '../src/design/prompts.ts'
import lamp from './fixtures/n1-lamp.json' with {type:'json'}

export const plan=planSchema.parse({title:'路灯',summary:'5V 自动路灯',assumptions:[],questions:[],unsupported:null,
  blocks:[['J1','C4','C3','U1','C2'],['LDR1','RV1','R1','C1'],['R2','R3','Q1','R4','LED1','R5','LED2','J2']]
    .map((refs,i)=>({id:String(i),name:'组'+i,purpose:'功能分组',refs})),
  parts:lamp.parts.map(({ref,role,why,kind,name})=>({ref,role,why,kind,spec:name,searches:[name]})),remove:[],rewire:[]})
export const wiring=wiringSchema.parse({nets:lamp.nets.map(n=>({...n,
  kind:n.name==='VCC'?'power':n.name==='GND'?'ground':'signal',voltage:n.name==='VCC'?5:n.name==='GND'?0:null})),
  nc:lamp.nc,doubts:[],removeNets:[],layout:{
    edge:['J1','J2','RV1'].map(ref=>({ref,why:'操作'})),
    near:[['C3','U1'],['R4','LED1'],['R5','LED2']].map(([ref,to])=>({ref,to,why:'就近'})),
    apart:['LED1','LED2'].map(from=>({ref:'LDR1',from,why:'避光'})),rows:[]}})

type Request=Parameters<Provider>[0]
type Row={ref:string;device:{uuid:string};x:number;y:number}
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
export function fake(mode='',override?:(schema:Request['schema'],data:any)=>unknown){
  const requests:Request[]=[],words:string[]=[],parts=new Map<string,Row>(),wires=new Map<string,{line:number[];net:string}>()
  const views:number[][]=[],opened:string[]=[]
  let busy=false,count=0,saved=0
  const lookup=(uuid:string)=>lamp.parts.find(p=>p.uuid===uuid)!
  // 试跑电解只有脚号。正常用例模拟库中带明确正负脚名的版本。
  const pins=(uuid:string)=>lookup(uuid).pins.map(([n,name,x,y,r])=>({
    pinNumber:String(n),pinName:mode!=='numeric'&&['C1','C4'].includes(lookup(uuid).ref)?(n==='1'?'+':'-'):String(name),
    // 「tall」把 U1 当成上百个脚的大芯片：比一张图纸还高。
    dx:Number(x)+5,dy:(Number(y)-5)*(mode==='tall'&&lookup(uuid).ref==='U1'?30:1),rotation:Number(r)
  }))
  const live=(p:Row)=>pins(p.device.uuid).map(q=>({...q,x:p.x+q.dx,y:p.y+q.dy}))
  const extent=(id:string)=>{
    const q=live(parts.get(id)!),xs=q.map(p=>p.x),ys=q.map(p=>p.y)
    return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)] as const
  }
  const clear=(a:string,b:string)=>{
    const p=extent(a),q=extent(b)
    return p[0]>q[2]||q[0]>p[2]||p[1]>q[3]||q[1]>p[3]
  }
  const api={
    dmt_Schematic:{getAllSchematicPagesInfo:()=>[{uuid:'page'}]},
    dmt_EditorControl:{openDocument(id:string){opened.push(id);return 'tab'},waitForDocumentReady:()=>true,zoomToRegion(...area:number[]){
      views.push(area)
      if(mode==='tiny') throw Error('缩放失败')
    }},
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'project'})},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:'page',documentType:1,parentProjectUuid:'project'})},
    sch_Document:{waitForAllDocsConsistent:()=>({ok:true}),save:()=>++saved},
    sch_Primitive:{getPrimitivesBBox:([id]:string[])=>mode==='tiny'?{minX:0,minY:0,maxX:250,maxY:250}:mode==='sheet'&&id==='sheet'?{minX:0,minY:0,maxX:1170,maxY:825}:undefined},
    lib_Device:{search(key:string){
      words.push(key)
      if(mode==='cold'&&words.length===1) throw Error('DOCUMENT_NOT_READY')
      const p=lamp.parts.find(p=>p.name===key)
      if(!p) return []
      const hit={...p,supplierId:p.lcsc,symbolUuid:p.uuid,footprintUuid:p.uuid,footprintName:p.footprint,
        otherProperty:p.ref==='U1'?{'Supply Voltage':'2V~15V'}:{}}
      return [{...hit,supplierId:'C99001',uuid:'bad'},{...hit,supplierId:null,uuid:'bad2'},hit,hit]
    }},
    lib_Symbol:{getGeometry:(uuid:string)=>mode==='fallback'?undefined:{pins:pins(uuid)}},
    lib_Footprint:{
      getGeometry:(uuid:string)=>mode==='source'?undefined:
        {pads:pins(uuid).map(q=>({padNumber:q.pinNumber,x:Number(q.pinNumber)*10,y:0}))},
      getDocumentSource(uuid:string){
        if(lookup(uuid).kind!=='led') return
        if(mode==='silk') return '{"type":"STRING"}||{"layerId":3,"text":"+","x":9,"y":0}|'
        if(mode==='source') return [
          '{"type":"PAD"}||{"layerId":1,"num":"1","centerX":10,"centerY":0}|',
          '{"type":"PAD"}||{"layerId":1,"num":"2","centerX":20,"centerY":0}|',
          '{"type":"LINE"}||{"layerId":3,"startX":10,"startY":2,"endX":10,"endY":4}|',
          '{"type":"POLY"}||{"layerId":3,"path":[9,3,"L",11,3]}|'
        ].join('\n')
      }
    },
    sch_PrimitiveComponent:{
      getAll:()=>[...(['tiny','sheet'].includes(mode)?[{getState_ComponentType:()=>'sheet',getState_PrimitiveId:()=>'sheet'}]:[]),
        ...[...parts].map(([id,p])=>({
        getState_PrimitiveId:()=>id,getState_Designator:()=>p.ref,getState_Device:()=>p.device,
        getState_X:()=>p.x,getState_Y:()=>p.y,getState_Rotation:()=>0,getState_Mirror:()=>false
      }))],
      async create(device:Row['device'],x:number,y:number){
        assert.equal(busy,false)
        busy=true
        await Promise.resolve()
        const id=String(++count)
        parts.set(id,{device,x,y,ref:''})
        for(const other of parts.keys()) if(other!==id) assert.ok(clear(id,other),'量尺寸时压住了 '+parts.get(other)!.ref)
        busy=false
        return {getState_PrimitiveId:()=>id}
      },
      modify(id:string,props:{designator?:string;x?:number;y?:number}){
        const p=parts.get(id)!
        if(props.designator) p.ref=props.designator
        if(props.x!=null){p.x=props.x;p.y=props.y!}
        return true
      },
      getAllPinsByPrimitiveId:(id:string)=>live(parts.get(id)!).map(q=>({
        getState_PinNumber:()=>q.pinNumber,getState_PinName:()=>q.pinName,getState_Rotation:()=>q.rotation,
        getState_X:()=>q.x,getState_Y:()=>q.y
      })),
      delete:(ids:string[])=>ids.every(id=>parts.delete(id))
    },
    sch_PrimitiveWire:{
      getAll:()=>[...wires].map(([id,w])=>({
        getState_PrimitiveId:()=>id,getState_Line:()=>w.line,getState_Net:()=>w.net
      })),
      create(line:number[],net:string){
        if(mode==='wire'&&wires.size===21) throw Error('画线中断')
        const id=String(++count)
        wires.set(id,{line,net})
        return {getState_PrimitiveId:()=>id,getState_Net:()=>net}
      },
      delete:(ids:string[])=>ids.every(id=>wires.delete(id))
    },
    sch_Netlist:{getNetlist(){
      const components=[...parts.values()].map(p=>({props:{Designator:p.ref},
        pinInfoMap:Object.fromEntries(live(p).map(q=>{
          const w=[...wires.values()].find(w=>w.line[0]===q.x&&w.line[1]===q.y)
          return [q.pinNumber,{net:mode==='mismatch'&&p.ref==='U1'?'BAD':w?.net??''}]
        }))}))
      return JSON.stringify({components})
    }}
  }
  const eda:Eda={projectId:'project',pageId:'page',run(code,args,ms){
    assert.ok(ms<=150000)
    return new AsyncFunction('eda','__CLI__','setTimeout',code)(api,{args:structuredClone(args)},(fn:()=>void)=>fn())
  }}
  const provider:Provider=async input=>{
    requests.push(input)
    const {schema,user}=input,data=JSON.parse(user)
    let value=override?.(schema,data)
    // 用例没专门写修正的回答时，当作只改接线。
    if(schema===repairSchema) value??={parts:[],remove:[],note:'',wiring:override?.(wiringSchema,data)??wiring}
    if(!value){
      if(schema===planSchema) value=plan
      else if(schema===selectSchema){
        const refs=Object.keys(data.candidates),found=refs.filter(ref=>data.candidates[ref].length)
        value={picks:found.map(ref=>{
          assert.equal(data.candidates[ref].length,1)
          return {ref,uuid:data.candidates[ref][0].uuid}
        }),again:refs.filter(ref=>!found.includes(ref)).map(ref=>({ref,searches:['没有这个']})),change:null}
      }
      else value=wiring
    }
    if(schema===selectSchema) value={named:[],note:'',...value as object}
    return {ok:true,value}
  }
  return {provider,eda,api,clear,extent,parts,wires,requests,words,views,opened,get saved(){return saved}}
}
