export type LookupMode = 'vertical' | 'horizontal'
export type LookupValue = string | number | boolean | Date | null
export type LookupGrid = LookupValue[][]
export type LookupStatus = 'same' | 'changed' | 'onlyA' | 'onlyB' | 'duplicate'
export type LookupSource = { data: LookupGrid; key: number; value: number }
export const lookupStatuses: Record<LookupStatus,string> = {
  same:'Same value', changed:'Changed', onlyA:'Only in A', onlyB:'Only in B', duplicate:'Duplicate key',
}

export function lookupText(value: LookupValue) {
  return value instanceof Date ? value.toISOString() : String(value ?? '')
}

export function lookupFields(data: LookupGrid, mode: LookupMode) {
  const width = data.reduce((max,row)=>Math.max(max,row.length),0)
  const values = mode==='vertical' ? Array.from({length:width},(_,index)=>data[0]?.[index]) : data.map(row=>row[0])
  return values.map((value,index)=> {
    const address = mode==='vertical' ? columnName(index) : 'Row '+(index+1)
    const name = lookupText(value ?? null).trim()
    return { index, name, label: name ? address+' · '+name : address }
  })
}

function columnName(index: number) {
  let label = ''
  for (let n=index+1; n>0; n=Math.floor((n-1)/26)) label=String.fromCharCode(65+(n-1)%26)+label
  return label
}

function indexSheet({data,key,value}: LookupSource,mode: LookupMode) {
  const byKey = new Map<string,{label:string; value:LookupValue; count:number}>()
  let blank = 0
  const size = mode==='vertical' ? data.length : Math.max(data[key]?.length ?? 0,data[value]?.length ?? 0)
  for(let index=1;index<size;index++) {
    const read = (field:number)=> (mode==='vertical' ? data[index]?.[field] : data[field]?.[index]) ?? null
    const rawKey = read(key)
    const cell = read(value)
    const label = lookupText(rawKey).trim()
    if (!label) {
      if (cell!==null && cell!=='') blank++
      continue
    }
    const normalized = label.toLowerCase()
    const existing = byKey.get(normalized)
    if (existing) existing.count++
    else byKey.set(normalized,{label,value:cell,count:1})
  }
  return {byKey,blank}
}

export function compareLookup(a: LookupSource,b: LookupSource,mode: LookupMode) {
  const left = indexSheet(a,mode)
  const right = indexSheet(b,mode)
  const counts: Record<LookupStatus,number> = {same:0,changed:0,onlyA:0,onlyB:0,duplicate:0}
  const rows = [...new Set([...left.byKey.keys(),...right.byKey.keys()])].map(key=>{
    const first = left.byKey.get(key)
    const second = right.byKey.get(key)
    const a = first && first.count===1 ? first.value : null
    const b = second && second.count===1 ? second.value : null
    let status: LookupStatus
    if ((first?.count ?? 0)>1 || (second?.count ?? 0)>1) status='duplicate'
    else if (!first) status='onlyB'
    else if (!second) status='onlyA'
    else if (a instanceof Date && b instanceof Date ? a.getTime()===b.getTime() : a===b) status='same'
    else status='changed'
    counts[status]++
    const delta = typeof a==='number' && typeof b==='number' && Number.isFinite(b-a) ? b-a : null
    return {key,label:first?.label ?? second!.label,a,b,status,delta,countA:first?.count ?? 0,countB:second?.count ?? 0}
  })
  return {rows,counts,blankA:left.blank,blankB:right.blank}
}
