import { z } from 'zod'
import data from '../../content/lesson1.json' with { type:'json' }
import { goals } from './goals.ts'

const text = z.string().trim().min(1)
const pair = z.strictObject({text,options:z.array(text).length(2)})
const choice = z.int().min(0).max(1)
const need = pair.extend({lesson:choice,note:text})
const card = pair.extend({title:text,detail:text,answer:choice})
const part = z.strictObject({ref:text,name:text,count:z.int().positive(),lcsc:z.string().regex(/^C[1-9]\d*$/)})
const moduleCard = card.extend({bom:z.array(part).min(1)})
const manual = z.strictObject({doc:text,name:text,url:z.url().startsWith('https://www.st.com/')})
const source = z.strictObject({manual:text,page:z.int().positive(),quote:text,means:text})
const ruleCard = card.extend({why:text,steps:z.array(text).min(1),source:source.optional()})
const question = z.strictObject({text,options:z.array(text).length(3),answer:z.int().min(0).max(2),right:text,wrong:text})
export const rule = z.enum(['R01','R02','R03','R04','R05','R06','R07','R08','DRC'])
const round = z.strictObject({
  id:text,title:text,hello:text,intents:z.array(text).min(2).max(3),match:z.int().nonnegative(),
  question,card:rule.optional(),
  watch:text,task:text,goal:z.enum(goals),hints:z.array(text).length(3),praise:text
}).refine(r=>r.match<r.intents.length)
const topic = z.strictObject({id:text,title:text,summary:text,rounds:z.array(text).min(1)})
export const schema = z.strictObject({
  archive:z.strictObject({new:text,learning:text,mastered:text}),
  topics:z.array(topic).length(4).refine(items=>new Set(items.map(t=>t.id)).size===items.length),
  manuals:z.record(text,manual),
  steps:z.strictObject({needs:z.array(need).length(3),modules:z.array(moduleCard).length(5),questions:z.record(rule,ruleCard),explain:question}),
  rounds:z.array(round).length(8).refine(rs=>new Set(rs.map(r=>r.id)).size===8)
}).superRefine(({steps,manuals,topics,rounds},ctx)=>{
  const ids=topics.flatMap(t=>t.rounds)
  if (ids.length!==rounds.length || !rounds.every(r=>ids.includes(r.id)))
    ctx.addIssue({code:'custom',path:['topics'],message:'每个回合必须恰好属于一个知识点'})
  for (const [id,{source}] of Object.entries(steps.questions)) {
    if (source ? !Object.hasOwn(manuals,source.manual) : id!=='DRC')
      ctx.addIssue({code:'custom',path:['steps','questions',id,'source'],message:'请指定课程中的手册'})
  }
})
export const lesson = schema.parse(data)
