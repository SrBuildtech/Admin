import { writeFile } from 'node:fs/promises'
import { jsPDF } from 'jspdf'
import { createDemoDatabase, demoOwner } from './seed.mjs'

// Keep this in foreign-key order. Warehouse balances are built by the stock
// movement trigger and checked against the balances in the generated fixture.
const tables = [
  'erp_fulfil.warehouses', 'erp_trade.categories', 'erp_trade.products', 'erp_trade.parties',
  'erp_trade.vendor_products', 'erp_trade.purchases', 'erp_trade.purchase_lines',
  'erp_trade.receipts', 'erp_trade.invoices', 'erp_trade.invoice_lines',
  'erp_cutover.opening_balances', 'erp_cutover.purchase_history', 'erp_insights.due_dates',
  'erp_returns.notes', 'erp_returns.lines', 'erp_supplier_returns.notes', 'erp_supplier_returns.lines',
  'erp_stock_counts.entries', 'erp_fulfil.transfers', 'erp_trade.stock_moves',
  'erp_operations.followups', 'erp_operations.quotations', 'erp_operations.reorders',
  'erp_operations.vendor_rates', 'erp_finance.entries', 'erp_fulfil.deliveries',
  'erp_fulfil.delivery_proofs', 'erp_fulfil.staff', 'erp_fulfil.attendance',
  'erp_fulfil.leaves', 'erp_fulfil.payroll', 'erp_treasury.accounts', 'erp_treasury.assignments',
  'erp_treasury.transfers', 'erp_treasury.reconciliations',
]
const batch = 'sr-build-tech-sample-2026-12'
const prefix = 'Sample · '
const literal = value => '$sample_data$' + JSON.stringify(value) + '$sample_data$'

function sampleDeliveryReceipt() {
  const document = new jsPDF({compress:true})
  document.setFontSize(20)
  document.text('Sample delivery receipt',20,25)
  document.setFontSize(12)
  document.text(['SR Build Tech sample records','Received by: Demo site supervisor',
    'Training example. No actual delivery.'],20,45)
  return '\\x'+Buffer.from(document.output('arraybuffer')).toString('hex')
}

async function generate() {
  const db = await createDemoDatabase()
  try {
    const fixture = {}
    for (const table of tables) {
      fixture[table] = (await db.query(
        'select to_jsonb(r) as row from '+table+' r'+(table==='erp_trade.stock_moves'?' order by id':'')
      )).rows.map(({row})=>row)
    }
    const balances = (await db.query('select to_jsonb(r) as row from erp_fulfil.balances r')).rows.map(({row})=>row)
    const skus = new Set(fixture['erp_trade.products'].map(row=>row.sku))
    const labels = new Map()
    for (const table of ['erp_trade.categories','erp_trade.products','erp_trade.parties','erp_fulfil.staff','erp_fulfil.warehouses','erp_treasury.accounts']) {
      for (const row of fixture[table]) labels.set(row.name, prefix+row.name)
    }
    const replaceLabels = value => {
      if (typeof value === 'string') return skus.has(value) ? 'DEMO-'+value : labels.get(value) ?? value
      if (Array.isArray(value)) return value.map(replaceLabels)
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,replaceLabels(entry)]))
      return value
    }

    const inserts = []
    for (const table of tables) {
      const rows = fixture[table].map(replaceLabels)
      for (const row of rows) {
        if (table==='erp_fulfil.warehouses') row.main=false
        if ('portal_user' in row) row.portal_user=null
        if ('assigned_to' in row) row.assigned_to=demoOwner.id
        // Temporary documents use their own numbers, without advancing production sequences.
        for (const key of ['number','entry_number']) if (typeof row[key]==='number') row[key]=-900000+row[key]
        if (table==='erp_trade.stock_moves') row.id=-900000+row.id
        if (table==='erp_fulfil.delivery_proofs') row.content=sampleDeliveryReceipt()
        if ('created_by' in row) row.created_by=demoOwner.id
        if ('uploaded_by' in row) row.uploaded_by=demoOwner.id
      }
      const {rows: keys} = await db.query(
        "select a.attname from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey) where i.indrelid=$1::regclass and i.indisprimary",
        [table],
      )
      if (!keys.length || !rows.length) throw new Error('Missing sample rows or key for '+table)
      const primary = keys.map(({attname})=>attname)
      const recorded = rows.map(row=>Object.fromEntries(primary.map(key=>[key,row[key]])))
      const {rows: writable} = await db.query(
        "select attname from pg_attribute where attrelid=$1::regclass and attnum>0 and not attisdropped and attgenerated='' order by attnum",
        [table],
      )
      const columns = writable.map(({attname})=>attname)
      const list = columns.map(key=>'"'+key+'"').join(',')
      const input = literal(rows)
      const data = rows.some(row=>row.created_by===demoOwner.id || row.uploaded_by===demoOwner.id)
        ? `replace(${input},'${demoOwner.id}',actor::text)::jsonb` : input+'::jsonb'
      const ordering = table==='erp_trade.stock_moves' ? ' order by r.id' : ''
      const due = table==='erp_insights.due_dates' ? ' on conflict (document_id) do update set due_on=excluded.due_on' : ''
      inserts.push(`  insert into ${table} (${list}) overriding system value
    select ${list} from jsonb_populate_recordset(null::${table},${data}) r${ordering}${due};
  insert into erp_demo.records values ('${batch}','${table}',${literal(recorded)}::jsonb);`)
      if(table==='erp_trade.invoices') {
        const snapshots = rows.map(({id,supplier_snapshot})=>({id,supplier_snapshot}))
        inserts.push(`  update erp_trade.invoices i set supplier_snapshot=x.supplier_snapshot,invoice_prefix='DEMO'
    from jsonb_to_recordset(${literal(snapshots)}::jsonb) x(id uuid,supplier_snapshot jsonb) where i.id=x.id;`)
      }
    }

    const marker = balances.map(({warehouse_id,product_id})=>({warehouse_id,product_id}))
    return `-- SR Build Tech production sample batch. Run once in the SQL Editor.
begin;
create schema if not exists erp_demo;
revoke all on schema erp_demo from public, anon, authenticated;
create table if not exists erp_demo.records (
  batch text not null, relation text not null, row_keys jsonb not null,
  primary key(batch,relation)
);
alter table erp_demo.records enable row level security;
revoke all on erp_demo.records from public, anon, authenticated;

do $sample_batch$
declare actor uuid;
declare transfer erp_fulfil.transfers;
begin
  perform pg_advisory_xact_lock(hashtext('${batch}'));
  if exists(select 1 from erp_demo.records where batch='${batch}') then
    raise exception 'This sample batch is already installed';
  end if;
  select m.user_id into strict actor from erp_access.members m join erp_access.roles r on r.id=m.role_id
    where m.active and r.kind='owner';

${inserts.join('\n\n')}

  for transfer in select * from jsonb_populate_recordset(null::erp_fulfil.transfers,${literal(fixture['erp_fulfil.transfers'])}::jsonb)
  loop
    perform erp_fulfil.apply_balance(transfer.from_warehouse,transfer.product_id,-transfer.quantity);
    perform erp_fulfil.apply_balance(transfer.to_warehouse,transfer.product_id,transfer.quantity);
  end loop;
  if exists (
    select 1 from jsonb_populate_recordset(null::erp_fulfil.balances,${literal(balances)}::jsonb) expected
    left join erp_fulfil.balances actual using (warehouse_id,product_id)
    where actual.quantity is distinct from expected.quantity
  ) then
    raise exception 'Sample warehouse balances did not reconcile';
  end if;
  insert into erp_demo.records values ('${batch}','erp_fulfil.balances',${literal(marker)}::jsonb);
  insert into erp_access.audit(actor,action,target,details)
    values (actor,'demo.seed','${batch}',jsonb_build_object('source','SR Build Tech sample generator'));
end
$sample_batch$;

select relation,jsonb_array_length(row_keys) as sample_rows
from erp_demo.records where batch='${batch}' order by relation;
commit;
`
  } finally {
    await db.close()
  }
}

const output = process.argv[2]
if (!output) throw new Error('Pass a path for the generated SQL file')
const sql = await generate()
if (process.argv.includes('--verify')) {
  const db = await createDemoDatabase({empty:true})
  try {
    const before = (await db.query('select erp_billing.next_invoice_number() n')).rows[0].n
    await db.exec(sql)
    const result = await db.query(`select count(*) tables, sum(jsonb_array_length(row_keys)) records from erp_demo.records`)
    const after = (await db.query('select erp_billing.next_invoice_number() n')).rows[0].n
    const invoices = (await db.query("select count(*) n from erp_trade.invoices where invoice_ref ~ '^DEMO-[0-9]+$'")).rows[0].n
    if (before!==after || Number(result.rows[0].tables)!==tables.length+1 || Number(invoices)!==7) throw new Error('Unexpected sample seed result')
    console.log('Verified sample load and unchanged invoice numbering',result.rows[0])
  } catch (error) {
    throw new Error([error.message,error.detail,error.where].filter(Boolean).join('\n'))
  } finally {
    await db.close()
  }
}
await writeFile(output,sql)
