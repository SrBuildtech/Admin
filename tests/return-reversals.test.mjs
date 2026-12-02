import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const owner = randomUUID()
const clerk = randomUUID()
const outsider = randomUUID()
const scalar = async (query, params = []) => (await db.query(query, params)).rows[0]?.value
const change = (operation, payload, request = randomUUID()) => scalar('select public.erp_trade_change($1,$2,$3) as value', [operation, request, JSON.stringify(payload)])
const detail = (section, id) => scalar('select public.erp_trade_detail($1,$2) as value', [section,id])
let product, vendor, customer, purchase, main, godown, customerNote
let today

async function as(id) {
  await db.exec('reset role')
  await db.query("select set_config('test.uid',$1,false)",[id || ''])
  await db.exec(id ? 'set role authenticated' : 'set role anon')
}

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create table auth.identities(user_id uuid references auth.users(id),provider text,identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid',true),'')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  `)
  for (const file of ['20261203000000_access.sql','20261203000100_trade.sql','20261203000200_finance.sql','20261203000300_operations.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  for (const [id,name] of [[owner,'owner'],[clerk,'clerk'],[outsider,'outsider']]) {
    const email = name + '@gmail.com'
    await db.query('insert into auth.users values($1,$2,now())',[id,email])
    await db.query("insert into auth.identities values($1,'google',$2)",[id,JSON.stringify({ email,email_verified:true })])
  }
  await db.exec("select erp_access.bootstrap_owner('owner@gmail.com')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{inventory.view,purchases.view,purchases.approve,purchases.export,excel.view,excel.export}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  await db.exec('reset role')
  for (const file of ['20261203000400_fulfilment.sql','20261203000500_insights.sql','20261203000600_cutover.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  await as(owner)
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000700_invoice_profile.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000800_returns.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000900_supplier_returns.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001000_return_reversals.sql',import.meta.url),'utf8'))
  await as(owner)
})
after(() => db.close())


const rpc = (name,args) => scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const fulfil=(operation,payload)=>rpc('erp_fulfil_change',[operation,randomUUID(),JSON.stringify(payload)])
const finance=(operation,payload)=>rpc('erp_finance_change',[operation,randomUUID(),JSON.stringify({booked_on:today,method:'cash',...payload})])
const reverse=(payload,request=randomUUID())=>rpc('erp_return_reverse',[JSON.stringify(payload),request])
const read=(kind,id)=>rpc(kind==='supplier'?'erp_supplier_returns_read':'erp_returns_read',['',0,id])
const report=(date=today)=>rpc('erp_finance_report',[date,date])
const directory=section=>rpc('erp_finance_directory',[section])
async function createReturn(kind,payload) {
  const prefix=kind==='supplier'?'erp_supplier_returns_':'erp_returns_'
  const expected=await rpc(prefix+'preview',[JSON.stringify(payload)])
  return rpc(prefix+'post',[JSON.stringify(payload),randomUUID(),JSON.stringify(expected)])
}

test('reversing a supplier return restores warehouse stock, payables and refund history',async()=>{
  main=(await scalar("select public.erp_fulfil_read('warehouse') as value")).find(row=>row.main).id
  godown=(await fulfil('warehouse.create',{name:'Secondary warehouse'})).id
  purchase=(await change('purchase.create',{party_id:vendor,reference:'BILL-1',freight:'20',
    lines:[{product_id:product,quantity:'10',rate:'50',gst_rate:'18'}]})).id
  const line=(await detail('purchases',purchase)).lines[0].id
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'10'}]})
  await finance('finance.post',{kind:'vendor_payment',document_id:purchase,amount:'600'})
  const note=await createReturn('supplier',{purchase_id:purchase,reason:'Expected supplier return',supplier_reference:'SUPP-1',
    warehouse_id:main,refund_method:'cash',refund_reference:'Received cash',lines:[{purchase_line_id:line,quantity:'2'}]})
  assert.equal((await detail('inventory',product)).stock,8)
  assert.equal((await report()).cash_net,-492)
  const payload={kind:'supplier',note_id:note.id,reason:'Supplier sent goods back',physical_confirmed:true,method:'bank_transfer',reference:'Paid back refund'}
  await assert.rejects(reverse({...payload,physical_confirmed:false}),/physical stock/)
  await assert.rejects(reverse({...payload,method:null}),/refund reversal method/)
  const request=randomUUID()
  const saved=await reverse(payload,request)
  assert.deepEqual(await reverse(payload,request),saved)
  await assert.rejects(reverse(payload),/already reversed/)
  assert.equal((await detail('inventory',product)).stock,10)
  const history=(await detail('inventory',product)).lines
  assert.equal(history.find(row=>row.source==='supplier_return_reversal').quantity,2)
  assert.equal((await directory('payables')).find(row=>row.id===purchase).due,10)
  assert.equal((await report()).supplier_return_variance,0)
  assert.equal((await report()).vendor_payments,600)
  const noteAfter=(await read('supplier',note.id))[0]
  assert.equal(noteAfter.reason,'Expected supplier return')
  assert.equal(noteAfter.reversal_number,1)
  assert.equal(noteAfter.refund_reversal_reference,'Paid back refund')
  assert.equal((await directory('payments')).find(row=>row.refund_reversal).amount,108)
  assert.equal((await rpc('erp_supplier_returns_source',[purchase])).lines[0].remaining,10)
})

test('customer credit reversals run newest first and require stock in the original warehouse',async()=>{
  const invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',
    lines:[{product_id:product,quantity:'2'}]})).id
  const line=(await detail('sales',invoice)).lines[0].id
  const originalPayment=await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'200'})
  const input={invoice_id:invoice,warehouse_id:main,reason:'Expected customer return',refund_method:'cash',refund_reference:'Returned cash'}
  customerNote=await createReturn('customer',{...input,lines:[{invoice_line_id:line,quantity:'1',restock:true}]})
  const second=await createReturn('customer',{...input,lines:[{invoice_line_id:line,quantity:'1',restock:false}]})
  const payload={kind:'customer',note_id:customerNote.id,reason:'Wrong product returned',physical_confirmed:true,method:'cash',reference:'Recovered refund'}
  await assert.rejects(reverse(payload),/latest active/)
  await reverse({...payload,note_id:second.id,physical_confirmed:false})
  await fulfil('warehouse.transfer',{from_warehouse:main,to_warehouse:godown,product_id:product,quantity:'9'})
  await assert.rejects(reverse(payload),/Insufficient stock in the selected warehouse/)
  assert.equal((await read('customer',customerNote.id))[0].reversed_at,undefined)
  await fulfil('warehouse.transfer',{from_warehouse:godown,to_warehouse:main,product_id:product,quantity:'1'})
  await reverse(payload)
  assert.equal((await detail('inventory',product)).stock,8)
  assert.equal((await directory('receivables')).find(row=>row.id===invoice).due,36)
  assert.equal((await rpc('erp_returns_source',[invoice])).lines[0].remaining,2)
  const ledger=await report()
  assert.deepEqual([ledger.revenue,ledger.gst,ledger.cogs,ledger.receipts],[200,36,104,200])
  await finance('finance.reverse',{kind:'customer_payment',entry_id:originalPayment.id,memo:'Correct original receipt'})
  assert.equal((await directory('receivables')).find(row=>row.id===invoice).due,236)
})

test('historical reports retain credit events and book the offsets on the reversal date',async()=>{
  await db.exec('reset role')
  const yesterday=await scalar('select (erp_finance.today()-1)::text as value')
  await db.query("update erp_returns.notes set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where id=$1",[customerNote.id,yesterday])
  await as(owner)
  const previous=await report(yesterday)
  assert.deepEqual([previous.revenue,previous.gst,previous.cogs,previous.receipts],[-100,-18,-52,-82])
  const current=await report()
  assert.deepEqual([current.revenue,current.gst,current.cogs,current.receipts],[300,54,156,82])
  await as(clerk)
  await assert.rejects(reverse({kind:'customer',note_id:customerNote.id,reason:'Attempt'}),/Access denied/)
  await as(outsider)
  await assert.rejects(read('customer',customerNote.id),/Access denied/)
})
