import { z } from 'zod'
import data from '../../content/lesson1.json' with { type:'json' }
import { goals } from './goals.ts'

const text = z.string().trim().min(1)
const pair = z.strictObject({text,options:z.array(text).length(2)})
const card = pair.extend({title:text,detail:text,answer:z.int().min(0).max(1)})
const question = z.strictObject({text,options:z.array(text).length(3),answer:z.int().min(0).max(2),right:text,wrong:text})
export const rule = z.enum(['R01','R02','R03','R04','R05','R06','R07','R08','DRC'])
const round = z.strictObject({
  id:text,title:text,intents:z.array(text).min(2).max(3),match:z.int().nonnegative(),
  question,
  watch:text,task:text,goal:z.enum(goals),hints:z.array(text).length(3),praise:text
}).refine(r=>r.match<r.intents.length)
export const schema = z.strictObject({
  steps:z.strictObject({needs:z.array(pair).length(3),modules:z.array(card).length(5),questions:z.record(rule,card),explain:question}),
  rounds:z.array(round).length(8).refine(rs=>new Set(rs.map(r=>r.id)).size===8)
})
export const lesson = schema.parse(data)
