import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Download, Plus, Search } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { DeliveryProofs } from './delivery-proofs'
import { SearchableSelect, Modal, Table } from './controls'
import { useWarehouses, WarehouseSelect } from './fulfil-fields'
import { formatDate, money, quantities } from './trade-model'
import { readExportPages, workbookRecordCode, writeWorkbook, type Column } from './workbook'

export type FulfilTab = 'staff' | 'delivery' | 'warehouse'
type Section = FulfilTab | 'warehouse_stock' | 'transfers' | 'attendance' | 'leaves' | 'payroll' | 'staff_activity' | 'staff_performance'
type Row = {
  expense_id?: string
  id: string; name?: string; code?: string; designation?: string; phone?: string; alternate_phone?: string; email?: string; address?: string;
  emergency_contact?: string; joined_on?: string; active?: boolean; portal_email?: string; portal_role?: string; portal_active?: boolean; portal_user?: string
  number?: number; status?: string; customer?: string; invoice?: string; product_name?: string; unit?: string; fractional?: boolean; quantity?: number;
  delivered?: number; scheduled_on?: string; driver?: string; driver_phone?: string; vehicle?: string; proof?: string; transport?: number; loading?: number
  main?: boolean; products?: number; sku?: string; value?: number; origin?: string; destination?: string; created_at?: string
  work_date?: string; notes?: string; starts_on?: string; ends_on?: string; reason?: string; booked_on?: string; kind?: string; amount?: number; reference?: string; action?: string
}
type Choice = { id: string; name: string; invoice?: string; customer?: string; sku?: string; unit?: string; fractional?: boolean; address?: string; available?: number }
type Editor = {
  operation: string; title: string; row?: Row; fields?: Record<string,unknown>; question?: string;
}
const titles: Record<Section,string> = {
  staff:'HR & staff',delivery:'Delivery',warehouse:'Warehouses',warehouse_stock:'Warehouse stock',transfers:'Stock transfers',
  attendance:'Attendance',leaves:'Leave requests',payroll:'Salary & advances',staff_activity:'Portal activity',staff_performance:'Sales & collections',
}
const dateToday = () => new Intl.DateTimeFormat('en-CA',{ timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date())
function quantity(value?: number, unit?: string) { return value === undefined ? '—' : quantities.format(value) + (unit ? ' ' + unit : '') }
function currency(value?: number) { return value === undefined ? '—' : money.format(value) }
function shipment(number?: number) { return 'DL-' + String(number).padStart(5,'0') }
const descriptions = {
  staff:'Manage employee records, attendance, leave, and salary history.',
  delivery:'Schedule deliveries and track quantities through dispatch and proof of delivery.',
  warehouse:'See stock by location and record transfers between warehouses.',
}
const headers: Record<Section,string[]> = {
  staff:['Employee','Designation','Contact','Joined','Employment','Portal account','Actions'],
  delivery:['Delivery','Customer and material','Scheduled','Delivered','Status','Actions'],
  warehouse:['Warehouse','Address','Products in stock','Actions'],
  warehouse_stock:['Product','Quantity','Stock value'],
  transfers:['When','Product','From','To','Quantity'],
  attendance:['Date','Status','Notes'],
  leaves:['From','Through','Reason','Status','Actions'],
  payroll:['Date','Type','Amount','Reference','Ledger'],
  staff_activity:['When','Event'],
  staff_performance:['Metric','Entries','Total'],
}
const staffExportColumns = {
  attendance: [{key:'work_date',label:'Date'},{key:'status',label:'Status'},{key:'notes',label:'Notes'}],
  leaves: [{key:'starts_on',label:'From'},{key:'ends_on',label:'Through'},{key:'reason',label:'Reason'},{key:'status',label:'Status'}],
  payroll: [{key:'booked_on',label:'Date'},{key:'kind',label:'Type'},{key:'amount',label:'Amount (INR)'},
    {key:'reference',label:'Reference'},{key:'ledger',label:'Ledger'}],
} satisfies Record<string, Column[]>
export function Fulfilment({ tab,access,initialSearch = '',importAction }: { tab: FulfilTab; access: Access; initialSearch?: string; importAction?: ReactNode }) {
  const can = (key: string) => access.permissions.includes(key)
  const [section,setSection] = useState<Section>(tab)
  const [parent,setParent] = useState<Row>()
  const [detail,setDetail] = useState<Row>()
  const [editor,setEditor] = useState<Editor>()
  const [rows,setRows] = useState<Row[]>()
  const [query,setQuery] = useState(initialSearch)
  const [page,setPage] = useState(0)
  const [revision,setRevision] = useState(0)
  const [error,setError] = useState('')
  const [exportError,setExportError] = useState('')
  const [exporting,setExporting] = useState(false)
  const [notice,setNotice] = useState('')
  const { locations } = useWarehouses(tab==='warehouse',revision)
  const readable = section === 'delivery' ? can('delivery.view') : tab === 'staff' ? can('hr.view') && (section !== 'payroll' || can('hr.manage_payments'))
    && (section !== 'staff_activity' || can('access.view_audit')) && (section !== 'staff_performance' || can('sales.view') || can('payments.view')) : can('inventory.view')
  const isDetail = section !== tab && section !== 'transfers'
  const search = !['attendance','leaves','payroll','staff_activity','staff_performance'].includes(section)

  useEffect(() => {
    if (!readable) return
    let current = true
    const timer = setTimeout(() => {
      rpc<Row[]>('erp_fulfil_read',{ section,record_id:parent?.id ?? null,page_number:page,search_term:query })
        .then(data => { if (current) { setRows(data); setError('') } })
        .catch(err => { if (current) { setRows(undefined); setError(errorMessage(err)) } })
    },150)
    return () => { clearTimeout(timer); current = false }
  },[section,parent?.id,page,query,readable,revision])

  function go(next: Section,row?: Row) {
    if (next === section && row?.id === parent?.id && page === 0 && !query) return
    setSection(next); setRows(undefined); setParent(row); setPage(0); setQuery(''); setError(''); setExportError('')
  }
  const staffExport = section==='attendance' || section==='leaves' || section==='payroll' ? section : undefined
  const canExportStaff = readable && staffExport && parent && ['hr.export','excel.view','excel.export'].every(can)
  async function exportStaff(dataset: keyof typeof staffExportColumns, employee: Row) {
    setExporting(true);setExportError('')
    try {
      const records = await readExportPages(page_number=>rpc<Row[]>('erp_fulfil_read',{
        section:dataset,record_id:employee.id,page_number,
      }))
      const columns = [{key:'record_code',label:'Record code'},{key:'employee_code',label:'Employee code'},
        {key:'employee',label:'Employee'},...staffExportColumns[dataset]]
      const rows = await Promise.all(records.map(async ({ id, expense_id, ...row })=>({
        ...row, ledger:expense_id?'Expense recorded':null,
        record_code:await workbookRecordCode(dataset,id),employee_code:employee.code ?? '',employee:employee.name ?? '',
      })))
      await writeWorkbook('sr-build-tech-'+dataset,columns,rows,titles[dataset]+' · '+employee.name)
    } catch(err) {setExportError(errorMessage(err))}
    finally {setExporting(false)}
  }
  function open(operation: string,title: string,row?: Row,fields?: Record<string,unknown>,question?: string) {
    setEditor({ operation,title,row,fields,question })
  }
  const rowButtons = (row: Row) => {
    if (section === 'staff') return <div className="row-actions">
      <button className="quiet" onClick={() => setDetail(row)}>Open</button>
      {can('hr.edit') && <button className="quiet" onClick={() => open('staff.update','Edit staff record',row)}>Edit</button>}
      {can('hr.archive') && row.active && <button className="quiet danger" onClick={() => open('staff.archive','Deactivate staff record?',row,{},'Deactivate the HR record for '+row.name+'? Portal access is managed separately.')}>Deactivate</button>}
    </div>
    if (section === 'warehouse') return <button className="quiet" onClick={() => go('warehouse_stock',row)}>View stock</button>
    if (section === 'leaves' && row.status==='Pending' && can('hr.approve')) return <div className="row-actions">
      {['Approved','Declined'].map(status => <button key={status} className="quiet" onClick={() => open('leave.decide',status==='Approved'?'Approve leave?':'Decline leave?',row,{ status },row.starts_on+' through '+row.ends_on)}>{status==='Approved'?'Approve':'Decline'}</button>)}</div>
    if (section === 'delivery') return <div className="row-actions">
      <button className="quiet" onClick={() => setDetail(row)}>Open</button>
      {can('delivery.edit') && ['Pending','Preparing','Dispatched','Partially delivered'].includes(row.status ?? '') &&
        <button className="quiet" onClick={() => open('delivery.update','Update delivery',row)}>Update</button>}
      {can('delivery.archive') && !row.delivered && ['Pending','Preparing','Dispatched'].includes(row.status ?? '') &&
        <button className="quiet danger" onClick={() => open('delivery.cancel','Cancel delivery?',row,{},'Release the allocated quantity for '+shipment(row.number)+'.')}>Cancel</button>}
    </div>
    return '—'
  }
  function cells(row: Row): ReactNode[] {
    switch (section) {
      case 'staff': return [<><strong>{row.name}</strong><small className="cell-meta">{row.code}</small></>,row.designation || '—',row.phone || row.email || '—',row.joined_on,
        <span className={'badge '+(row.active?'green':'')}>{row.active?'Active':'Inactive'}</span>,row.portal_email ? row.portal_role+(row.portal_active?'':' (suspended)') : 'Unlinked',rowButtons(row)]
      case 'attendance': return [row.work_date,row.status,<span className="wrap-notes">{row.notes || '—'}</span>]
      case 'leaves': return [row.starts_on,row.ends_on,<span className="wrap-notes">{row.reason}</span>,row.status,rowButtons(row)]
      case 'payroll': return [row.booked_on,row.kind,currency(row.amount),row.reference,row.expense_id ? 'Expense recorded' : '—']
      case 'staff_activity': return [formatDate(row.created_at!),row.action?.replaceAll('.',' · ').replaceAll('_',' ')]
      case 'staff_performance': return [row.name,row.products,currency(row.amount)]
      case 'delivery': return [<><strong>{shipment(row.number)}</strong><small className="cell-meta">{row.invoice}</small></>,
        <>{row.customer}<small className="cell-meta">{row.product_name}</small></>,row.scheduled_on,quantity(row.delivered)+' / '+quantity(row.quantity,row.unit),
        <span className={'badge '+(row.status==='Delivered'?'green':'')}>{row.status}</span>,rowButtons(row)]
      case 'warehouse': return [<><strong>{row.name}</strong>{row.main && <small className="cell-meta">Default location</small>}</>,row.address || '—',row.products,rowButtons(row)]
      case 'warehouse_stock': return [<><strong>{row.name}</strong><small className="cell-meta">{row.sku}</small></>,quantity(row.quantity,row.unit),currency(row.value)]
      case 'transfers': return [formatDate(row.created_at!),row.name,row.origin,row.destination,quantity(row.quantity,row.unit)]
    }
  }
  const showValue = section!=='warehouse_stock' || can('inventory.view_purchase_prices')
  return <>
    <div className="page-heading"><div><h1>{titles[tab]}</h1><p>{descriptions[tab]}</p></div><div className="row-actions">
      {tab==='staff' && section==='staff' && importAction}
      {tab==='staff' && section==='staff' && can('hr.create') && <button className="primary" onClick={() => open('staff.create','Add staff record')}><Plus size={17}/> Add staff</button>}
      {tab==='delivery' && can('delivery.create') && <button className="primary" onClick={() => open('delivery.create','Schedule delivery')}><Plus size={17}/> Schedule delivery</button>}
      {tab==='warehouse' && can('inventory.edit') && locations.length>1 && <button className="secondary" onClick={() => open('warehouse.transfer','Transfer stock')}>Transfer stock</button>}
      {tab==='warehouse' && can('inventory.create') && <button className="primary" onClick={() => open('warehouse.create','Add warehouse')}><Plus size={17}/> Add warehouse</button>}
    </div></div>
    {notice && <div className="notice" role="status">{notice}</div>}
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={() => setRevision(value=>value+1)}>Retry</button></div>}
    {exportError && <div className="notice error" role="alert">{exportError}</div>}
    {tab==='warehouse' && <div className="finance-tabs">
      <button className={section==='warehouse'?'primary':'secondary'} onClick={() => go('warehouse')}>Locations</button>
      <button className={section==='transfers'?'primary':'secondary'} onClick={() => go('transfers')}>Transfer history</button>
    </div>}
    {isDetail && <div className="finance-tabs">
      <button className="secondary" onClick={() => go(tab)}>{tab==='staff'?'Back to staff':'Back to locations'}</button>
      {tab==='staff' && (['attendance','leaves',...(can('hr.manage_payments')?['payroll']:[]),
        ...(parent?.portal_user && (can('sales.view') || can('payments.view'))?['staff_performance']:[]),
        ...(parent?.portal_user && can('access.view_audit')?['staff_activity']:[])] as Section[]).map(key =>
        <button key={key} className={section===key?'primary':'secondary'} onClick={() => go(key,parent)}>{titles[key]}</button>)}
    </div>}
    {readable && <section className="panel">
      <div className="panel-head"><h2>{parent ? parent.name + ' · ' + titles[section] : titles[section]}</h2><div className="row-actions fulfil-actions">
        {canExportStaff && <button className="secondary" disabled={exporting || !rows} onClick={() => exportStaff(staffExport,parent)}>
          <Download size={16}/>{exporting?'Preparing Excel…':'Download Excel'}</button>}
        {section==='attendance' && can('hr.edit') && parent?.active && <button className="secondary" onClick={() => open('attendance.save','Record attendance',undefined,{staff_id:parent.id})}>Record attendance</button>}
        {section==='leaves' && can('hr.create') && parent?.active && <button className="secondary" onClick={() => open('leave.create','Request leave',undefined,{staff_id:parent.id})}>Add leave</button>}
        {section==='payroll' && can('hr.manage_payments') && parent?.active && <button className="secondary" onClick={() => open('payroll.create','Record salary or advance',undefined,{staff_id:parent.id})}>Record payment</button>}
        {search && <label className="search"><Search size={17}/><input value={query} aria-label={'Search '+titles[section].toLowerCase()} placeholder="Search…" onChange={event=>{ setRows(undefined);setPage(0);setQuery(event.target.value) }}/></label>}
      </div></div>
      {!rows && !error && <div className="empty" role="status">Loading records…</div>}
      {rows && <Table headers={showValue?headers[section]:headers[section].slice(0,-1)} empty={!rows.length && 'No matching records.'}>
        {rows.slice(0,25).map(row=><tr key={row.id}>{cells(row).slice(0,showValue?undefined:-1).map((cell,index)=><td key={index}>{cell}</td>)}</tr>)}
      </Table>}
      {(page>0 || (rows?.length ?? 0)>25) && <div className="pager"><span>Page {page+1}</span>
        <button className="secondary" disabled={!page} onClick={() => { setRows(undefined);setPage(page-1) }}>Previous</button>
        <button className="secondary" disabled={(rows?.length ?? 0)<=25} onClick={() => { setRows(undefined);setPage(page+1) }}>Next</button>
      </div>}
    </section>}
    {detail && !editor && <Modal title={tab==='staff'?detail.name!:shipment(detail.number)} close={()=>setDetail(undefined)}>
      <div className="modal-body">{tab==='staff' ? <>
        <dl className="details-list"><div><dt>Employee code</dt><dd>{detail.code}</dd></div><div><dt>Designation</dt><dd>{detail.designation || '—'}</dd></div>
          <div><dt>Phone</dt><dd>{detail.phone || '—'}</dd></div><div><dt>Alternate phone</dt><dd>{detail.alternate_phone || '—'}</dd></div>
          <div><dt>Email</dt><dd>{detail.email || '—'}</dd></div><div><dt>Address</dt><dd>{detail.address || '—'}</dd></div>
          <div><dt>Emergency contact</dt><dd>{detail.emergency_contact || '—'}</dd></div><div><dt>Portal account</dt><dd>{detail.portal_email || 'Unlinked'}</dd></div></dl>
      </> : <dl className="details-list"><div><dt>Invoice</dt><dd>{detail.invoice}</dd></div><div><dt>Delivery address</dt><dd>{detail.address}</dd></div>
        <div><dt>Vehicle</dt><dd>{detail.vehicle || '—'}</dd></div><div><dt>Driver</dt><dd>{detail.driver || '—'}</dd></div>
        <div><dt>Driver phone</dt><dd>{detail.driver_phone || '—'}</dd></div><div><dt>Transport charge</dt><dd>{currency(detail.transport)}</dd></div>
        <div><dt>Loading charge</dt><dd>{currency(detail.loading)}</dd></div><div><dt>Proof of delivery</dt><dd>{detail.proof || '—'}</dd></div></dl>}
        {tab==='delivery' && ['Delivered','Partially delivered'].includes(detail.status ?? '') &&
          <DeliveryProofs key={detail.id} delivery={detail.id} editable={can('delivery.edit')}/>}</div>
      <div className="modal-footer">{tab==='staff' && <>
        {can('hr.edit') && can('access.manage_users') && <button className="secondary" onClick={() => open('staff.link','Link existing portal account',detail)}>Link account</button>}
        {detail.portal_user && can('hr.edit') && can('access.manage_users') && <button className="quiet danger" onClick={() => open('staff.link','Unlink portal account?',detail,{},'Remove the HR link without changing the account’s access.')}>Unlink</button>}
        <button className="primary" onClick={() => {go('attendance',detail);setDetail(undefined)}}>Staff records</button>
      </>}</div>
    </Modal>}
    {editor && <FulfilEditor mayPostExpense={can('expenses.create')} editor={editor} locations={locations} done={() => {
      setEditor(undefined);setDetail(undefined);setRevision(value=>value+1);setNotice('Changes saved.')
    }} close={()=>setEditor(undefined)}/>}
  </>
}

export function SearchChoice({ label,choice,value,select,lookup='erp_fulfil_choices' }: { label: string; choice?: string; value?: Choice; select: (record: Choice)=>void;lookup?:string }) {
  const [open,setOpen] = useState(false)
  const [term,setTerm] = useState('')
  const [rows,setRows] = useState<Choice[]>()
  const [error,setError] = useState('')
  useEffect(()=>{
    if (!open) return
    let current = true
    const timer = setTimeout(()=>{
      rpc<Choice[]>(lookup,{...(choice&&{choice}),search_term:term}).then(result => {
        if (current) { setRows(result);setError('') }
      }).catch(err=>{ if (current) setError(errorMessage(err)) })
    },150)
    return()=>{clearTimeout(timer);current=false}
  },[open,term,choice,lookup])
  function choose(row: Choice) {select(row);setOpen(false)}
  const available = rows?.filter(row=>row.available===undefined || row.available>0)
  return <div className="picker"><label>{label}<input placeholder={'Search '+label.toLowerCase()} value={open?term:value?.name ?? ''}
    onChange={event=>{setTerm(event.target.value);setRows(undefined)}} onFocus={()=>{if (!open) {setTerm('');setOpen(true);setRows(undefined)}}}
    onKeyDown={event=>{
      if (open && event.key==='Enter') {event.preventDefault();if(available?.length===1)choose(available[0])}
      if (open && event.key==='Escape') {event.preventDefault();event.stopPropagation();setOpen(false)}
    }}/></label>
    {open && <div className="picker-results">{error ? <p role="alert">{error}</p> : !available ? <p role="status">Loading choices…</p> :
      available.length ? available.map(row=><button type="button" key={row.id} onClick={()=>choose(row)}><strong>{row.name}</strong>
        {(row.sku || row.invoice) && <small>{row.invoice ? row.invoice+' · '+row.customer+' · '+quantity(row.available,row.unit)+' unallocated' : row.sku}</small>}</button>) : <p>No matching records.</p>}
      <button type="button" className="quiet" onClick={()=>setOpen(false)}>Close search</button>
    </div>}
  </div>
}

function FulfilEditor({ editor,locations,close,done,mayPostExpense }: {
  editor: Editor; mayPostExpense: boolean; locations: ReturnType<typeof useWarehouses>['locations']; close: ()=>void; done: ()=>void
}) {
  const [payrollKind, setPayrollKind] = useState('Salary')
  const [selection,setSelection] = useState<Choice>()
  const [address,setAddress] = useState('')
  const [status,setStatus] = useState(editor.row?.status==='Pending'?'Preparing':editor.row?.status==='Preparing'?'Dispatched':'Delivered')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const request=useRef<{ input:string;key:string } | null>(null)
  const { row,operation } = editor
  const received = operation==='delivery.update' && ['Dispatched','Partially delivered'].includes(row?.status ?? '')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const payload: Record<string,unknown> = { id:row?.id,...editor.fields,...Object.fromEntries(new FormData(event.currentTarget)) }
    if (operation==='delivery.create') payload.invoice_line_id=selection?.id
    if (operation==='warehouse.transfer') payload.product_id=selection?.id
    if (operation==='staff.link') payload.portal_user=selection?.id
    if (['warehouse.transfer','delivery.create'].includes(operation) && !selection || operation==='staff.link' && !editor.question && !selection) {
      setError('Select a record before saving.');return
    }
    const input=JSON.stringify(payload)
    if (request.current?.input!==input) request.current={input,key:crypto.randomUUID()}
    setBusy(true)
    try {
      if (operation==='payroll.create' && payload.expense_method) {
        await rpc('erp_salary_with_expense', { payload, request_id: request.current.key })
      } else {
        await rpc('erp_fulfil_change', { operation, payload, request_id: request.current.key })
      }
      done()
    }
    catch(err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }
  const staff = operation==='staff.create' || operation==='staff.update'
  return <Modal title={editor.title} close={close} busy={busy}>
    <form onSubmit={save}>
      <div className="modal-body">
        {editor.question && <p>{editor.question}</p>}
        {staff && <>
          <div className="field-grid"><label>Employee code<input name="code" required maxLength={40} defaultValue={row?.code}/></label>
            <label>Full name<input name="name" required maxLength={150} defaultValue={row?.name}/></label></div>
          <div className="field-grid"><label>Designation<input name="designation" maxLength={100} defaultValue={row?.designation}/></label>
            <label>Joining date<input name="joined_on" type="date" required defaultValue={row?.joined_on}/></label></div>
          <div className="field-grid"><label>Phone<input name="phone" type="tel" maxLength={50} defaultValue={row?.phone}/></label>
            <label>Alternate phone<input name="alternate_phone" type="tel" maxLength={50} defaultValue={row?.alternate_phone}/></label></div>
          <label>Email<input name="email" type="email" maxLength={254} defaultValue={row?.email}/></label>
          <label>Address<textarea name="address" maxLength={600} rows={2} defaultValue={row?.address}/></label>
          <label>Emergency contact<input name="emergency_contact" maxLength={150} defaultValue={row?.emergency_contact}/></label>
          {!row && <p className="hint">Create or invite portal users separately in Members.</p>}
        </>}
        {operation==='staff.link' && !editor.question && <SearchChoice label="Existing portal account" choice="portal_members" value={selection} select={setSelection}/>}
        {operation==='attendance.save' && <>
          <div className="field-grid"><label>Work date<input name="work_date" type="date" max={dateToday()} defaultValue={dateToday()} required/></label>
            <label>Attendance status<SearchableSelect name="status">{['Present','Absent','Half day','On leave'].map(item=><option key={item}>{item}</option>)}</SearchableSelect></label></div>
          <label>Notes<textarea name="notes" maxLength={500} rows={3}/></label>
        </>}
        {operation==='leave.create' && <>
          <div className="field-grid"><label>From<input name="starts_on" type="date" required/></label><label>Through<input name="ends_on" type="date" required/></label></div>
          <label>Reason<textarea name="reason" maxLength={500} rows={3} required/></label>
        </>}
        {operation==='payroll.create' && <>
          <div className="field-grid"><label>Entry type<SearchableSelect name="kind" value={payrollKind} onChange={event => setPayrollKind(event.target.value)}><option>Salary</option><option>Advance</option></SearchableSelect></label>
            <label>Amount (₹)<input name="amount" type="number" required min=".01" step=".01"/></label></div>
          <label>Booking date<input name="booked_on" type="date" required defaultValue={dateToday()} max={dateToday()}/></label>
          <label>Payment reference<input name="reference" maxLength={150} required/></label>
          {mayPostExpense && payrollKind==='Salary' && <label>Post a payroll expense with this payment
            <SearchableSelect name="expense_method" defaultValue="">
              <option value="">Record in staff history only</option><option value="cash">Cash</option>
              <option value="upi">UPI</option><option value="bank_transfer">Bank transfer</option>
              <option value="credit_card">Credit card</option><option value="debit_card">Debit card</option>
            </SearchableSelect>
          </label>}
        </>}
        {operation==='warehouse.create' && <><label>Warehouse name<input required name="name" maxLength={100}/></label><label>Address<textarea name="address" maxLength={600} rows={3}/></label></>}
        {operation==='warehouse.transfer' && <>
          <SearchChoice label="Product" choice="products" value={selection} select={setSelection}/>
          <div className="field-grid"><WarehouseSelect label="From warehouse" name="from_warehouse" locations={locations}/>
            <WarehouseSelect label="To warehouse" name="to_warehouse" locations={locations}/></div>
          <label>Transfer quantity{selection?.unit && ' ('+selection.unit+')'}<input name="quantity" type="number" required min={selection?.fractional?'.001':'1'} step={selection?.fractional?'.001':'1'}/></label>
        </>}
        {operation==='delivery.create' && <>
          <SearchChoice label="Invoice item" choice="invoice_lines" value={selection} select={item=>{setSelection(item);setAddress(item.address ?? '')}}/>
          <div className="field-grid"><label>Quantity{selection?.unit && ' ('+selection.unit+')'}<input name="quantity" type="number" min={selection?.fractional?'.001':'1'}
            step={selection?.fractional?'.001':'1'} max={selection?.available} required/></label><label>Scheduled date<input name="scheduled_on" type="date" required/></label></div>
          <label>Delivery address<textarea value={address} onChange={event=>setAddress(event.target.value)} name="address" maxLength={600} rows={3} required/></label>
          <div className="field-grid"><label>Transport charge (₹)<input name="transport" defaultValue="0" type="number" min="0" step=".01" required/></label>
            <label>Loading charge (₹)<input name="loading" defaultValue="0" type="number" min="0" step=".01" required/></label></div>
        </>}
        {(operation==='delivery.create'||operation==='delivery.update') && <>
          <div className="field-grid"><label>Vehicle number<input name="vehicle" maxLength={40} defaultValue={row?.vehicle}/></label>
            <label>Driver<input name="driver" maxLength={100} defaultValue={row?.driver}/></label></div>
          <label>Driver phone<input name="driver_phone" type="tel" maxLength={50} defaultValue={row?.driver_phone}/></label>
        </>}
        {operation==='delivery.update' && <>
          <label>New status<SearchableSelect name="status" value={status} onChange={event=>setStatus(event.target.value)}>
            {(received?['Partially delivered','Delivered']:[status]).map(item=><option key={item}>{item}</option>)}</SearchableSelect></label>
          {received && <><label>Cumulative delivered quantity<input key={status} name="delivered" type="number" min={row?.fractional?'.001':'1'}
            step={row?.fractional?'.001':'1'} max={row?.quantity} defaultValue={status==='Delivered'?row?.quantity:undefined} required/></label>
            <label>Proof of delivery reference<textarea name="proof" maxLength={600} rows={3} placeholder="e.g. Signed receipt number" required/></label></>}
        </>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div><div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Back</button>
        <button className="primary" disabled={busy}>{busy?'Saving…':editor.question?'Confirm':'Save record'}</button></div>
    </form>
  </Modal>
}
