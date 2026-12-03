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
  await db.exec("insert into erp_access.roles(name) values('Stock viewer')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{inventory.view}' from erp_access.roles where name='Stock viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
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
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001600_stock_ledger.sql',import.meta.url),'utf8'))
  await as(owner)
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const fulfil=(operation,payload)=>rpc('erp_fulfil_change',[operation,randomUUID(),JSON.stringify(payload)])
const trade=(operation,payload)=>rpc('erp_fulfil_trade_change',[operation,randomUUID(),JSON.stringify(payload)])
const ledger=(warehouse=null,from=today,to=today,output='view')=>rpc('erp_stock_ledger',[product,warehouse,from,to,0,output])
const [yesterday,tomorrow]=[-1,1].map(offset=>()=>new Date(Date.parse(today+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10))

test('scoped ledger balances reconcile to current stock and global transfers net to zero',async()=>{
  const main=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  const godown=(await fulfil('warehouse.create',{name:'Godown 1'})).id
  await db.exec('reset role')
  await db.query("update erp_trade.stock_moves set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where product_id=$1",[product,yesterday()])
  await as(owner)
  await fulfil('warehouse.transfer',{product_id:product,from_warehouse:main,to_warehouse:godown,quantity:'6'})
  const order=(await change('purchase.create',{party_id:vendor,lines:[{product_id:product,quantity:'2',rate:'55'}]})).id
  const line=(await detail('purchases',order)).lines[0].id
  await trade('purchase.receive',{id:order,warehouse_id:godown,lines:[{line_id:line,quantity:'2'}]})
  await trade('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',warehouse_id:godown,lines:[{product_id:product,quantity:'3'}]})
  const company=await ledger()
  assert.deepEqual(company.summary,{opening:10,added:2,removed:3,closing:9})
  assert.deepEqual(company.rows.map(({label,moved,delta,balance})=>[label,moved,delta,balance]),[
    ['Warehouse transfer',6,0,10],['Purchase receipt',2,2,12],['Sale',3,-3,9],
  ])
  const mainLedger=await ledger(main)
  const godownLedger=await ledger(godown)
  assert.equal(mainLedger.rows[0].label,'Transfer out')
  assert.equal(godownLedger.rows[0].label,'Transfer in')
  for(const [id,result] of [[main,mainLedger],[godown,godownLedger]]){
    const stock=(await rpc('erp_fulfil_read',['warehouse_stock',id])).find(row=>row.id===product)
    assert.equal(result.summary.closing,stock.quantity)
  }
  assert.equal((await ledger(null,yesterday(),yesterday())).summary.closing,10)
  assert.equal((await ledger(null,today,today,'xlsx')).rows[1].reference,'PO-00001')
  assert.match(company.rows[2].reference,/^INV-/)
  await assert.rejects(ledger(null,today,tomorrow()),/Choose a period/)
})

test('inventory-only members can find and view movements with document references withheld',async()=>{
  await as(clerk)
  assert.equal((await rpc('erp_stock_ledger_products',['AGG']))[0].id,product)
  assert.deepEqual(await rpc('erp_stock_ledger_products',['%']),[])
  assert.deepEqual((await ledger()).rows.map(row=>row.reference),[null,null,null])
  await assert.rejects(ledger(null,today,today,'csv'),/Access denied/)
  await as(outsider)
  await assert.rejects(ledger(),/Access denied/)
  await assert.rejects(rpc('erp_stock_ledger_products',['']),/Access denied/)
})
