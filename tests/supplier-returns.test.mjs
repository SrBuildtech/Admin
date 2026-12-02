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
let product, vendor, purchase, line, main, godown, payment, firstNote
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
  await db.exec('reset role')
  for (const file of ['20261203000400_fulfilment.sql','20261203000500_insights.sql','20261203000600_cutover.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  await as(owner)
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000700_invoice_profile.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000800_returns.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000900_supplier_returns.sql',import.meta.url),'utf8'))
  await as(owner)
})
after(() => db.close())


const preview=payload=>scalar('select public.erp_supplier_returns_preview($1) as value',[JSON.stringify(payload)])
const post=(payload,expected,request=randomUUID())=>scalar('select public.erp_supplier_returns_post($1,$2,$3) as value',
  [JSON.stringify(payload),request,JSON.stringify(expected)])
const read=(id=null)=>scalar('select public.erp_supplier_returns_read($1,$2,$3) as value',['',0,id])
const finance=(operation,payload)=>scalar('select public.erp_finance_change($1,$2,$3) as value',
  [operation,randomUUID(),JSON.stringify({booked_on:today,method:'cash',...payload})])
const fulfil=(operation,payload)=>scalar('select public.erp_fulfil_change($1,$2,$3) as value',
  [operation,randomUUID(),JSON.stringify(payload)])
const report=()=>scalar('select public.erp_finance_report($1,$1) as value',[today])
const directory=section=>scalar('select public.erp_finance_directory($1) as value',[section])
const draft=(quantity='2',location=godown,ref='V-CN-1')=>({purchase_id:purchase,warehouse_id:location,supplier_reference:ref,reason:'Return to supplier',
  lines:[{purchase_line_id:line,quantity}]})

test('only received quantity and available warehouse stock can be returned',async()=>{
  purchase=(await change('purchase.create',{party_id:vendor,reference:'BILL1',freight:'20',
    lines:[{product_id:product,quantity:'10',rate:'50',gst_rate:'18'}]})).id
  line=(await detail('purchases',purchase)).lines[0].id
  main=(await scalar("select public.erp_fulfil_read('warehouse') as value")).find(row=>row.main).id
  godown=(await fulfil('warehouse.create',{name:'Other location'})).id
  const choices=()=>scalar("select public.erp_supplier_returns_choices('BILL1') as value")
  assert.deepEqual(await choices(),[])
  await assert.rejects(preview(draft()),/Complete receipt/)
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'10'}]})
  assert.equal((await choices())[0].id,purchase)
  await assert.rejects(preview(draft()),/Insufficient stock/)
  await fulfil('warehouse.transfer',{from_warehouse:main,to_warehouse:godown,product_id:product,quantity:'3'})
  assert.equal((await preview(draft())).total,118)
  assert.equal((await detail('inventory',product)).stock,10)
  assert.deepEqual(await read(),[])
})

test('supplier credits reduce payables, preserve freight and account for repayment and cost variance',async()=>{
  const unpaid=await preview(draft())
  payment=await finance('finance.post',{kind:'vendor_payment',document_id:purchase,amount:'600'})
  const payload={...draft(),refund_method:'cash',refund_reference:'Supplier refund received'}
  await assert.rejects(post(payload,unpaid),/Review a new preview/)
  const updated=await preview(payload)
  assert.deepEqual([updated.taxable,updated.gst,updated.total,updated.refund],[100,18,118,108])
  await assert.rejects(post({...payload,refund_reference:''},updated),/received refund/)
  const request=randomUUID()
  firstNote=await post(payload,updated,request)
  assert.deepEqual(await post(payload,updated,request),firstNote)
  await assert.rejects(preview({...draft('1'),supplier_reference:'v-cn-1'}),/already recorded/)
  await assert.rejects(preview(draft('9',main,'V-CN-2')),/remaining received/)
  assert.equal((await detail('inventory',product)).stock,8)
  const stock=await scalar("select public.erp_fulfil_read('warehouse_stock',$1) as value",[godown])
  assert.equal(stock[0].quantity,1)
  assert.equal(stock[0].value,52)
  const balance=(await directory('payables'))[0]
  assert.deepEqual([balance.total,balance.credit,balance.paid,balance.due],[492,118,492,0])
  const cash=(await directory('payments')).find(row=>row.refund_entry)
  assert.equal(cash.amount,-108)
  assert.equal(cash.document,'SRN-00001')
  const statement=await report()
  assert.equal(statement.vendor_payments,492)
  assert.equal(statement.cash_net,-492)
  assert.equal(statement.supplier_return_variance,-4)
  assert.equal(statement.operating_result,-4)
  await assert.rejects(finance('finance.reverse',{kind:'vendor_payment',entry_id:payment.id,memo:'Mistake'}),/matching payment/)
})

test('unpaid supplier credits reduce the amount payable without posting cash',async()=>{
  const id=(await change('purchase.create',{party_id:vendor,reference:'BILL2',freight:'5',
    lines:[{product_id:product,quantity:'2',rate:'20.01',gst_rate:'18'}]})).id
  const newLine=(await detail('purchases',id)).lines[0].id
  await change('purchase.receive',{id,lines:[{line_id:newLine,quantity:'2'}]})
  for(const [index,quantity] of ['0.333','0.667','1'].entries()){
    const input={...draft(quantity,main,'ROUND-'+index),purchase_id:id,lines:[{purchase_line_id:newLine,quantity}]}
    const expected=await preview(input)
    assert.equal(expected.refund,0)
    await post(input,expected)
  }
  const balance=(await directory('payables')).find(row=>row.id===id)
  assert.equal(balance.total,5)
  assert.equal(balance.credit,47.22)
  assert.equal(balance.due,5)
  assert.equal((await report()).cash_net,-492)
})

test('supplier return exports and notes follow purchase-price and finance permissions',async()=>{
  const dump=()=>scalar("select public.erp_exchange_export('supplier_returns') as value")
  const admin=(await dump()).find(row=>row.number===1)
  assert.equal(admin.total,118)
  assert.equal(admin.refund,108)
  await as(clerk)
  assert.equal((await read(firstNote.id))[0].total,undefined)
  assert.equal((await read(firstNote.id))[0].lines[0].taxable,undefined)
  assert.equal((await dump()).find(row=>row.number===1).refund,undefined)
  await assert.rejects(preview(draft()),/Access denied/)
  await as(outsider)
  await assert.rejects(read(),/Access denied/)
})
