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
let product, customer, vendor, note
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
  await as(owner)
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const profitability=(group='product',search='',output='view',from=today,to=today)=>rpc('erp_profitability_read',[from,to,group,search,0,output])

test('net product sales exclude GST and charges while preserving original sale costs',async()=>{
  const invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',charges:'20',
    lines:[{product_id:product,quantity:'2'}]})).id
  const row=(await profitability()).rows[0]
  assert.deepEqual([row.sku,row.sales,row.cost,row.profit,row.margin],['AGG',200,100,100,50])
  assert.deepEqual((await profitability()).bridge,{invoice_charges:20,unallocated_cost:0,company_gross:120})
  const category=(await profitability('category')).rows[0]
  assert.equal(category.name,'Materials')
  assert.equal(category.quantity,null)
  const [{id}]=await rpc('erp_fulfil_read',['warehouse'])
  const input={invoice_id:invoice,warehouse_id:id,reason:'Restocked',
    lines:[{invoice_line_id:(await detail('sales',invoice)).lines[0].id,quantity:'1',restock:true}]}
  const preview=await rpc('erp_returns_preview',[JSON.stringify(input)])
  note=(await rpc('erp_returns_post',[JSON.stringify(input),randomUUID(),JSON.stringify(preview)])).id
  const after=await profitability()
  assert.deepEqual([after.rows[0].quantity,after.sales,after.cost,after.profit],[1,100,50,50])
})

test('return reversal cost differences reconcile without allocating unsupported amounts to products',async()=>{
  const order=(await change('purchase.create',{party_id:vendor,lines:[{product_id:product,quantity:'1',rate:'150'}]})).id
  const line=(await detail('purchases',order)).lines[0].id
  await change('purchase.receive',{id:order,lines:[{line_id:line,quantity:'1'}]})
  await rpc('erp_return_reverse',[JSON.stringify({kind:'customer',note_id:note,physical_confirmed:true,reason:'Correction'}),randomUUID()])
  const report=await profitability()
  assert.deepEqual([report.sales,report.cost,report.profit],[200,100,100])
  assert.deepEqual(report.bridge,{invoice_charges:20,unallocated_cost:10,company_gross:110})
  assert.equal((await profitability('product','agg','xlsx')).bridge,null)
  assert.equal((await profitability('category','Materials')).rows[0].cost,100)
  assert.equal((await profitability('category','missing')).count,0)
  assert.equal((await profitability('product','','view','2000-01-01','2000-01-01')).sales,0)
})

test('profitability and bulk export require separate permissions',async()=>{
  await as(clerk)
  await assert.rejects(profitability(),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'reports.view_profit') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await profitability()).profit,100)
  await assert.rejects(profitability('product','','csv'),/Access denied/)
  await as(outsider)
  await assert.rejects(profitability(),/Access denied/)
})
