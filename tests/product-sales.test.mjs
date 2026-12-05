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
let product, brick, customer, today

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
  brick=await makeProduct('BRICK','Brick','Piece',null)
  await change('stock.opening',{id:brick,quantity:'10',rate:'20'})
  customer=(await change('customer.create',{name:'Test customer'})).id
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const makeProduct=async (sku,name,unit,category_id)=>(await change('product.create',{
  sku,name,unit,category_id,sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5',
})).id
const sell=(lines,extra={})=>change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines,...extra})
const report=({from=today,to=today,group='product',term='',sort='sales',page=0,output='view'}={})=>
  rpc('erp_product_sales',[from,to,group,term,sort,page,output])

test('product and category sales reconcile discounts, GST, credits, and invoice-level charges',async()=>{
  const sale=await sell([{product_id:product,quantity:'2',discount:'10'},{product_id:brick,quantity:'1'}],
    { charges:'20',charge_gst_rate:'18' })
  const detail=await rpc('erp_trade_detail',['sales',sale.id])
  const returned=detail.lines.find(line=>line.product_id===product)
  const input=JSON.stringify({invoice_id:sale.id,reason:'Returned',lines:[{
    invoice_line_id:returned.id,quantity:'1',restock:false,
  }]})
  const preview=await rpc('erp_returns_preview',[input])
  const note=await rpc('erp_returns_post',[input,randomUUID(),JSON.stringify(preview)])

  const selected=await report()
  assert.deepEqual(selected.rows.map(row=>[row.id,row.quantity,row.unit,row.net_sales,row.gst]),[
    [brick,1,'Piece',100,18],[product,1,'Tonne',90,16.2],
  ])
  assert.deepEqual(selected.totals,{net_sales:190,gst:34.2,total:224.2})
  assert.deepEqual(selected.charges,{net_sales:20,gst:3.6,total:23.6})
  const register=(await rpc('erp_sales_register',[today,today])).totals
  assert.deepEqual(selected.register_total,{net_sales:register.net_sales,gst:register.gst,total:register.total})
  const categories=await report({group:'category'})
  assert.deepEqual(categories.totals,selected.totals)
  assert.deepEqual(categories.rows.map(row=>[row.category,row.quantity,row.gst]),
    [['Uncategorised',null,18],['Materials',null,16.2]])
  assert.equal((await report({group:'category',term:'materials'})).rows[0].net_sales,90)
  assert.equal((await report({term:'AGG'})).charges,undefined)
  assert.equal((await report({term:'%'})).count,0)
  await rpc('erp_return_reverse',[JSON.stringify({kind:'customer',note_id:note.id,reason:'Correction'}),randomUUID()])
  assert.deepEqual((await report()).totals,{net_sales:280,gst:50.4,total:330.4})
  assert.equal((await rpc('erp_profitability_read',[today,today])).sales,280)
})

test('sales report shows no cost fields and exports the full filtered selection to authorized staff',async()=>{
  const lines=[]
  for(let index=0;index<24;index++){
    const id=await makeProduct('QA-'+index,'Test product '+index,'Piece',null)
    await change('stock.opening',{id,quantity:'1',rate:'10'})
    lines.push({product_id:id,quantity:'1'})
  }
  await sell(lines,{supply_state:'09'})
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
  await db.query("update erp_access.members set grants=array_append(grants,'sales.view') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await report()).count,26)
  assert.doesNotMatch(JSON.stringify(await report()),/cost|profit|margin/)
  await assert.rejects(rpc('erp_profitability_read',[today,today]),/Access denied/)
  await assert.rejects(report({output:'pdf'}),/Access denied/)
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await as(null)
  await assert.rejects(report(),/permission denied/)
})
