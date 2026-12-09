import { useEffect, useState } from 'react'
import { ArrowUpRight, Bell, Boxes, ChartColumnIncreasing, Download, FileText, Wallet } from 'lucide-react'
import { DateRangePicker } from './date-range-picker'
import { writeWorkbook } from './workbook'
import { rpc, errorMessage } from './access'
import { documentNumber, money, quantities, type DocumentRow } from './trade-model'
import { Table } from './controls'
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

export function Dashboard({ navigate, openActions, viewInvoices, canExport }: {
  navigate: (destination: AlertDestination, kind: Alert['kind']) => void
  openActions?: () => void
  viewInvoices?: () => void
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
        {canExport && data && <button className="primary" onClick={() => {
          const columns = [{key:'metric',label:'Metric'},{key:'value',label:'Value'},{key:'period',label:'Period (IST)'}]
          const interval = range.from+' to '+range.to
          const rows = [...cards.filter(card=>card.value!==undefined).map(card=>({metric:card.label,value:card.value!,period:interval})),
            ...pending.map(item=>({metric:alerts[item.kind][0],value:item.count,period:interval})),
            ...trend.map(item=>({metric:'Daily invoiced sales',value:item.total,period:item.period}))]
          void writeWorkbook('sr-build-tech-dashboard',columns,rows,'Dashboard '+interval).catch(err=>setError(errorMessage(err)))
        }}><Download size={16}/> Download Excel</button>}
      </div>
    </div>
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>setRange({...range})}>Retry</button></div>}
    {!data && !error && <div className="panel empty" role="status">Loading dashboard…</div>}
    {data && <>
      <div className="stats dashboard-stats">{cards.filter(card=>card.value!==undefined).map(({ label,value,icon:Icon,currency })=>
        <div className="stat" key={label}><div><p>{label}</p><strong>{currency?money.format(value!):quantities.format(value!)}</strong></div>
          <span className="feature-icon" aria-hidden="true"><Icon size={16}/></span></div>)}</div>
      <div className="dashboard-columns">
        <div className="dashboard-main">
          {data.sales_trend && <section className="panel dashboard-sales"><div className="panel-head"><h2><ChartColumnIncreasing size={17} aria-hidden="true"/> Sales trend</h2>
            {trend.length>0 && <div className="segmented-control" role="group" aria-label="Sales chart measure">
              <button className="quiet" type="button" aria-pressed={measure==='total'} onClick={()=>setMeasure('total')}>Sales</button>
              <button className="quiet" type="button" aria-pressed={measure==='invoices'} onClick={()=>setMeasure('invoices')}>Invoices</button>
            </div>}</div>
            {trend.length ? <PeriodChart rows={trendPoints(trend,range.from,range.to,measure)} title={measure==='total'?'Invoiced sales trend':'Posted invoice trend'}
              series={measure==='total'?'Sales including GST':'Posted invoices'} unit={measure==='total'?'money':'count'}/> :
              <div className="empty">No sales in this date range.</div>}
          </section>}
          {viewInvoices && <RecentInvoices viewAll={viewInvoices}/>}
        </div>
        <div className="dashboard-side">
          <section className="panel">
            <div className="panel-head"><h2><Bell size={17} aria-hidden="true"/> Needs attention</h2>
              {openActions && <button className="secondary" onClick={openActions}>Review all</button>}
            </div>
            {pending.length ? <ul className="dashboard-alerts">{pending.map(item=><li key={item.kind}>
              <button onClick={()=>navigate(alerts[item.kind][1],item.kind)}><span>{alerts[item.kind][0]}</span>
                <span className="badge amber">{item.count}</span><ArrowUpRight size={16} aria-hidden="true"/></button></li>)}</ul> :
              <div className="empty">{data.alerts.length?'You’re up to date.':'No alerts are available for your role.'}</div>}
          </section>
          {showStock && <section className="panel dashboard-stock"><div className="panel-head"><h2><Boxes size={17} aria-hidden="true"/> Current stock status</h2></div>
            <StockDonut total={data.products!} low={low} out={out}/>
          </section>}
        </div>
      </div>
    </>}
  </>
}


function RecentInvoices({ viewAll }: { viewAll: () => void }) {
  const [rows,setRows] = useState<DocumentRow[]>()
  const [error,setError] = useState('')
  useEffect(() => {
    let active = true
    rpc<{ rows:DocumentRow[] }>('erp_trade_directory',{ section:'sales', page_number:0, search_term:'' })
      .then(data => { if (active) setRows(data.rows.slice(0,5)) })
      .catch(err => { if (active) setError(errorMessage(err)) })
    return () => { active = false }
  },[])

  return <section className="panel dashboard-recent">
    <div className="panel-head"><h2>Recent invoices</h2>
      <button className="secondary" onClick={viewAll}>View invoices <ArrowUpRight size={15} aria-hidden="true"/></button></div>
    {error && <p className="empty" role="status">{error}</p>}
    {!rows && !error && <p className="empty" role="status">Loading invoices…</p>}
    {rows && <Table headers={['Invoice','Customer','Issued','Total']} empty={!rows.length && 'No invoices posted yet.'}>
      {rows.map(row => <tr key={row.id}>
        <td><strong>{row.invoice_ref ?? documentNumber('sales',row.number)}</strong></td><td>{row.party}</td>
        <td>{invoiceDate.format(new Date(row.created_at))}</td><td>{row.total===undefined ? '—' : money.format(row.total)}</td>
      </tr>)}
    </Table>}
  </section>
}
