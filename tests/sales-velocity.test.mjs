import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { openDatabase } from './support/database.mjs'

const db = openDatabase()
const owner = randomUUID()
const clerk = randomUUID()
const outsider = randomUUID()
const scalar = async (query, params = []) => (await db.query(query, params)).rows[0]?.value
const change = (operation, payload, request = randomUUID()) => scalar('select public.erp_trade_change($1,$2,$3) as value', [operation, request, JSON.stringify(payload)])
let category, product, unstocked, main, secondary, customer, today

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
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,confirmation_sent_at timestamptz);
    create table auth.identities(user_id uuid references auth.users(id),provider text,identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid',true),'')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  `)
  const migrations=new URL('../supabase/migrations/',import.meta.url)
  for(const file of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
    await db.exec(await readFile(new URL(file,migrations),'utf8'))
  }
  for (const [id,name] of [[owner,'owner'],[clerk,'clerk'],[outsider,'outsider']]) {
    const email = name + '@gmail.com'
    await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,email])
    await db.query("insert into auth.identities values($1,'google',$2)",[id,JSON.stringify({ email,email_verified:true })])
  }
  await db.exec("select erp_access.bootstrap_owner('owner@gmail.com')")
  await db.exec("insert into erp_access.roles(name) values('Stock viewer')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{inventory.view}' from erp_access.roles where name='Stock viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today=await scalar('select erp_finance.today()::text as value')
  await as(owner)
  category=(await change('category.create',{name:'Materials'})).id
  product=(await makeProduct('AGG','Aggregate',category)).id
  customer=(await change('customer.create',{name:'Private customer'})).id
  unstocked=(await makeProduct('CEMENT','Cement',null)).id
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
  main=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  secondary=(await fulfil('warehouse.create',{name:'Godown 1'})).id
  await fulfil('warehouse.transfer',{product_id:product,from_warehouse:main,to_warehouse:secondary,quantity:'7.5'})

})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const fulfil=(operation,payload)=>rpc('erp_fulfil_change',[operation,randomUUID(),JSON.stringify(payload)])
const makeProduct=(sku,name,category_id)=>change('product.create',{
  sku,name,category_id,unit:'Tonne',fractional:true,sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5',
})
const day=offset=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10)
const report=({from=day(-1),to=today,warehouse=null,fastDays=2,band='all',term='',page=0,output='view'}={})=>
  rpc('erp_sales_velocity',[from,to,warehouse,fastDays,band,term,page,output])
const sell=(warehouse_id,quantity)=>rpc('erp_fulfil_trade_change',['invoice.post',randomUUID(),JSON.stringify({
  warehouse_id,party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity}],
})])

test('stock sales activity counts distinct IST selling days and scopes sales to their warehouse',async()=>{
  const previous=await sell(main,'1')
  const current=await sell(main,'0.5')
  const elsewhere=await sell(secondary,'2')
  await db.exec('reset role')
  for(const [invoice,date,time] of [[previous,day(-1),'23:59:59'],[current,today,'00:00:00'],[elsewhere,today,'00:00:01']]){
    await db.query("update erp_trade.stock_moves set created_at=($2::date+$3::time) at time zone 'Asia/Kolkata' where invoice_id=$1",
      [invoice.id,date,time])
  }
  await as(owner)
  const invoice=await rpc('erp_trade_detail',['sales',current.id])
  const input=JSON.stringify({invoice_id:current.id,warehouse_id:main,reason:'Restocked',lines:[{
    invoice_line_id:invoice.lines[0].id,quantity:'0.5',restock:true,
  }]})
  const preview=await rpc('erp_returns_preview',[input])
  await rpc('erp_returns_post',[input,randomUUID(),JSON.stringify(preview)])

  const all=await report()
  assert.deepEqual([all.fast,all.slow,all.none],[1,0,1])
  const [aggregate,cement]=all.rows
  assert.deepEqual([aggregate.id,aggregate.sold,aggregate.selling_days,aggregate.last_sale,aggregate.on_hand],
    [product,3.5,2,today,7])
  assert.deepEqual([cement.id,cement.sold,cement.last_sale,cement.band],[unstocked,0,null,'none'])
  const shop=(await report({warehouse:main,band:'fast'})).rows[0]
  assert.deepEqual([shop.sold,shop.selling_days,shop.on_hand],[1.5,2,1.5])
  const godown=(await report({warehouse:secondary,band:'slow',term:'Materials'})).rows[0]
  assert.deepEqual([godown.sold,godown.selling_days,godown.on_hand],[2,1,5.5])
  const earlier=(await report({to:day(-1),fastDays:1,term:'AGG'})).rows[0]
  assert.deepEqual([earlier.sold,earlier.last_sale,earlier.on_hand],[1,day(-1),7])
  assert.equal((await report({term:'%'})).count,0)
  assert.equal((await report({fastDays:3,term:'AGG'})).rows[0].band,'slow')
  await assert.rejects(report({fastDays:0}),/threshold/)
  await assert.rejects(report({to:day(1)}),/period/)
})

test('exports cover all filtered products and follow inventory permissions',async()=>{
  for(let index=0;index<24;index++) await makeProduct('QA-'+index,'Stock test '+index,null)
  const first=await report()
  const second=await report({page:1})
  const excel=await report({page:1,output:'xlsx'})
  assert.equal(first.count,26)
  assert.equal(first.rows.length,25)
  assert.deepEqual(excel.rows,[...first.rows,...second.rows])
  const pdf=await report({band:'none',output:'pdf'})
  assert.equal(pdf.count,25)
  assert.ok(pdf.rows.every(row=>row.band==='none'))
  assert.doesNotMatch(JSON.stringify(excel),/Private customer|INV-/)
  await as(clerk)
  assert.equal((await report()).count,26)
  await assert.rejects(report({output:'pdf'}),/Access denied/)
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await as(null)
  await assert.rejects(report(),/permission denied/)
})
