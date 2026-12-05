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
let product, firstCustomer, returning, dormant, prospect, today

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
    select $1,'clerk@gmail.com',id,'{reports.view,sales.view}' from erp_access.roles where name='Sales report viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today=await scalar('select erp_finance.today()::text as value')
  await as(owner)
  const category=(await change('category.create',{name:'Materials'})).id
  product=(await change('product.create',{sku:'AGG',name:'Aggregate',category_id:category,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5'})).id
  await change('stock.opening',{id:product,quantity:'25',rate:'50'})
  firstCustomer=await createCustomer('First customer')
  returning=await createCustomer('Returning customer')
  dormant=await createCustomer('Dormant customer')
  prospect=await createCustomer('Prospect')

})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const createCustomer=async name=>(await change('customer.create',{name})).id
const sell=(party_id,quantity,extra={})=>change('invoice.post',{
  party_id,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity}],...extra,
})
const day=offset=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10)
const report=({from=today,to=today,status='all',term='',sort='sales',page=0,output='view'}={})=>
  rpc('erp_customer_sales',[from,to,status,term,sort,page,output])

test('customer sales classifies by invoice history and reconciles signed sales to the register',async()=>{
  const returningOlder=await sell(returning,'1')
  const dormantOlder=await sell(dormant,'2')
  await sell(firstCustomer,'1',{charges:'20',charge_gst_rate:'18'})
  await sell(returning,'2',{supply_state:'09'})
  await db.exec('reset role')
  await db.query("update erp_trade.invoices set created_at=($3::date+time '23:59:59') at time zone 'Asia/Kolkata' where id in($1,$2)",
    [returningOlder.id,dormantOlder.id,day(-1)])
  await as(owner)
  const invoice=await rpc('erp_trade_detail',['sales',dormantOlder.id])
  const input=JSON.stringify({invoice_id:invoice.id,reason:'Returned',lines:[{
    invoice_line_id:invoice.lines[0].id,quantity:'1',restock:false,
  }]})
  const preview=await rpc('erp_returns_preview',[input])
  const note=await rpc('erp_returns_post',[input,randomUUID(),JSON.stringify(preview)])

  const selected=await report()
  assert.deepEqual(selected.rows.map(row=>[row.id,row.status,row.net_sales]),[
    [returning,'returning',200],[firstCustomer,'new',120],[prospect,'none',0],[dormant,'inactive',-100],
  ])
  assert.deepEqual(selected.totals,
    {new_count:1,returning_count:1,inactive_count:1,invoices:2,net_sales:220,gst:39.6,total:259.6})
  const register=(await rpc('erp_sales_register',[today,today])).totals
  assert.deepEqual([selected.totals.net_sales,selected.totals.gst,selected.totals.total],[register.net_sales,register.gst,register.total])
  assert.equal((await report({status:'returning',term:'returning'})).rows[0].first_invoice,day(-1))
  assert.equal((await report({from:day(-1),to:day(-1),term:'first'})).rows[0].status,'none')
  assert.equal((await report({from:day(-1),to:day(-1),term:'first'})).rows[0].last_invoice,null)
  assert.equal((await report({term:'%'})).count,0)
  assert.deepEqual((await report({sort:'name'})).rows.map(row=>row.name),
    ['Dormant customer','First customer','Prospect','Returning customer'])

  await rpc('erp_return_reverse',[JSON.stringify({kind:'customer',note_id:note.id,reason:'Correction'}),randomUUID()])
  assert.equal((await report({status:'inactive'})).totals.net_sales,0)
  assert.equal((await report()).totals.total,377.6)
  await assert.rejects(report({from:day(1)}),/Choose a period/)
})

test('customer report paginates with consistent totals and enforces view and export permissions',async()=>{
  for(let index=0;index<22;index++) await createCustomer('Additional customer '+index)
  const first=await report()
  const second=await report({page:1})
  const excel=await report({page:1,output:'xlsx'})
  assert.equal(first.count,26)
  assert.equal(first.rows.length,25)
  assert.deepEqual(excel.rows,[...first.rows,...second.rows])
  assert.deepEqual(first.totals,second.totals)
  assert.deepEqual((await report({output:'pdf'})).rows,excel.rows)
  await as(clerk)
  await assert.rejects(report(),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'customers.view') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await report()).count,26)
  await assert.rejects(report({output:'xlsx'}),/Access denied/)
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await as(null)
  await assert.rejects(report(),/permission denied/)
})
