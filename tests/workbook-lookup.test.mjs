import test from 'node:test'
import assert from 'node:assert/strict'
import { compareLookup, lookupFields } from '../src/workbook-lookup.ts'
import read from 'read-excel-file/node'
import write from 'write-excel-file/node'

test('VLOOKUP reconciles two Excel sheets and keeps leading zeros, missing keys and duplicates distinct',async()=>{
  const xlsx=await write([
    {sheet:'January',data:[['Record code','Stock'],[' 0007 ',10],['X',4],['D',5],['d',5],[null,17],['Z',0]]},
    {sheet:'February',data:[['Stock','Record code'],[14,'0007'],[9,'7'],[5,'D'],[0,'Z']]},
  ]).toBuffer()
  const [a,b]=await read(xlsx)
  const result=compareLookup({data:a.data,key:0,value:1},{data:b.data,key:1,value:0},'vertical')
  assert.deepEqual(result.counts,{same:1,changed:1,onlyA:1,onlyB:1,duplicate:1})
  assert.equal(result.blankA,1)
  assert.deepEqual(result.rows.find(row=>row.key==='0007'),{key:'0007',label:'0007',a:10,b:14,status:'changed',delta:4,countA:1,countB:1})
  assert.equal(result.rows.find(row=>row.key==='d').delta,null)
})

test('HLOOKUP matches a selected key row against reordered columns and compares a different row',()=>{
  const first=[['Name','Cement','Sand'],['SKU','A01','B02'],['Rate',32,-5]]
  const second=[['SKU','B02','A01'],['Rate',-9,32],['Name','Sand','Cement']]
  assert.deepEqual(lookupFields(first,'horizontal').map(field=>field.label),['Row 1 · Name','Row 2 · SKU','Row 3 · Rate'])
  const result=compareLookup({data:first,key:1,value:2},{data:second,key:0,value:1},'horizontal')
  assert.deepEqual(result.rows.map(({label,delta,status})=>[label,delta,status]),[['A01',0,'same'],['B02',-4,'changed']])
})

test('comparison distinguishes empty values from missing keys and does not compute a difference on text',()=>{
  const gridA=[['Code','Value'],[1,'12'],['T',null],['R',new Date('2026-01-01')]]
  const gridB=[['Code','Value'],['1',12],['T',null],['R',new Date('2026-01-01')],['New',null]]
  const result=compareLookup({data:gridA,key:0,value:1},{data:gridB,key:0,value:1},'vertical')
  assert.deepEqual(result.counts,{same:2,changed:1,onlyA:0,onlyB:1,duplicate:0})
  assert.ok(result.rows.every(row=>row.delta===null))
})
