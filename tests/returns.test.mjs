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
let product, customer, invoice, line, godown, payment, firstNote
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
    select $1,'clerk@gmail.com',id,'{inventory.view,settings.view,sales.approve}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  await db.exec('reset role')
  for (const file of ['20261203000400_fulfilment.sql','20261203000500_insights.sql','20261203000600_cutover.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  await as(owner)
  await change('stock.opening',{id:product,quantity:'20',rate:'50'})
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000700_invoice_profile.sql',import.meta.url),'utf8'))
  for (const file of ['20261203000800_returns.sql','20261203000900_supplier_returns.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  await as(owner)
})
after(() => db.close())


const preview=payload=>scalar('select public.erp_returns_preview($1) as value',[JSON.stringify(payload)])
const post=(payload,expected,request=randomUUID())=>scalar('select public.erp_returns_post($1,$2,$3) as value',
  [JSON.stringify(payload),request,JSON.stringify(expected)])
const read=(id=null)=>scalar('select public.erp_returns_read($1,$2,$3) as value',['',0,id])
const finance=(operation,payload)=>scalar('select public.erp_finance_change($1,$2,$3) as value',
  [operation,randomUUID(),JSON.stringify({booked_on:today,method:'cash',...payload})])
const fulfil=(operation,payload)=>scalar('select public.erp_fulfil_change($1,$2,$3) as value',
  [operation,randomUUID(),JSON.stringify(payload)])
const report=()=>scalar('select public.erp_finance_report($1,$1) as value',[today])
const directory=section=>scalar('select public.erp_finance_directory($1) as value',[section])
const draft=(qty='1',restock=false)=>({invoice_id:invoice,warehouse_id:restock?godown:'',reason:'Customer return',
  lines:[{invoice_line_id:line,quantity:qty,restock}]})

test('credit preview is non-mutating and open deliveries block return posting',async()=>{
  invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'2'}]})).id
  line=(await detail('sales',invoice)).lines[0].id
  godown=(await fulfil('warehouse.create',{name:'Return warehouse'})).id
  assert.equal((await preview(draft())).total,118)
  assert.equal((await preview(draft())).refund,0)
  assert.equal((await read()).length,0)
  assert.equal((await detail('inventory',product)).stock,18)
  const scheduled=await fulfil('delivery.create',{invoice_line_id:line,quantity:'1',address:'Test address',scheduled_on:today})
  await assert.rejects(preview(draft()),/open deliveries/)
  await fulfil('delivery.cancel',{id:scheduled.id})
})

test('partial return restocks at original cost, credits GST and records only the necessary refund',async()=>{
  const unrefunded=await preview(draft('1',true))
  payment=await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'200'})
  const payload={...draft('1',true),refund_method:'cash',refund_reference:'Returned at counter'}
  await assert.rejects(post(payload,unrefunded),/Review a new preview/)
  const updated=await preview(payload)
  assert.equal(updated.refund,82)
  assert.equal(updated.cgst,9)
  assert.equal(updated.sgst,9)
  await assert.rejects(post({...payload,refund_reference:''},updated),/completed refund/)
  const request=randomUUID()
  firstNote=await post(payload,updated,request)
  assert.deepEqual(await post(payload,updated,request),firstNote)
  assert.equal((await read(firstNote.id))[0].lines[0].quantity,1)
  assert.equal((await detail('inventory',product)).stock,19)
  const location=await scalar('select public.erp_fulfil_read($1,$2) as value',['warehouse_stock',godown])
  assert.equal(location[0].value,50)
  const balance=(await directory('receivables'))[0]
  assert.deepEqual([balance.total,balance.credit,balance.paid,balance.due],[118,118,118,0])
  const cash=(await directory('payments')).find(row=>row.refund_entry)
  assert.equal(cash.amount,-82)
  assert.equal(cash.document,'CN-00001')
  assert.deepEqual(await report(),{revenue:100,gst:18,receipts:118,vendor_payments:0,expense_payments:0,
    cash_net:118,noncash_net:0,cogs:50,gross_profit:50,supplier_return_variance:0,operating_result:50})
  await assert.rejects(finance('finance.reverse',{kind:'customer_payment',entry_id:payment.id,memo:'Mistake'}),/matching payment/)
})

test('remaining quantity caps deliveries and credits, and damaged returns do not restore inventory',async()=>{
  await assert.rejects(preview(draft('2')),/remaining quantity/)
  await assert.rejects(fulfil('delivery.create',{invoice_line_id:line,quantity:'2',address:'Test address',scheduled_on:today}),/non-returned/)
  await as(clerk)
  await assert.rejects(preview(draft('1',true)),/inventory edit/)
  const payback=await preview(draft())
  assert.equal(payback.refund,118)
  await assert.rejects(post({...draft(),refund_method:'cash',refund_reference:'ref'},payback),/Manage payments/)
  assert.equal((await read(firstNote.id))[0].refund,undefined)
  await as(owner)
  await post({...draft(),refund_method:'cash',refund_reference:'Second return'},payback)
  assert.equal((await detail('inventory',product)).stock,19)
  const ledger=await report()
  assert.equal(ledger.revenue,0)
  assert.equal(ledger.gst,0)
  assert.equal(ledger.cash_net,0)
  assert.equal(ledger.cogs,50)
  assert.equal((await directory('receivables'))[0].due,0)
  await as(outsider)
  await assert.rejects(read(),/Access denied/)
  await as(owner)
})

test('partial returns reconcile every original tax component to the paisa',async()=>{
  await change('product.edit',{id:product,sku:'agg',name:'Aggregate',unit:'Tonne',fractional:true,sale_rate:'10.02',gst_rate:'18'})
  const next=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'2.3'}]})).id
  const original=await detail('sales',next)
  const input=(qty)=>({invoice_id:next,reason:'Split credits',lines:[{invoice_line_id:original.lines[0].id,quantity:qty}]})
  for (const qty of ['0.4','0.7','1.2']) {
    const request=input(qty)
    await post(request,await preview(request))
  }
  const notes=(await read()).filter(note=>note.invoice_id===next)
  for (const field of ['cgst','sgst','igst','total']) {
    assert.equal(notes.reduce((sum,n)=>sum+Math.round(n[field]*100),0),Math.round(original[field]*100))
  }
})
