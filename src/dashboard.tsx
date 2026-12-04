import { useEffect, useState } from 'react'
import { ArrowUpRight, Bell, Boxes, ChartColumnIncreasing, FileText, Wallet } from 'lucide-react'
import { writeWorkbook } from './workbook'
import { rpc, errorMessage } from './access'
import { money, quantities } from './trade-model'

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

export function Dashboard({ navigate, openActions, canExport }: {
  navigate: (destination: AlertDestination, kind: Alert['kind']) => void
  openActions?: () => void
  canExport: boolean
}) {
  const today=indianDate()
  const [from,setFrom]=useState(today.slice(0,8)+'01')
  const [to,setTo]=useState(today)
  const [range,setRange]=useState({from,to})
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
  const max=Math.max(1,...trend.map(item=>item.total))
  return <>
    <div className="page-heading"><div><h1>Dashboard</h1><p>Sales trends and current items that need attention.</p></div>
      {canExport && data && <button className="secondary" onClick={() => {
        const columns = [{key:'metric',label:'Metric'},{key:'value',label:'Value'},{key:'period',label:'Period (IST)'}]
        const interval = range.from+' to '+range.to
        const rows = [...cards.filter(card=>card.value!==undefined).map(card=>({metric:card.label,value:card.value!,period:interval})),
          ...pending.map(item=>({metric:alerts[item.kind][0],value:item.count,period:interval})),
          ...trend.map(item=>({metric:'Daily invoiced sales',value:item.total,period:item.period}))]
        void writeWorkbook('sr-build-tech-dashboard',columns,rows,'Dashboard '+interval).catch(err=>setError(errorMessage(err)))
      }}>Download Excel</button>}</div>
    <form className="panel finance-filter" onSubmit={event=>{event.preventDefault();setError('');setData(undefined);setRange({from,to})}}>
      <label>From<input type="date" required value={from} max={to} onChange={event=>setFrom(event.target.value)}/></label>
      <label>Through<input type="date" required value={to} min={from} onChange={event=>setTo(event.target.value)}/></label>
      <button className="primary">Apply dates</button>
    </form>
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>setRange({...range})}>Retry</button></div>}
    {!data && !error && <div className="panel empty" role="status">Loading dashboard…</div>}
    {data && <>
      <div className="stats dashboard-stats">{cards.filter(card=>card.value!==undefined).map(({ label,value,icon:Icon,currency })=>
        <div className="stat" key={label}><div><p>{label}</p><strong>{currency?money.format(value!):quantities.format(value!)}</strong></div>
          <span className="feature-icon"><Icon size={20}/></span></div>)}</div>
      <div className={'dashboard-columns'+(data.sales_trend?'':' single')}>
        {data.sales_trend && <section className="panel"><div className="panel-head"><h2>Sales trend</h2></div>
          {trend.length ? <ul className="trend-list">{trend.map(item=><li key={item.period}>
            <time dateTime={item.period}>{new Date(item.period+'T00:00:00Z').toLocaleDateString('en-IN',{day:'numeric',month:'short',timeZone:'UTC'})}</time>
            <div className="trend-track" aria-hidden="true"><span style={{width:100*item.total/max+'%'}}/></div>
            <strong>{money.format(item.total)}</strong></li>)}</ul> : <div className="empty">No sales in this date range.</div>}
        </section>}
        <section className="panel">
          <div className="panel-head"><h2><Bell size={18}/> Needs attention</h2>
            {openActions && <button className="secondary" onClick={openActions}>Review all</button>}
          </div>
          {pending.length ? <ul className="dashboard-alerts">{pending.map(item=><li key={item.kind}>
            <button onClick={()=>navigate(alerts[item.kind][1],item.kind)}><span>{alerts[item.kind][0]}</span>
              <span className="badge amber">{item.count}</span><ArrowUpRight size={16} aria-hidden="true"/></button></li>)}</ul> :
            <div className="empty">{data.alerts.length?'You’re up to date.':'No alerts are available for your role.'}</div>}
        </section>
      </div>
    </>}
  </>
}
