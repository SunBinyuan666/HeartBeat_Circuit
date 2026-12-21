type Current = {ok:true;ohms:number;milliamps:number;level:number;message:string} | {ok:false;message:string}

export function ledCurrent(input:string):Current {
  const value = input.normalize('NFKC').trim()
  if (!value) return {ok:false,message:'先填一个阻值'}
  if (/^[+-]?(?:Infinity|∞|无穷大)$/i.test(value)) return {ok:false,message:'阻值不能是无穷大，请输入有限的数字。'}
  const match = /^(-?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*(k))?\s*(?:Ω|欧)?$/i.exec(value)
  if (!match) return {ok:false,message:'请输入有限的数字，例如 680 或 1kΩ。'}
  const ohms = Number(match[1])*(match[2]?1000:1)
  if (ohms<0) return {ok:false,message:'阻值不能是负数。'}
  if (ohms===0) return {ok:false,message:'0 Ω 时电阻等于没装，电流会过大，不能这样接。'}
  // 3.3 V 供电，扣掉灯的 2.0 V 压降，电阻两端剩 1300 mV。
  const milliamps = 1300/ohms
  if (!Number.isFinite(ohms) || !Number.isFinite(milliamps)) return {ok:false,message:'阻值超出计算范围。'}
  const message = milliamps>8 ? '超出引脚常用上限（数据手册第 64 页 ±8 mA），请增大阻值。' :
    milliamps>=3.94 ? '能用，但灯偏亮，也偏费电。' :
    milliamps>=1 ? '这个电流很合适。' : '电流较小，灯会偏暗。'
  return {ok:true,ohms,milliamps,level:Math.min(1,milliamps/8),message}
}
