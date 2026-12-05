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
let product, brick, vendor, today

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
  await db.exec("insert into erp_access.roles(name) values('Purchase report viewer')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{reports.view,purchases.view}' from erp_access.roles where name='Purchase report viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today=await scalar('select erp_finance.today()::text as value')
  await as(owner)
  const category=(await change('category.create',{name:'Materials'})).id
  product=(await change('product.create',{sku:'AGG',name:'Aggregate',category_id:category,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5'})).id
  brick=await createProduct('BRICK','Brick','Piece')
  vendor=(await change('vendor.create',{name:'Test vendor'})).id

})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const createProduct=async (sku,name,unit)=>(await change('product.create',{
  sku,name,unit,sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5',
})).id
const day=offset=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10)
const report=({from=today,to=today,term='',sort='cost',page=0,output='view'}={})=>
  rpc('erp_product_purchases',[from,to,term,sort,page,output])
const order=async (lines,extra={})=>{
  const {id}=await change('purchase.create',{party_id:vendor,lines,...extra})
  return rpc('erp_trade_detail',['purchases',id])
}
const receive=(id,lines)=>change('purchase.receive',{id,lines})

test('item-wise purchases count final receipts and reconcile goods and GST separately from charges',async()=>{
  const purchase=await order([
    {product_id:product,quantity:'5.5',rate:'50'},{product_id:brick,quantity:'4',rate:'30'},
  ],{freight:'20',loading:'5'})
  const aggregate=purchase.lines.find(line=>line.product_id===product)
  const bricks=purchase.lines.find(line=>line.product_id===brick)
  await receive(purchase.id,[{line_id:aggregate.id,quantity:'2'}])
  assert.equal((await report()).count,0)
  await db.exec('reset role')
  await db.query("update erp_trade.receipts set created_at=($2::date+time '23:59:59') at time zone 'Asia/Kolkata' where purchase_id=$1",
    [purchase.id,day(-1)])
  await as(owner)
  await receive(purchase.id,[{line_id:aggregate.id,quantity:'3.5'},{line_id:bricks.id,quantity:'4'}])
  assert.equal((await report({from:day(-1),to:day(-1)})).count,0)

  const warehouse=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  const input=JSON.stringify({purchase_id:purchase.id,warehouse_id:warehouse,supplier_reference:'Supplier-CN',
    reason:'Returned',lines:[{purchase_line_id:aggregate.id,quantity:'1.25'}]})
  const preview=await rpc('erp_supplier_returns_preview',[input])
  const note=await rpc('erp_supplier_returns_post',[input,randomUUID(),JSON.stringify(preview)])
  const selected=await report()
  assert.deepEqual(selected.rows.map(row=>[row.id,row.unit,row.received,row.returned,row.net_quantity,row.goods]),[
    [product,'Tonne',5.5,1.25,4.25,212.5],[brick,'Piece',4,0,4,120],
  ])
  assert.deepEqual(selected.totals,{goods:332.5,gst:59.85,total:392.35})
  const register=(await rpc('erp_purchase_register',[today,today])).totals
  assert.deepEqual([selected.totals.goods,selected.totals.gst],[register.goods,register.gst])
  assert.equal(register.total-selected.totals.total,25)
  assert.equal((await report({term:'materials'})).rows[0].id,product)
  assert.equal((await report({term:'BRICK'})).rows[0].id,brick)
  assert.equal((await report({term:'%'})).count,0)

  await rpc('erp_return_reverse',[JSON.stringify({kind:'supplier',note_id:note.id,reason:'Correction',physical_confirmed:true}),randomUUID()])
  assert.deepEqual((await report()).totals,{goods:395,gst:71.1,total:466.1})
  assert.equal((await report({term:'agg'})).rows[0].net_quantity,5.5)
  await assert.rejects(report({from:day(1)}),/Choose a period/)
})

test('product purchase exports preserve filters and gate purchasing values',async()=>{
  const lines=[]
  for(let index=0;index<24;index++){
    const id=await createProduct('QA-'+index,'Test product '+index,'Piece')
    lines.push({product_id:id,quantity:'1',rate:'10'})
  }
  const purchase=await order(lines)
  await receive(purchase.id,purchase.lines.map(line=>({line_id:line.id,quantity:'1'})))
  const first=await report()
  const second=await report({page:1})
  const exported=await report({page:1,output:'xlsx'})
  assert.equal(first.count,26)
  assert.equal(first.rows.length,25)
  assert.deepEqual(exported.rows,[...first.rows,...second.rows])
  assert.deepEqual(first.totals,second.totals)
  assert.deepEqual((await report({output:'pdf'})).rows,exported.rows)
  await as(clerk)
  await assert.rejects(report(),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'purchases.view_purchase_prices') where user_id=$1",[clerk])
  await as(clerk)
  assert.equal((await report()).count,26)
  await assert.rejects(report({output:'pdf'}),/Access denied/)
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await as(null)
  await assert.rejects(report(),/permission denied/)
})
