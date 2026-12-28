import { z } from 'zod'
import { action, fields, progress, type State } from './engine.ts'
import { pcbSteps } from '../pcb/types.ts'

const project = {projectId:z.string().min(1),projectName:z.string()}
const pcb = z.strictObject({step:z.enum(pcbSteps),way:z.enum(['auto','self','together']),hashes:z.array(z.string()).optional(),stores:z.boolean().optional()})
const current = z.strictObject({version:z.literal(3),...project,state:progress,pcb:pcb.optional()})
const index = z.int().nonnegative()
const legacy = z.strictObject({
  ...fields,step:index.min(1).max(8),phase:z.enum(['intent','ask','watch','draw','check','help','passed']),
  choices:z.array(index.max(1).nullable()),opened:z.array(index),scanned:z.boolean(),
  intent:z.string().max(200),answer:index.max(2).nullable(),demo:z.boolean(),
  mistakes:z.array(z.strictObject({id:z.string(),chosen:index.max(2)})).default([]),
  firstCorrect:z.array(z.string()).default([]),free:fields.free.default(false),work:fields.work.default([])
})
const old = z.union([
  z.strictObject({version:z.literal(1),...project,state:legacy.omit({report:true})}),
  z.strictObject({version:z.literal(2),...project,state:legacy})
])
function migrate({state,...data}:z.infer<typeof old>) {
  const {step,round,phase,choices,opened,scanned,intent,answer,demo,firstCorrect,mistakes,...rest}=state
  const report='report' in state ? state.report : null
  const next:State['step']=step<=3 ? 3 : step===4 ? 4 : step<7 || step===7 && report?.issues.length ? 6 : 8
  const stage:State['phase']=phase==='check' || phase==='help' || phase==='passed' ? phase : 'draw'
  return {...data,version:3 as const,state:{
    ...rest,step:next,round:step<3?0:round,phase:stage,report,
    firstCorrect:firstCorrect.filter(id=>id!=='round:resistor'),
    mistakes:mistakes.filter(m=>m.id!=='round:resistor'),
    seen:[...new Set(report?.issues.map(i=>i.rule))]
  }}
}
export const saved = z.union([current,old.transform(migrate).pipe(current)])
export const command = z.strictObject({
  revision:index,
  action:z.union([action,z.strictObject({type:z.enum(['resume','restart','cancel','bind','manual'])})])
})
export type Command = z.infer<typeof command>
export type Saved = z.infer<typeof saved>
