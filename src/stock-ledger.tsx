import { useEffect,useState,type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access,errorMessage,rpc } from './access'
import { SearchableSelect, Table } from './controls'
import { useWarehouses } from './fulfil-fields'
import { SearchChoice } from './fulfilment'
import { quantities } from './trade-model'
import { type Column,type ExportRow,writeCsv,writeWorkbook } from './workbook'

type Product={id:string;name:string;sku?:string}
type Filters={product_key:string;warehouse_key:string|null;from_date:string;to_date:string}
type Row={id:string;created_at:string;delta:number;moved:number;warehouse:string;label:string;reference:string|null;balance:number}
type Ledger={product:string;sku:string;warehouse:string;unit:string;count:number;rows:Row[];summary:{opening:number;added:number;removed:number;closing:number}}
const dateFormat=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const signed=(value:number)=>(value>0?'+':'')+quantities.format(value)
const columns:Column[]=[
  {key:'sku',label:'SKU'},{key:'unit',label:'Unit'},{key:'scope',label:'Warehouse filter'},{key:'date',label:'Timestamp (IST)'},
  {key:'label',label:'Movement'},{key:'warehouse',label:'Location'},{key:'reference',label:'Reference'},
  {key:'moved',label:'Quantity moved'},{key:'delta',label:'Stock change'},{key:'balance',label:'Running balance'},
]

export function StockLedger({access}: {access:Access}){
  const last=today()
  const [product,setProduct]=useState<Product>()
  const [warehouse,setWarehouse]=useState('')
  const [from,setFrom]=useState(last.slice(0,8)+'01')
  const [to,setTo]=useState(last)
  const [filter,setFilter]=useState<Filters>()
  const [page,setPage]=useState(0)
  const [ledger,setLedger]=useState<Ledger>()
  const [error,setError]=useState('')
  const [downloadError,setDownloadError]=useState('')
  const [busy,setBusy]=useState(false)
  const {locations,error:locationsError}=useWarehouses(true)
  const canExport=access.permissions.includes('inventory.export')

  useEffect(()=>{
    if(!filter)return
    let active=true
    rpc<Ledger>('erp_stock_ledger',{...filter,page_number:page})
      .then(result=>{if(active){setLedger(result);setError('')}})
      .catch(err=>{if(active){setLedger(undefined);setError(errorMessage(err))}})
    return()=>{active=false}
  },[filter,page])

  function view(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!product)return
    setLedger(undefined);setError('');setDownloadError('');setPage(0)
    setFilter({product_key:product.id,warehouse_key:warehouse||null,from_date:from,to_date:to})
  }
  function move(next:number){setLedger(undefined);setPage(next)}
  async function download(format:'xlsx'|'csv'){
    if(!filter)return
    setBusy(true);setDownloadError('')
    try{
      const data=await rpc<Ledger>('erp_stock_ledger',{...filter,output:format})
      const common={sku:data.sku,unit:data.unit,scope:data.warehouse}
      const rows:ExportRow[]=[
        {...common,date:filter.from_date,label:'Opening balance',balance:data.summary.opening},
        ...data.rows.map(row=>({...common,date:dateFormat.format(new Date(row.created_at)),label:row.label,warehouse:row.warehouse,
          reference:row.reference,moved:row.moved,delta:row.delta,balance:row.balance})),
        {...common,date:filter.to_date,label:'Closing balance',balance:data.summary.closing},
      ]
      const filename='sr-build-tech-stock-ledger-'+data.sku.toLowerCase().replace(/[^a-z0-9-]+/g,'-')+'-'+filter.from_date+'-to-'+filter.to_date
      if(format==='xlsx')await writeWorkbook(filename,columns,rows)
      else writeCsv(filename,columns,rows)
    }catch(err){setDownloadError(errorMessage(err))}
    finally{setBusy(false)}
  }

  return <>
    <div className="page-heading"><div><h1>Stock movement ledger</h1><p>Track quantity changes over time by product and warehouse.</p></div></div>
    <section className="panel statement-filter">
      <div className="panel-head"><h2>Ledger filters</h2></div>
      <form className="exchange-form" onSubmit={view}>
        <div className="field-grid">
          <SearchChoice label="Product" lookup="erp_stock_ledger_products" value={product} select={setProduct}/>
          <label>Warehouse<SearchableSelect aria-label="Warehouse filter" value={warehouse} disabled={Boolean(locationsError)} onChange={event=>setWarehouse(event.target.value)}>
            <option value="">All warehouses</option>{locations.map(location=><option value={location.id} key={location.id}>{location.name}</option>)}
          </SearchableSelect></label>
        </div>
        <div className="field-grid">
          <label>From date<input type="date" required value={from} max={to} onChange={event=>setFrom(event.target.value)}/></label>
          <label>Through date<input type="date" required value={to} min={from} max={last} onChange={event=>setTo(event.target.value)}/></label>
        </div>
        {locationsError&&<p role="alert">{locationsError}</p>}
        <div><button className="primary" disabled={!product}>View stock ledger</button></div>
      </form>
    </section>
    {error&&<div role="alert" className="notice error">{error}</div>}
    {filter&&!error&&!ledger&&<div role="status" className="panel empty">Loading stock movements…</div>}
    {filter&&ledger&&<>
      <div className="stats statement-stats">
        {([['Opening stock',ledger.summary.opening],['Quantity added',ledger.summary.added],['Quantity removed',ledger.summary.removed],['Closing stock',ledger.summary.closing]] as const)
          .map(([label,value])=><div className="stat" key={label}><div><p>{label}</p><strong>{quantities.format(value)} {ledger.unit}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head"><div><h2>{ledger.product} · {ledger.sku}</h2><p>{ledger.warehouse} · {filter.from_date} through {filter.to_date}</p></div>
          {canExport&&<div className="row-actions">
            <button className="secondary" disabled={busy} onClick={()=>download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={busy} onClick={()=>download('csv')}>CSV</button>
          </div>}
        </div>
        {downloadError&&<div role="alert" className="notice error">{downloadError}</div>}
        <Table headers={['Timestamp (IST)','Movement','Location','Reference','Quantity moved','Stock change','Running balance']} empty={!ledger.rows.length&&'No stock movements in this period.'}>
          {ledger.rows.map(row=><tr key={row.id}><td>{dateFormat.format(new Date(row.created_at))}</td><td>{row.label}</td>
            <td>{row.warehouse}</td><td>{row.reference??'—'}</td><td>{quantities.format(row.moved)}</td>
            <td>{signed(row.delta)}</td><td><strong>{quantities.format(row.balance)}</strong></td></tr>)}
        </Table>
        {ledger.count>25&&<div className="pager"><span>Page {page+1} of {Math.ceil(ledger.count/25)}</span>
          <button className="secondary" disabled={!page||busy} onClick={()=>move(page-1)}>Previous</button>
          <button className="secondary" disabled={(page+1)*25>=ledger.count||busy} onClick={()=>move(page+1)}>Next</button></div>}
      </section>
    </>}
  </>
}
