import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Download, Plus, Printer, Search } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { SearchableSelect, Modal, Table } from './controls'
import { ToolbarButton } from './toolbar-button'
import { DocumentEditor } from './trade'
import { type Column, type ExportRow, readExportPages, workbookRecordCode, writeReportPdf, writeWorkbook } from './workbook'
import { WarehouseField } from './fulfil-fields'
import { formatDate, money, quantities } from './trade-model'

export type OperationsTab = 'followups' | 'quotations' | 'reorders' | 'rates'
type Section = OperationsTab | 'low_stock'
type Choice = { id: string; name: string; phone?: string; sku?: string; unit?: string; fractional?: boolean; gst_rate?: number }
type Followup = { id: string; customer_id: string; customer: string; assignee: string; assigned_to: string; due_on: string; stage: string; notes: string; source: string; expected_value: number; completed: boolean; overdue: boolean; due_today: boolean }
type Quote = { id: string; number: number; customer_name: string; valid_through: string; expired: boolean; total: number; subtotal: number; gst: number; status: string; invoice_id?: string; lines: { product_id: string; name: string; quantity: number; unit: string; expected_rate: number; discount: number; taxable: number; gst: number }[] }
type Reorder = Choice & { product_id?: string; vendor_id?: string; vendor?: string; phone?: string; stock: number; low_stock: number; quantity?: number; suggested?: number; category?: string; status?: string; requested_by?: string; created_at?: string }
type Rate = { id: string; name: string; phone: string; quoted_rate?: number; quoted_on?: string; freight_per_unit?: number; quote_landed?: number; purchase_rate?: number; purchased_on?: string; landed_cost?: number }
type Row = Followup | Quote | Reorder | Rate
type Editor = { kind: 'followup'; row?: Followup } | { kind: 'quote' } | { kind: 'reorder'; row?: Reorder; product?: Choice } | { kind: 'order'; row: Reorder } | { kind: 'rate' }
type Action = { operation: string; id: string; status?: string; title: string; message: string }
type Submit = (operation: string, payload: object) => Promise<void>

const headings = {
  followups: ['CRM & follow-ups', 'Track customer conversations, deadlines, and responsible staff.'],
  quotations: ['Quotations', 'Prepare GST estimates and convert accepted quotes into invoices.'],
  reorders: ['Reorders', 'Review low stock, approve requests, and track purchasing through receipt.'],
  rates: ['Vendor rate comparison', 'Compare quoted rates with the last received cost for each product.'],
}
const stages = ['Not contacted','New lead','Contacted','Interested','Quotation sent','Follow-up pending','Converted','Not interested']
const quoteNumber = (number: number) => 'QT-' + String(number).padStart(5,'0')
const amount = (value?: number | null) => value == null ? '—' : money.format(value)
const rateExportDate = new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'})
const rateExportColumns: Column[] = [
  {key:'record_code',label:'Record code'},{key:'sku',label:'SKU'},{key:'product',label:'Product'},
  {key:'name',label:'Vendor'},{key:'phone',label:'Vendor phone'},{key:'quoted_rate',label:'Latest quote (INR)'},
  {key:'quoted_on',label:'Quote date'},{key:'freight_per_unit',label:'Freight per unit (INR)'},
  {key:'quote_landed',label:'Quoted landed cost (INR)'},{key:'purchase_rate',label:'Last purchase rate (INR)'},
  {key:'purchased_on',label:'Received on (IST)'},{key:'landed_cost',label:'Last landed cost (INR)'},
]

export function OperationsWorkspace({ tab, access, initialProduct, clearInitial, initialSearch = '' }: {
  tab: OperationsTab; access: Access; initialSearch?: string; initialProduct?: Choice; clearInitial: () => void
}) {
  const can = (key: string) => access.permissions.includes(key)
  const [section,setSection] = useState<Section>(tab)
  const [rows,setRows] = useState<Row[]>()
  const [page,setPage] = useState(0)
  const [query,setQuery] = useState(initialSearch)
  const [revision,setRevision] = useState(0)
  const [editor,setEditor] = useState<Editor>()
  const [quote,setQuote] = useState<Quote>()
  const [product,setProduct] = useState<Choice>()
  const [action,setAction] = useState<Action>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [actionError,setActionError] = useState('')
  const [warehouse,setWarehouse] = useState('')
  const [notice,setNotice] = useState('')
  const [exporting,setExporting]=useState(false)
  const [exportError,setExportError]=useState('')
  const request = useRef<{ key: string; input: string } | null>(null)
  const isLow = section === 'low_stock'
  const canRead = section === 'quotations' ? can('sales.view') : section === 'rates' ? Boolean(product) : true

  useEffect(() => {
    if (tab === 'reorders' && initialProduct) { setEditor({ kind:'reorder',product:initialProduct }); clearInitial() }
  },[tab,initialProduct,clearInitial])

  useEffect(() => {
    if (!canRead) return
    let current = true
    const timer = setTimeout(() => {
      rpc<{ rows: Row[] }>('erp_operations_read',{ section,product_key:product?.id ?? null,page_number:page,search_term:query })
        .then(result => { if (current) { setRows(result.rows); setError('') } })
        .catch(err => { if (current) { setRows(undefined); setError(errorMessage(err)) } })
    },150)
    return () => { current = false; clearTimeout(timer) }
  },[section,product?.id,page,query,revision,canRead])

  function resetList() { setRows(undefined); setPage(0); setQuery(''); setError('') }
  function edit(next: Editor) { request.current = null; setEditor(next) }
  function confirm(next: Action) { request.current = null; setActionError(''); setWarehouse(''); setAction(next) }
  async function submit(operation: string, payload: object) {
    const input = JSON.stringify([operation,payload])
    if (request.current?.input !== input) request.current = { key:crypto.randomUUID(),input }
    setBusy(true)
    try {
      const endpoint = operation==='quotation.convert' && 'warehouse_id' in payload && payload.warehouse_id
        ? 'erp_fulfil_trade_change' : 'erp_operations_change'
      await rpc(endpoint,{ operation,payload,request_id:request.current.key })
      request.current = null
      setEditor(undefined); setAction(undefined); setQuote(undefined)
      setNotice(operation === 'quotation.convert' ? 'Invoice posted. Find it in Sales & invoices.' :
        operation === 'reorder.order' ? 'Purchase order created. Receive goods from Purchases.' : 'Changes saved.')
      setRevision(value => value + 1)
    } finally { setBusy(false) }
  }

  async function exportReorders(format: 'xlsx'|'pdf') {
    setExporting(true);setError('')
    try {
      const records=await rpc<ExportRow[]>('erp_exchange_export',{dataset:'reorders',search_term:query})
      const columns = [
        {key:'sku',label:'SKU'},{key:'name',label:'Product'},{key:'quantity',label:'Requested quantity'},
        {key:'unit',label:'Unit'},{key:'vendor',label:'Vendor'},{key:'phone',label:'Vendor phone'},{key:'status',label:'Status'},
      ]
      if(format==='xlsx') await writeWorkbook('sr-build-tech-reorders',columns,records)
      else await writeReportPdf('sr-build-tech-reorders','SR Build Tech - Reorder requests',columns,records)
    } catch(err) {setError(errorMessage(err))}
    finally {setExporting(false)}
  }
  const canExportReorders=tab==='reorders' && !isLow && can('excel.view') && can('excel.export') && can('reorders.export')
  const canExportRates=tab==='rates' && ['excel.view','excel.export','vendors.view','vendors.view_purchase_prices','vendors.export'].every(can)
  async function exportRates(item: Choice) {
    setExporting(true);setExportError('')
    try {
      const records = await readExportPages(async page_number=>(await rpc<{rows:Rate[]}>('erp_operations_read',{
        section:'rates',product_key:item.id,page_number,search_term:query,
      })).rows)
      const rows = await Promise.all(records.map(async row=>({
        ...row, product:item.name, sku:item.sku ?? '',
        purchased_on:row.purchased_on ? rateExportDate.format(new Date(row.purchased_on)) : null,
        record_code:await workbookRecordCode('vendor_rates',item.id+':'+row.id),
      })))
      await writeWorkbook('sr-build-tech-vendor-rates',rateExportColumns,rows,'Vendor rate comparison · '+item.name)
    } catch(err) {setExportError(errorMessage(err))}
    finally {setExporting(false)}
  }
  const [title,description] = headings[tab]
  const columns = tab === 'followups' ? ['Customer','Due date','Stage','Assigned to','Expected value','Actions'] :
    tab === 'quotations' ? ['Quotation','Customer','Valid through','Status','Total','Actions'] :
    tab === 'rates' ? ['Vendor','Latest quote','Freight per unit','Quoted landed cost','Last purchase rate','Received','Last landed cost'] :
    isLow ? ['Product','Category','On hand','Reorder level','Suggested quantity','Actions'] :
    ['Product','Requested','Stock / threshold','Vendor','Requested by','Status','Actions']
  const add = tab === 'followups' ? can('customers.create') && { text:'Add follow-up', editor:{ kind:'followup' } as Editor } :
    tab === 'quotations' ? can('sales.create') && { text:'New quotation', editor:{ kind:'quote' } as Editor } :
    tab === 'reorders' ? can('reorders.create') && { text:'New request', editor:{ kind:'reorder' } as Editor } :
    product && can('vendors.edit') && { text:'Record vendor quote', editor:{ kind:'rate' } as Editor }

  return <>
    <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>
      <div className="row-actions">
      {canExportReorders && <ToolbarButton icon={Download} disabled={exporting} onClick={()=>exportReorders('xlsx')}>Export Excel</ToolbarButton>}
      {canExportReorders && can('reorders.print') && <ToolbarButton icon={Download} disabled={exporting} onClick={()=>exportReorders('pdf')}>Download PDF</ToolbarButton>}
      {canExportRates && product && <ToolbarButton icon={Download} disabled={exporting || !rows} onClick={()=>exportRates(product)}>
        {exporting?'Preparing Excel…':'Download Excel'}</ToolbarButton>}
      {add && <button className="primary"  onClick={() => edit(add.editor)}><Plus size={18}/>{add.text}</button>}</div></div>
    {notice && <div className="notice" role="status">{notice}</div>}
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={() => setRevision(value => value + 1)}>Retry</button></div>}
    {exportError && <div className="notice error" role="alert">{exportError}</div>}
    {tab === 'reorders' && <div className="finance-tabs" aria-label="Reorder views">
      <button className={!isLow ? 'primary' : 'secondary'} aria-pressed={!isLow} onClick={() => { if (isLow) { resetList(); setSection('reorders') } }}>Requests</button>
      <button className={isLow ? 'primary' : 'secondary'} aria-pressed={isLow} onClick={() => { if (!isLow) { resetList(); setSection('low_stock') } }}>Low-stock suggestions</button>
    </div>}
    {tab === 'rates' && <section className="panel operations-selection"><Picker label="Product to compare" choice="products" selected={product}
      select={next => { resetList(); setProduct(next); setExportError('') }}/></section>}
    {canRead && <section className="panel">
      <div className="panel-head"><h2>{isLow ? 'Low-stock suggestions' : tab === 'rates' ? product?.name : title}</h2>
        <label className="search"><Search size={18}/><input aria-label={'Search ' + title.toLowerCase()} placeholder="Search…" value={query}
          onChange={event => { setRows(undefined); setPage(0); setQuery(event.target.value) }}/></label></div>
      {!rows && !error && <div className="empty" role="status">Loading records…</div>}
      {rows && <Table headers={columns} empty={!rows.length && 'No matching records.'}>
        {rows.slice(0,25).map(item => {
          if (tab === 'followups') {
            const row = item as Followup
            return <tr key={row.id}><td><strong>{row.customer}</strong><details><summary>Contact notes</summary><p className="wrap-notes">{row.notes}</p>{row.source && <p>Source · {row.source}</p>}</details></td>
              <td>{row.due_on}{row.overdue && <small className="cell-meta">Overdue</small>}{row.due_today && <small className="cell-meta">Due today</small>}</td><td><span className={'badge '+(row.overdue ? 'amber' : row.completed ? 'green' : '')}>{row.completed ? 'Completed' : row.stage}</span></td>
              <td>{row.assignee}</td><td>{amount(row.expected_value)}</td><td>{can('customers.edit') && <button className="quiet" onClick={() => edit({ kind:'followup',row })}>Edit</button>}</td></tr>
          }
          if (tab === 'quotations') {
            const row = item as Quote
            return <tr key={row.id}><td><strong>{quoteNumber(row.number)}</strong></td><td>{row.customer_name}</td><td>{row.valid_through}</td>
              <td><span className="badge">{row.status}</span>{row.expired && ['Draft','Sent','Accepted'].includes(row.status) && <small className="cell-meta">Expired</small>}</td>
              <td>{amount(row.total)}</td><td><button className="quiet" onClick={() => setQuote(row)}>Open</button></td></tr>
          }
          if (tab === 'rates') {
            const row = item as Rate
            return <tr key={row.id}><td><strong>{row.name}</strong><small className="cell-meta">{row.phone}</small></td>
              <td>{amount(row.quoted_rate)}{row.quoted_on && <small className="cell-meta">{row.quoted_on}</small>}</td><td>{amount(row.freight_per_unit)}</td>
              <td>{amount(row.quote_landed)}</td><td>{amount(row.purchase_rate)}</td><td>{row.purchased_on ? formatDate(row.purchased_on) : '—'}</td><td>{amount(row.landed_cost)}</td></tr>
          }
          const row = item as Reorder
          if (isLow) return <tr key={row.id}><td><strong>{row.name}</strong><small className="cell-meta">{row.sku}</small></td><td>{row.category ?? '—'}</td>
            <td>{quantities.format(row.stock)}</td><td>{quantities.format(row.low_stock)}</td><td>{quantities.format(row.suggested ?? 0)} {row.unit}</td>
            <td>{can('reorders.create') && <button className="quiet" onClick={() => edit({ kind:'reorder',product:row })}>Reorder</button>}</td></tr>
          const pending = row.status === 'Pending'
          const approved = row.status === 'Approved'
          return <tr key={row.id}><td><strong>{row.name}</strong><small className="cell-meta">{row.category ?? row.sku}</small></td><td>{quantities.format(row.quantity!)} {row.unit}</td>
            <td>{quantities.format(row.stock)} / {quantities.format(row.low_stock)}</td><td>{row.vendor ?? '—'}{row.phone && <small className="cell-meta">{row.phone}</small>}</td>
            <td>{row.requested_by}{row.created_at && <small className="cell-meta">{formatDate(row.created_at)}</small>}</td><td><span className="badge">{row.status}</span></td>
            <td><div className="row-actions">
              {pending && can('reorders.edit') && <button className="quiet" onClick={() => edit({ kind:'reorder',row })}>Edit</button>}
              {pending && can('reorders.approve') && <button className="quiet" onClick={() => confirm({ operation:'reorder.status',id:row.id,status:'Approved',title:'Approve request?',message:'Approve the requested quantity for '+row.name+'.' })}>Approve</button>}
              {approved && can('reorders.approve') && can('purchases.create') && <button className="quiet" onClick={() => edit({ kind:'order',row })}>Create order</button>}
              {(pending || approved) && can('reorders.approve') && <button className="quiet danger" onClick={() => confirm({ operation:'reorder.status',id:row.id,status:'Cancelled',title:'Cancel reorder?',message:'This closes the request for '+row.name+'.' })}>Cancel</button>}
            </div></td></tr>
        })}
      </Table>}
      {(page>0 || (rows?.length ?? 0)>25) && <div className="pager"><span>Page {page+1}</span>
        <button className="secondary" disabled={!page} onClick={() => { setRows(undefined); setPage(page-1) }}>Previous</button>
        <button className="secondary" disabled={(rows?.length ?? 0)<=25} onClick={() => { setRows(undefined); setPage(page+1) }}>Next</button></div>}
    </section>}
    {editor?.kind === 'quote' && <DocumentEditor section="sales" quote busy={busy} submit={submit} close={() => setEditor(undefined)}/>}
    {editor && editor.kind !== 'quote' && <OperationsEditor editor={editor} comparisonProduct={product} assign={can('customers.approve')}
      busy={busy} submit={submit} close={() => setEditor(undefined)}/>}
    {quote && !action && <QuoteView quote={quote} close={() => setQuote(undefined)} confirm={confirm} can={can}/>}
    {action && <Modal title={action.title} busy={busy} close={() => setAction(undefined)}>
      <div className="modal-body"><p>{action.message}</p>{action.operation==='quotation.convert' && <WarehouseField label="Dispatch stock from" value={warehouse} select={setWarehouse}/>}
      {actionError && <div className="notice error" role="alert">{actionError}</div>}</div>
      <div className="modal-footer"><button className="secondary" disabled={busy} onClick={() => setAction(undefined)}>Back</button>
        <button className="primary" disabled={busy} onClick={() => submit(action.operation,{ id:action.id,status:action.status,...(warehouse && { warehouse_id:warehouse }) })
          .catch(err => setActionError(errorMessage(err)))}>{busy ? 'Saving…' : 'Confirm'}</button></div>
    </Modal>}
  </>
}

function Picker({ label,choice,selected,select }: { label: string; choice: string; selected?: Choice; select: (item: Choice) => void }) {
  const [open,setOpen] = useState(false)
  const [term,setTerm] = useState('')
  const [options,setOptions] = useState<Choice[]>()
  const [error,setError] = useState('')
  useEffect(() => {
    if (!open) return
    let current = true
    const timer = setTimeout(() => {
      rpc<Choice[]>('erp_operations_choices',{ choice,search_term:term })
        .then(result => { if (current) { setOptions(result); setError('') } })
        .catch(err => { if (current) setError(errorMessage(err)) })
    },175)
    return () => { current = false; clearTimeout(timer) }
  },[choice,term,open])
  return <div className="picker">
    <label>{label}<input placeholder={'Search ' + label.toLowerCase()} value={open ? term : selected?.name ?? ''}
      onFocus={() => { if (!open) { setTerm(''); setOptions(undefined); setOpen(true) } }}
      onChange={event => { setTerm(event.target.value); setOptions(undefined); setError('') }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false) }
        if (event.key === 'Enter' && open) {
          event.preventDefault()
          if (options?.length === 1) { select(options[0]); setOpen(false) }
        }
      }}/></label>
    {open && <div className="picker-results">{error ? <p role="alert">{error}</p> : !options ? <p role="status">Searching…</p> :
      options.length ? options.map(item => <button type="button" key={item.id} onClick={() => { select(item); setOpen(false) }}>
        <strong>{item.name}</strong>{(item.sku || item.phone) && <small>{item.sku || item.phone}</small>}</button>) : <p>No matching records.</p>}
      <button type="button" className="quiet" onClick={() => setOpen(false)}>Close search</button></div>}
  </div>
}

function OperationsEditor({ editor,comparisonProduct,assign,busy,submit,close }: {
  editor: Exclude<Editor,{ kind:'quote' }>; comparisonProduct?: Choice; assign: boolean; busy: boolean; submit: Submit; close: () => void
}) {
  const followup = editor.kind === 'followup' ? editor.row : undefined
  const reorder = editor.kind === 'reorder' || editor.kind === 'order' ? editor.row : undefined
  const initial = editor.kind === 'reorder' ? editor.product : undefined
  const [product,setProduct] = useState<Choice | undefined>(reorder?.product_id ? { ...reorder,id:reorder.product_id } : initial)
  const [customer,setCustomer] = useState<Choice | undefined>(followup && { id:followup.customer_id,name:followup.customer })
  const [employee,setEmployee] = useState<Choice | undefined>(followup && { id:followup.assigned_to,name:followup.assignee })
  const [vendor,setVendor] = useState<Choice | undefined>(reorder?.vendor_id && reorder.vendor ? { id:reorder.vendor_id,name:reorder.vendor } : undefined)
  const [error,setError] = useState('')
  const mode = editor.kind
  const title = mode === 'followup' ? followup ? 'Edit follow-up' : 'Add follow-up' : mode === 'rate' ? 'Record vendor quote' :
    mode === 'order' ? 'Create purchase order' : reorder ? 'Edit reorder request' : 'New reorder request'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const form = new FormData(event.currentTarget)
    const fields = Object.fromEntries(form)
    try {
      if (mode === 'followup') {
        if (!customer) throw new Error('Select a customer.')
        await submit(followup ? 'followup.update' : 'followup.create',{ ...fields,id:followup?.id,customer_id:customer.id,
          assigned_to:employee?.id,completed:form.has('completed') })
      } else if (mode === 'rate') {
        if (!vendor || !comparisonProduct) throw new Error('Select a vendor and product.')
        await submit('rate.create',{ ...fields,product_id:comparisonProduct.id,vendor_id:vendor.id })
      } else if (mode === 'order') {
        if (!vendor) throw new Error('Select a vendor.')
        await submit('reorder.order',{ ...fields,id:reorder?.id,vendor_id:vendor.id })
      } else {
        if (!product) throw new Error('Select a product.')
        await submit(reorder ? 'reorder.update' : 'reorder.create',{ ...fields,id:reorder?.id,product_id:product.id,vendor_id:vendor?.id })
      }
    } catch(err) { setError(errorMessage(err)) }
  }
  return <Modal title={title} close={close} busy={busy}>
    <form onSubmit={save}>
      <div className="modal-body">
        {mode === 'followup' ? <>
          <Picker label="Customer" choice="customers" selected={customer} select={setCustomer}/>
          {assign && <Picker label="Assign to employee" choice="employees" selected={employee} select={setEmployee}/>}
          {!followup && !employee && <p className="hint">Assigned to you by default.</p>}
          <div className="field-grid"><label>Follow-up date<input type="date" name="due_on" required defaultValue={followup?.due_on}/></label>
            <label>Stage<SearchableSelect name="stage" defaultValue={followup?.stage ?? stages[0]}>{stages.map(stage => <option key={stage}>{stage}</option>)}</SearchableSelect></label></div>
          <div className="field-grid"><label>Lead source<input name="source" maxLength={100} defaultValue={followup?.source}/></label>
            <label>Expected value (₹)<input name="expected_value" type="number" min="0" step=".01" required defaultValue={followup?.expected_value ?? '0'}/></label></div>
          <label>Contact notes<textarea name="notes" required maxLength={2000} rows={4} defaultValue={followup?.notes}/></label>
          {followup && <label className="checkbox"><input type="checkbox" name="completed" defaultChecked={followup.completed}/> Mark follow-up completed</label>}
        </> : <>
          {mode === 'rate' ? <p>{comparisonProduct?.name}</p> :
            reorder ? <p>{reorder.name}{mode === 'order' && ' · ' + quantities.format(reorder.quantity ?? 0) + ' ' + reorder.unit}</p> :
            <Picker label="Product" choice="products" selected={product} select={setProduct}/>}
          <Picker label={mode === 'reorder' ? 'Preferred vendor (optional)' : 'Vendor'} choice="vendors" selected={vendor} select={setVendor}/>
          {mode === 'reorder' ? <label>Requested quantity{product?.unit && ' (' + product.unit + ')'}<input name="quantity" type="number"
            min={product?.fractional ? '.001' : '1'} step={product?.fractional ? '.001' : '1'} defaultValue={reorder?.quantity ?? (initial as Reorder | undefined)?.suggested} required/></label> :
            <div className="field-grid"><label>{mode === 'rate' ? 'Quoted rate per unit (₹)' : 'Purchase rate per unit (₹)'}<input name="rate" required type="number" min="0" step=".01"/></label>
              {mode === 'rate' ? <label>Freight per unit (₹)<input name="freight" required defaultValue="0" type="number" min="0" step=".01"/></label> :
                <label>GST rate (%)<input name="gst_rate" required type="number" min="0" max="100" step=".01" defaultValue={reorder?.gst_rate ?? 0}/></label>}</div>}
        </>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
      <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : mode === 'order' ? 'Create purchase order' : 'Save record'}</button></div>
    </form>
  </Modal>
}

function QuoteView({ quote,close,confirm,can }: { quote: Quote; close: () => void; confirm: (action: Action) => void; can: (key: string) => boolean }) {
  const changeStatus = (status: string) => confirm({ operation:'quotation.status',id:quote.id,status,title:'Mark quotation '+status.toLowerCase()+'?',message:'Update '+quoteNumber(quote.number)+' for '+quote.customer_name+'.' })
  return <Modal title="Quotation" close={close} wide>
    <div className="modal-body"><article className="invoice-print">
      <div className="invoice-heading"><div><p>SR Build Tech</p><h2>Quotation {quoteNumber(quote.number)}</h2></div><div>{quote.status}</div></div>
      <div className="invoice-parties"><div><p>Prepared for</p><strong>{quote.customer_name}</strong></div><div><p>Valid through</p><strong>{quote.valid_through}</strong></div></div>
      <Table headers={['Item','Quantity','Unit rate','Discount','Taxable','GST']} empty={false}>
        {quote.lines.map(line => <tr key={line.product_id}><td>{line.name}</td><td>{quantities.format(line.quantity)} {line.unit}</td>
          <td>{amount(line.expected_rate)}</td><td>{line.discount}%</td><td>{amount(line.taxable)}</td><td>{amount(line.gst)}</td></tr>)}
      </Table>
      <dl className="totals"><div><dt>Subtotal</dt><dd>{amount(quote.subtotal)}</dd></div>
        <div className="gst-total"><dt>GST</dt><dd>{amount(quote.gst)}</dd></div>
        <div className="grand-total"><dt>Grand total</dt><dd>{amount(quote.total)}</dd></div></dl>
    </article></div>
    <div className="modal-footer">
      {can('sales.print') && <button className="secondary" onClick={() => window.print()}><Printer size={17}/> Print quote</button>}
      {can('sales.edit') && ['Draft','Sent'].includes(quote.status) && <button className="secondary danger" onClick={() => changeStatus('Declined')}>Mark declined</button>}
      {can('sales.edit') && !quote.expired && quote.status === 'Draft' && <button className="primary" onClick={() => changeStatus('Sent')}>Mark sent</button>}
      {can('sales.edit') && !quote.expired && quote.status === 'Sent' && <button className="primary" onClick={() => changeStatus('Accepted')}>Mark accepted</button>}
      {can('sales.create') && !quote.expired && quote.status === 'Accepted' && <button className="primary" onClick={() => confirm({ operation:'quotation.convert',id:quote.id,
        title:'Post invoice?',message:'Convert this accepted quotation and deduct its items from stock.' })}>Convert to invoice</button>}
    </div>
  </Modal>
}
