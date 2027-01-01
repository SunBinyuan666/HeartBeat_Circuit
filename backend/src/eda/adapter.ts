import type { RawCircuit } from '../circuit.ts'
import type { PinLayouts, Plan, PlanPart } from '../lesson/plan.ts'
import type { Issue } from '../rules.ts'
import { createHash } from 'node:crypto'
import { EdaError, type Cli } from './cli.ts'
import { invoke, listSessions } from './session.ts'
import { poll, script, type Execute, type Result } from '../pcb/scripts.ts'
import {setTimeout as delay} from 'node:timers/promises'
import * as scripts from './scripts.ts'
import type { RawBoard } from '../pcb/board.ts'
import { watch, type EditorStatus, type Watch } from './watch.ts'

export type { EditorStatus }

type Context = {
  projectId:string; projectName:string; documentType:number|null; documentId:string|null
  schematicName?:string; pageName?:string
}
type DrcItem = {
  type:'fatalError'|'error'|'warn'; rule:string; net?:string
  primitives:{primitiveId:string; sheet:string; designator:string|null; name:string}[]
}
type Placement = {designator:string; x:number; y:number; rotation:number}
type Component = Placement & {id:string; mirror:boolean; device:{libraryUuid:string;uuid:string}; value:string|null}
type Wire = {id:string; line:number[]; net:string|null}
export type Undo = {
  projectId:string; pageId:string; added:Component[]; removed:(Component & {pins?:PlanPart['pins']})[]
  before:Wire[]; after:Wire[]
}
type Demo = Omit<Placement,'rotation'> & {deviceName:string; nets:[string,string]}
const editTimeoutMs = 150_000
// 小板布线只要几秒，八十件以上的板重布时两分钟还布不完。
const routeTimeoutMs = 300_000

export function hashFingerprint(state:object) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex')
}

export class EdaAdapter {
  private id: string
  private cli?: Cli

  constructor(sessionId:string, cli?:Cli) {
    this.id = sessionId
    this.cli = cli
  }

  private async read<T>(code:string, args:object = {}, timeout=30000) {
    const result = await invoke<T>(this.id,code,args,timeout,this.cli)
    if (result == null) throw new EdaError('NO_PROJECT','当前窗口未打开工程')
    return result
  }

  readCircuit() {
    return this.read<RawCircuit>(scripts.readCircuit,{},15000)
  }

  pcb:Execute=async(projectId,op,before,signal)=>{
    const deadline=Date.now()+(op.kind==='route'?routeTimeoutMs:editTimeoutMs)
    const timeout=()=>Math.max(1,deadline-Date.now())
    // 参数走命令行，放不下整块板的快照和图片，它们只写在脚本里。
    const args={projectId,op:op.kind==='undo'||op.kind==='print'?{kind:op.kind}:op}
    signal?.throwIfAborted()
    if(op.kind!=='route'){
      const result=await this.read<Result>(script(op,before),args,timeout())
      if(op.kind==='export') result.path=(await listSessions(this.cli)).find(s=>s.sessionId===this.id)?.path ?? undefined
      return result
    }
    if(!before) throw Error('布线前没有核对电路板')
    const handle=await this.read<{jobId:string;groupId:string}>(script(op,before),args,timeout())
    for(;;){
      await delay(350)
      // 布线通常只要一两秒，用户点停止也等它布完，免得留下半截走线。
      const cancel=timeout()<20000
      const result=await this.read<{pending:boolean}>(poll(before),{...args,...handle,cancel},timeout())
      if(!result.pending) return this.read<Result>(script({kind:'read'}),args,timeout())
    }
  }

  async draw(projectId:string,plan:Plan) {
    const result = await this.read<{raw:RawCircuit;undo:Undo}|{code:'PIN_LAYOUT';layouts:PinLayouts}>(
      scripts.draw,{projectId,plan,startTimeoutMs:60_000},editTimeoutMs)
    if ('code' in result)
      throw Object.assign(new EdaError(result.code,'引脚坐标或脚名与计划不一致，图已恢复原样'),{layouts:result.layouts})
    return result
  }

  undo(items:Undo[]) {
    return this.read<{raw:RawCircuit;kept:number}>(scripts.undo,{items},editTimeoutMs)
  }

  getContext() {
    return this.read<Context>(scripts.context + 'return info')
  }

  watchStatus(previous?:EditorStatus, options?:Watch) {
    return this.read<{state:EditorStatus;raw?:RawBoard}>(watch(previous,options))
  }

  async readFingerprint() {
    return hashFingerprint(await this.read<object>(scripts.fingerprint))
  }

  // getNetlist 会把画布上未保存的改动写入磁盘，监听保存时请用 ignoreOwnWrites 包裹。
  readNetlists() {
    return this.read<{jlc:string; protel2:string}>(scripts.netlists)
  }

  async readNetlistsIfChanged(last?:string) {
    const fingerprint = await this.readFingerprint()
    if (fingerprint === last) return {changed:false,fingerprint} as const
    return {changed:true,fingerprint,...await this.readNetlists()} as const
  }

  async runDrc() {
    try {
      return classifyDrc(await this.read<DrcItem[]>(scripts.drc,{},15000))
    } catch (error) {
      if (/not support check sch drc|请切换到原理图/i.test(String(error)))
        throw new EdaError('NEED_SCHEMATIC','先切回原理图页，再点一次')
      throw error
    }
  }

  async locate(primitiveIds:string[],pageId?:string,all=false):Promise<{located:boolean;missing?:boolean}> {
    if (!all && !primitiveIds.length) return {located:false,missing:true}
    try {
      return await this.read(scripts.locate,{primitiveIds:[...new Set(primitiveIds)],pageId,all})
    } catch {
      return {located:false}
    }
  }

  async demonstrateResistor(input:Demo) {
    if (!input.designator.trim() || input.deviceName !== '0603WAF6800T5E' ||
        !Number.isFinite(input.x) || !Number.isFinite(input.y) ||
        input.nets.length !== 2 || input.nets.some(n => !n.trim())) {
      throw new EdaError('INVALID_DEMO','请指定示范电阻、坐标和两端网络')
    }
    const result = await this.read<{primitiveId:string; nets:[string,string]}>(scripts.demonstrate,input)
    if (!result.primitiveId || input.nets.some((net,i)=>result.nets?.[i] !== net)) {
      throw new EdaError('INVALID_DEMO_RESULT','未确认示范写入结果')
    }
    return result
  }

  snapshotComponents() {
    return this.read<Placement[]>(scripts.snapshot)
  }
}

export function classifyDrc(items:DrcItem[]) {
  if (!Array.isArray(items)) throw new EdaError('INVALID_DRC','未返回 DRC 列表')
  // 客户端只给电源短路警告，教学检查必须阻断。
  return {items,blocking:items.filter(item =>
    item.type==='fatalError' || item.type==='error' || item.rule==='GLOBALNETSHORTED')}
}

export function drcIssues({items,blocking}:ReturnType<typeof classifyDrc>,rules:Issue[]) {
  const short = rules.find(i=>i.rule==='R07' && i.id.endsWith(':power_short'))
  const issues:Issue[] = []
  for (const {rule,primitives,net} of blocking) {
    const primitiveIds = primitives.map(p=>p.primitiveId).sort()
    if (rule==='GLOBALNETSHORTED' && primitiveIds.some(id=>short?.primitiveIds.includes(id))) continue
    const title = rule==='OVERLAPPIN' ? '引脚重叠' : rule==='GLOBALNETSHORTED' ?
      '不同电源网络连在一起' : '嘉立创报告的错误（'+rule+'）'
    const where = primitives.map(p=>p.designator && p.name && p.name!==p.designator ? p.designator+' 的 '+p.name : p.designator || p.name || p.primitiveId).join('、') || net || '原理图'
    issues.push({rule:'DRC',id:['DRC',rule,...primitiveIds].join(':'),title,message:where+' 出现'+title+'，请检查接线。',primitiveIds})
  }
  return {issues,warnings:items.length-blocking.length}
}
