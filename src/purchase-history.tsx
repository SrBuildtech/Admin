import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { errorMessage, rpc } from './access'
import { Table } from './controls'
import { money, quantities } from './trade-model'

type HistoricalLine = {
  id:string; vendor:string; reference:string; invoice_date:string; sku:string; product_name:string; quantity:number; unit:string
  rate?:number; gst?:number; freight_loading?:number; total?:number
}

export function PurchaseHistory({ prices }: {prices:boolean}) {
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(0)
  const [revision,refresh]=useState(0)
  const [rows,setRows]=useState<HistoricalLine[]>()
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      rpc<HistoricalLine[]>('erp_cutover_history',{search_term:query,page_number:page}).then(result=>{
        if(active){setRows(result);setError('')}
      }).catch(err=>{if(active){setRows(undefined);setError(errorMessage(err))}})
    },150)
    return()=>{active=false;clearTimeout(timer)}
  },[query,page,revision])

  return <section className="panel">
    <div className="panel-head"><div><h2>Historical purchase lines</h2><p className="hint">Archived vendor transactions imported from Excel.</p></div>
      <label className="search"><Search size={18}/><input aria-label="Search purchase history" value={query} placeholder="Search…"
        onChange={event=>{setRows(undefined);setPage(0);setQuery(event.target.value)}}/></label></div>
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>refresh(value=>value+1)}>Retry</button></div>}
    {!rows && !error && <div className="empty" role="status">Loading history…</div>}
    {rows && <Table headers={['Invoice date','Vendor','Reference','Product','Quantity',...(prices?['Rate','GST','Freight & loading','Line total']:[])]}
      empty={!rows.length && 'No matching historical purchases.'}>
      {rows.slice(0,25).map(row=><tr key={row.id}><td>{row.invoice_date}</td><td>{row.vendor}</td><td><strong>{row.reference}</strong></td>
        <td>{row.product_name}<small className="cell-meta">{row.sku}</small></td><td>{quantities.format(row.quantity)} {row.unit}</td>
        {prices && [row.rate,row.gst,row.freight_loading,row.total].map((value,index)=><td key={index}>{value===undefined?'—':money.format(value)}</td>)}</tr>)}
    </Table>}
    {(page>0 || (rows?.length ?? 0)>25) && <div className="pager"><span>Page {page+1}</span>
      <button className="secondary" disabled={!page} onClick={()=>{setRows(undefined);setPage(page-1)}}>Previous</button>
      <button className="secondary" disabled={(rows?.length ?? 0)<=25} onClick={()=>{setRows(undefined);setPage(page+1)}}>Next</button></div>}
  </section>
}
