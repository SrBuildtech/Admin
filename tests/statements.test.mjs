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
let product, customer, vendor, yesterday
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
  vendor = (await change('vendor.create',{name:'Test vendor'})).id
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
  await db.exec(await readFile(new URL('../supabase/migrations/20261203001200_party_statements.sql',import.meta.url),'utf8'))
  yesterday=await scalar("select (erp_finance.today()-1)::text as value")
  await as(owner)
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const statement=(id,from=today,to=today,page=0,format='view')=>rpc('erp_statement_read',[id,from,to,page,format])
const payments=section=>rpc('erp_finance_directory',[section])
const finance=(operation,payload)=>rpc('erp_finance_change',[operation,randomUUID(),JSON.stringify({booked_on:today,method:'cash',...payload})])
async function importOpening(dataset,rows) {
  const id=randomUUID()
  const preview=await rpc('erp_exchange_import',[dataset,'new',JSON.stringify(rows),true,id,null])
  assert.equal(preview.errors,0)
  const result=await rpc('erp_exchange_import',[dataset,'new',JSON.stringify(rows),false,id,preview.preview_token])
  assert.equal(result.saved,true)
}
async function postReturn(prefix,payload) {
  const expected=await rpc(prefix+'preview',[JSON.stringify(payload)])
  return rpc(prefix+'post',[JSON.stringify(payload),randomUUID(),JSON.stringify(expected)])
}
const reverse=(kind,note,physical)=>rpc('erp_return_reverse',[JSON.stringify({
  kind,note_id:note,reason:'Correcting signed return',method:'bank_transfer',reference:'Funds restored',physical_confirmed:physical,
}),randomUUID()])

test('customer statements carry forward opening amounts and preserve payments, credits and refund offsets',async()=>{
  await importOpening('opening_receivables',[{customer:'Test customer',reference:'LEGACY-1',as_of:yesterday,amount:'100'}])
  const invoice=(await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',lines:[{product_id:product,quantity:'2'}]})).id
  const line=(await detail('sales',invoice)).lines[0].id
  const paid=await finance('finance.post',{kind:'customer_payment',document_id:invoice,amount:'200',memo:'Bank receipt'})
  const note=await postReturn('erp_returns_',{
    invoice_id:invoice,reason:'Returned goods',refund_method:'cash',refund_reference:'Paid customer',
    lines:[{invoice_line_id:line,quantity:'1',restock:false}],
  })
  await reverse('customer',note.id,false)
  const prior=await statement(customer,yesterday,yesterday)
  assert.deepEqual([prior.opening_balance,prior.closing_balance,prior.rows[0].debit],[0,100,100])
  const ledger=await statement(customer)
  assert.deepEqual([ledger.opening_balance,ledger.closing_balance,ledger.debit_total,ledger.credit_total],[100,136,436,400])
  assert.deepEqual(ledger.rows.map(row=>[row.label,row.balance]),[
    ['Invoice',336],['Customer payment',136],['Customer credit note',18],['Customer refund',100],['Credit note reversal',218],['Refund reversal',136],
  ])
  assert.equal(ledger.closing_balance,(await payments('receivables')).reduce((sum,row)=>sum+row.due,0))
  await finance('finance.reverse',{kind:'customer_payment',entry_id:paid.id,memo:'Duplicate receipt'})
  const corrected=await statement(customer)
  assert.deepEqual([corrected.rows.at(-1).label,corrected.closing_balance],['Payment reversal',336])
})

test('vendor statements use final receipt dates and show credit-increasing payables',async()=>{
  const purchase=(await change('purchase.create',{party_id:vendor,reference:'SUPP-1',freight:'20',lines:[{product_id:product,quantity:'10',rate:'50',gst_rate:'18'}]})).id
  const line=(await detail('purchases',purchase)).lines[0].id
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'3'}]})
  assert.equal((await statement(vendor)).count,0)
  await change('purchase.receive',{id:purchase,lines:[{line_id:line,quantity:'7'}]})
  await finance('finance.post',{kind:'vendor_payment',document_id:purchase,amount:'600'})
  const location=(await rpc('erp_fulfil_read',['warehouse'])).find(row=>row.main).id
  const note=await postReturn('erp_supplier_returns_',{
    purchase_id:purchase,warehouse_id:location,supplier_reference:'CREDIT-1',reason:'Return to vendor',
    refund_method:'cash',refund_reference:'Vendor credit paid',lines:[{purchase_line_id:line,quantity:'2'}],
  })
  await reverse('supplier',note.id,true)
  await db.exec('reset role')
  await db.query("update erp_trade.purchases set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where id=$1",[purchase,yesterday])
  await as(owner)
  assert.equal((await statement(vendor,yesterday,yesterday)).count,0)
  const ledger=await statement(vendor)
  assert.deepEqual([ledger.opening_balance,ledger.closing_balance,ledger.debit_total,ledger.credit_total],[0,10,826,836])
  assert.deepEqual(ledger.rows.map(row=>[row.label,row.balance]),[
    ['Purchase received',610],['Vendor payment',10],['Supplier credit',-108],['Supplier refund received',0],
    ['Supplier return reversal',118],['Refund reversal',10],
  ])
  assert.equal((await payments('payables')).find(row=>row.id===purchase).due,ledger.closing_balance)
})

test('pagination preserves running balances and exports use the same complete date range',async()=>{
  const bulk=(await change('customer.create',{name:'Pagination customer'})).id
  await importOpening('opening_receivables',Array.from({length:30},(_,index)=>({
    customer:'Pagination customer',reference:'LEG-'+index,as_of:today,amount:'1',
  })))
  const first=await statement(bulk)
  const second=await statement(bulk,today,today,1)
  const exported=await statement(bulk,today,today,1,'xlsx')
  assert.deepEqual([first.count,first.rows.length,first.rows[24].balance],[30,25,25])
  assert.deepEqual([second.rows.length,second.rows[0].balance,second.rows.at(-1).balance],[5,26,30])
  assert.equal(exported.rows.length,30)
  assert.equal((await statement(bulk,yesterday,yesterday)).closing_balance,0)
  await assert.rejects(statement(bulk,'2000-01-01',today),/up to one year/)
})

test('only payments viewers can read statements and downloads follow format permissions',async()=>{
  assert.equal((await rpc('erp_statement_contacts',['customer','Test cust']))[0].id,customer)
  await as(clerk)
  assert.equal((await statement(customer)).party_kind,'customer')
  await assert.rejects(statement(customer,today,today,0,'pdf'),/Access denied/)
  await assert.rejects(statement(customer,today,today,0,'csv'),/Access denied/)
  await assert.rejects(rpc('erp_statement_contacts',['all','']),/Select customer or vendor/)
  await as(outsider)
  await assert.rejects(statement(customer),/Access denied/)
})
