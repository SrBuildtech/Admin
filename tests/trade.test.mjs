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
const directory = section => scalar('select public.erp_trade_directory($1) as value', [section])
const choices = (section, choice) => scalar('select public.erp_trade_choices($1,$2) as value', [section,choice])
let product, second, customer, vendor, purchase, purchaseLine, firstInvoice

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
  for (const file of ['20261203000000_access.sql','20261203000100_trade.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  for (const [id,name] of [[owner,'owner'],[clerk,'clerk'],[outsider,'outsider']]) {
    const email = name + '@gmail.com'
    await db.query('insert into auth.users values($1,$2,now())',[id,email])
    await db.query("insert into auth.identities values($1,'google',$2)",[id,JSON.stringify({ email,email_verified:true })])
  }
  await db.exec("select erp_access.bootstrap_owner('owner@gmail.com')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{inventory.view,purchases.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  second = (await change('product.create',{ sku:'bag',name:'Cement',unit:'Bag',sale_rate:'25.01',gst_rate:'18' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
})
after(() => db.close())

test('orders leave stock unchanged and receipts update quantities and weighted landed cost', async () => {
  const order = { party_id:vendor,reference:'V-1',freight:'20',loading:'10',
    lines:[{ product_id:product, quantity:'10',rate:'50',gst_rate:'18' }] }
  const request = randomUUID()
  purchase = (await change('purchase.create',order,request)).id
  assert.equal((await change('purchase.create',order,request)).id,purchase)
  await assert.rejects(change('purchase.create',{ ...order, freight:'21' },request),/already used/)
  await assert.rejects(change('purchase.create',order),/duplicate/)
  assert.equal((await detail('inventory',product)).stock,0)
  const info = await detail('purchases',purchase)
  assert.equal(info.total,620)
  assert.equal(info.status,'Ordered')
  assert.equal(info.lines[0].landed_cost,53)
  purchaseLine = info.lines[0].id
  const receipt = { id:purchase,lines:[{ line_id:purchaseLine,quantity:'4.250' }] }
  const receiptRequest = randomUUID()
  await change('purchase.receive',receipt,receiptRequest)
  await change('purchase.receive',receipt,receiptRequest)
  assert.equal((await detail('purchases',purchase)).status,'Partially received')
  await assert.rejects(change('purchase.receive',{ id:purchase,lines:[{ line_id:purchaseLine,quantity:'6' }] }),/exceeds/)
  assert.equal((await detail('inventory',product)).stock,4.25)
  await change('purchase.receive',{ id:purchase,lines:[{ line_id:purchaseLine,quantity:'5.75' }] })
  assert.equal((await detail('purchases',purchase)).status,'Received')
  const other = (await change('purchase.create',{ party_id:vendor,lines:[{ product_id:product,quantity:'2',rate:'65' }] })).id
  const otherLine = (await detail('purchases',other)).lines[0].id
  await change('purchase.receive',{ id:other,lines:[{ line_id:otherLine,quantity:'2' }] })
  assert.equal((await directory('inventory')).rows.find(r=>r.id===product).average_cost,55)
})

test('invalid multi-line receipts and invoices roll back their earlier movements', async () => {
  await assert.rejects(change('purchase.create',{ party_id:vendor,lines:[{ product_id:second,quantity:'1.25',rate:'10' }] }),/precision/)
  const id = (await change('purchase.create',{ party_id:vendor,lines:[
    { product_id:product,quantity:'2',rate:'50' },{ product_id:second,quantity:'1',rate:'10' },
  ] })).id
  const lines = (await detail('purchases',id)).lines
  await assert.rejects(change('purchase.receive',{ id,lines:[
    {line_id:lines[0].id,quantity:'1'},{line_id:lines[1].id,quantity:'2'},
  ] }),/exceeds/)
  assert.equal((await detail('purchases',id)).status,'Ordered')
  const invoice = { party_id:customer,supplier_state:'27',supply_state:'27',lines:[
    {product_id:product,quantity:'1'},{product_id:second,quantity:'1'},
  ] }
  await assert.rejects(change('invoice.post',invoice),/Insufficient stock/)
  assert.equal((await detail('inventory',product)).stock,12)
  assert.equal((await directory('sales')).rows.length,0)
})

test('GST applies to discounted taxable values, with intra-state split, inter-state IGST and charge GST', async () => {
  const invoice = { party_id:customer,supplier_state:'27',supply_state:'27',charges:'20',charge_gst_rate:'18',
    lines:[{ product_id:product,quantity:'1.25',discount:'10' }] }
  await assert.rejects(change('invoice.post',{ ...invoice,lines:[{...invoice.lines[0],discount:'11'}] }),/allowed range/)
  const request = randomUUID()
  firstInvoice = (await change('invoice.post',invoice,request)).id
  assert.equal((await change('invoice.post',invoice,request)).id,firstInvoice)
  const local = await detail('sales',firstInvoice)
  assert.equal(local.taxable_amount,112.5)
  assert.equal(local.discount,12.5)
  assert.equal(local.cgst,11.93)
  assert.equal(local.sgst,11.93)
  assert.equal(local.igst,0)
  assert.equal(local.total,156.36)
  assert.equal((await detail('inventory',product)).stock,10.75)
  const interstate = await detail('sales',(await change('invoice.post',{ ...invoice,supply_state:'29' })).id)
  assert.equal(interstate.cgst,0)
  assert.equal(interstate.sgst,0)
  assert.equal(interstate.igst,23.85)
  assert.equal(interstate.total,156.35)
  assert.equal((await detail('inventory',product)).stock,9.5)
})

test('master data edits preserve posted prices and customer snapshots', async () => {
  await change('customer.edit',{id:customer,name:'Renamed customer'})
  await change('product.edit',{ id:product,sku:'agg',name:'New aggregate',unit:'Tonne',fractional:true,sale_rate:'150',gst_rate:'18' })
  const old = await detail('sales',firstInvoice)
  assert.equal(old.party,'Test customer')
  assert.equal(old.lines[0].product_name,'Aggregate')
  assert.equal(old.lines[0].rate,100)
  await assert.rejects(change('product.edit',{id:product,sku:'agg',name:'Aggregate',unit:'Kg',fractional:true,sale_rate:'150',gst_rate:'18'}),/locked/)
})

test('permissions deny writes independently of views and hide purchase-cost fields', async () => {
  await as(clerk)
  assert.equal((await directory('inventory')).rows.find(r=>r.id===product).average_cost,undefined)
  assert.equal((await directory('purchases')).rows.find(r=>r.id===purchase).total,undefined)
  const order = await detail('purchases',purchase)
  assert.equal(order.subtotal,undefined)
  assert.equal(order.lines[0].rate,undefined)
  assert.equal((await detail('sales',firstInvoice)).lines[0].cost_snapshot,undefined)
  assert.equal((await choices('sales','products')).find(r=>r.id===product).average_cost,undefined)
  await assert.rejects(change('purchase.receive',{id:purchase,lines:[]}),/Access denied/)
  await assert.rejects(directory('vendors'),/Access denied/)
  await assert.rejects(scalar('select average_cost as value from erp_trade.products'),/permission denied/)
  await as(outsider)
  await assert.rejects(choices('sales','products'),/Access denied/)
  await as()
  await assert.rejects(directory('inventory'),/permission denied/)
})

test('opening stock is auditable, permission-gated and only available once', async () => {
  await as(clerk)
  await assert.rejects(change('stock.opening',{id:second,quantity:'20',rate:'10'}),/Access denied/)
  await as(owner)
  await change('stock.opening',{id:second,quantity:'20',rate:'10'})
  await assert.rejects(change('stock.opening',{id:second,quantity:'2',rate:'12'}),/only before/)
  const item = await detail('inventory',second)
  assert.equal(item.stock,20)
  assert.equal(item.lines[0].source,'opening')
  assert.equal((await directory('inventory')).rows.find(row=>row.id===second).average_cost,10)
})

test('stale selling rates and GST rates require invoice review without changing stock', async () => {
  await as(owner)
  const before = (await detail('inventory',product)).stock
  await assert.rejects(change('invoice.post',{
    party_id:customer,supplier_state:'27',supply_state:'27',
    lines:[{product_id:product,quantity:'1',expected_rate:100,expected_gst_rate:18}],
  }),/price or GST rate/)
  assert.equal((await detail('inventory',product)).stock,before)
})
