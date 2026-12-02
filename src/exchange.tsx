import { useRef, useState } from 'react'
import { Download, FileSpreadsheet, Upload } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { Table } from './controls'
import { type Column, type ExportRow, writeCsv, writeWorkbook } from './workbook'

const imports = {
  categories: { module:'inventory', label:'Categories', fields:'name', required:'name', optional:{} },
  inventory: { module:'inventory', label:'Products', fields:'sku name category unit fractional low_stock sale_rate gst_rate max_discount',
    required:'sku name unit sale_rate gst_rate', optional:{ fractional:'false',low_stock:'0',max_discount:'0' } },
  customers: { module:'customers', label:'Customers', fields:'name phone address gstin', required:'name', optional:{} },
  vendors: { module:'vendors', label:'Vendors', fields:'name phone address gstin', required:'name', optional:{} },
  opening_stock: { module:'inventory', label:'Opening stock', fields:'sku quantity rate', required:'sku quantity rate', optional:{} },
  purchase_history: { module:'purchases', label:'Historical purchase lines', fields:'vendor reference invoice_date sku quantity rate gst freight_loading',
    required:'vendor reference invoice_date sku quantity rate', optional:{ gst:'0',freight_loading:'0' } },
  opening_receivables: { module:'payments', label:'Opening customer balances', fields:'customer reference as_of amount due_on',
    required:'customer reference as_of amount', optional:{} },
  opening_payables: { module:'payments', label:'Opening vendor balances', fields:'vendor reference as_of amount due_on',
    required:'vendor reference as_of amount', optional:{} },
  staff: { module:'hr', label:'Staff', fields:'code name designation phone alternate_phone email address emergency_contact joined_on', required:'code name joined_on', optional:{} },
} as const
type ImportKey = keyof typeof imports
const exports = {
  categories:['inventory','Categories','name'],
  inventory:['inventory','Inventory','sku name category hsn_sac unit fractional stock low_stock sale_rate gst_rate max_discount average_cost'],
  customers:['customers','Customers','name phone address gstin'],
  vendors:['vendors','Vendors','name phone address gstin'],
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
} as const
type ExportKey = keyof typeof exports
const datedDatasets: ExportKey[] = ['sales','purchases','quotations','payments','expenses','delivery','reorders','reports','purchase_history','supplier_returns']
const cutoverHints: Partial<Record<ImportKey,string>> = {
  purchase_history:'One row per vendor invoice and SKU. GST and freight are line amounts. This records purchase history without receiving stock.',
  opening_receivables:'Enter the unpaid amount per legacy invoice on the cutover date. Use the exact customer name.',
  opening_payables:'Enter the unpaid amount per legacy bill on the cutover date. Use the exact vendor name.',
}
const specialHeadings: Record<string,string> = { sku:'SKU',hsn_sac:'HSN / SAC',gstin:'GSTIN',gst:'GST',gst_rate:'GST rate (%)',party:'Contact',joined_on:'Joining date',created_at:'Created at' }
const label = (key: string) => specialHeadings[key] ?? key.replaceAll('_',' ').replace(/^./,char=>char.toUpperCase())
type Preview = { rows: { row: number; key: string | null; status: string; message: string }[]; errors: number; saved: boolean; stale:boolean; preview_token:string }

export function Exchange({access}: {access: Access}) {
  const can = (key: string) => access.permissions.includes(key)
  const availableImports = (Object.keys(imports) as ImportKey[]).filter(key => {
    const source = imports[key]
    if (!can('excel.create') || !can(source.module+'.view')) return false
    if (source.module==='payments') return can('payments.manage_payments')
    if (key==='purchase_history') return can('purchases.create') && can('purchases.view_purchase_prices')
    if (key==='opening_stock') return can('inventory.edit') && can('inventory.view_purchase_prices')
    return can(source.module+'.create')
  })
  const availableExports = (Object.keys(exports) as ExportKey[]).filter(key=>can('excel.export') && can(exports[key][0]+'.view') && can(exports[key][0]+'.export'))
  const [direction,setDirection] = useState<'import'|'export'>(availableImports.length?'import':'export')

  return <>
    <div className="page-heading"><div><h1>Import & export</h1><p>Bring in records from Excel or download data you can access.</p></div></div>
    {!availableImports.length && !availableExports.length && <div className="panel empty">Your role has no data sets available for import or export.</div>}
    {Boolean(availableImports.length && availableExports.length) && <div className="finance-tabs" aria-label="Data tools">
      <button className={direction==='import'?'primary':'secondary'} aria-pressed={direction==='import'} onClick={()=>setDirection('import')}>Import records</button>
      <button className={direction==='export'?'primary':'secondary'} aria-pressed={direction==='export'} onClick={()=>setDirection('export')}>Export records</button>
    </div>}
    {direction==='import' && availableImports.length>0 && <ImportForm available={availableImports} access={access}/>}
    {direction==='export' && availableExports.length>0 && <ExportForm available={availableExports} access={access}/>}
  </>
}

function ImportForm({available,access}: {available: ImportKey[];access: Access}) {
  const [selected,setSelected] = useState(available[0])
  const dataset = available.includes(selected) ? selected : available[0]
  const source = imports[dataset]
  const [mode,setMode] = useState('new')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [preview,setPreview] = useState<Preview>()
  const [uploaded,setUploaded] = useState<{ name:string; rows:ExportRow[]; numbers:number[] }>()
  const request=useRef<string | undefined>(undefined)
  const fileInput=useRef<HTMLInputElement>(null)
  const fields = source.fields.split(' ')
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
      const header = sheet[0]?.map(value=>String(value ?? '').trim().toLowerCase().replaceAll(' ','_')) ?? []
      if (new Set(header.filter(Boolean)).size!==header.filter(Boolean).length) throw new Error('The workbook has duplicate column headers.')
      const missing = required.filter(key=>!header.includes(key))
      if (missing.length) throw new Error('Missing columns: '+missing.join(', '))
      const batch: NonNullable<typeof uploaded> = { name:file.name,rows:[],numbers:[] }
      sheet.slice(1).forEach((row,index)=>{
        if (row.every(value=>value===null || value==='')) return
        const entry: ExportRow = { ...source.optional }
        fields.forEach(key=>{
          const value = row[header.indexOf(key)]
          if (value instanceof Date) entry[key]=value.toISOString().slice(0,10)
          else if (value!==undefined && value!==null && value!=='') entry[key]=String(value).trim()
          else if (!(key in entry)) entry[key]=null
        })
        batch.rows.push(entry);batch.numbers.push(index+2)
      })
      if (!batch.rows.length || batch.rows.length>200) throw new Error('Add between 1 and 200 data rows per workbook.')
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
          <label>Data set<select value={dataset} disabled={busy} onChange={event=>{setSelected(event.target.value as ImportKey);setMode('new');clearReview()}}>
            {available.map(key=><option key={key} value={key}>{imports[key].label}</option>)}</select></label>
          <label>Existing records<select value={mode} disabled={busy} onChange={event=>{setMode(event.target.value);clearReview()}}>
            <option value="new">Create new records only</option><option value="skip">Skip duplicates</option>
            {update && <option value="update">Add and update existing records</option>}</select></label>
        </div>
        {cutoverHints[dataset] && <p className="hint">{cutoverHints[dataset]}</p>}
        {mode==='update' && <div className="notice">Matched rows replace editable fields. Include the values you want to keep in the workbook.</div>}
        <div className="exchange-actions">
          <button className="secondary" disabled={busy} onClick={()=>writeWorkbook('sr-build-tech-'+dataset+'-template',fields.map(key=>({key,label:key})),[]).catch(err=>setError(errorMessage(err)))}><Download size={17}/> Download template</button>
          <button className="primary" disabled={busy} onClick={()=>fileInput.current?.click()}><Upload size={17}/>{busy?'Working…':'Choose Excel workbook'}</button>
          <input ref={fileInput} type="file" accept=".xlsx" aria-label="Excel workbook" className="file-input" onChange={event=>{
            const file=event.target.files?.[0]
            event.target.value=''
            if(file)void readFile(file)
          }}/>
        </div>
        <p className="hint">Required columns: {required.map(label).join(', ')}. Up to 200 rows per import.</p>
        {uploaded && <p><FileSpreadsheet size={16}/> {uploaded.name}</p>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
    </section>
    {preview && <section className="panel">
      <div className="panel-head"><div><h2>{preview.saved?'Import complete':preview.errors?'Review import errors':'Review records before importing'}</h2>
        <p role="status">{Object.entries(counts ?? {}).map(([key,value])=>value+' '+(!preview.saved && key==='Created'?'ready to create':!preview.saved && key==='Updated'?'ready to update':key.toLowerCase())).join(' · ')}</p></div>
        {!preview.saved && !preview.errors && <button className="primary" disabled={busy} onClick={confirm}>{busy?'Importing…':'Confirm import'}</button>}</div>
      {preview.stale && <div className="notice" role="status">Data changed since the previous review. Review the refreshed results before confirming again.</div>}
      <Table headers={['Workbook row','Record key','Result','Validation']} empty={false}>
        {preview.rows.map(row=><tr key={row.row}><td>{uploaded?.numbers[row.row-2] ?? row.row}</td><td><strong>{row.key ?? '—'}</strong>{uploaded?.rows[row.row-2] && <details><summary>Values</summary><dl className="details-list import-values">
            {Object.entries(uploaded.rows[row.row-2]).map(([key,value])=><div key={key}><dt>{label(key)}</dt><dd>{value!==null?String(value):'—'}</dd></div>)}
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
      if (['purchases','purchase_history','supplier_returns'].includes(dataset) && !access.permissions.includes('purchases.view_purchase_prices')) keys=keys.filter(key=>!['total','taxable','rate','gst','freight_loading','refund','refund_method','refund_reference','refund_reversal_method','refund_reversal_reference'].includes(key))
      if (dataset==='supplier_returns' && !access.permissions.some(p=>p==='payments.view' || p==='payments.manage_payments'))
        keys=keys.filter(key=>!['refund','refund_method','refund_reference','refund_reversal_method','refund_reversal_reference'].includes(key))
      let rows=await rpc<ExportRow[]>('erp_exchange_export',{dataset,search_term:query,from_date:dated && from || null,to_date:dated && to || null})
      if(dataset==='reports')rows=rows.map(row=>({...row,metric:label(String(row.metric))}))
      const columns: Column[]=keys.map(key=>({key,label:label(key)}))
      if(format==='xlsx') await writeWorkbook('sr-build-tech-'+dataset,columns,rows)
      else writeCsv('sr-build-tech-'+dataset,columns,rows)
      setNotice('Downloaded '+rows.length+' records.')
    } catch(err) {setError(errorMessage(err))}
    finally {setBusy(false)}
  }

  return <section className="panel exchange-panel">
    <div className="panel-head"><h2>Export data</h2></div>
    <div className="exchange-form">
      <div className="field-grid"><label>Data set<select value={dataset} disabled={busy} onChange={event=>{setSelected(event.target.value as ExportKey);setQuery('');setFrom('');setTo('')}}>
        {available.map(key=><option key={key} value={key}>{exports[key][1]}</option>)}</select></label>
        <label>Search filter<input value={query} maxLength={100} onChange={event=>setQuery(event.target.value)} placeholder="Leave blank for all records"/></label></div>
      {dated && <div className="field-grid"><label>From date<input type="date" max={to || undefined} value={from} onChange={event=>setFrom(event.target.value)}/></label>
        <label>Through date<input type="date" min={from || undefined} value={to} onChange={event=>setTo(event.target.value)}/></label></div>}
      <div className="exchange-actions"><button className="primary" disabled={busy} onClick={()=>download('xlsx')}><Download size={17}/> Download Excel</button>
        <button className="secondary" disabled={busy} onClick={()=>download('csv')}>Download CSV</button></div>
      {notice && <p role="status">{notice}</p>}{error && <div className="notice error" role="alert">{error}</div>}
    </div>
  </section>
}
