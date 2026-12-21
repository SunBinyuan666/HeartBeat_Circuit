import { z } from 'zod'
import { action, progress } from './engine.ts'

const project = {projectId:z.string().min(1),projectName:z.string()}
export const saved = z.strictObject({version:z.literal(1),...project,state:progress})
export const command = z.strictObject({
  revision:z.int().nonnegative(),
  action:z.union([action,z.strictObject({type:z.enum(['start','resume','restart','confirm','cancel','bind','manual'])})])
})
export type Command = z.infer<typeof command>
export type Saved = z.infer<typeof saved>
