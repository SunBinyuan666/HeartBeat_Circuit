import { hashFingerprint } from '../src/eda/adapter.ts'
import { timedFingerprint, timedRead } from '../src/eda/scripts.ts'
import { invoke } from '../src/eda/session.ts'
import { option, probe, withCopy } from './lib.ts'

function stats(values:number[]) {
  const sorted = values.toSorted((a,b)=>a-b)
  const percentile = (p:number)=>sorted[Math.ceil(p*sorted.length)-1]!
  return {p50:percentile(.5),p95:percentile(.95),max:percentile(1)}
}

type Sample = {totalMs:number;editorMs:number;stallMs:number}

export function summarize(samples:Sample[]) {
  const totalMs = stats(samples.map(s=>s.totalMs))
  const editorMs = stats(samples.map(s=>s.editorMs))
  const stallMs = stats(samples.map(s=>s.stallMs))
  const percent = (data:ReturnType<typeof stats>,seconds:number)=>
    Object.fromEntries(Object.entries(data).map(([key,ms])=>[key,ms/(seconds*10)]))
  const occupancyPercent = [30,60,120].map(seconds=>({
    seconds,total:percent(totalMs,seconds),editor:percent(editorMs,seconds)
  }))
  return {samples,totalMs,editorMs,stallMs,occupancyPercent}
}

async function measure(id:string,script:string) {
  const start = performance.now()
  const {editorMs,stallMs,...data} = await invoke<{
    editorMs:number;stallMs:number;components?:unknown[];wires?:unknown[];jlc?:string;protel2?:string
  }>(id,script)
  if (!Number.isFinite(editorMs) || !Number.isFinite(stallMs)) throw Error('计时不完整')
  if (script === timedFingerprint) {
    if (!Array.isArray(data.components) || !Array.isArray(data.wires)) throw Error('指纹采样不完整')
    hashFingerprint(data)
  } else if (!data.jlc || !data.protel2) throw Error('网表采样不完整')
  return {totalMs:performance.now()-start,editorMs,stallMs}
}

if (import.meta.main) await probe('m0-4','轮询耗时和主线程卡顿',()=>withCopy(async (_,id)=>{
  const count = Number(option('count') ?? 15)
  if (!Number.isSafeInteger(count) || count<1) throw Error('次数无效')
  const fingerprint = [], netlists = []
  for (let i=0;i<count;i++) {
    fingerprint.push(await measure(id,timedFingerprint))
    netlists.push(await measure(id,timedRead))
  }
  return {pass:true,details:{fingerprint:summarize(fingerprint),netlists:summarize(netlists)}}
}))
