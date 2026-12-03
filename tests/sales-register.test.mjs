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
let product, customer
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
    select $1,'clerk@gmail.com',id,'{reports.view}' from erp_access.roles where name='Report viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer=(await change('customer.create',{name:'Test customer'})).id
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
  await as(owner)
  await change('stock.opening',{id:product,quantity:'100',rate:'50'})
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const register=(kind='all',term='',page=0,output='view',from=today,to=today)=>
  rpc('erp_sales_register',[from,to,kind,term,page,output])
const invoice=(supply_state='27',quantity='1',extra={})=>change('invoice.post',{
  party_id:customer,supplier_state:'27',supply_state,lines:[{product_id:product,quantity}],...extra,
})

test('sales register reconciles posted tax components, signed credit notes, and dated reversals',async()=>{
  const intra=await invoice('27','2',{charges:'20',charge_gst_rate:'18'})
  const inter=await invoice('09')
  const input={invoice_id:intra.id,reason:'Returned',lines:[{
    invoice_line_id:(await detail('sales',intra.id)).lines[0].id,quantity:'1',restock:false,
  }]}
  const preview=await rpc('erp_returns_preview',[JSON.stringify(input)])
  const note=await rpc('erp_returns_post',[JSON.stringify(input),randomUUID(),JSON.stringify(preview)])
  const credits=await register('credit')
  assert.deepEqual(credits.totals,{net_sales:-100,cgst:-9,sgst:-9,igst:0,gst:-18,total:-118})
  await rpc('erp_return_reverse',[JSON.stringify({kind:'customer',note_id:note.id,reason:'Correction'}),randomUUID()])
  const all=await register()
  assert.deepEqual(all.totals,{net_sales:320,cgst:19.8,sgst:19.8,igst:18,gst:57.6,total:377.6})
  assert.equal(all.count,4)
  assert.equal((await register('all','INV-00002')).rows[0].igst,18)
  assert.equal((await register('all','test customer')).count,4)
  assert.equal((await register('all','%')).count,0)
  const finance=await rpc('erp_finance_report',[today,today])
  assert.deepEqual([all.totals.net_sales,all.totals.gst],[finance.revenue,finance.gst])
  const previous=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10)
  await db.exec('reset role')
  await db.query("update erp_trade.invoices set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where id=$1",[inter.id,previous])
  await as(owner)
  assert.equal((await register()).count,3)
  assert.equal((await register('all','',0,'view',previous,previous)).totals.igst,18)
  await assert.rejects(register('all','',0,'view',today,previous),/Choose a period/)
})

test('reports paginate with whole-filter totals and export only with the explicit permission',async()=>{
  for(let index=0;index<25;index++) await invoice()
  const first=await register('invoice')
  const second=await register('invoice','',1)
  const exported=await register('invoice','',2,'xlsx')
  assert.equal(first.count,26)
  assert.deepEqual(first.totals,second.totals)
  assert.equal(first.rows.length,25)
  assert.equal(second.rows.length,1)
  assert.deepEqual(exported.rows,[...first.rows,...second.rows])
  assert.deepEqual((await register('invoice','',0,'pdf')).totals,first.totals)

  await as(clerk)
  await assert.rejects(register(),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'sales.view') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await register('invoice')).count,26)
  await assert.rejects(register('invoice','',0,'pdf'),/Access denied/)
  await as(outsider)
  await assert.rejects(register(),/Access denied/)
  await as(null)
  await assert.rejects(register(),/permission denied/)
})
