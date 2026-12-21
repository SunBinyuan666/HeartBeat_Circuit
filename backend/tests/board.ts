import blink from './fixtures/blink-circuit.json' with {type:'json'}
import {buildCircuit,type RawCircuit,type Pin} from '../src/circuit.ts'
import {checkGoal,goals} from '../src/lesson/goals.ts'

export function board() {
  const raw:RawCircuit=structuredClone(blink.raw)
  const page=raw.pages[0]!
  const part=(id:string)=>page.parts.find(p=>p.designator===id)!
  const pin=(id:string)=>{
    const [d,name]=id.split('.')
    return part(d!).pins.find(p=>p.name===name || p.name.split('-')[0]===name || p.number===name)!
  }
  const point=(p:Pin)=>[p.x,p.y]
  function cut(id:string) {
    const {x,y}=pin(id)
    page.wires=page.wires.filter(w=>!w.points.some(([a,b])=>a===x && b===y))
  }
  const remove=(id:string)=>{page.parts=page.parts.filter(p=>p.designator!==id)}
  function join(a:string,b:string,id='bridge') {
    page.wires.push({primitiveId:id,net:null,points:[point(pin(a)),point(pin(b))]})
  }
  function move(a:string,b:string) {cut(a);join(a,b)}
  const circuit=()=>buildCircuit(raw)
  const goal=(name:typeof goals[number])=>checkGoal(name,circuit())
  return {raw,page,part,pin,cut,remove,join,move,circuit,goal}
}
type Board=ReturnType<typeof board>

export const faults:[typeof goals[number],string,(b:Board)=>void][]=[
  ['mcu','wrong_mcu',b=>b.part('U1').name='STM32F407'],
  ['mcu','dup_mcu',b=>b.page.parts.push({...b.part('U1'),designator:'U2',pins:[]})],
  ['power','power_short',b=>b.join('C1.1','C1.2')],
  ['power','power_swapped',b=>b.move('U1.VBAT','C1.2')],
  ['power','power_name',b=>{b.cut('U1.VBAT');b.page.wires.push({primitiveId:'5',net:'5V',points:[[465,535],[455,535]]})}],
  ['decoupling','cap_short',b=>b.move('C1.1','C1.2')],
  ['led','led_short',b=>b.join('D1.A','D1.C')],
  ['led','led_reversed',b=>{b.cut('D1.C');b.move('D1.A','C1.2')}],
  ['led','led_power',b=>b.move('D1.A','C1.1')],
  ['resistor','bypass',b=>b.join('R1.1','R1.2')],
  ['resistor','led_direct',b=>{b.remove('R1');b.join('U1.PA5','D1.A')}],
  ['resistor','r_value',b=>b.part('R1').value='4K7'],
  ['resistor','wrong_pin',b=>b.move('R1.1','U1.PC13')],
  ['boot0','boot0_high',b=>b.move('R2.2','C1.1')],
  ['boot0','r_short',b=>b.move('R2.2','R2.1')],
  ['reset','nrst_low',b=>b.join('U1.NRST','C1.2')],
  ['reset','key_high',b=>b.move('SW1.3','C1.1')],
  ['swd','swd_swapped',b=>{b.move('U1.PA13','J2.3');b.move('U1.PA14','J2.2')}],
  ['swd','swd_short',b=>b.join('U1.PA13','U1.PA14')]
]
