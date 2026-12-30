// 读常用元件的参考价，写进 content/prices.json。一次一个、隔几秒，只在更新价格时手动运行：
// node probes/prices.ts [另外要查的 C 编号 ...]
// 国内商城的搜索页读几十个以后会要求登录，那是它的限制，不绕过。这里读立创国际站的公开商品页（robots.txt 允许），
// 国内商城读到过的价格保留不动。国际站是美元价，通常比国内贵。
import {readFile,writeFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import shelf from '../content/shelf.json' with {type:'json'}

const file=new URL('../content/prices.json',import.meta.url)
const rate=6.66
type Price={from:'cn'|'global';pack:number;tiers:[number,number][];basic:boolean;model:string;footprint:string}
const old=JSON.parse(await readFile(file,'utf8')) as {at:string;parts:Record<string,Price>}
const today=new Date().toISOString().slice(0,10)
for (const id of new Set([...shelf.map(p=>p.lcsc),...process.argv.slice(2)])) {
  if (old.at===today && old.parts[id]) continue
  await delay(5000)
  const r=await fetch(`https://www.lcsc.com/product-detail/${id}.html`,{redirect:'manual'})
  if (r.status===404) {console.log('没有这个商品',id);continue}
  if (!r.ok) throw Error('网站返回 '+r.status+'，已停下 '+id)
  const s=await r.text()
  const tiers=[...(s.match(/"productPriceList":(\[\{.*?\}\])/s)?.[1] ?? '').matchAll(/"ladder":(\d+),"productPrice":"([\d.]+)"/g)]
    .map(m=>[+m[1]!,Math.round(+m[2]!*rate*1e4)/1e4] as [number,number])
  if (!s.includes(`"sku":"${id}"`) || !tiers.length) throw Error('页面里没有价格，已停下 '+id)
  const read=(key:string)=>s.match(new RegExp(`"${key}":"([^"]*)"`))?.[1] ?? ''
  old.parts[id]={from:'global',pack:tiers[0]![0],tiers,basic:/"smtLabel":"BASE"\},"hotList"/.test(s),model:read('productModel'),footprint:read('encapStandard')}
  console.log(id,old.parts[id].model,old.parts[id].footprint,old.parts[id].basic?'基础库':'',JSON.stringify(tiers.slice(0,3)))
  await writeFile(file,JSON.stringify({at:today,parts:old.parts},null,1)+'\n')
}
console.log('共',Object.keys(old.parts).length)
