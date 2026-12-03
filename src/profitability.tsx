import { useEffect,useState,type FormEvent } from 'react'
import { Download, Search } from 'lucide-react'
import { type Access,errorMessage,rpc } from './access'
import { Table } from './controls'
import { money,quantities } from './trade-model'
import { type Column,type ExportRow,writeCsv,writeWorkbook } from './workbook'

type Group = 'product'|'category'
type Row = { id:string|null;name:string;sku:string|null;unit:string|null;category:string;quantity:number|null;
  sales:number;cost:number;profit:number;margin:number|null }
type Report = { rows:Row[];count:number;sales:number;cost:number;profit:number;margin:number|null;
  bridge:{invoice_charges:number;unallocated_cost:number;company_gross:number}|null }
const today=()=>new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Kolkata'}).format(new Date())
const percent=(amount:number|null)=>amount===null?'—':quantities.format(amount)+'%'
const exportColumns:Column[]=[
  {key:'sales',label:'Net sales (INR)'},{key:'cost',label:'Cost of goods sold (INR)'},{key:'profit',label:'Gross profit (INR)'},{key:'margin',label:'Margin (%)'},
]

export function Profitability({access}: {access:Access}){
  const last=today()
  const [from,setFrom]=useState(last.slice(0,8)+'01')
  const [to,setTo]=useState(last)
  const [group,setGroup]=useState<Group>('product')
  const [search,setSearch]=useState('')
  const [filters,setFilters]=useState({from,to,group,search})
  const [page,setPage]=useState(0)
  const [report,setReport]=useState<Report>()
  const [error,setError]=useState('')
  const [downloadError,setDownloadError]=useState('')
  const [busy,setBusy]=useState(false)
  const canExport=access.permissions.includes('reports.export')

  useEffect(()=>{
    let active=true
    rpc<Report>('erp_profitability_read',{from_date:filters.from,to_date:filters.to,group_by:filters.group,search_term:filters.search,page_number:page})
      .then(result=>{if(active){setReport(result);setError('')}})
      .catch(err=>{if(active){setReport(undefined);setError(errorMessage(err))}})
    return()=>{active=false}
  },[filters,page])

  function apply(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    setPage(0);setReport(undefined);setError('');setDownloadError('');setFilters({from,to,group,search:search.trim()})
  }
  function move(next:number){setReport(undefined);setPage(next)}
  async function download(format:'xlsx'|'csv'){
    setBusy(true);setDownloadError('')
    try{
      const data=await rpc<Report>('erp_profitability_read',{from_date:filters.from,to_date:filters.to,group_by:filters.group,search_term:filters.search,output:format})
      const columns=[{key:'name',label:filters.group==='product'?'Product':'Category'},...(filters.group==='product'?
        [{key:'sku',label:'SKU'},{key:'category',label:'Current category'},{key:'quantity',label:'Net quantity'},{key:'unit',label:'Unit'}]:[]),
        ...exportColumns]
      const rows:ExportRow[]=[...data.rows,{name:'Selected period totals',sales:data.sales,cost:data.cost,profit:data.profit,margin:data.margin}]
      if(data.bridge)rows.push({name:'Invoice-level charges',profit:data.bridge.invoice_charges},
        {name:'Unallocated cost',cost:data.bridge.unallocated_cost},{name:'Company gross profit',profit:data.bridge.company_gross})
      const name='sr-build-tech-profitability-'+filters.group+'-'+filters.from+'-to-'+filters.to
      if(format==='xlsx')await writeWorkbook(name,columns,rows)
      else writeCsv(name,columns,rows)
    }catch(err){setDownloadError(errorMessage(err))}
    finally{setBusy(false)}
  }
  const isProduct=filters.group==='product'
  return <>
    <div className="page-heading"><div><h1>Product profitability</h1><p>Compare net sales, recorded costs, and gross profit by product or current category.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>Group by<select value={group} onChange={event=>setGroup(event.target.value as Group)}><option value="product">Product</option><option value="category">Category</option></select></label>
      <label>From<input type="date" max={to} required value={from} onChange={event=>setFrom(event.target.value)}/></label>
      <label>Through<input type="date" min={from} max={last} required value={to} onChange={event=>setTo(event.target.value)}/></label>
      <label><span>Search</span><span className="search"><Search size={16}/><input aria-label="Search profit report" value={search} maxLength={100}
        placeholder={group==='product'?'Product, SKU or category':'Category'} onChange={event=>setSearch(event.target.value)}/></span></label>
      <button className="primary">Apply filters</button>
    </form>
    {error&&<div role="alert" className="notice error">{error}</div>}
    {!report&&!error&&<div role="status" className="panel empty">Loading profitability…</div>}
    {report&&<>
      <div className="stats statement-stats">
        {([['Net product sales',money.format(report.sales)],['Cost of goods sold',money.format(report.cost)],
          ['Gross profit',money.format(report.profit)],['Gross margin',percent(report.margin)]] as const).map(([label,value])=>
          <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head"><div><h2>{isProduct?'Profit by product':'Profit by category'}</h2><p>{filters.from} through {filters.to}{filters.search&&' · '+filters.search}</p></div>
          {canExport&&<div className="row-actions"><button className="secondary" disabled={busy} onClick={()=>download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={busy} onClick={()=>download('csv')}>CSV</button></div>}</div>
        {downloadError&&<div role="alert" className="notice error">{downloadError}</div>}
        <Table headers={[isProduct?'Product':'Category',...(isProduct?['Category','Net quantity']:[]),'Net sales','Cost','Gross profit','Margin']}
          empty={!report.rows.length&&'No matching product activity in this period.'}>
          {report.rows.map(row=><tr key={row.id??'uncategorised'}><td><strong>{row.name}</strong>{row.sku&&<small className="cell-meta">{row.sku}</small>}</td>
            {isProduct&&<><td>{row.category}</td><td>{quantities.format(row.quantity??0)} {row.unit}</td></>}
            <td>{money.format(row.sales)}</td><td>{money.format(row.cost)}</td><td>{money.format(row.profit)}</td><td>{percent(row.margin)}</td></tr>)}
        </Table>
        {report.count>25&&<div className="pager"><span>Page {page+1} of {Math.ceil(report.count/25)}</span>
          <button className="secondary" disabled={!page||busy} onClick={()=>move(page-1)}>Previous</button>
          <button className="secondary" disabled={(page+1)*25>=report.count||busy} onClick={()=>move(page+1)}>Next</button></div>}
      </section>
      {report.bridge&&<section className="panel">
        <div className="panel-head"><h2>Company gross profit reconciliation</h2></div>
        <Table headers={['Component','Amount']} empty={false}>
          <tr><td>Gross profit attributed to products</td><td>{money.format(report.profit)}</td></tr>
          <tr><td>Invoice-level charges</td><td>{money.format(report.bridge.invoice_charges)}</td></tr>
          <tr><td>Less unallocated cost</td><td>{money.format(report.bridge.unallocated_cost)}</td></tr>
          <tr><td><strong>Company gross profit</strong></td><td><strong>{money.format(report.bridge.company_gross)}</strong></td></tr>
        </Table>
      </section>}
    </>}
  </>
}
