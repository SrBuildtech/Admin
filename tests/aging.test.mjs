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
let product, customer, vendor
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
    select $1,'clerk@gmail.com',id,'{payments.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer=(await change('customer.create',{name:'Test customer'})).id
  vendor=(await change('vendor.create',{name:'Test vendor'})).id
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
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001100_treasury.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001200_party_statements.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001300_stock_counts.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001400_profitability.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001500_aging.sql',import.meta.url),'utf8'))
  await as(owner)
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const aging=(side='receivables',bucket='all',term='',output='view',page=0)=>rpc('erp_aging_read',[side,bucket,term,page,output])
const date=days=>new Date(Date.parse(today+'T00:00:00Z')-days*86400000).toISOString().slice(0,10)
async function importBalances(dataset,rows){
  const request=randomUUID()
  const data=JSON.stringify(rows)
  const preview=await rpc('erp_exchange_import',[dataset,'new',data,true,request,null])
  assert.equal(preview.errors,0,JSON.stringify(preview))
  assert.equal((await rpc('erp_exchange_import',[dataset,'new',data,false,request,preview.preview_token])).saved,true)
}
const finance=(operation,payload)=>rpc('erp_finance_change',[operation,randomUUID(),JSON.stringify({booked_on:today,method:'cash',...payload})])
test('aging uses current IST date, exact bucket boundaries and separate undated balances',async()=>{
  const due=[0,1,30,31,60,61,90,91,null,-1]
  await importBalances('opening_receivables',due.map((days,i)=>({customer:'Test customer',reference:'AGING-'+i,amount:String(i+1),as_of:date(120),
    due_on:days===null?null:date(days)})))
  const report=await aging()
  assert.equal(report.as_of,today)
  assert.deepEqual(report.totals,{total:55,overdue:35,current:11,d1_30:5,d31_60:9,d61_90:13,d91_plus:8,undated:9})
  assert.equal(report.rows[0].days_past_due,91)
  const subset=await aging('receivables','d31_60')
  assert.equal(subset.count,2)
  assert.equal(subset.totals.total,55)
  assert.equal((await aging('receivables','undated','AGING-8','xlsx',10)).rows[0].due_on,null)
  assert.equal((await aging('receivables','all','%')).count,0)
})
test('aging follows posted payments, credit notes, and reversals',async()=>{
  const invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'2'}]})).id
  await rpc('erp_insights_due_set',['receivables',invoice,today])
  const line=(await detail('sales',invoice)).lines[0].id
  await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'50'})
  const input={invoice_id:invoice,reason:'Returned',lines:[{invoice_line_id:line,quantity:'1',restock:false}]}
  const preview=await rpc('erp_returns_preview',[JSON.stringify(input)])
  const note=(await rpc('erp_returns_post',[JSON.stringify(input),randomUUID(),JSON.stringify(preview)])).id
  assert.equal((await aging('receivables','all','INV-')).rows[0].balance,68)
  await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'68'})
  assert.equal((await aging('receivables','all','INV-')).count,0)
  await rpc('erp_return_reverse',[JSON.stringify({kind:'customer',note_id:note,reason:'Correction'}),randomUUID()])
  assert.equal((await aging('receivables','current','INV-')).rows[0].balance,118)
  const source=await rpc('erp_finance_directory',['receivables'])
  assert.equal((await aging()).totals.total,source.reduce((sum,row)=>sum+row.due,0))
})
test('payables include only fully received purchases and enforce export permission',async()=>{
  const order=(await change('purchase.create',{party_id:vendor,reference:'SUP-42',lines:[{product_id:product,quantity:'2',rate:'50',gst_rate:'18'}]})).id
  const line=(await detail('purchases',order)).lines[0].id
  await change('purchase.receive',{id:order,lines:[{line_id:line,quantity:'1'}]})
  assert.equal((await aging('payables')).count,0)
  await change('purchase.receive',{id:order,lines:[{line_id:line,quantity:'1'}]})
  await finance('finance.post',{kind:'vendor_payment',document_id:order,amount:'18'})
  assert.equal((await aging('payables','undated','SUP-42')).rows[0].balance,100)
  await as(clerk)
  assert.equal((await aging('payables')).totals.total,100)
  await assert.rejects(aging('payables','all','','csv'),/Access denied/)
  await as(outsider)
  await assert.rejects(aging(),/Access denied/)
})
