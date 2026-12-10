import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowRight, Boxes, ChartColumnIncreasing, Download, FileText, Wallet } from 'lucide-react'
import { DateRangePicker } from './date-range-picker'
import { writeWorkbook } from './workbook'
import { rpc, errorMessage } from './access'
import { documentNumber, money, quantities, type DocumentRow } from './trade-model'
import { ToolbarButton } from './toolbar-button'
import { PeriodChart, StockDonut } from './report-charts'

const alerts = {
  sold_out:['Sold-out products','inventory'],
  stock_losses:['Stock losses recorded today','stock_counts'],
  low_stock:['Products at or below reorder level','inventory'],
  reorders:['Open reorder requests','reorders'],
  receipts:['Purchases awaiting receipt','purchases'],
  followups:['Follow-ups due or overdue','followups'],
  deliveries:['Deliveries due or overdue','delivery'],
  receivables:['Overdue customer invoices','payments'],
  payables:['Vendor payments due','payments'],
} as const
type Alert = { kind:keyof typeof alerts; count:number }
export type AlertDestination = typeof alerts[keyof typeof alerts][1]
type Metrics = { sales_total?:number; invoices?:number; operating_result?:number; products?:number; alerts:Alert[];
  sales_trend?:{period:string;total:number;invoices:number}[] }
const indianDate = () => new Intl.DateTimeFormat('en-CA',{ timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date())
const dayLabel = new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',timeZone:'UTC'})
const invoiceDate = new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeZone:'Asia/Kolkata'})
const monthLabel = new Intl.DateTimeFormat('en-IN',{month:'short',year:'numeric',timeZone:'UTC'})

function trendPoints(trend: NonNullable<Metrics['sales_trend']>, from: string, to: string, measure: 'total' | 'invoices') {
  const start = new Date(from+'T00:00:00Z')
  const end = new Date(to+'T00:00:00Z')
  const monthly = end.getTime()-start.getTime()>45*86400000
  if (monthly) start.setUTCDate(1)
  const values = new Map(trend.map(row=>[row.period,row[measure]]))
  const points = []
  for (const date = start; date<=end;) {
    points.push({label:(monthly?monthLabel:dayLabel).format(date),value:values.get(date.toISOString().slice(0,10)) ?? 0})
    if (monthly) date.setUTCMonth(date.getUTCMonth()+1)
    else date.setUTCDate(date.getUTCDate()+1)
  }
  return points
}

export function Dashboard({ navigate, openActions, viewInvoices, viewInvoice, canExport }: {
  navigate: (destination: AlertDestination, kind: Alert['kind']) => void
  openActions?: () => void
  viewInvoices?: () => void
  viewInvoice?: (id: string) => void
  canExport: boolean
}) {
  const today=indianDate()
  const [range,setRange]=useState({from:today.slice(0,8)+'01',to:today})
  const [measure,setMeasure]=useState<'total' | 'invoices'>('total')
  const [data,setData]=useState<Metrics>()
  const [error,setError]=useState('')
  useEffect(()=>{
    let current=true
    function refresh() {
      rpc<Metrics>('erp_insights_dashboard',{from_date:range.from,to_date:range.to}).then(result=>{
        if(current){setData(result);setError('')}
      }).catch(err=>{if(current){setData(undefined);setError(errorMessage(err))}})
    }
    refresh()
    const interval=setInterval(refresh,60_000)
    return()=>{clearInterval(interval);current=false}
  },[range])
  const pending=data?.alerts.filter(item=>item.count>0) ?? []
  const cards=data ? [
    { label:'Invoiced sales including GST', value:data.sales_total,icon:ChartColumnIncreasing,currency:true },
    { label:'Posted invoices',value:data.invoices,icon:FileText,currency:false },
    { label:'Products',value:data.products,icon:Boxes,currency:false },
    { label:'Net profit (operations)',value:data.operating_result,icon:Wallet,currency:true },
  ] : []
  const trend=data?.sales_trend ?? []
  const low=data?.alerts.find(item=>item.kind==='low_stock')?.count ?? 0
  const out=data?.alerts.find(item=>item.kind==='sold_out')?.count ?? 0
  const showStock=Boolean(data?.products)
  return <>
    <div className="page-heading dashboard-heading"><div><h1>Dashboard</h1><p>Sales trends and current items that need attention.</p></div>
      <div className="dashboard-tools">
        <DateRangePicker from={range.from} to={range.to} onChange={value=>{setError('');setData(undefined);setRange(value)}}/>
        {canExport && data && <ToolbarButton icon={Download} onClick={() => {
          const columns = [{key:'metric',label:'Metric'},{key:'value',label:'Value'},{key:'period',label:'Period (IST)'}]
          const interval = range.from+' to '+range.to
          const rows = [...cards.filter(card=>card.value!==undefined).map(card=>({metric:card.label,value:card.value!,period:interval})),
            ...pending.map(item=>({metric:alerts[item.kind][0],value:item.count,period:interval})),
            ...trend.map(item=>({metric:'Daily invoiced sales',value:item.total,period:item.period}))]
          void writeWorkbook('sr-build-tech-dashboard',columns,rows,'Dashboard '+interval).catch(err=>setError(errorMessage(err)))
        }}>Download Excel</ToolbarButton>}
      </div>
    </div>
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>setRange({...range})}>Retry</button></div>}
    {!data && !error && <div className="panel empty" role="status">Loading dashboard…</div>}
    {data && <>
      <div className="dashboard-stats">{cards.filter(card=>card.value!==undefined).map(({ label,value,icon:Icon,currency })=>
        <article className="dashboard-card dashboard-metric" key={label}>
          <div><p>{label}</p><Icon size={16} strokeWidth={1.5} aria-hidden="true"/></div>
          <strong>{currency?money.format(value!):quantities.format(value!)}</strong>
        </article>)}</div>
      <div className="dashboard-columns">
        {data.sales_trend && <section className="dashboard-card dashboard-sales">
          <div className="dashboard-card-head">
            <div><h2>Sales trend</h2><p>Posted activity for the selected date range</p></div>
            {trend.length>0 && <div className="dashboard-series" role="group" aria-label="Sales chart measure">
              <button type="button" aria-pressed={measure==='total'} onClick={()=>setMeasure('total')}><i/>Sales</button>
              <button type="button" aria-pressed={measure==='invoices'} onClick={()=>setMeasure('invoices')}><i/>Invoices</button>
            </div>}
          </div>
          {trend.length ? <PeriodChart rows={trendPoints(trend,range.from,range.to,measure)} title={measure==='total'?'Invoiced sales trend':'Posted invoice trend'}
            series={measure==='total'?'Sales including GST':'Posted invoices'} unit={measure==='total'?'money':'count'} variant="command"/> :
            <div className="empty">No sales in this date range.</div>}
        </section>}
        <section className="dashboard-card dashboard-attention">
          <div className="dashboard-card-head">
            <span className="dashboard-card-icon warning"><AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true"/></span>
            <div><h2>Needs attention</h2>{pending.length>0 && <p>{pending.length} {pending.length===1?'category needs':'categories need'} review</p>}</div>
          </div>
          {pending.length ? <ul className="dashboard-alerts">{(openActions ? pending.slice(0,5) : pending).map(item=><li key={item.kind}>
            <button type="button" onClick={()=>navigate(alerts[item.kind][1],item.kind)}><span>{alerts[item.kind][0]}</span>
              <span className="dashboard-alert-count">{item.count}</span></button></li>)}</ul> :
            <div className="empty">{data.alerts.length?'You’re up to date.':'No alerts are available for your role.'}</div>}
          {openActions && <button type="button" className="dashboard-link" onClick={openActions}>Review all <ArrowRight size={12} aria-hidden="true"/></button>}
        </section>
      </div>
      {viewInvoices && viewInvoice && <RecentInvoices viewAll={viewInvoices} viewInvoice={viewInvoice}/>}
      {showStock && <section className="dashboard-card dashboard-stock">
        <div className="dashboard-card-head"><span className="dashboard-card-icon"><Boxes size={14} aria-hidden="true"/></span>
          <div><h2>Current stock status</h2><p>Stock availability across all products</p></div></div>
        <StockDonut total={data.products!} low={low} out={out}/>
      </section>}
    </>}
  </>
}


function RecentInvoices({ viewAll, viewInvoice }: { viewAll: () => void; viewInvoice: (id: string) => void }) {
  const [rows,setRows] = useState<DocumentRow[]>()
  const [error,setError] = useState('')
  useEffect(() => {
    let active = true
    rpc<{ rows:DocumentRow[] }>('erp_trade_directory',{ section:'sales', page_number:0, search_term:'' })
      .then(data => { if (active) setRows(data.rows.slice(0,5)) })
      .catch(err => { if (active) setError(errorMessage(err)) })
    return () => { active = false }
  },[])

  return <section className="dashboard-card dashboard-recent">
    <div className="dashboard-card-head">
      <span className="dashboard-card-icon"><FileText size={14} strokeWidth={1.5} aria-hidden="true"/></span>
      <div><h2>Recent invoices</h2><p>Latest posted sales invoices</p></div>
      <button type="button" className="dashboard-link" onClick={viewAll}>View invoices <ArrowRight size={12} aria-hidden="true"/></button>
    </div>
    {error && <p className="empty" role="status">{error}</p>}
    {!rows && !error && <p className="empty" role="status">Loading invoices…</p>}
    {rows?.length===0 && <p className="empty">No invoices posted yet.</p>}
    {rows && rows.length>0 && <div className="dashboard-activity">
      {rows.map(row => <button type="button" key={row.id} onClick={()=>viewInvoice(row.id)}>
        <strong>{row.party}</strong><span>{row.invoice_ref ?? documentNumber('sales',row.number)}</span>
        <small>{invoiceDate.format(new Date(row.created_at))}{row.total!==undefined && ' · '+money.format(row.total)}</small>
      </button>)}
    </div>}
  </section>
}
