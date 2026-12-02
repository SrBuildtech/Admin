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
let product, customer, vendor, purchase, invoice, payment, reversed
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
  for (const file of ['20261203000000_access.sql','20261203000100_trade.sql','20261203000200_finance.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  }
  for (const [id,name] of [[owner,'owner'],[clerk,'clerk'],[outsider,'outsider']]) {
    const email = name + '@gmail.com'
    await db.query('insert into auth.users values($1,$2,now())',[id,email])
    await db.query("insert into auth.identities values($1,'google',$2)",[id,JSON.stringify({ email,email_verified:true })])
  }
  await db.exec("select erp_access.bootstrap_owner('owner@gmail.com')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{reports.view,payments.view,expenses.view}' from erp_access.roles where name='Salesperson'`,[clerk])
  today = await scalar("select erp_finance.today()::text as value")
  await as(owner)
  const category = await change('category.create',{ name:'Materials' })
  product = (await change('product.create',{ sku:'agg',name:'Aggregate',category_id:category.id,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5' })).id
  customer = (await change('customer.create',{name:'Test customer'})).id
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
})
after(() => db.close())


const post = (payload, request = randomUUID()) => scalar('select public.erp_finance_change($1,$2,$3) as value',
  ['finance.post',request,JSON.stringify({ booked_on:today,method:'cash',...payload })])
const reverse = (payload, request = randomUUID()) => scalar('select public.erp_finance_change($1,$2,$3) as value',
  ['finance.reverse',request,JSON.stringify({ booked_on:today,memo:'Duplicate bank entry',...payload })])
const list = section => scalar('select public.erp_finance_directory($1) as value',[section])
const report = (start = today,end = today) => scalar('select public.erp_finance_report($1,$2) as value',[start,end])

test('receivables use posted totals and payables begin after full receipt', async () => {
  purchase = (await change('purchase.create',{ party_id:vendor, lines:[{product_id:product,quantity:'2',rate:'50',gst_rate:'18'}] })).id
  const line = (await detail('purchases',purchase)).lines[0].id
  assert.deepEqual(await list('payables'),[])
  await assert.rejects(post({kind:'vendor_payment',document_id:purchase,amount:'1'}),/fully received/)
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'1'}]})
  assert.deepEqual(await list('payables'),[])
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'1'}]})
  assert.equal((await list('payables'))[0].due,118)
  invoice = (await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'1'}]})).id
  assert.equal((await list('receivables'))[0].due,118)
})

test('partial and split payments settle balances without permitting duplicates or overpayments', async () => {
  const request = randomUUID()
  const entry = {kind:'customer_payment',document_id:invoice,amount:'40'}
  payment = (await post(entry,request)).id
  assert.equal((await post(entry,request)).id,payment)
  await assert.rejects(post({...entry,amount:'41'},request),/another change/)
  assert.equal((await list('receivables'))[0].due,78)
  await assert.rejects(post({...entry,amount:'78.01'}),/exceeds/)
  await post({...entry,amount:'78',method:'upi'})
  assert.equal((await list('receivables'))[0].due,0)
  await post({kind:'vendor_payment',document_id:purchase,amount:'35',method:'bank_transfer'})
  assert.equal((await list('payables'))[0].due,83)
  assert.equal((await list('payments')).length,3)
})

test('reversals preserve original entries and reopen balances exactly once', async () => {
  const request = randomUUID()
  const entry = {kind:'customer_payment',entry_id:payment}
  reversed = (await reverse(entry,request)).id
  assert.equal((await reverse(entry,request)).id,reversed)
  await assert.rejects(reverse(entry),/already been reversed/)
  await assert.rejects(reverse({...entry,entry_id:reversed}),/already been reversed/)
  assert.equal((await list('receivables'))[0].due,40)
  const rows = await list('payments')
  assert.equal(rows.find(row=>row.id===payment).amount,40)
  assert.equal(rows.find(row=>row.id===payment).reversed,true)
  assert.equal(rows.find(row=>row.id===reversed).amount,-40)
})

test('financial reports reconcile invoice revenue, GST, actual cost, expenses and cash activity', async () => {
  const expense = (await post({kind:'expense',category:'Utilities',amount:'10',memo:'Power bill'})).id
  const voidExpense = (await post({kind:'expense',category:'Rent',amount:'15',memo:'Duplicate booking'})).id
  await reverse({kind:'expense',entry_id:voidExpense})
  assert.equal((await list('expenses')).find(row=>row.id===expense).amount,10)
  assert.deepEqual(await report(),{revenue:100,gst:18,receipts:78,vendor_payments:35,expense_payments:10,
    cash_net:-10,noncash_net:43,cogs:50,gross_profit:50,operating_result:40})
  assert.equal((await report('2001-01-01','2001-01-01')).operating_result,0)
  await assert.rejects(report('2001-01-01',today),/one year/)
})

test('permissions keep writes, profit fields and direct table access protected', async () => {
  await as(clerk)
  assert.equal((await report()).gross_profit,undefined)
  assert.equal((await report()).cogs,undefined)
  await assert.rejects(post({kind:'customer_payment',document_id:invoice,amount:'1'}),/Access denied/)
  await assert.rejects(reverse({kind:'expense',entry_id:payment}),/Access denied/)
  await assert.rejects(scalar('select amount as value from erp_finance.entries'),/permission denied/)
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await assert.rejects(list('receivables'),/Access denied/)
  await as(owner)
  await assert.rejects(post({kind:'expense',category:'Fuel',amount:'1',memo:'Fuel',booked_on:'2099-01-01'}),/before today/)
  await assert.rejects(post({kind:'customer_payment',document_id:invoice,amount:'1',booked_on:'2001-01-01'}),/cannot precede/)
})
