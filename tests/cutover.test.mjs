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
let product, customer, vendor, openingCustomer, openingVendor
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
    select $1,'clerk@gmail.com',id,'{purchases.view,purchases.export,excel.view,excel.export,dashboard.view,reports.view,reports.export,payments.view}' from erp_access.roles where name='Salesperson'`,[clerk])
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

const history = () => scalar('select public.erp_cutover_history() as value')
const directory = section => scalar('select public.erp_finance_directory($1) as value',[section])
const report = () => scalar('select public.erp_finance_report($1,$1) as value',[today])
const finance = (operation,payload) => scalar('select public.erp_finance_change($1,$2,$3) as value',
  [operation,randomUUID(),JSON.stringify({ booked_on:today,method:'cash',...payload })])
const archived = {vendor:'Test vendor',reference:'LEG-50',invoice_date:'2020-01-05',sku:'AGG',quantity:'25',rate:'80',gst:'360',freight_loading:'20'}

test('historical purchase preview and commit preserve stock and the operational ledger', async () => {
  assert.deepEqual(await history(),[])
  const preview=await load('purchase_history','new',[archived])
  assert.equal(preview.errors,0)
  assert.deepEqual(await history(),[])
  const bad=await load('purchase_history','new',[archived,{...archived,reference:'BAD',sku:'missing'}],false)
  assert.equal(bad.saved,false)
  assert.deepEqual(await history(),[])
  assert.equal((await load('purchase_history','new',[archived],false)).saved,true)
  const rows=await history()
  assert.equal(rows[0].total,2380)
  assert.equal((await detail('inventory',product)).stock,0)
  assert.deepEqual(await directory('payables'),[])
  assert.equal((await report()).vendor_payments,0)
  assert.equal((await dump('purchase_history','LEG','2020-01-01','2020-01-31'))[0].reference,'LEG-50')
  assert.equal((await load('purchase_history','skip',[archived],false)).rows[0].status,'Skipped')
  await assert.rejects(change('purchase.create',{party_id:vendor,reference:'leg-50',lines:[{product_id:product,quantity:'1',rate:'5'}]}),/purchase history/)
})

test('opening balances establish outstanding amounts without reporting cash or sales', async () => {
  assert.equal((await load('opening_receivables','new',[{customer:'Test customer',reference:'C-OLD',as_of:'2020-01-10',amount:'100',due_on:'2020-01-02'}],false)).saved,true)
  assert.equal((await load('opening_payables','new',[{vendor:'Test vendor',reference:'LEG-50',as_of:'2020-01-10',amount:'40',due_on:'2020-01-04'}],false)).saved,true)
  openingCustomer=(await directory('receivables'))[0]
  openingVendor=(await directory('payables'))[0]
  assert.equal(openingCustomer.opening,true)
  assert.equal(openingCustomer.due,100)
  assert.equal(openingVendor.due,40)
  assert.equal((await dueDates('receivables',[openingCustomer.id]))[openingCustomer.id],'2020-01-02')
  assert.equal((await dashboard()).alerts.find(row=>row.kind==='receivables').count,1)
  assert.equal((await dashboard()).alerts.find(row=>row.kind==='payables').count,1)
  assert.equal((await report()).receipts,0)
  assert.equal((await report()).revenue,0)
})

test('payments and reversals settle opening balances with normal ledger rules', async () => {
  const input={kind:'customer_payment',document_id:openingCustomer.id,amount:'100'}
  await assert.rejects(finance('finance.post',{...input,booked_on:'2020-01-01'}),/opening balance date/)
  await assert.rejects(finance('finance.post',{...input,amount:'101'}),/exceeds/)
  const posted=await finance('finance.post',input)
  await finance('finance.post',{kind:'vendor_payment',document_id:openingVendor.id,amount:'20'})
  assert.equal((await directory('receivables'))[0].due,0)
  assert.equal((await directory('payables'))[0].due,20)
  assert.equal((await dashboard()).alerts.find(row=>row.kind==='receivables').count,0)
  assert.equal((await report()).cash_net,80)
  assert.equal((await directory('payments')).find(row=>row.id===posted.id).document,'C-OLD')
  await finance('finance.reverse',{kind:'customer_payment',entry_id:posted.id,memo:'Duplicate'})
  assert.equal((await directory('receivables'))[0].due,100)
  assert.equal((await report()).cash_net,-20)
})

test('history masks prices and imports require source permissions', async () => {
  await as(clerk)
  assert.equal((await history())[0].rate,undefined)
  assert.equal((await dump('purchase_history'))[0].total,undefined)
  assert.equal((await directory('receivables'))[0].due,100)
  await assert.rejects(load('purchase_history','new',[archived]),/Access denied/)
  await assert.rejects(load('opening_payables','new',[]),/Access denied/)
  await as(outsider)
  await assert.rejects(history(),/Access denied/)
})
