import { createHash } from 'node:crypto'
import { EdaError, type Cli } from './cli.ts'
import { invoke } from './session.ts'
import * as scripts from './scripts.ts'

export type EditorStatus = {
  projectId:string|null; projectName:string|null; documentType:number|null
  pageName:string|null; unsaved:boolean; unsavedTabs:string[]
}

export type Parts = {
  projectId:string
  parts:{primitiveId:string; type:string|null; designator:string|null; name:string|null; value:string|null; led:boolean}[]
  nets:string[]
}

type Context = {
  projectId:string; projectName:string; documentType:number|null; documentId:string|null
  schematicName?:string; pageName?:string
}
type DrcItem = {
  type:'fatalError'|'error'|'warn'; rule:string; net?:string
  primitives:{primitiveId:string; sheet:string; designator:string|null; name:string}[]
}
type Placement = {designator:string; x:number; y:number; rotation:number}
type Demo = Omit<Placement,'rotation'> & {deviceName:string; nets:[string,string]}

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

  readParts():Promise<Parts> {
    return this.read<Parts>(scripts.readParts,{},15000)
  }

  getContext() {
    return this.read<Context>(scripts.context + 'return info')
  }

  watchStatus(previous?:EditorStatus) {
    return this.read<EditorStatus>(scripts.watchStatus,{previous:JSON.stringify(previous ?? null)})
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
    const items = await this.read<DrcItem[]>(scripts.drc)
    if (!Array.isArray(items)) throw new EdaError('INVALID_DRC','未返回 DRC 列表')
    // 客户端只给电源短路警告，教学检查必须阻断。
    return {items, blocking:items.filter(item =>
      item.type === 'fatalError' || item.type === 'error' || item.rule === 'GLOBALNETSHORTED')}
  }

  async locate(designator:string) {
    try {
      if (await this.read<boolean>(scripts.locate,{designator}) === true) return {located:true} as const
    } catch {
      // 定位不可用时保留手动查找入口。
    }
    return {located:false, fallback:'复制位号 ' + designator} as const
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
