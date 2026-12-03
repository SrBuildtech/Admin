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
let product, main, secondary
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
    select $1,'clerk@gmail.com',id,'{inventory.view,inventory.edit,dashboard.view,reports.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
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
  await as(owner)
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const balance=(location=main)=>rpc('erp_stock_count_balance',[product,location])
const stock=async()=> (await detail('inventory',product)).stock
const history=()=>rpc('erp_stock_counts_read',['',0])
const submit=(payload,key=randomUUID())=>rpc('erp_stock_count_post',[JSON.stringify(payload),key])
const draft=(before,counted,kind='count',location=main)=>({product_id:product,warehouse_id:location,
  expected_quantity:before,counted_quantity:counted,reason_kind:kind,reason:'Verified physical count'})

test('warehouse counts are atomic, idempotent, and leave an inventory movement',async()=>{
  main=(await rpc('erp_fulfil_read',['warehouse'])).find(row=>row.main).id
  secondary=(await rpc('erp_fulfil_change',['warehouse.create',randomUUID(),JSON.stringify({name:'Second warehouse'})])).id
  assert.equal((await balance()).quantity,10)
  const input=draft('10','8.5','damage')
  const key=randomUUID()
  const result=await submit(input,key)
  assert.deepEqual(await submit(input,key),result)
  await assert.rejects(submit(input),/Warehouse stock changed/)
  assert.equal(await stock(),8.5)
  assert.equal((await balance()).quantity,8.5)
  assert.equal((await balance(secondary)).quantity,0)
  const item=(await detail('inventory',product)).lines.find(row=>row.source==='adjustment')
  assert.equal(item.quantity,-1.5)
  assert.equal((await history())[0].value,-75)
})

test('counts produce an operating stock adjustment and stock-loss alert',async()=>{
  await assert.rejects(submit(draft('0','1','loss',secondary)),/must reduce/)
  await assert.rejects(submit(draft('0','0','count',secondary)),/matches/)
  await submit(draft('0','1.25','count',secondary))
  assert.equal(await stock(),9.75)
  assert.equal((await balance(secondary)).quantity,1.25)
  const report=await rpc('erp_finance_report',[today,today])
  assert.deepEqual([report.stock_adjustment_value,report.operating_result],[-12.5,-12.5])
  assert.equal((await rpc('erp_insights_dashboard',[today,today])).alerts.find(row=>row.kind==='stock_losses').count,1)
})

test('inventory viewers can read the count but posting and cost fields require additional permissions',async()=>{
  await as(clerk)
  assert.equal((await history()).length,2)
  assert.ok((await history()).every(row=>row.value===undefined))
  await assert.rejects(submit(draft('8.5','8')),/Access denied/)
  assert.equal((await rpc('erp_finance_report',[today,today])).stock_adjustment_value,undefined)
  await as(outsider)
  await assert.rejects(history(),/Access denied/)
})
