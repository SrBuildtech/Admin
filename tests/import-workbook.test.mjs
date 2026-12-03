import test from 'node:test'
import assert from 'node:assert/strict'
import { readSheet } from 'read-excel-file/node'
import write from 'write-excel-file/node'
import { imports, importFieldLabel, mapImportSheet } from '../src/import-workbook.ts'

test('all nine template layouts can be written to Excel and mapped back in any column order', async () => {
  for (const [dataset, source] of Object.entries(imports)) {
    const fields = source.fields.split(' ').reverse()
    const columns = fields.map(field => importFieldLabel(dataset,field))
    const values = fields.map(field => field==='sku' ? '0007' : field+' sample')
    const file = await write([columns,values]).toBuffer()
    const mapped = mapImportSheet(dataset,await readSheet(file,1))
    assert.deepEqual(mapped.rows[0], Object.fromEntries(fields.map((key,index)=>[key,values[index]])),dataset)
  }
})

test('existing Excel headings map by meaning and preserve source row numbers', () => {
  const result = mapImportSheet('inventory', [
    ['Selling Price','Warehouse Name','Tax Rate','Item Code','Material Name','UOM','HSN code','Opening Qty','Unit Cost','Notes'],
    [],
    [125,'East yard',18,'0007','Cement','Bag','2523',12,90,'Ignore this note'],
  ])
  assert.deepEqual(result.rows[0], {
    fractional:'false', max_discount:'0', sku:'0007', name:'Cement', unit:'Bag', sale_rate:'125',
    gst_rate:'18', hsn_sac:'2523', warehouse:'East yard', opening_quantity:'12', opening_cost:'90',
  })
  assert.deepEqual(result.numbers,[3])
  assert.deepEqual(result.ignored,['Notes'])
  const staff = mapImportSheet('staff', [['Employee ID','Full name','Date of joining'],['0004','Test name',new Date('2026-01-08')]])
  assert.equal(staff.rows[0].joined_on,'2026-01-08')
})

test('duplicate mapped headings, missing required headings, and unlabelled data are rejected', () => {
  assert.throws(()=>mapImportSheet('vendors',[['Supplier Name','Vendor Name'],['A','B']]),/both match Vendor name/)
  assert.throws(()=>mapImportSheet('customers',[['Mobile'],['01234567']]),/Missing columns: Customer name/)
  assert.throws(()=>mapImportSheet('customers',[['Customer Name',null],['Test','unexpected']]),/row 2.*blank column/)
})
