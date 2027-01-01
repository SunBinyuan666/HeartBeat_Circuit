import {z} from 'zod'

export const sizes=[40,60,80,100] as const
export const most=100

// 整块板只有这一份数据。小芯、检查程序、画图、PCB 摆放和讲解都读它。
export const kinds=['resistor','capacitor','led','diode','transistor','mosfet','ic','mcu','regulator','connector',
  'sensor','switch','potentiometer','inductor','relay','buzzer','motor','fuse','crystal','module','other'] as const
export const netKinds=['power','ground','signal','load'] as const
const text=z.string().trim().min(1)
// 「U1.8」：位号加引脚号，与嘉立创符号里的引脚编号一致。
export const pinId=z.string().regex(/^[A-Z]+\d+\.[^\s.]+$/)
const ref=z.string().regex(/^[A-Z]+\d+$/)

export const deviceSchema=z.object({
  uuid:text,libraryUuid:text,
  lcsc:z.string().regex(/^C(?!99)\d+$/),
  name:text,footprint:z.string(),description:z.string(),
  props:z.record(z.string(),z.string()),
  pins:z.array(z.object({number:text,name:z.string()})).min(1)
})
export const designSchema=z.object({
  request:text,title:text,summary:text,
  assumptions:z.array(text),questions:z.array(text).max(2),
  // 画图和讲解都按功能分组进行，每个器件恰好属于一组。
  blocks:z.array(z.object({id:text,name:text,purpose:text,refs:z.array(ref).min(1)})).min(1),
  parts:z.array(z.object({ref,kind:z.enum(kinds),role:text,why:text,spec:text,device:deviceSchema})).min(1).max(most),
  nets:z.array(z.object({name:z.string().regex(/^[A-Z0-9_+]+$/),kind:z.enum(netKinds),
    voltage:z.number().nullable(),pins:z.array(pinId)})),
  nc:z.array(pinId),doubts:z.array(text),
  // 程序认不准、要用户自己看一眼才能下单的地方。
  confirm:z.array(z.object({ref,message:text})).default([]),
  // 和最初方案不同的地方：换了什么型号或做法，为什么。
  changes:z.array(text).default([]),
  // 自动布局不懂用途，这里只写关系，坐标由程序算。
  layout:z.object({
    edge:z.array(z.object({ref,why:text})),
    near:z.array(z.object({ref,to:ref,why:text})),
    apart:z.array(z.object({ref,from:ref,why:text})),
    // 要排成一排的，按先后顺序写。旧版存下的设计没有这一项。
    rows:z.array(z.object({refs:z.array(ref).min(2),why:text})).default([])
  })
})
export type Device=z.infer<typeof deviceSchema>
export type Design=z.infer<typeof designSchema>
export type Problem={code:string;message:string;refs:string[]}
