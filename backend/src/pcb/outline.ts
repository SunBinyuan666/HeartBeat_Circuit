// 嘉立创 4.1.140 的 discretize() 会报 Not implemented，只能自己从板框源数据取点。
// 这个函数会整段嵌进嘉立创脚本，不能引用外部变量。
export function outline(source:(string|number)[]) {
  const rad=Math.PI/180
  const points:{x:number;y:number}[]=[]
  const spin=(cx:number,cy:number,x:number,y:number,a:number)=>({
    x:cx+(x-cx)*Math.cos(a)-(y-cy)*Math.sin(a),y:cy+(x-cx)*Math.sin(a)+(y-cy)*Math.cos(a)})
  if(source[0]==='R'){
    const [x,y,w,h,rot]=source.slice(1) as number[]
    // 圆角按直角算，角上只差一点。
    for(const [a,b] of [[x,y],[x!+w!,y],[x!+w!,y!-h!],[x,y!-h!],[x,y]]) points.push(spin(x!,y!,a!,b!,(rot??0)*rad))
    return points
  }
  if(source[0]==='CIRCLE'){
    const [x,y,r]=source.slice(1) as number[]
    for(let i=0;i<=48;i++) points.push(spin(x!,y!,x!+r!,y!,i%48*7.5*rad))
    return points
  }
  let mode='L'
  for(let i=0;i<source.length;){
    const v=source[i]!
    if(typeof v==='string'){mode=v;i++;continue}
    if(/ARC/.test(mode)){
      const a=v*rad,s=points.at(-1),x=source[i+1] as number,y=source[i+2] as number
      if(!s) return []
      const k=0.5/Math.tan(a/2),cx=(s.x+x)/2-(y-s.y)*k,cy=(s.y+y)/2+(x-s.x)*k
      const n=Math.max(1,Math.ceil(Math.abs(v)/10))
      for(let j=1;j<n;j++) points.push(spin(cx,cy,s.x,s.y,a*j/n))
      points.push({x,y})
      i+=3
    } else {
      // 贝塞尔曲线只取控制点，凸出的部分会略大一点。
      points.push({x:v,y:source[i+1] as number})
      i+=2
    }
  }
  return points
}
