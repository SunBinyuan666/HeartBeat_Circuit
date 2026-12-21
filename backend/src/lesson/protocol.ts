import { z } from 'zod'
import { action, legacy, progress } from './engine.ts'

const project = {projectId:z.string().min(1),projectName:z.string()}
const current = z.strictObject({version:z.literal(2),...project,state:progress})
export const saved = z.union([current,z.strictObject({version:z.literal(1),...project,state:legacy})
  .transform(({state,...data}):z.infer<typeof current>=>({
    ...data,version:2 as const,state:{...state,report:null,...(state.step<4 ? {} :
      {step:4,scanned:false,opened:[],choices:[],answer:null,message:''})}
  })).pipe(current)])
export const command = z.strictObject({
  revision:z.int().nonnegative(),
  action:z.union([action,z.strictObject({type:z.enum(['start','resume','restart','confirm','cancel','bind','manual'])})])
})
export type Command = z.infer<typeof command>
export type Saved = z.infer<typeof saved>
