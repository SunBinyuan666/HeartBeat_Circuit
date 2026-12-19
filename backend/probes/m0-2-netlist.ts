import { isDeepStrictEqual } from 'node:util'
import { compareConnectivity, parseJlcNetlist, parseProtel2Netlist } from '../src/circuit/netlist.ts'
import { expectedNets } from './blink-expected.ts'
import { probe, withCopy } from './lib.ts'

await probe('m0-2','点灯板网表交叉核对',()=>withCopy(async adapter=>{
  const {jlc,protel2} = await adapter.readNetlists()
  const a = parseJlcNetlist(jlc)
  const b = parseProtel2Netlist(protel2)
  const differences = compareConnectivity(a,b)
  const actual = Object.fromEntries(a.nets)
  const matches = isDeepStrictEqual(actual,expectedNets)
  return {pass:matches && !differences.length,details:{actual,matches,differences,components:[...a.components.keys()]}}
}))
