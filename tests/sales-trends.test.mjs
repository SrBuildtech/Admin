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
let product, customer, today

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
  await db.exec("insert into erp_access.roles(name) values('Sales report viewer')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{reports.view}' from erp_access.roles where name='Sales report viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today=await scalar('select erp_finance.today()::text as value')
  await as(owner)
  const category=(await change('category.create',{name:'Materials'})).id
  product=(await change('product.create',{sku:'AGG',name:'Aggregate',category_id:category,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5'})).id
  await change('stock.opening',{id:product,quantity:'25',rate:'50'})
  customer=(await change('customer.create',{name:'Test customer'})).id
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const sell=(quantity,extra={})=>change('invoice.post',{
  party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity}],...extra,
})
const report=({from='2024-12-29',to='2025-01-03',group='day',page=0,output='view'}={})=>
  rpc('erp_sales_trends',[from,to,group,page,output])

test('sales periods follow IST calendar boundaries and reconcile invoices, credits, and reversals',async()=>{
  const first=await sell('2',{charges:'20',charge_gst_rate:'18'})
  const second=await sell('1',{supply_state:'09'})
  const detail=await rpc('erp_trade_detail',['sales',first.id])
  const input=JSON.stringify({invoice_id:first.id,reason:'Returned',lines:[{
    invoice_line_id:detail.lines[0].id,quantity:'1',restock:false,
  }]})
  const preview=await rpc('erp_returns_preview',[input])
  const note=await rpc('erp_returns_post',[input,randomUUID(),JSON.stringify(preview)])
  const reversal=await rpc('erp_return_reverse',[JSON.stringify({kind:'customer',note_id:note.id,reason:'Correction'}),randomUUID()])
  await db.exec('reset role')
  await db.query("update erp_trade.invoices set created_at='2024-12-29T18:29:59Z' where id=$1",[first.id])
  await db.query("update erp_trade.invoices set created_at='2024-12-29T18:30:00Z' where id=$1",[second.id])
  await db.query("update erp_returns.notes set created_at='2024-12-31T18:30:00Z' where id=$1",[note.id])
  await db.query("update erp_return_reversals.entries set created_at='2025-01-01T18:30:00Z' where id=$1",[reversal.id])
  await as(owner)

  const daily=await report()
  assert.deepEqual(daily.rows.map(row=>[row.first_day,row.net_sales,row.credits,row.reversals]),[
    ['2025-01-03',0,0,0],['2025-01-02',100,0,1],['2025-01-01',-100,1,0],
    ['2024-12-31',0,0,0],['2024-12-30',100,0,0],['2024-12-29',220,0,0],
  ])
  const weekly=await report({group:'week'})
  assert.deepEqual(weekly.rows.map(row=>[row.first_day,row.last_day,row.net_sales]),[
    ['2024-12-30','2025-01-03',100],['2024-12-29','2024-12-29',220],
  ])
  const monthly=await report({group:'month'})
  assert.deepEqual(monthly.rows.map(row=>[row.first_day,row.last_day,row.net_sales]),[
    ['2025-01-01','2025-01-03',0],['2024-12-29','2024-12-31',320],
  ])
  const yearly=await report({group:'year'})
  assert.deepEqual(yearly.rows,monthly.rows)
  const register=(await rpc('erp_sales_register',['2024-12-29','2025-01-03'])).totals
  assert.deepEqual(daily.totals,{invoices:2,credits:1,reversals:1,net_sales:320,gst:57.6,total:377.6})
  for(const result of [weekly,monthly,yearly]){
    assert.deepEqual(result.totals,daily.totals)
  }
  assert.deepEqual([daily.totals.net_sales,daily.totals.gst,daily.totals.total],[register.net_sales,register.gst,register.total])
  assert.equal((await report({from:today,to:today})).rows[0].total,0)
  await assert.rejects(report({group:'quarter'}),/valid grouping/)
  await assert.rejects(report({from:'2000-01-01'}),/ten years/)
})

test('trend exports preserve every period and enforce report and sales permissions',async()=>{
  const first=await report({to:'2025-01-24'})
  const second=await report({to:'2025-01-24',page:1})
  const excel=await report({to:'2025-01-24',page:1,output:'xlsx'})
  assert.equal(first.count,27)
  assert.equal(first.rows.length,25)
  assert.deepEqual(excel.rows,[...first.rows,...second.rows])
  assert.deepEqual(first.totals,second.totals)
  assert.deepEqual((await report({to:'2025-01-24',output:'pdf'})).rows,excel.rows)
  await assert.rejects(report({from:'2018-01-01',output:'pdf'}),/exceeds 1000/)
  assert.equal((await report({from:'2018-01-01',group:'year',output:'pdf'})).count,8)
  await as(clerk)
  await assert.rejects(report(),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'sales.view') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await report()).count,6)
  await assert.rejects(report({output:'pdf'}),/Access denied/)
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await as(null)
  await assert.rejects(report(),/permission denied/)
})
