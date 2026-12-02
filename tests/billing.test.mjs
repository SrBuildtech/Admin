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
let product, customer, legacy, invoice, supplier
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
    select $1,'clerk@gmail.com',id,'{inventory.view,settings.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  await db.exec('reset role')
  for (const file of ['20261203000400_fulfilment.sql','20261203000500_insights.sql','20261203000600_cutover.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  await as(owner)
  await change('stock.opening',{id:product,quantity:'20',rate:'50'})
  legacy = (await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'1'}]})).id
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000700_invoice_profile.sql',import.meta.url),'utf8'))
  await as(owner)
})
after(() => db.close())


const initial = { legal_name:'Sample supplier',address:'Sample registered address',state_code:'27',
  gstin:'27ABCDE1234F1Z0',payment_days:'15',terms:'Payment within 15 days',return_policy:'Contact the supplier' }
const save = (payload,revision=null) => scalar('select public.erp_billing_save($1,$2) as value',[JSON.stringify(payload),revision])
const profile = () => scalar('select public.erp_billing_profile() as value')
const item = (payload,request=randomUUID()) => scalar('select public.erp_billing_item($1,$2,$3) as value',['product.edit',request,JSON.stringify(payload)])
const meta = id => scalar('select public.erp_billing_invoice_meta($1) as value',[id])
const inventory = () => detail('inventory',product)
const post = (supplierState='27',supplyState='27') => change('invoice.post',{
  party_id:customer,supplier_state:supplierState,supply_state:supplyState,lines:[{product_id:product,quantity:'2'}],
})

test('supplier settings require edit access and reject invalid GST identities and stale revisions',async()=>{
  assert.equal(await profile(),null)
  await as(clerk)
  await assert.rejects(save(initial),/Access denied/)
  await as(owner)
  await assert.rejects(save({...initial,gstin:'27ABCDE1234F1Z1'}),/valid GSTIN/)
  await assert.rejects(save({...initial,state_code:'29'}),/matches/)
  await assert.rejects(save({...initial,payment_days:'366'}),/allowed range/)
  supplier=await save(initial)
  assert.equal(supplier.gstin,initial.gstin)
  assert.equal((await profile()).payment_days,15)
  await assert.rejects(save(initial),/profile changed/)
  assert.equal((await save(initial,supplier.revision)).revision,supplier.revision)
})

test('invoices snapshot supplier details and item codes, and set payment dates atomically',async()=>{
  const edit={id:product,sku:'agg',name:'Aggregate',unit:'Tonne',fractional:true,sale_rate:'100',gst_rate:'18',hsn_sac:'25171010'}
  await assert.rejects(item({...edit,hsn_sac:'A1234'}),/digit HSN/)
  const request=randomUUID()
  assert.deepEqual(await item(edit,request),await item(edit,request))
  await assert.rejects(item({...edit,hsn_sac:'2517'},request),/another change/)
  await assert.rejects(post('29','29'),/Supplier state changed/)
  assert.equal((await inventory()).stock,19)
  invoice=(await post()).id
  const posted=await detail('sales',invoice)
  assert.equal(posted.supplier_snapshot.legal_name,initial.legal_name)
  assert.equal(posted.supplier_snapshot.gstin,initial.gstin)
  assert.equal(posted.lines[0].hsn_sac,'25171010')
  assert.equal(posted.total,236)
  const due=(await meta(invoice)).due_on
  assert.equal(new Date(today+'T00:00:00Z').getTime()+15*86_400_000,new Date(due+'T00:00:00Z').getTime())
  supplier=await save({...initial,legal_name:'Updated supplier',payment_days:'30'},supplier.revision)
  await item({...edit,hsn_sac:'2517'})
  const unchanged=await detail('sales',invoice)
  assert.equal(unchanged.supplier_snapshot.legal_name,'Sample supplier')
  assert.equal(unchanged.lines[0].hsn_sac,'25171010')
  assert.equal((await meta(invoice)).due_on,due)
  const migrated=await detail('sales',legacy)
  assert.equal(migrated.supplier_snapshot,null)
  assert.equal(migrated.lines[0].hsn_sac,'')
})

test('live settlement is only visible to finance roles and avoids exposing line costs',async()=>{
  await scalar('select public.erp_finance_change($1,$2,$3) as value',['finance.post',randomUUID(),JSON.stringify({
    kind:'customer_payment',document_id:invoice,amount:'100',method:'cash',booked_on:today,
  })])
  assert.deepEqual({paid:(await meta(invoice)).paid,balance:(await meta(invoice)).balance},{paid:100,balance:136})
  assert.equal((await meta(invoice)).total_decimal,'236.00')
  await as(clerk)
  assert.equal((await meta(invoice)).paid,undefined)
  assert.ok((await meta(invoice)).due_on)
  assert.equal((await detail('sales',invoice)).lines[0].cost_snapshot,undefined)
  await as(outsider)
  await assert.rejects(meta(invoice),/Access denied/)
  await as(owner)
})

test('tax posting without a configured GSTIN rolls back stock and document creation',async()=>{
  supplier=await save({...initial,gstin:''},supplier.revision)
  const before=(await inventory()).stock
  await assert.rejects(post(),/supplier GSTIN/)
  assert.equal((await inventory()).stock,before)
  const current=await scalar("select public.erp_trade_directory('sales') as value")
  assert.equal(current.rows.length,2)
  await change('product.edit',{id:product,sku:'agg',name:'Aggregate',unit:'Tonne',fractional:true,sale_rate:'100',gst_rate:'0'})
  const exempt=await detail('sales',(await post()).id)
  assert.equal(exempt.total,200)
  assert.equal(exempt.supplier_snapshot.gstin,'')
})
