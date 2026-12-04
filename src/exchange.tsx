import { useRef, useState } from 'react'
import { Download, FileSpreadsheet, Upload } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { SearchableSelect, Table } from './controls'
import { ExcelLookup } from './excel-lookup'
import { type Column, type ExportRow, writeCsv, writeWorkbook } from './workbook'

import { canImport, fieldLabel as label, importFieldLabel, importKeys, imports, mapImportSheet, type ImportBatch, type ImportKey } from './import-workbook'

const exports = {
  categories:['inventory','Categories','name'],
  inventory:['inventory','Inventory','sku name category hsn_sac unit fractional stock low_stock sale_rate gst_rate max_discount average_cost'],
  customers:['customers','Customers','name phone address gstin'],
  vendors:['vendors','Vendors','name contact_person phone email address gstin supplied_skus'],
  staff:['hr','Staff','code name designation phone alternate_phone email address emergency_contact joined_on active'],
  sales:['sales','Invoices','number party total created_at'],
  quotations:['sales','Quotations','number customer_name status valid_through subtotal gst total'],
  purchases:['purchases','Purchases','number party vendor_reference status total created_at'],
  supplier_returns:['purchases','Supplier returns','number purchase_number supplier_reference party warehouse reason taxable gst total refund refund_method refund_reference reversal_number reversed_at reversal_reason refund_reversal_method refund_reversal_reference created_at'],
  purchase_history:['purchases','Historical purchases','vendor reference invoice_date sku product_name quantity unit rate gst freight_loading total'],
  payments:['payments','Payments','entry_number document party kind method amount booked_on memo reversed refund_entry refund_reversal'],
  expenses:['expenses','Expenses','entry_number category method amount booked_on memo reversed'],
  reorders:['reorders','Reorders','sku name category vendor phone quantity unit stock low_stock status created_at'],
  delivery:['delivery','Deliveries','number invoice customer product_name quantity delivered unit status scheduled_on address vehicle driver driver_phone transport loading proof'],
  warehouse:['inventory','Warehouses','name address main products'],
  reports:['reports','Financial report','metric amount'],
  followups:['customers','Customer follow-ups','customer stage due_on completed source expected_value assignee notes'],
  customer_returns:['sales','Customer credit notes','number invoice_ref party reason taxable cgst sgst igst round_off total refund refund_method created_at'],
  stock_adjustments:['inventory','Stock adjustments','sku product_name warehouse unit before_quantity counted_quantity delta reason_kind reason created_at'],
  transfers:['inventory','Stock transfers','name origin destination quantity unit created_at'],
  receivables:['payments','Customer receivables','number party total paid due'],
  payables:['payments','Vendor payables','number party total paid due'],
  cash_accounts:['payments','Cash and bank accounts','name kind opening_date opening_balance closed_through balance'],
} as const
type ExportKey = keyof typeof exports
const datedDatasets: ExportKey[] = ['sales','purchases','quotations','payments','expenses','delivery','reorders','reports','purchase_history','supplier_returns','followups','customer_returns','stock_adjustments','transfers']
const cutoverHints: Partial<Record<ImportKey,string>> = {
  purchase_history:'One row per vendor invoice and SKU. GST and freight are line amounts. This records purchase history without receiving stock.',
  opening_receivables:'Enter the unpaid amount per legacy invoice on the cutover date. Use the exact customer name.',
  opening_payables:'Enter the unpaid amount per legacy bill on the cutover date. Use the exact vendor name.',
}
type Preview = { rows: { row: number; key: string | null; status: string; message: string }[]; errors: number; saved: boolean; stale:boolean; preview_token:string }

export function Exchange({access,initialDataset,viewRecords}: {
  access: Access; initialDataset?: ImportKey; viewRecords: (dataset: ImportKey) => void
}) {
  const can = (key: string) => access.permissions.includes(key)
  const availableImports = importKeys.filter(key => canImport(access,key))
  const availableExports = (Object.keys(exports) as ExportKey[]).filter(key=>can('excel.export') && can(exports[key][0]+'.view') && can(exports[key][0]+'.export'))
  const [direction,setDirection] = useState<'import'|'export'|'compare'>(availableImports.length?'import':availableExports.length?'export':'compare')

  return <>
    <div className="page-heading"><div><h1>Import & export</h1><p>Import records, download permitted data, or compare Excel worksheets.</p></div></div>
    <div className="finance-tabs" aria-label="Data tools">
      {availableImports.length>0 && <button className={direction==='import'?'primary':'secondary'} aria-pressed={direction==='import'} onClick={()=>setDirection('import')}>Import records</button>}
      {availableExports.length>0 && <button className={direction==='export'?'primary':'secondary'} aria-pressed={direction==='export'} onClick={()=>setDirection('export')}>Export records</button>}
      <button className={direction==='compare'?'primary':'secondary'} aria-pressed={direction==='compare'} onClick={()=>setDirection('compare')}>Compare workbooks</button>
    </div>
    {direction==='import' && availableImports.length>0 && <ImportForm available={availableImports} access={access} initialDataset={initialDataset} viewRecords={viewRecords}/>}
    {direction==='export' && availableExports.length>0 && <ExportForm available={availableExports} access={access}/>}
    {direction==='compare' && <ExcelLookup canExport={can('excel.export')}/>}
  </>
}

function ImportForm({available,access,initialDataset,viewRecords}: {
  available: ImportKey[]; access: Access; initialDataset?: ImportKey; viewRecords: (dataset: ImportKey) => void
}) {
  const [selected,setSelected] = useState(initialDataset ?? available[0])
  const dataset = available.includes(selected) ? selected : available[0]
  const source = imports[dataset]
  const [mode,setMode] = useState('new')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [preview,setPreview] = useState<Preview>()
  const [uploaded,setUploaded] = useState<ImportBatch & { name:string }>()
  const request=useRef<string | undefined>(undefined)
  const fileInput=useRef<HTMLInputElement>(null)
  const fields = source.fields.split(' ').filter(key => (
    dataset!=='inventory' || canImport(access,'opening_stock') || !['opening_quantity','opening_cost','warehouse'].includes(key)
  ))
  const required = source.required.split(' ')

  function clearReview() {
    setPreview(undefined);setUploaded(undefined);setError('');request.current=undefined
    if (fileInput.current) fileInput.current.value=''
  }

  async function validate(upload: NonNullable<typeof uploaded>, dryRun: boolean, key: string) {
    const result = await rpc<Preview>('erp_exchange_import',{ dataset,mode,rows:upload.rows,dry_run:dryRun,request_id:key,preview_token:dryRun?null:preview?.preview_token })
    setPreview(result)
  }

  async function readFile(file: File) {
    setBusy(true);setPreview(undefined);setUploaded(undefined);setError('')
    try {
      if (!file.name.toLowerCase().endsWith('.xlsx') || file.size>2_000_000) throw new Error('Choose an .xlsx workbook smaller than 2 MB.')
      const { readSheet } = await import('read-excel-file/browser')
      const sheet = await readSheet(file,1)
      const batch = { name:file.name, ...mapImportSheet(dataset,sheet) }
      if (dataset==='inventory' && !canImport(access,'opening_stock') &&
        batch.rows.some(row => row.opening_quantity != null || row.opening_cost != null || row.warehouse != null)) {
        throw new Error('Your role needs Inventory Edit and View purchase prices to import opening stock.')
      }
      request.current=crypto.randomUUID()
      setUploaded(batch)
      await validate(batch,true,request.current)
    } catch(err) {setError(errorMessage(err))}
    finally {setBusy(false)}
  }

  async function confirm() {
    if (!uploaded || !request.current) return
    setBusy(true);setError('')
    try {await validate(uploaded,false,request.current)}
    catch(err) {setError(errorMessage(err))}
    finally {setBusy(false)}
  }

  const update = !cutoverHints[dataset] && !['opening_stock','categories'].includes(dataset) && access.permissions.includes(source.module+'.edit')
  const counts = preview?.rows.reduce<Record<string,number>>((summary,row)=>({ ...summary,[row.status]:(summary[row.status] ?? 0)+1 }),{})
  return <>
    <section className="panel exchange-panel">
      <div className="panel-head"><h2>Import Excel workbook</h2></div>
      <div className="exchange-form">
        <div className="field-grid">
          <label>Data set<SearchableSelect value={dataset} disabled={busy} onChange={event=>{setSelected(event.target.value as ImportKey);setMode('new');clearReview()}}>
            {available.map(key=><option key={key} value={key}>{imports[key].label}</option>)}</SearchableSelect></label>
          <label>Existing records<SearchableSelect value={mode} disabled={busy} onChange={event=>{setMode(event.target.value);clearReview()}}>
            <option value="new">Create new records only</option><option value="skip">Skip duplicates</option>
            {update && <option value="update">Add and update existing records</option>}</SearchableSelect></label>
        </div>
        {dataset==='inventory' && canImport(access,'opening_stock') && <p className="hint">
          To load products and stock together, include opening quantity and unit cost. Enter a warehouse name or use the default warehouse. Categories must already exist.
        </p>}
        {dataset==='opening_stock' && <p className="hint">Import products before their first stock movement. Enter a warehouse name or leave it blank to use the default.</p>}
        {cutoverHints[dataset] && <p className="hint">{cutoverHints[dataset]}</p>}
        {mode==='update' && <div className="notice">Matched rows replace editable fields. Include the values you want to keep in the workbook.</div>}
        <div className="exchange-actions">
          <button className="secondary" disabled={busy} onClick={()=>writeWorkbook('sr-build-tech-'+dataset+'-template',fields.map(key=>({key,label:importFieldLabel(dataset,key)})),[]).catch(err=>setError(errorMessage(err)))}><Download size={17}/> Download template</button>
          <button className="primary" disabled={busy} onClick={()=>fileInput.current?.click()}><Upload size={17}/>{busy?'Working…':'Choose Excel workbook'}</button>
          <input ref={fileInput} type="file" accept=".xlsx" aria-label="Excel workbook" className="file-input" onChange={event=>{
            const file=event.target.files?.[0]
            event.target.value=''
            if(file)void readFile(file)
          }}/>
        </div>
        <p className="hint">Required columns: {required.map(key=>importFieldLabel(dataset,key)).join(', ')}. Use row 1 for headings. Up to 200 rows per import.</p>
        {uploaded && !preview?.saved && <button type="button" className="secondary" disabled={busy} onClick={clearReview}>Remove workbook</button>}
        <details><summary>Template columns</summary>
          <p className="hint">{fields.map(key=>importFieldLabel(dataset,key)).join(' · ')}</p>
          <p className="hint">Keep SKU, phone numbers, tax IDs and reference numbers as text to preserve leading zeros.</p>
        </details>
        {uploaded && <details open><summary><FileSpreadsheet size={16}/> {uploaded.name} · {uploaded.mapped.length} matched columns</summary>
          <dl className="details-list import-values">{uploaded.mapped.map(column=><div key={column.field}>
            <dt>{column.header}</dt><dd>{importFieldLabel(dataset,column.field)}</dd></div>)}</dl>
          {uploaded.ignored.length>0 && <p className="hint">Columns outside this template: {uploaded.ignored.join(', ')}.</p>}
        </details>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
    </section>
    {preview && <section className="panel">
      <div className="panel-head"><div><h2>{preview.saved?'Import complete':preview.errors?'Review import errors':'Review records before importing'}</h2>
        <p role="status">{Object.entries(counts ?? {}).map(([key,value])=>value+' '+(!preview.saved && key==='Created'?'ready to create':!preview.saved && key==='Updated'?'ready to update':key.toLowerCase())).join(' · ')}</p></div>
        {preview.saved && <button className="secondary" onClick={()=>viewRecords(dataset)}>View records</button>}
        {!preview.saved && !preview.errors && <button className="primary" disabled={busy} onClick={confirm}>{busy?'Importing…':'Confirm import'}</button>}</div>
      {preview.stale && <div className="notice" role="status">Data changed since the previous review. Review the refreshed results before confirming again.</div>}
      <Table headers={['Workbook row','Record key','Result','Validation']} empty={false}>
        {preview.rows.map(row=><tr key={row.row}><td>{uploaded?.numbers[row.row-2] ?? row.row}</td><td><strong>{row.key ?? '—'}</strong>{uploaded?.rows[row.row-2] && <details><summary>Values</summary><dl className="details-list import-values">
            {Object.entries(uploaded.rows[row.row-2]).map(([key,value])=><div key={key}><dt>{importFieldLabel(dataset,key)}</dt><dd>{value!==null?String(value):'—'}</dd></div>)}
          </dl></details>}</td>
          <td><span className={'badge '+(row.status==='Error'?'amber':'')}>{preview.saved || ['Error','Skipped'].includes(row.status)?row.status:row.status==='Created'?'Ready to create':'Ready to update'}</span></td>
          <td className="address-cell">{row.message || '—'}</td></tr>)}</Table>
    </section>}
  </>
}

function ExportForm({available,access}: {available: ExportKey[];access: Access}) {
  const [selected,setSelected] = useState(available[0])
  const dataset=available.includes(selected)?selected:available[0]
  const [query,setQuery] = useState('')
  const [from,setFrom] = useState('')
  const [to,setTo] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const dated=datedDatasets.includes(dataset)

  async function download(format:'xlsx'|'csv') {
    setBusy(true);setError('');setNotice('')
    try {
      let keys = exports[dataset][2].split(' ')
      if (!access.permissions.includes('inventory.view_purchase_prices')) keys=keys.filter(key=>key!=='average_cost')
      if (['purchases','purchase_history','supplier_returns','followups','customer_returns','stock_adjustments','transfers'].includes(dataset) && !access.permissions.includes('purchases.view_purchase_prices')) keys=keys.filter(key=>!['total','taxable','rate','gst','freight_loading','refund','refund_method','refund_reference','refund_reversal_method','refund_reversal_reference'].includes(key))
      if (['supplier_returns','customer_returns'].includes(dataset) && !access.permissions.some(p=>p==='payments.view' || p==='payments.manage_payments'))
        keys=keys.filter(key=>!['refund','refund_method','refund_reference','refund_reversal_method','refund_reversal_reference'].includes(key))
      let rows=await rpc<ExportRow[]>('erp_exchange_export',{dataset,search_term:query,from_date:dated && from || null,to_date:dated && to || null})
      if(dataset==='reports')rows=rows.map(row=>({...row,metric:label(String(row.metric))}))
      const columns: Column[]=keys.map(key=>({key,label:label(key)}))
      if (rows.some(row=>row.record_code)) columns.unshift({key:'record_code',label:'Record code'})
      if(format==='xlsx') await writeWorkbook('sr-build-tech-'+dataset,columns,rows)
      else writeCsv('sr-build-tech-'+dataset,columns,rows)
      setNotice('Downloaded '+rows.length+' records.')
    } catch(err) {setError(errorMessage(err))}
    finally {setBusy(false)}
  }

  return <section className="panel exchange-panel">
    <div className="panel-head"><h2>Export data</h2></div>
    <div className="exchange-form">
      <div className="field-grid"><label>Data set<SearchableSelect value={dataset} disabled={busy} onChange={event=>{setSelected(event.target.value as ExportKey);setQuery('');setFrom('');setTo('')}}>
        {available.map(key=><option key={key} value={key}>{exports[key][1]}</option>)}</SearchableSelect></label>
        <label>Search filter<input value={query} maxLength={100} onChange={event=>setQuery(event.target.value)} placeholder="Leave blank for all records"/></label></div>
      {dated && <div className="field-grid"><label>From date<input type="date" max={to || undefined} value={from} onChange={event=>setFrom(event.target.value)}/></label>
        <label>Through date<input type="date" min={from || undefined} value={to} onChange={event=>setTo(event.target.value)}/></label></div>}
      <div className="exchange-actions"><button className="primary" disabled={busy} onClick={()=>download('xlsx')}><Download size={17}/> Download Excel</button>
        <button className="secondary" disabled={busy} onClick={()=>download('csv')}>Download CSV</button></div>
      {notice && <p role="status">{notice}</p>}{error && <div className="notice error" role="alert">{error}</div>}
    </div>
  </section>
}
