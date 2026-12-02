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
let product, customer, vendor, location, main, staff, invoice, delivery, legacyProduct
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
    select $1,'clerk@gmail.com',id,'{inventory.view,hr.view,hr.edit,delivery.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
  legacyProduct = (await change('product.create',{sku:'legacy',name:'Legacy product',unit:'Bag',sale_rate:'100',gst_rate:'18'})).id
  await change('stock.opening',{id:legacyProduct,quantity:'7',rate:'25'})
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000400_fulfilment.sql',import.meta.url),'utf8'))
  await as(owner)
})
after(() => db.close())


const command = (operation,payload,request = randomUUID()) => scalar(
  'select public.erp_fulfil_change($1,$2,$3) as value',[operation,request,JSON.stringify(payload)])
const stockCommand = (operation,payload,request=randomUUID()) => scalar(
  'select public.erp_fulfil_trade_change($1,$2,$3) as value',[operation,request,JSON.stringify(payload)])
const list = (section,id = null) => scalar('select public.erp_fulfil_read($1,$2) as value',[section,id])
const stock = async location => (await list('warehouse_stock',location)).find(row=>row.id===product)?.quantity ?? 0

test('warehouse receipts, transfers and sales preserve the stock total and reject local shortfalls', async () => {
  main = (await list('warehouse')).find(row=>row.main).id
  const legacy = (await list('warehouse_stock',main)).find(row=>row.id===legacyProduct)
  assert.equal(legacy.quantity,7)
  assert.equal(legacy.value,175)
  await db.exec('reset role')
  assert.equal(await scalar('select warehouse_id as value from erp_trade.stock_moves where product_id=$1',[legacyProduct]),main)
  await as(owner)
  location = (await command('warehouse.create',{name:'Godown 1'})).id
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
  assert.equal(await stock(main),10)
  const payload = {product_id:product,from_warehouse:main,to_warehouse:location,quantity:'6'}
  const request = randomUUID()
  const transfer = await command('warehouse.transfer',payload,request)
  assert.deepEqual(await command('warehouse.transfer',payload,request),transfer)
  assert.equal(await stock(main),4)
  assert.equal(await stock(location),6)
  assert.equal((await detail('inventory',product)).stock,10)
  await assert.rejects(command('warehouse.transfer',{...payload,quantity:'5'}),/Insufficient stock/)
  const order = (await change('purchase.create',{party_id:vendor,lines:[{product_id:product,quantity:'2',rate:'55'}]})).id
  const line = (await detail('purchases',order)).lines[0].id
  await stockCommand('purchase.receive',{id:order,warehouse_id:location,lines:[{line_id:line,quantity:'2'}]})
  assert.equal(await stock(location),8)
  const sale = {party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'5'}]}
  await assert.rejects(change('invoice.post',sale),/Insufficient stock in the selected warehouse/)
  assert.equal(await stock(main),4)
  assert.equal((await detail('inventory',product)).stock,12)
  invoice = (await stockCommand('invoice.post',{...sale,warehouse_id:location})).id
  assert.equal(await stock(location),3)
  assert.equal((await detail('inventory',product)).stock,7)
  assert.equal((await list('transfers')).length,1)
  await as(clerk)
  assert.equal((await list('warehouse_stock',location))[0].value,undefined)
  await assert.rejects(command('warehouse.transfer',payload),/Access denied/)
  await as(owner)
})

test('HR records, portal links, and payroll maintain independent permissions', async () => {
  staff=(await command('staff.create',{name:'Test clerk',code:'TEAM-1',email:'clerk@gmail.com',joined_on:'2001-01-01'})).id
  assert.equal((await list('staff'))[0].portal_user,null)
  await assert.rejects(command('staff.link',{id:staff,portal_user:outsider}),/existing active portal account/)
  await command('staff.link',{id:staff,portal_user:clerk})
  assert.equal((await list('staff'))[0].portal_user,clerk)
  assert.deepEqual((await list('staff_performance',staff)).map(row=>row.amount),[0,0])
  assert.deepEqual(await list('staff_activity',staff),[])
  await command('attendance.save',{staff_id:staff,work_date:today,status:'Present'})
  await command('attendance.save',{staff_id:staff,work_date:today,status:'Half day'})
  assert.deepEqual((await list('attendance',staff)).map(row=>row.status),['Half day'])
  const leave=await command('leave.create',{staff_id:staff,starts_on:today,ends_on:today,reason:'Personal'})
  await command('leave.decide',{id:leave.id,status:'Approved'})
  const duplicate=await command('leave.create',{staff_id:staff,starts_on:today,ends_on:today,reason:'Duplicate'})
  await assert.rejects(command('leave.decide',{id:duplicate.id,status:'Approved'}),/overlaps/)
  await command('payroll.create',{staff_id:staff,kind:'Advance',amount:'200',booked_on:today,reference:'Test'})
  assert.equal((await list('payroll',staff))[0].amount,200)
  await as(clerk)
  await assert.rejects(list('payroll',staff),/Access denied/)
  await assert.rejects(list('staff_activity',staff),/Access denied/)
  assert.deepEqual((await list('staff_performance',staff)).map(row=>row.id),['sales'])
  await assert.rejects(command('staff.link',{id:staff}),/Access denied/)
  await as(owner)
  await command('staff.archive',{id:staff})
  assert.equal((await list('staff'))[0].active,false)
  await as(clerk)
  assert.equal((await scalar('select public.erp_session() as value')).role,'Salesperson')
  await as(owner)
})

test('delivery status and allocation checks prevent duplicate quantities and require proof', async () => {
  const line = (await detail('sales',invoice)).lines[0].id
  const data = {invoice_line_id:line,quantity:'3',address:'Sample address',scheduled_on:today}
  delivery=(await command('delivery.create',data)).id
  await assert.rejects(command('delivery.create',data),/unallocated invoice quantity/)
  await assert.rejects(command('delivery.update',{id:delivery,status:'Delivered',delivered:'3',proof:'Signed'}),/status change/)
  const cancelled=await command('delivery.create',{...data,quantity:'2'})
  await command('delivery.cancel',{id:cancelled.id})
  await command('delivery.create',{...data,quantity:'2'})
  await command('delivery.update',{id:delivery,status:'Preparing'})
  await command('delivery.update',{id:delivery,status:'Dispatched'})
  await assert.rejects(command('delivery.update',{id:delivery,status:'Partially delivered',delivered:'1'}),/proof/)
  await command('delivery.update',{id:delivery,status:'Partially delivered',delivered:'1',proof:'Signed partial receipt'})
  await assert.rejects(command('delivery.cancel',{id:delivery}),/cannot be cancelled/)
  await command('delivery.update',{id:delivery,status:'Delivered',delivered:'3',proof:'Signed final receipt'})
  const record=(await list('delivery')).find(row=>row.id===delivery)
  assert.equal(record.status,'Delivered')
  assert.equal(record.delivered,3)
  assert.equal((await detail('inventory',product)).stock,7)
  await as(outsider)
  await assert.rejects(list('staff'),/Access denied/)
  await assert.rejects(list('delivery'),/Access denied/)
})
