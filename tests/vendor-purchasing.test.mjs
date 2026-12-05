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
let product, vendorA, vendorB, vendorOlder, today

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
    select $1,'clerk@gmail.com',id,'{reports.view,purchases.view,vendors.view}' from erp_access.roles where name='Purchase report viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today=await scalar('select erp_finance.today()::text as value')
  await as(owner)
  const category=(await change('category.create',{name:'Materials'})).id
  product=(await change('product.create',{sku:'AGG',name:'Aggregate',category_id:category,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5'})).id
  vendorA=await createVendor('Zulu Supplies')
  vendorB=await createVendor('Alpha Supplies')
  vendorOlder=await createVendor('Earlier Supplies')

})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const createVendor=async name=>(await change('vendor.create',{name})).id
const order=async (party_id,quantity,extra={})=>{
  const purchase=await change('purchase.create',{party_id,lines:[{product_id:product,quantity,rate:'50',gst_rate:'18'}],...extra})
  const details=await rpc('erp_trade_detail',['purchases',purchase.id])
  return { id:purchase.id,line:details.lines[0].id }
}
const receive=(purchase,quantity)=>change('purchase.receive',{id:purchase.id,lines:[{line_id:purchase.line,quantity}]})
const day=offset=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10)
const report=({from=today,to=today,term='',sort='purchases',page=0,output='view'}={})=>
  rpc('erp_vendor_purchasing',[from,to,term,sort,page,output])

test('vendor totals use final receipts and reconcile returns and reversals with the purchase register',async()=>{
  const first=await order(vendorA,'10',{freight:'20',loading:'5'})
  const second=await order(vendorB,'2')
  const older=await order(vendorOlder,'2')
  await receive(first,'4')
  await receive(older,'2')
  await db.exec('reset role')
  await db.query("update erp_trade.receipts set created_at=($3::date+time '23:59:59') at time zone 'Asia/Kolkata' where purchase_id in($1,$2)",
    [first.id,older.id,day(-1)])
  await as(owner)
  assert.equal((await report()).count,0)
  await receive(first,'6')
  await receive(second,'2')

  const warehouse=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  async function returnGoods(purchase,quantity){
    const input=JSON.stringify({purchase_id:purchase.id,warehouse_id:warehouse,supplier_reference:'Supplier-CN',
      reason:'Returned',lines:[{purchase_line_id:purchase.line,quantity}]})
    const preview=await rpc('erp_supplier_returns_preview',[input])
    return rpc('erp_supplier_returns_post',[input,randomUUID(),JSON.stringify(preview)])
  }
  const note=await returnGoods(first,'2')
  await returnGoods(older,'1')

  const selected=await report()
  assert.deepEqual(selected.rows.map(row=>[row.id,row.purchases,row.returns,row.last_receipt,row.net_purchases]),[
    [vendorA,1,1,today,425],[vendorB,1,0,today,100],[vendorOlder,0,1,null,-50],
  ])
  assert.deepEqual(selected.totals,{purchases:2,returns:2,reversals:0,net_purchases:475,gst:81,total:556})
  const register=(await rpc('erp_purchase_register',[today,today])).totals
  assert.deepEqual([selected.totals.net_purchases,selected.totals.gst,selected.totals.total],
    [register.net_purchases,register.gst,register.total])
  assert.deepEqual((await report({from:day(-1),to:day(-1)})).rows.map(row=>row.id),[vendorOlder])
  assert.equal((await report({term:'earlier'})).totals.total,-59)
  assert.equal((await report({term:'%'})).count,0)
  assert.equal((await report({sort:'name'})).rows[0].id,vendorB)

  await rpc('erp_return_reverse',[JSON.stringify({kind:'supplier',note_id:note.id,reason:'Correction',physical_confirmed:true}),randomUUID()])
  assert.equal((await report({term:'zulu'})).totals.reversals,1)
  assert.equal((await report({term:'zulu'})).totals.total,615)
  await assert.rejects(report({from:day(1)}),/Choose a period/)
})

test('the vendor report exports all matching pages and protects purchase-price data',async()=>{
  for(let index=0;index<23;index++){
    const vendor=await createVendor('Test vendor '+index)
    await receive(await order(vendor,'1'),'1')
  }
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
