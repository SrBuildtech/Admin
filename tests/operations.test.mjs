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
let product, customer, vendor, reorder, purchase, quote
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
    select $1,'clerk@gmail.com',id,'{reorders.view,reorders.create,customers.edit,vendors.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
})
after(() => db.close())


const next = (operation,payload,request = randomUUID()) => scalar('select public.erp_operations_change($1,$2,$3) as value',
  [operation,request,JSON.stringify(payload)])
const list = async (section,key = null) => (await scalar('select public.erp_operations_read($1,$2) as value',[section,key])).rows
const stock = async () => (await detail('inventory',product)).stock

test('CRM protects team follow-ups, assignments and completion history', async () => {
  const record = { customer_id:customer,due_on:today,stage:'Interested',notes:'Asked for delivery estimate',source:'Phone',expected_value:'500' }
  const privateTask = await next('followup.create',record)
  const assignedTask = await next('followup.create',{...record,assigned_to:clerk})
  assert.equal((await list('followups')).length,2)
  await as(clerk)
  const assigned = await list('followups')
  assert.deepEqual(assigned.map(row=>row.id),[assignedTask.id])
  assert.equal(assigned[0].due_today,true)
  await assert.rejects(next('followup.update',{...record,id:privateTask.id}),/Access denied/)
  await assert.rejects(next('followup.update',{...record,id:assignedTask.id,assigned_to:owner}),/approval access/)
  await next('followup.update',{...record,id:assignedTask.id,completed:true,stage:'Contacted'})
  assert.equal((await list('followups'))[0].completed,true)
  await as(owner)
})

test('reorder approval creates one linked order and reflects actual receipts', async () => {
  assert.equal((await list('low_stock')).find(row=>row.id===product).suggested,5)
  reorder = (await next('reorder.create',{product_id:product,quantity:'8',vendor_id:vendor})).id
  assert.equal((await list('reorders'))[0].status,'Pending')
  assert.equal((await list('low_stock')).length,0)
  await assert.rejects(next('reorder.create',{product_id:product,quantity:'1'}),/already exists/)
  await assert.rejects(next('reorder.order',{id:reorder,rate:'50'}),/Approve/)
  await as(clerk)
  await assert.rejects(next('reorder.status',{id:reorder,status:'Approved'}),/Access denied/)
  await as(owner)
  await next('reorder.update',{id:reorder,quantity:'10',vendor_id:vendor})
  await next('reorder.status',{id:reorder,status:'Approved'})
  const request = randomUUID()
  purchase = (await next('reorder.order',{id:reorder,rate:'50',gst_rate:'18'},request)).linked_document
  assert.equal((await next('reorder.order',{id:reorder,rate:'50',gst_rate:'18'},request)).linked_document,purchase)
  assert.equal((await list('reorders'))[0].status,'Ordered')
  assert.equal(await stock(),0)
  const line = (await detail('purchases',purchase)).lines[0].id
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'3'}]})
  assert.equal((await list('reorders'))[0].status,'Partially received')
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'7'}]})
  assert.equal((await list('reorders'))[0].status,'Received')
  assert.equal(await stock(),10)
})

test('vendor comparison shows the latest quote and actual received costs to authorized viewers', async () => {
  await next('rate.create',{product_id:product,vendor_id:vendor,rate:'45',freight:'2'})
  await next('rate.create',{product_id:product,vendor_id:vendor,rate:'44',freight:'3.5'})
  const [rate] = await list('rates',product)
  assert.equal(rate.quoted_rate,44)
  assert.equal(rate.quote_landed,47.5)
  assert.equal(rate.purchase_rate,50)
  assert.equal(rate.landed_cost,50)
  await as(clerk)
  await assert.rejects(list('rates',product),/Access denied/)
  await assert.rejects(next('rate.create',{product_id:product,vendor_id:vendor,rate:'40'}),/Access denied/)
  await as(owner)
})

const draft = () => ({
  customer_id:customer,supplier_state:'27',supply_state:'27',valid_through:today,
  lines:[{product_id:product,quantity:'1.25',discount:'10',expected_rate:100,expected_gst_rate:18}],
})
async function acceptQuote(id) {
  await next('quotation.status',{id,status:'Sent'})
  await next('quotation.status',{id,status:'Accepted'})
}

test('quotes reserve no stock, preserve GST totals and convert once to a posted invoice', async () => {
  quote = (await next('quotation.create',draft())).id
  assert.equal(await stock(),10)
  const [saved] = await list('quotations')
  assert.equal(saved.subtotal,112.5)
  assert.equal(saved.gst,20.26)
  assert.equal(saved.total,132.76)
  await assert.rejects(next('quotation.convert',{id:quote}),/accepted quotation/)
  await assert.rejects(next('quotation.status',{id:quote,status:'Accepted'}),/status change/)
  await acceptQuote(quote)
  const request = randomUUID()
  const result = await next('quotation.convert',{id:quote},request)
  assert.equal((await detail('sales',result.linked_document)).total,saved.total)
  assert.equal((await next('quotation.convert',{id:quote},request)).linked_document,result.linked_document)
  await assert.rejects(next('quotation.convert',{id:quote}),/accepted quotation/)
  assert.equal(await stock(),8.75)
})

test('out-of-stock and outdated quotes fail atomically during conversion', async () => {
  const request = draft()
  const large = (await next('quotation.create',{...request,lines:[{...request.lines[0],quantity:'100'}]})).id
  await acceptQuote(large)
  await assert.rejects(next('quotation.convert',{id:large}),/Insufficient stock/)
  const stale = (await next('quotation.create',request)).id
  await acceptQuote(stale)
  await change('product.edit',{id:product,sku:'agg',name:'Aggregate',unit:'Tonne',fractional:true,sale_rate:'110',gst_rate:'18',max_discount:'10'})
  await assert.rejects(next('quotation.convert',{id:stale}),/price or GST rate/)
  assert.equal((await list('quotations')).find(row=>row.id===stale).status,'Accepted')
  assert.equal(await stock(),8.75)
  await as(outsider)
  await assert.rejects(list('quotations'),/Access denied/)
})
