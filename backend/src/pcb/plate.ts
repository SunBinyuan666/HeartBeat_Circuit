// 板子做成什么样。选项名、默认值和差价是 2026-12-30 在嘉立创国内站和 JLCPCB 的下单页上逐个点出来的，
// 网页改版后要重新核对。下单页不收参数，所以只能给清单让用户照着点。
export const colors={
  green:{name:'绿色',cn:'绿色',global:'Green',note:'最常见，做得最快。'},
  blue:{name:'蓝色',cn:'蓝色',global:'Blue',note:'不加钱，大约多等一天。'},
  red:{name:'红色',cn:'红色',global:'Red',note:'不加钱，大约多等一天。'},
  black:{name:'黑色',cn:'哑黑色',global:'Black',note:'不加钱，大约多等一天。走线不容易看清，查错会难一点。'},
  white:{name:'白色',cn:'白色',global:'White',note:'不加钱，大约多等一天。字要印成黑色。'},
  yellow:{name:'黄色',cn:'黄色',global:'Yellow',note:'不加钱，大约多等一天。白字在上面不太清楚。'},
  purple:{name:'紫色',cn:'嘉立创紫',global:'Purple',note:'不加钱，大约多等一天。'},
} as const
export const finishes={
  hasl:{name:'无铅喷锡',cn:'无铅喷锡',global:'LeadFree HASL',note:'焊盘上已经有一层锡，手工焊最省心，只贵几块钱。'},
  osp:{name:'OSP',cn:'无铅OSP',global:'OSP',note:'不加钱，焊盘平整。拆开包装后放久了会不好焊，收到要尽快焊。'},
  gold:{name:'沉金',cn:'沉金',global:'ENIG',note:'焊盘最平，放久了也好焊，一次大约多一百多块。'},
} as const
export const vias={
  tent:{name:'盖油',cn:'过孔盖油',global:'Tented',note:'过孔表面盖一层漆，不容易碰到短路。导出的文件里已经这样画好了。'},
  plug:{name:'塞油',cn:'过孔塞油',global:'Plugged',note:'孔里也塞满漆，一次大约多一百多块，这类板子用不着。国内站收 Gerber 文件时按文件做，选了也不一定算数。'},
} as const
export const thicknesses={
  '0.8':'比较薄，适合塞进小外壳。插 USB 和端子时容易弯。',
  '1.0':'偏薄，价格和 1.6 mm 一样。',
  '1.2':'稍薄一点，价格和 1.6 mm 一样。',
  '1.6':'最常用，够结实，插 USB 和端子不容易弯。',
} as const
export const counts=[5,10,20,30] as const

export type Plate={
  color:keyof typeof colors;finish:keyof typeof finishes;via:keyof typeof vias
  thickness:keyof typeof thicknesses;count:typeof counts[number]
}
export const plain:Plate={color:'green',finish:'hasl',via:'tent',thickness:'1.6',count:5}
export function isPlate(v:unknown):v is Plate {
  const p=v as Plate
  return !!p && typeof p==='object' && Object.hasOwn(colors,p.color) && Object.hasOwn(finishes,p.finish)
    && Object.hasOwn(vias,p.via) && Object.hasOwn(thicknesses,p.thickness) && counts.includes(p.count)
}

// 打板费，美元，不含运费和税。只核对过 100 mm 以内的，更大的不估。
// 四层板是 2027-01-02 在 JLCPCB 下单页上看的，只看了 5 块、绿色、1.6 mm、过孔盖油，别的选法不估。
export function plateCost(p:Plate,width:number,height:number,layers=2):number|null {
  if (!(width>0 && height>0 && Math.max(width,height)<=100)) return null
  const area=width*height*p.count/1e6
  if (layers===4) {
    if (p.count!==5 || p.color!=='green' || p.thickness!=='1.6' || p.via!=='tent') return null
    return (Math.max(width,height)<=50?2:8)+{osp:0,hasl:5+5.2*area,gold:16.6+23.5*area}[p.finish]
  }
  if (layers!==2) return null
  const base=p.count===5?2:p.count===10?5:4+96.5*area
  const finish={osp:0,hasl:1.1+4.6*area,gold:16.6+23.5*area}[p.finish]
  return base+finish+(p.via==='plug'?16.55+1.5*area:0)
}

export type Site='cn'|'global'
// 照着网页从上往下排，左边是网页上的叫法。
export function checklist(p:Plate,size:{width:number;height:number;layers?:number}|null,to:Site,smt=false):{name:string;hint?:string;value:string}[] {
  const color=colors[p.color][to],finish=finishes[p.finish][to],via=vias[p.via][to]
  const layers=String(size?.layers ?? 2)
  if (to==='cn') return [
    {name:'板材类别',value:'FR-4'},
    {name:'板子层数',value:layers},
    {name:'板子尺寸',value:size?(size.width/10).toFixed(2)+' × '+(size.height/10).toFixed(2)+' CM':'按文件里的'},
    {name:'板子数量',value:String(p.count)},
    {name:'成品板厚',value:p.thickness},
    {name:'阻焊颜色',value:color},
    {name:'字符颜色',value:p.color==='white'?'黑色':'白色'},
    {name:'阻焊覆盖',value:via},
    {name:'焊盘喷镀',value:finish},
    {name:'是否SMT贴片',value:smt?'需要':'不需要'},
  ]
  return [
    {name:'Base Material',hint:'板材',value:'FR-4'},
    {name:'Layers',hint:'层数',value:layers},
    {name:'Dimensions',hint:'尺寸',value:size?size.width.toFixed(1)+' * '+size.height.toFixed(1)+' mm':'按文件里的'},
    {name:'PCB Qty',hint:'数量',value:String(p.count)},
    {name:'PCB Thickness',hint:'板厚',value:p.thickness+'mm'},
    {name:'PCB Color',hint:'颜色',value:color},
    {name:'Silkscreen',hint:'字的颜色',value:p.color==='white'?'Black':'White'},
    {name:'Surface Finish',hint:'焊盘表面',value:finish},
    {name:'Via Covering',hint:'过孔',value:via},
    {name:'PCB Assembly',hint:'贴片',value:smt?'打开':'不打开'},
  ]
}
