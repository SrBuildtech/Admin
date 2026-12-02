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
let product, customer, cash, bank, invoice, salePayment, transfer, reconciliation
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
    select $1,'clerk@gmail.com',id,'{payments.view}' from erp_access.roles where name='Salesperson'`,[clerk])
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
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000700_invoice_profile.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000800_returns.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203000900_supplier_returns.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001000_return_reversals.sql',import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001100_treasury.sql',import.meta.url),'utf8'))
  await as(owner)
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
})
after(() => db.close())


const rpc = (name,args) => scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const treasury=(operation,payload,request=randomUUID())=>rpc('erp_treasury_change',[operation,JSON.stringify(payload),request])
const read=(section,account=null)=>rpc('erp_treasury_read',[section,account])
const balance=async(account,date=today)=>Number(await rpc('erp_treasury_balance',[account,date]))
const finance=(operation,payload)=>rpc('erp_finance_change',[operation,randomUUID(),JSON.stringify({booked_on:today,method:'cash',...payload})])
const report=()=>rpc('erp_finance_report',[today,today])
const assign=(source,account,kind='finance')=>treasury('treasury.assign',{source_id:source,account_id:account,kind})

test('account assignment uses existing payment and expense records and preserves finance totals',async()=>{
  const account={name:'Cash drawer',kind:'cash',opening_date:today,amount:'1000'}
  const request=randomUUID()
  cash=(await treasury('treasury.account',account,request)).id
  assert.equal((await treasury('treasury.account',account,request)).id,cash)
  await assert.rejects(treasury('treasury.account',{...account,amount:'900'},request),/another change/)
  await assert.rejects(treasury('treasury.account',{...account,amount:'-1'}),/negative balance/)
  bank=(await treasury('treasury.account',{...account,name:'Bank current',kind:'bank',amount:'500'})).id
  invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'2'}]})).id
  salePayment=(await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'100',method:'upi'})).id
  const expense=(await finance('finance.post',{kind:'expense',category:'Fuel',memo:'Local collection',amount:'50'})).id
  assert.equal((await read('unassigned')).length,2)
  await assert.rejects(assign(salePayment,cash),/correct cash or bank type/)
  await assign(salePayment,bank)
  await assign(expense,cash)
  assert.deepEqual(await read('unassigned'),[])
  assert.equal(await balance(cash),950)
  assert.equal(await balance(bank),600)
  const summary=await report()
  assert.equal(summary.cash_net,-50)
  assert.equal(summary.noncash_net,100)
})

test('deposits and their reversals use offsetting legs without creating sales or expenses',async()=>{
  transfer=(await treasury('treasury.transfer',{from_account:cash,to_account:bank,amount:'100',booked_on:today,reference:'Deposit slip'})).id
  assert.equal(await balance(cash),850)
  assert.equal(await balance(bank),700)
  assert.equal((await read('activity',cash)).find(row=>row.id===transfer).amount,-100)
  assert.equal((await read('activity',bank)).find(row=>row.id===transfer).amount,100)
  await treasury('treasury.transfer_reverse',{source_id:transfer,booked_on:today,reference:'Correct deposit record'})
  assert.equal(await balance(cash),950)
  assert.equal(await balance(bank),600)
  assert.equal((await read('activity',cash)).find(row=>row.id===transfer).transfer_reversed,true)
  await assert.rejects(treasury('treasury.transfer_reverse',{source_id:transfer,booked_on:today,reference:'Duplicate'}),/already reversed/)
  assert.equal((await report()).expense_payments,50)
})

test('closing a matched account protects the period, and reopening retains the audit history',async()=>{
  const close={account_id:bank,booked_on:today,reference:'Bank statement',amount:'600'}
  await assert.rejects(treasury('treasury.reconcile',{...close,amount:'599.99'}),/differs/)
  reconciliation=(await treasury('treasury.reconcile',close)).id
  const assigned=(await read('activity',bank)).find(row=>row.id===salePayment)
  assert.equal(assigned.amount,100)
  await assert.rejects(assign(salePayment,null),/Reopen the reconciled period/)
  await assert.rejects(finance('finance.reverse',{kind:'customer_payment',entry_id:salePayment,memo:'Duplicate'}),/Reopen the reconciled period/)
  await assert.rejects(treasury('treasury.transfer',{from_account:bank,to_account:cash,amount:'1',booked_on:today,reference:'Late transfer'}),/Reopen/)
  await treasury('treasury.reopen',{source_id:reconciliation,reference:'Correct the bank ledger'})
  await finance('finance.reverse',{kind:'customer_payment',entry_id:salePayment,memo:'Duplicate'})
  assert.equal(await balance(bank),500)
  assert.equal((await read('activity',bank)).find(row=>row.label==='Payment reversal').amount,-100)
  const [record]=await read('reconciliations',bank)
  assert.equal(record.statement_balance,600)
  assert.equal(record.reason,'Correct the bank ledger')
  assert.ok(record.reopened_at)
  assert.equal((await read('accounts')).find(row=>row.id===bank).closed_through,null)
})

test('return refunds and their offsets are separate movements with the correct directions',async()=>{
  const line=(await detail('sales',invoice)).lines[0].id
  const payment=(await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'200'})).id
  await assign(payment,cash)
  const posted={invoice_id:invoice,reason:'Customer return',refund_method:'cash',refund_reference:'Refund sent',
    lines:[{invoice_line_id:line,quantity:'1',restock:false}]}
  const preview=await rpc('erp_returns_preview',[JSON.stringify(posted)])
  const note=(await rpc('erp_returns_post',[JSON.stringify(posted),randomUUID(),JSON.stringify(preview)])).id
  await assign(note,cash,'customer_refund')
  assert.equal((await read('activity',cash)).find(row=>row.id===note).amount,-82)
  const offset=(await rpc('erp_return_reverse',[JSON.stringify({
    kind:'customer',note_id:note,reason:'Returned in error',method:'upi',reference:'Refund recovered',
  }),randomUUID()])).id
  await assign(offset,bank,'return_reversal')
  assert.equal((await read('activity',bank)).find(row=>row.id===offset).amount,82)
  assert.equal(await balance(cash),1068)
  assert.equal(await balance(bank),582)
  await as(clerk)
  assert.equal((await read('accounts')).length,2)
  await assert.rejects(treasury('treasury.reconcile',{account_id:cash,booked_on:today,amount:'1068',reference:'Count'}),/Access denied/)
  await as(outsider)
  await assert.rejects(read('accounts'),/Access denied/)
})
