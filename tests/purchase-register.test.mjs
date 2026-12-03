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
let product, vendor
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
  await db.exec("insert into erp_access.roles(name) values('Report viewer')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{reports.view,purchases.view}' from erp_access.roles where name='Report viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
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
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001600_stock_ledger.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001700_sales_register.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001800_purchase_register.sql',import.meta.url),'utf8'))
  await as(owner)
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const register=(kind='all',term='',output='view',from=today,to=today)=>
  rpc('erp_purchase_register',[from,to,kind,term,0,output])

test('the register posts a purchase at final receipt and reconciles tax, freight, and returns',async()=>{
  const order=await change('purchase.create',{party_id:vendor,reference:'VEN-340',freight:'20',loading:'5',
    lines:[{product_id:product,quantity:'10',rate:'50',gst_rate:'18'}]})
  const line=(await detail('purchases',order.id)).lines[0].id
  const receive=quantity=>change('purchase.receive',{id:order.id,lines:[{line_id:line,quantity}]})
  assert.equal((await register()).count,0)
  await receive('4')
  assert.equal((await register()).count,0)

  const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10)
  await db.exec('reset role')
  await db.query("update erp_trade.receipts set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where purchase_id=$1",
    [order.id,yesterday])
  await as(owner)
  await receive('6')
  assert.equal((await register('all','','view',yesterday,yesterday)).count,0)
  assert.deepEqual((await register('purchase','VEN-340')).totals,
    {goods:500,freight:20,loading:5,gst:90,net_purchases:525,total:615})

  const main=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  const input=JSON.stringify({purchase_id:order.id,warehouse_id:main,supplier_reference:'Supplier-CN',
    reason:'Returned',lines:[{purchase_line_id:line,quantity:'2'}]})
  const preview=await rpc('erp_supplier_returns_preview',[input])
  const note=await rpc('erp_supplier_returns_post',[input,randomUUID(),JSON.stringify(preview)])
  const net=await register('all','Test vendor')
  assert.deepEqual(net.totals,{goods:400,freight:20,loading:5,gst:72,net_purchases:425,total:497})
  assert.equal((await rpc('erp_finance_directory',['payables']))[0].due,net.totals.total)
  assert.equal((await register('all','supplier-cn','xlsx')).rows[0].total,-118)

  await rpc('erp_return_reverse',[JSON.stringify({kind:'supplier',note_id:note.id,reason:'Correction',physical_confirmed:true}),randomUUID()])
  assert.equal((await register('reversal')).rows[0].total,118)
  assert.equal((await register('all','','pdf')).totals.total,615)
  assert.equal((await register('all','%')).count,0)
})

test('purchase pricing and report export are enforced in the database',async()=>{
  await as(clerk)
  await assert.rejects(register(),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'purchases.view_purchase_prices') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await register()).count,3)
  await assert.rejects(register('all','','xlsx'),/Access denied/)
  await as(outsider)
  await assert.rejects(register(),/Access denied/)
  await as(null)
  await assert.rejects(register(),/permission denied/)
})
