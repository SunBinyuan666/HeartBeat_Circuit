import {crc32,inflateRawSync} from 'node:zlib'
import {createHash,randomUUID} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {basename,dirname,extname,isAbsolute,join} from 'node:path'
import type {BoardView} from './types.ts'

export const names=['Gerber.zip','BOM.csv','坐标.csv']
export const quote='https://cart.jlcpcb.com/quote'
export function orderUrl(input?:string) {
  if (!input) throw Error('嘉立创没返回下单网址，可能未登录或资料生成失败。请导出生产文件，在报价页手工上传 Gerber.zip。')
  const url=URL.parse(input)
  if (!url || url.protocol!=='https:' || url.username || url.password || url.port ||
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*(jlc|jlcpcb|szlcsc)\.com$/i.test(url.hostname)) throw Error('下单网址不可信，已阻止打开。')
  return url.href
}

// expected 是板上安装孔的直径，元件自带的定位孔可以多出来。
function drill(data:string,plated:boolean,expected:number[]) {
  const lines=data.split(/\r?\n/),type=plated?'PLATED':'NON_PLATED'
  if (lines[0]!==';TYPE='+type || !lines.some(line=>line.startsWith('METRIC,')))
    throw Error('钻孔文件类型或单位不符，应为 '+type+'、毫米。')
  const tools=new Map<string,number>()
  let diameter:number|undefined,count=0
  const wanted=[...expected]
  for (const line of lines) {
    const tool=/^(T\d+)C(\d+(?:\.\d+)?)$/.exec(line)
    if (tool) tools.set(tool[1]!,Number(tool[2]))
    else if (/^T\d+$/.test(line)) diameter=tools.get(line)
    else if (/^[XY]/.test(line)) {
      // USB-C、旋钮的长圆孔写成「起点G85终点」。
      if (!/^X[+-]?\d+(?:\.\d+)?Y[+-]?\d+(?:\.\d+)?(?:G85X[+-]?\d+(?:\.\d+)?Y[+-]?\d+(?:\.\d+)?)?$/.test(line) || !diameter)
        throw Error('钻孔文件的孔位或刀具不完整。')
      const i=wanted.findIndex(d=>Math.abs(d-diameter!)<=0.0105)
      if (i>=0) wanted.splice(i,1)
      count++
    }
  }
  if (plated && !count) throw Error('没有金属化钻孔。')
  if (wanted.length) throw Error('钻孔文件少了 '+wanted.length+' 个直径 '+wanted[0]!.toFixed(2)+' mm 的安装孔。')
  return count
}

// 用户自己的丝印，box 是左、上、右、下，单位 mm，从板子左上角算起。
export type PrintMark={name:string;layer:number;box:[number,number,number,number]}
type Dimensions=Pick<BoardView,'width'|'height'|'holes'> & {layers?:number}
const innerCopper=['Gerber_InnerLayer1.G1','Gerber_InnerLayer2.G2']
function outline(data:string,board:Dimensions) {
  // 嘉立创导出为毫米，绝对坐标，省略前导零，X/Y 均为五位小数。
  if (!data.includes('%FSLAX45Y45*%') || !data.includes('%MOMM*%')) throw Error('板框坐标格式或单位不符。')
  let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity
  for (const [,a,b] of data.matchAll(/X([+-]?\d+)Y([+-]?\d+)D0[12]\*/g)) {
    const x=Number(a)/100000,y=Number(b)/100000
    left=Math.min(left,x);right=Math.max(right,x)
    bottom=Math.min(bottom,y);top=Math.max(top,y)
  }
  if (Math.abs(right-left-board.width)>0.001 || Math.abs(top-bottom-board.height)>0.001)
    throw Error('Gerber 板框尺寸与当前 PCB 不一致，请重新导出。')
  return {left,top}
}
// 嘉立创显示印上去了还不够，要在交给工厂的丝印文件里真的找到图形。
function inked(data:string,at:{left:number;top:number},{name,box:[l,t,r,b]}:PrintMark) {
  for (const [,a,c] of data.matchAll(/X([+-]?\d+)Y([+-]?\d+)(?:I[+-]?\d+J[+-]?\d+)?D0[13]\*/g)) {
    const x=Number(a)/100000-at.left,y=at.top-Number(c)/100000
    if (x>=l && x<=r && y>=t && y<=b) return
  }
  throw Error('生产文件里没有找到丝印「'+name+'」，请重新印一次再导出。')
}

// 只读嘉立创单卷 ZIP 的中央目录，按条目解压验 CRC，不向磁盘解包。
export function gerber(zip:Buffer,board:Dimensions,marks:PrintMark[]=[]) {
  const invalid=()=>{throw Error('Gerber.zip 损坏或格式不支持，请重新导出。')}
  const entries=new Map<string,string>()
  try {
    const u16=(n:number)=>zip.readUInt16LE(n),u32=(n:number)=>zip.readUInt32LE(n)
    const end=zip.lastIndexOf(Buffer.from([80,75,5,6]))
    if (end<0 || end+22+u16(end+20)!==zip.length || u32(end+4)) invalid()
    let pos=u32(end+16)
    if (pos+u32(end+12)!==end) invalid()
    for(let n=u16(end+10);n>0;n--){
      const off=u32(pos+42),method=u16(pos+10),len=u16(pos+28)
      if (u32(pos)!==0x02014b50 || u32(off)!==0x04034b50 || u16(pos+8)&1 ||
        ![0,8].includes(method) || u16(off+8)!==method) invalid()
      const name=zip.subarray(pos+46,pos+46+len)
      if (!name.equals(zip.subarray(off+30,off+30+u16(off+26)))) invalid()
      const start=off+30+u16(off+26)+u16(off+28)
      const data=zip.subarray(start,start+u32(pos+20))
      const bytes=method?inflateRawSync(data,{maxOutputLength:32*1024*1024}):data
      if (bytes.length!==u32(pos+24) || crc32(bytes)!==u32(pos+16)) invalid()
      const file=basename(name.toString()).toLowerCase()
      if (bytes.length) {
        if (entries.has(file)) invalid()
        entries.set(file,/\.(drl|gko|gm1|gto|gbo)$/.test(file)?bytes.toString('ascii'):'')
      }
      pos+=46+len+u16(pos+30)+u16(pos+32)
    }
    if(pos!==end) invalid()
  } catch {invalid()}
  const files=[...entries.keys()]
  for (const [label,re] of [
    ['顶层铜',/\.gtl$/],['底层铜',/\.gbl$/],['顶层阻焊',/\.gts$/],['底层阻焊',/\.gbs$/],
    ['丝印',/\.g[bt]o$/],['顶层锡膏 .GTP',/\.gtp$/]
  ] as const) if(!files.some(name=>re.test(name))) throw Error('Gerber.zip 缺少'+label+'文件。')
  if (board.layers===4) for (const name of innerCopper) if (!entries.has(name.toLowerCase()))
    throw Error('Gerber.zip 缺少内层铜文件 '+name+'。')
  const frame=files.find(name=>/\.(gko|gm1)$/.test(name))
  if (!frame) throw Error('Gerber.zip 缺少板框文件。')
  const corner=outline(entries.get(frame)!,board)
  for (const mark of marks) inked(entries.get(files.find(name=>name.endsWith(mark.layer===3?'.gto':'.gbo'))??'')??'',corner,mark)
  function through(kind:'PTH'|'NPTH') {
    const name='Drill_'+kind+'_Through.DRL'
    const data=entries.get(name.toLowerCase())
    if (!data) throw Error('Gerber.zip 缺少钻孔文件 '+name+'。')
    return drill(data,kind==='PTH',kind==='PTH'?[]:board.holes.map(h=>h.d))
  }
  // PTH_Through 已包含过孔，不能再累加 PTH_Through_Via。
  return {pth:through('PTH'),npth:through('NPTH')}
}
function csv(bytes:Buffer,label:string) {
  const text=bytes.toString(bytes[0]===255 && bytes[1]===254?'utf16le':'utf8').replace(/^\uFEFF/,'')
  const separator=text.split('\n',1)[0]?.includes('\t')?'\t':','
  const rows:string[][]=[]
  let quoted=false,cell='',row:string[]=[]
  for(let i=0;i<=text.length;i++){
    const ch=text[i]??'\n'
    if(ch==='"'){
      if(quoted && text[i+1]==='"'){cell+='"';i++}
      else quoted=!quoted
    }else if(!quoted && (ch===separator || ch==='\n')){
      row.push(cell.trim());cell=''
      if(ch==='\n'){if(row.some(Boolean)) rows.push(row);row=[]}
    }else cell+=ch
  }
  const header=rows.shift()??[]
  if(quoted || !rows.length) throw Error(label+' 为空或 CSV 格式不完整。')
  return {header,rows}
}
export function missingNumbers(bytes:Buffer) {
  const {header,rows}=csv(bytes,'BOM')
  const ref=header.findIndex(h=>/designator|位号|reference/i.test(h))
  const supplier=header.findIndex(h=>/^supplier part$/i.test(h))
  const code=supplier>=0?supplier:header.findIndex(h=>!/name|名称/i.test(h) && /lcsc|supplier part|立创.*(编号|料号)|供应商.*编号/i.test(h))
  return rows.flatMap((r,i)=>/^C\d+$/i.test(r[code]??'')?[]:[r[ref]||'第 '+(i+2)+' 行'])
}

function pickAndPlace(bytes:Buffer,parts:BoardView['parts']) {
  const {header,rows}=csv(bytes,'坐标文件')
  const ref=header.indexOf('Designator'),rotation=header.indexOf('Rotation')
  if (ref<0 || rotation<0) throw Error('坐标文件缺少位号或角度列。')
  if (rows.length!==parts.length) throw Error('坐标文件元件数与当前 PCB 不一致。')
  const expected=new Map(parts.map(p=>[p.ref,p.rot]))
  for (const row of rows) {
    const name=row[ref]??'',angle=row[rotation],rot=expected.get(name)
    if (rot===undefined) throw Error('坐标文件位号缺失、重复或不匹配：'+name)
    if (!angle || !Number.isFinite(Number(angle)) || (Number(angle)-rot)%360!==0)
      throw Error('坐标文件 '+name+' 角度与当前 PCB 不一致。')
    expected.delete(name)
  }
}

export function directory(path:string) {
  if(!isAbsolute(path)) throw Error('没有读到本地工程路径，请打开本地练习工程。')
  const folder=/\.eprj[23]$/i.test(path)?dirname(path):path
  return join(dirname(folder),basename(path,/\.eprj[23]$/i.test(path)?extname(path):'')+'_生产文件')
}
const digest=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
export function verifyFiles(dir:string,hashes:string[]) {
  return existsSync(dir) && !lstatSync(dir).isSymbolicLink() && names.every((name,i)=>{
    const file=join(dir,name)
    return existsSync(file) && lstatSync(file).isFile() && digest(readFileSync(file))===hashes[i]
  })
}
export function produce(path:string,files:string[],board:BoardView,previous:string[]=[],marks:PrintMark[]=[]) {
  const dir=directory(path)
  const bytes=files.map(s=>Buffer.from(s,'base64'))
  if (bytes.length!==3 || bytes.some(b=>!b.length)) throw Error('生产文件不完整。')
  gerber(bytes[0]!,board,marks)
  const missing=missingNumbers(bytes[1]!)
  pickAndPlace(bytes[2]!,board.parts)
  if(!existsSync(dir)) mkdirSync(dir)
  const paths=names.map(name=>join(dir,name))
  function guard(){
    if(lstatSync(dir).isSymbolicLink() || paths.some((p,i)=>existsSync(p) &&
      (!lstatSync(p).isFile() || previous[i]!==digest(readFileSync(p))))) throw Error('同名文件不是本次课程导出的，或已被修改，已保留。')
  }
  guard()
  const temp=paths.map(p=>p+'.'+randomUUID()+'.tmp')
  try {
    bytes.forEach((b,i)=>writeFileSync(temp[i]!,b,{flag:'wx'}))
    guard()
    paths.forEach((p,i)=>renameSync(temp[i]!,p))
  } finally {
    for(const file of temp) if(existsSync(file)) unlinkSync(file)
  }
  return {files:{dir,names,missing},hashes:bytes.map(digest)}
}
