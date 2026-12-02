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
let product, customer, vendor, invoice, listed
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
    select $1,'clerk@gmail.com',id,'{inventory.view,inventory.export,excel.view,excel.export,dashboard.view,reports.view,reports.export}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
  await db.exec('reset role')
  for (const file of ['20261203000400_fulfilment.sql','20261203000500_insights.sql','20261203000600_cutover.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  await as(owner)
})
after(() => db.close())


const importRequest = (dataset,mode,rows,dry,request,token=null) => scalar(
  'select public.erp_exchange_import($1,$2,$3,$4,$5,$6) as value',[dataset,mode,JSON.stringify(rows),dry,request,token])
async function load(dataset,mode,rows,dry=true,request=randomUUID()) {
  if (dry) return importRequest(dataset,mode,rows,true,request)
  const preview = await importRequest(dataset,mode,rows,true,request)
  return importRequest(dataset,mode,rows,false,request,preview.preview_token)
}
const dump = (dataset,query='',from=null,to=null) => scalar('select public.erp_exchange_export($1,$2,$3,$4) as value',[dataset,query,from,to])
const dashboard = (from=today,to=today) => scalar('select public.erp_insights_dashboard($1,$2) as value',[from,to])
const due = (kind,id,date) => scalar('select public.erp_insights_due_set($1,$2,$3) as value',[kind,id,date])
const dueDates = (kind,docs) => scalar('select public.erp_insights_due_get($1,$2) as value',[kind,docs])
const productInput = {sku:'BAG-1',name:'Sand bag',unit:'Bag',sale_rate:'50',gst_rate:'18'}

test('import preview and failed writes leave data unchanged, and retries are idempotent', async () => {
  const staged=[productInput,{...productInput,sku:'BAG-2',gst_rate:'101'}]
  const valid=await load('inventory','new',[productInput])
  assert.equal(valid.rows[0].status,'Created')
  assert.equal((await dump('inventory','BAG-1')).length,0)
  const failed=await load('inventory','new',staged,false)
  assert.equal(failed.errors,1)
  assert.equal(failed.saved,false)
  assert.equal((await dump('inventory','BAG-1')).length,0)
  const request=randomUUID()
  const success=await load('inventory','new',[productInput],false,request)
  assert.equal(success.saved,true)
  assert.deepEqual(await load('inventory','new',[productInput],false,request),success)
  assert.equal((await dump('inventory','BAG-1')).length,1)
  assert.equal((await load('inventory','new',[productInput],false)).errors,1)
  assert.equal((await load('inventory','skip',[productInput,productInput],false)).rows.every(row=>row.status==='Skipped'),true)
  assert.equal((await load('inventory','update',[{...productInput,sale_rate:'55'}],false)).rows[0].status,'Updated')
  assert.equal((await dump('inventory','BAG-1'))[0].sale_rate,55)
})

test('a changed record requires a fresh confirmation before an import can overwrite it', async () => {
  const payload=[{...productInput,sale_rate:'70'}]
  const key=randomUUID()
  const first=await importRequest('inventory','update',payload,true,key)
  await load('inventory','update',[{...productInput,sale_rate:'65'}],false)
  const stale=await importRequest('inventory','update',payload,false,key,first.preview_token)
  assert.equal(stale.stale,true)
  assert.equal(stale.saved,false)
  assert.equal((await dump('inventory','BAG-1'))[0].sale_rate,65)
  const saved=await importRequest('inventory','update',payload,false,key,stale.preview_token)
  assert.equal(saved.saved,true)
  assert.equal((await dump('inventory','BAG-1'))[0].sale_rate,70)
})

test('opening stock uses warehouse allocation and refuses replacement', async () => {
  const row={sku:'BAG-1',quantity:'5',rate:'25'}
  assert.equal((await load('opening_stock','new',[row],false)).saved,true)
  assert.equal((await dump('inventory','BAG-1'))[0].stock,5)
  assert.equal((await load('opening_stock','new',[row],false)).errors,1)
  assert.equal((await load('opening_stock','skip',[row],false)).rows[0].status,'Skipped')
  await assert.rejects(load('opening_stock','update',[row],false),/Invalid import/)
})

test('date and search exports honor permissions and mask purchase prices', async () => {
  await change('stock.opening',{id:product,quantity:'5',rate:'25'})
  invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'1'}]})).id
  listed=await dump('sales','INV-00001',today,today)
  assert.equal(listed[0].total,118)
  assert.equal(listed[0].id,undefined)
  assert.equal((await dump('reports','gross profit',today,today))[0].metric,'gross_profit')
  assert.deepEqual(await dump('sales','','2000-01-01','2000-01-02'),[])
  assert.deepEqual(await dump('sales','missing'),[])
  await as(clerk)
  assert.equal((await dump('inventory','BAG-1'))[0].average_cost,undefined)
  assert.deepEqual(await dump('reports','gross profit',today,today),[])
  await assert.rejects(dump('sales'),/Access denied/)
  await assert.rejects(load('inventory','new',[productInput]),/Access denied/)
  await as(owner)
})

test('payment due dates surface open balances only for authorized dashboard users', async () => {
  const first=await dashboard()
  assert.equal(first.sales_total,118)
  assert.equal(first.sales_trend.length,1)
  await assert.rejects(due('receivables',invoice,'2000-01-01'),/cannot precede/)
  await db.exec('reset role')
  const yesterday=await scalar('select (erp_finance.today()-1)::text as value')
  await db.query("update erp_trade.invoices set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where id=$1",[invoice,yesterday])
  await as(owner)
  await due('receivables',invoice,yesterday)
  assert.equal((await dueDates('receivables',[invoice]))[invoice],yesterday)
  const alerts=(await dashboard(yesterday,today)).alerts
  assert.equal(alerts.find(row=>row.kind==='receivables').count,1)
  await scalar('select public.erp_finance_change($1,$2,$3) as value',['finance.post',randomUUID(),JSON.stringify({
    kind:'customer_payment',document_id:invoice,amount:'118',method:'cash',booked_on:today,
  })])
  assert.equal((await dashboard()).alerts.find(row=>row.kind==='receivables').count,0)
  await due('receivables',invoice,null)
  assert.deepEqual(await dueDates('receivables',[invoice]),{})
  await as(clerk)
  const restricted=await dashboard()
  assert.equal(restricted.operating_result,undefined)
  assert.equal(restricted.alerts.some(row=>row.kind==='receivables'),false)
  await assert.rejects(due('receivables',invoice,yesterday),/Access denied/)
  await as(outsider)
  await assert.rejects(dashboard(),/Access denied/)
})
