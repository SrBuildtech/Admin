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
let product, brick, customer, vendor, today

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
  await db.exec("insert into erp_access.roles(name) values('Clerk')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{customers.view,purchases.view}' from erp_access.roles where name='Clerk'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  today=await scalar('select erp_finance.today()::text as value')
  await as(owner)
  const category=(await change('category.create',{name:'Materials'})).id
  product=(await change('product.create',{sku:'AGG',name:'Aggregate',category_id:category,unit:'Tonne',fractional:true,
    sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5'})).id
  await change('stock.opening',{id:product,quantity:'8',rate:'50'})
  brick=await makeProduct('BRICK','Brick','Piece',null)
  customer=(await change('customer.create',{name:'Test customer'})).id
  vendor=(await change('vendor.create',{name:'Test vendor'})).id
})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const makeProduct=async (sku,name,unit,category_id)=>(await change('product.create',{
  sku,name,unit,category_id,sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5',
})).id
const operations=(operation,payload)=>rpc('erp_operations_change',[operation,randomUUID(),JSON.stringify(payload)])
const fulfil=(operation,payload)=>rpc('erp_fulfil_change',[operation,randomUUID(),JSON.stringify(payload)])
const finance=(operation,payload)=>rpc('erp_finance_change',[operation,randomUUID(),JSON.stringify(payload)])
const queue=(kind='all',term='',page=0)=>rpc('erp_action_center',[kind,term,page])
const order=quantity=>change('purchase.create',{party_id:vendor,lines:[{product_id:product,quantity,rate:'50'}]})
const receive=async id=>{
  const detail=await rpc('erp_trade_detail',['purchases',id])
  return change('purchase.receive',{id,lines:[{line_id:detail.lines[0].id,quantity:detail.lines[0].quantity}]})
}

let assigned, privateTask, purchase
test('action queues match dashboard counts and omit resolved work',async()=>{
  const yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10)
  const invoice=await change('invoice.post',{party_id:customer,supplier_state:'27',supply_state:'27',
    lines:[{product_id:product,quantity:'4'}]})
  const line=(await rpc('erp_trade_detail',['sales',invoice.id])).lines[0].id
  await db.exec('reset role')
  await db.query("update erp_trade.invoices set created_at=$2::date::timestamp at time zone 'Asia/Kolkata' where id=$1",[invoice.id,yesterday])
  await as(owner)
  await rpc('erp_insights_due_set',['receivables',invoice.id,yesterday])
  const payable=await order('1')
  await receive(payable.id)
  await rpc('erp_insights_due_set',['payables',payable.id,today])
  purchase=await order('2')
  const delivery=await fulfil('delivery.create',{invoice_line_id:line,quantity:'2',address:'Test address',scheduled_on:today})
  await operations('reorder.create',{product_id:product,quantity:'7',vendor_id:vendor})
  const record={customer_id:customer,due_on:today,stage:'Interested',notes:'Internal note',source:'Phone',expected_value:'500'}
  assigned=await operations('followup.create',{...record,assigned_to:clerk})
  privateTask=await operations('followup.create',{...record,due_on:yesterday})
  await operations('followup.create',{...record,due_on:new Date(Date.parse(today)+86400000).toISOString().slice(0,10)})
  const warehouse=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  await rpc('erp_stock_count_post',[JSON.stringify({product_id:product,warehouse_id:warehouse,expected_quantity:'5',
    counted_quantity:'4',reason_kind:'damage',reason:'Damaged stock'}),randomUUID()])

  const actionCenter=await queue()
  const dashboard=await rpc('erp_insights_dashboard',[today,today])
  for(const item of dashboard.alerts){
    assert.equal(actionCenter.rows.filter(row=>row.kind===item.kind).length,item.count,item.kind)
  }
  assert.equal(actionCenter.count,10)
  assert.equal((await queue('sold_out')).rows[0].id,brick)
  assert.equal((await queue('receivables')).rows[0].amount,472)
  assert.equal((await queue('payables')).rows[0].amount,59)
  assert.equal((await queue('stock_losses')).rows[0].quantity,1)
  const pending=(await queue('receipts','PO-00002')).rows[0]
  assert.deepEqual([pending.id,pending.destination_search,pending.amount],[purchase.id,'PO-00002',null])
  assert.equal((await queue('all','%')).count,0)

  await operations('followup.update',{...record,id:privateTask.id,completed:true})
  await fulfil('delivery.cancel',{id:delivery.id})
  await finance('finance.post',{kind:'customer_payment',document_id:invoice.id,amount:'472',booked_on:today,method:'cash'})
  assert.deepEqual((await queue()).rows.filter(row=>['followups','receivables','deliveries'].includes(row.kind)).map(row=>row.id),[assigned.id])
})

test('the action center only exposes queues and CRM work the current member can see',async()=>{
  await as(clerk)
  const actions=await queue()
  assert.deepEqual(actions.rows.map(row=>row.id),[assigned.id,purchase.id])
  assert.doesNotMatch(JSON.stringify(actions),/Internal note/)
  await assert.rejects(queue('payables'),/Access denied/)
  await assert.rejects(queue('low_stock'),/Access denied/)
  await as(outsider)
  await assert.rejects(queue(),/Access denied/)
  await as(null)
  await assert.rejects(queue(),/permission denied/)
})

test('pagination covers remaining queue items in a stable order',async()=>{
  await as(owner)
  for(let index=0;index<25;index++) await makeProduct('QA-'+index,'Stock test '+index,'Piece',null)
  const first=await queue('sold_out')
  const second=await queue('sold_out','',1)
  assert.equal(first.count,26)
  assert.equal(first.rows.length,25)
  assert.equal(second.rows.length,1)
  assert.ok(first.rows.every(row=>row.id!==second.rows[0].id))
})

test('launch workflows preserve invoice numbering, warehouse stock, payroll, and delivery proof through restore', async () => {
  await as(clerk)
  await assert.rejects(rpc('erp_business_settings', []), /Access denied/)
  await as(owner)
  const initial = await rpc('erp_business_settings', [])
  const original = await rpc('erp_trade_detail', ['sales', (await scalar(
    "select (public.erp_trade_directory('sales')->'rows'->0->>'id')::uuid as value"
  ))])
  const branch = (await fulfil('warehouse.create', { name: 'Launch test warehouse' })).id
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6l3sAAAAASUVORK5CYII='
  const settings = await rpc('erp_business_settings_save', [JSON.stringify({
    trading_name: 'Sample Materials', warehouse_id: branch, next_invoice_number: '1000',
    invoice_prefix: 'srb-', reorder_threshold: '4', logo_base64: png, logo_type: 'image/png',
  }), initial.revision])
  assert.equal(settings.next_invoice_number, 1000)
  assert.equal(settings.invoice_prefix, 'SRB-')
  assert.equal(settings.has_logo, true)
  await assert.rejects(rpc('erp_business_settings_save', [JSON.stringify({}), initial.revision]), /changed/)
  await assert.rejects(rpc('erp_business_settings_save', [JSON.stringify({
    next_invoice_number: '999',
  }), settings.revision]), /current next number/)
  assert.equal(await rpc('erp_inventory_default', []), branch)
  assert.equal(await rpc('erp_inventory_reorder_default', []), 4)
  await rpc('erp_billing_save', [JSON.stringify({ legal_name: 'Sample Supplier', address: 'Registered office',
    state_code: '27', gstin: '27ABCDE1234F1Z0' }), null])

  const item = (await change('product.create', {
    sku:'LAUNCH', name:'Launch test product', unit:'Piece', sale_rate:'100', gst_rate:'18',
  })).id
  assert.equal((await rpc('erp_trade_directory', ['inventory', 0, 'LAUNCH'])).rows[0].low_stock, 4)
  const purchase = await change('purchase.create', { party_id: vendor,
    lines: [{ product_id: item, quantity: '12', rate: '50' }] })
  await receive(purchase.id)
  const invoice = await change('invoice.post', { party_id: customer, supplier_state: '27', supply_state: '27',
    lines: [{ product_id: item, quantity: '3' }] })
  const posted = await rpc('erp_trade_detail', ['sales', invoice.id])
  assert.deepEqual([posted.number, posted.total, posted.cgst, posted.sgst], [1000, 354, 27, 27])
  assert.equal(posted.supplier_snapshot.trading_name, 'Sample Materials')
  assert.equal(posted.invoice_ref, 'SRB-01000')
  assert.equal((await rpc('erp_trade_directory', ['sales', 0, 'SRB-01000'])).rows[0].invoice_ref, posted.invoice_ref)
  assert.equal((await rpc('erp_fulfil_choices', ['invoice_lines', posted.invoice_ref]))[0].invoice, posted.invoice_ref)
  assert.equal((await rpc('erp_finance_directory', ['receivables', 0, posted.invoice_ref]))[0].number, posted.invoice_ref)
  assert.equal((await rpc('erp_sales_register', [today,today,'invoice',posted.invoice_ref])).rows[0].reference, posted.invoice_ref)
  assert.equal((await rpc('erp_returns_source', [invoice.id])).invoice_ref, posted.invoice_ref)
  assert.equal(await rpc('erp_invoice_logo', [invoice.id]), 'data:image/png;base64,' + png)
  assert.equal(await rpc('erp_invoice_logo', [original.id]), null)
  await rpc('erp_business_settings_save', [JSON.stringify({
    trading_name: 'Sample Materials', warehouse_id: branch, invoice_prefix: 'NEXT-', remove_logo: 'on',
  }), settings.revision])
  assert.equal((await rpc('erp_trade_detail', ['sales', invoice.id])).invoice_ref, posted.invoice_ref)
  assert.equal(await rpc('erp_invoice_logo', [invoice.id]), 'data:image/png;base64,' + png)
  assert.deepEqual(await rpc('erp_trade_detail', ['sales', original.id]), original)
  const warehouseStock = await rpc('erp_fulfil_read', ['warehouse_stock', branch])
  assert.equal(warehouseStock.find(row => row.sku === 'LAUNCH').quantity, 9)
  await finance('finance.post', { kind: 'customer_payment', document_id: invoice.id, amount: '354', booked_on: today, method: 'cash' })
  assert.equal((await rpc('erp_billing_invoice_meta', [invoice.id])).balance, 0)

  const employee = (await fulfil('staff.create', { code: 'QA-EMP', name: 'Test employee', joined_on: today })).id
  const salary = { staff_id: employee, kind: 'Salary', amount: '500', booked_on: today,
    reference: 'Launch payroll sample', expense_method: 'bank_transfer' }
  const salaryRequest = randomUUID()
  await assert.rejects(rpc('erp_salary_with_expense', [salaryRequest,
    JSON.stringify({ ...salary, expense_method: 'unknown' })]), /payment method/)
  assert.deepEqual(await rpc('erp_fulfil_read', ['payroll', employee]), [])
  const payroll = await rpc('erp_salary_with_expense', [salaryRequest, JSON.stringify(salary)])
  assert.deepEqual(await rpc('erp_salary_with_expense', [salaryRequest, JSON.stringify(salary)]), payroll)
  const payrollRows = await rpc('erp_fulfil_read', ['payroll', employee])
  assert.equal(payrollRows.length, 1)
  assert.ok(payrollRows[0].expense_id)

  const { id: delivery } = await fulfil('delivery.create', { invoice_line_id: posted.lines[0].id,
    quantity: '3', address: 'Test address', scheduled_on: today })
  const proof = [delivery, randomUUID(), 'receipt.pdf', 'application/pdf', Buffer.from('%PDF-1.7').toString('base64')]
  await assert.rejects(rpc('erp_delivery_proof_add', proof), /Record delivered/)
  await fulfil('delivery.update', { id: delivery, status: 'Preparing' })
  await fulfil('delivery.update', { id: delivery, status: 'Dispatched' })
  await fulfil('delivery.update', { id: delivery, status: 'Delivered', delivered: '3', proof: 'Sample signed receipt' })
  await assert.rejects(rpc('erp_delivery_proof_add', [
    ...proof.slice(0, 4), Buffer.from('not a pdf').toString('base64'),
  ]), /Use a JPEG/)
  assert.equal(await rpc('erp_delivery_proof_add', proof), proof[1])
  assert.equal(await rpc('erp_delivery_proof_add', proof), proof[1])
  assert.deepEqual(await rpc('erp_delivery_proofs', [delivery]), [{ id: proof[1], filename: 'receipt.pdf' }])
  await as(clerk)
  await assert.rejects(rpc('erp_delivery_proofs', [delivery]), /Access denied/)
  await assert.rejects(rpc('erp_invoice_logo', [invoice.id]), /Access denied/)
  await assert.rejects(rpc('erp_delivery_proof_add', proof), /Access denied/)
  await assert.rejects(rpc('erp_salary_with_expense', [salaryRequest, JSON.stringify(salary)]), /Access denied/)

  await db.exec('reset role')
  const archive = await db.dumpDataDir('gzip')
  const restored = openDatabase({ loadDataDir: archive })
  try {
    const restoredPayroll = await restored.query('select amount,category from erp_finance.entries where id=$1',[payrollRows[0].expense_id])
    assert.deepEqual(restoredPayroll.rows, [{ amount: '500.00', category: 'Payroll' }])
    const restoredProof = await restored.query("select encode(content,'base64') as content from erp_fulfil.delivery_proofs where id=$1",[proof[1]])
    assert.equal(restoredProof.rows[0].content, proof[4])
    const restoredStock = await restored.query('select quantity from erp_fulfil.balances where warehouse_id=$1 and product_id=$2',[branch,item])
    assert.equal(restoredStock.rows[0].quantity, '9.000')
    const restoredInvoice = await restored.query('select number,total from erp_trade.invoices where id=$1',[invoice.id])
    assert.deepEqual(restoredInvoice.rows, [{ number: 1000, total: '354.00' }])
  } finally { await restored.close() }
})

test('bulk imports write mapped product tax codes, warehouse stock, and contacts only after confirmation', async () => {
  await as(owner)
  const request = (dataset,mode,rows,dry,key,token=null) => rpc('erp_exchange_import', [
    dataset, mode, JSON.stringify(rows), dry, key, token,
  ])
  const batch = async (dataset,mode,rows) => {
    const key = randomUUID()
    const preview = await request(dataset,mode,rows,true,key)
    return request(dataset,mode,rows,false,key,preview.preview_token)
  }
  const directory = (dataset,key) => rpc('erp_trade_directory',[dataset,0,key])
  const warehouse = (await fulfil('warehouse.create', { name:'Workbook yard' })).id
  const record = { sku:'WORKBOOK', name:'Cement bag', unit:'Bag', sale_rate:'100', gst_rate:'18', hsn_sac:'2523',
    opening_quantity:'12', opening_cost:'80', warehouse:'Workbook yard' }
  const key = randomUUID()
  const preview = await request('inventory','new',[record],true,key)
  assert.equal(preview.errors,0)
  assert.equal((await directory('inventory',record.sku)).rows.length,0)
  const saved = await request('inventory','new',[record],false,key,preview.preview_token)
  assert.equal(saved.saved,true)
  assert.deepEqual(await request('inventory','new',[record],false,key,preview.preview_token),saved)
  const [imported] = (await directory('inventory',record.sku)).rows
  assert.deepEqual([imported.hsn_sac, imported.stock, imported.average_cost], ['2523',12,80])
  assert.equal((await rpc('erp_fulfil_read',['warehouse_stock',warehouse]))[0].quantity,12)
  const replacement = await batch('inventory','update',[{...record, name:'Should roll back', opening_quantity:'20'}])
  assert.match(replacement.rows[0].message,/before the first stock movement/)
  assert.equal((await directory('inventory',record.sku)).rows[0].name,'Cement bag')
  const invalid = await batch('inventory','new',[{...record, sku:'BAD-WAREHOUSE', warehouse:'Missing warehouse'}])
  assert.match(invalid.rows[0].message,/Warehouse does not exist/)
  assert.equal((await directory('inventory','BAD-WAREHOUSE')).rows.length,0)

  for (const dataset of ['customers','vendors']) {
    const contact = { name:'Workbook '+dataset, phone:'0123456789', address:'Sample address' }
    assert.equal((await batch(dataset,'new',[contact])).saved,true)
    assert.equal((await directory(dataset,contact.name)).rows[0].phone,contact.phone)
  }
})

test('named invitations expire after three days and preserve assigned duties', async () => {
  await as(owner)
  const roles=(await rpc('erp_access_directory',[])).roles
  const role=roles.find(item=>item.name==='Salesperson')
  const payload={email:'outsider@gmail.com',display_name:'Sample employee',role_id:role.id,denials:['customers.create']}
  const invite=await rpc('erp_change_access',['invitation.create', JSON.stringify(payload)])
  const message=await rpc('erp_invitation_email',[invite.id,false])
  assert.equal(message.name,payload.display_name)
  assert.equal(message.role,role.name)
  assert.equal(message.permissions.includes('customers.create'),false)
  assert.ok(Math.abs(Date.parse(message.expires_at)-Date.now()-3*86400000)<15000)
  await db.exec('reset role')
  await db.query("update erp_access.invitations set expires_at=now()-interval '1 second' where id=$1",[invite.id])
  await as(owner)
  assert.equal((await rpc('erp_access_directory',[])).invitations.some(row=>row.id===invite.id),false)
  await as(outsider)
  await assert.rejects(rpc('erp_accept_invitation',[invite.token]),/expired/)
  assert.equal(await rpc('erp_session',[]),null)

  await as(owner)
  const replacement=await rpc('erp_change_access',['invitation.create',JSON.stringify(payload)])
  await as(outsider)
  await rpc('erp_accept_invitation',[replacement.token])
  await as(owner)
  const member=(await rpc('erp_access_directory',[])).members.find(item=>item.user_id===outsider)
  assert.equal(member.display_name,payload.display_name)
  assert.equal(member.email,payload.email)
})

test('invoice GST selection and rounding reconcile the payment, credit note, and sales register',async()=>{
  await as(owner)
  const productId=(await change('product.create',{sku:'ROUND-1',name:'Rounding sample',unit:'Piece',sale_rate:'10.03',gst_rate:'5'})).id
  await change('stock.opening',{id:productId,quantity:'3',rate:'6'})
  const draft={party_id:customer,supplier_state:'27',supply_state:'27',gst_mode:'split',round_total:true,
    lines:[{product_id:productId,quantity:'2',expected_gst_rate:'5',applied_gst_rate:'18'}]}
  await assert.rejects(change('invoice.post',{...draft,gst_mode:'igst'}),/GST type must match/)
  const invoice=(await change('invoice.post',draft)).id
  const saved=await rpc('erp_trade_detail',['sales',invoice])
  assert.deepEqual([saved.lines[0].gst_rate,saved.cgst,saved.sgst,saved.round_off,saved.total],[18,1.81,1.81,0.32,24])
  await finance('finance.post',{kind:'customer_payment',document_id:invoice,booked_on:today,amount:'24',method:'cash'})
  const returns={invoice_id:invoice,reason:'Return rounding regression',lines:[{invoice_line_id:saved.lines[0].id,quantity:'2'}]}
  const preview=await rpc('erp_returns_preview',[JSON.stringify(returns)])
  assert.deepEqual([preview.cgst,preview.sgst,preview.round_off,preview.total,preview.refund],[1.81,1.81,0.32,24,24])
  const posted=await rpc('erp_returns_post',[JSON.stringify({...returns,refund_method:'cash',refund_reference:'test refund'}),
    randomUUID(),JSON.stringify(preview)])
  assert.equal((await rpc('erp_returns_read',['',0,posted.id]))[0].round_off,0.32)
  assert.equal((await rpc('erp_billing_invoice_meta',[invoice])).balance,0)
  const report=await rpc('erp_sales_register',[today,today,'invoice',saved.invoice_ref])
  assert.equal(report.rows[0].round_off,0.32)
})

test('vendors keep contact details and product associations in directory and Excel export', async () => {
  await as(owner)
  const record = {name:'Vendor import sample',contact_person:'Sample contact',phone:'0123456789',
    email:'SAMPLE@example.test',address:'Fixture address',supplied_skus:'ROUND-1'}
  const item=(await change('vendor.create',record)).id
  const stored=(await rpc('erp_trade_directory',['vendors',0,record.name])).rows[0]
  assert.deepEqual([stored.contact_person,stored.email,stored.supplied_skus],[record.contact_person,'sample@example.test','ROUND-1'])
  const [exported]=await rpc('erp_exchange_export',['vendors',record.name])
  assert.equal(exported.supplied_skus,'ROUND-1')
  assert.match(exported.record_code,/^SR-[0-9A-F]{24}$/)
  assert.equal(exported.id,undefined)
  await assert.rejects(change('vendor.edit',{...record,id:item,supplied_skus:'DOES-NOT-EXIST'}),/Unknown vendor SKU/)
  assert.equal((await rpc('erp_trade_directory',['vendors',0,record.name])).rows[0].supplied_skus,'ROUND-1')
  const renamed=record.name+' renamed'
  await change('vendor.edit',{...record,id:item,name:renamed})
  assert.equal((await rpc('erp_exchange_export',['vendors',renamed]))[0].record_code,exported.record_code)
  assert.ok((await rpc('erp_export_identity',[])).exported_by.includes('owner@gmail.com'))
})

test('purchase orders retain their GST type without changing tax or payable totals', async () => {
  await as(owner)
  const draft = {party_id:vendor,freight:'3',lines:[{product_id:product,quantity:'2',rate:'10.03',gst_rate:'18'}]}
  await assert.rejects(change('purchase.create',{...draft,gst_mode:'invalid'}),/purchases_gst_mode_check/)
  for (const gst_mode of ['split','igst','utgst',null]) {
    const {id} = await change('purchase.create',{...draft,gst_mode})
    const order = await rpc('erp_trade_detail',['purchases',id])
    assert.deepEqual([order.gst_mode,order.lines[0].gst_rate,order.gst,order.total],[gst_mode,18,3.61,26.67])
    assert.equal(order.lines[0].cgst,['split','utgst'].includes(gst_mode) ? 1.81 : null)
  }
})
