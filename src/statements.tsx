import { useEffect, useState, type FormEvent } from 'react'
import { Download, ReceiptText } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money } from './trade-model'
import { type Column, type ExportRow, writeCsv, writeReportPdf, writeWorkbook } from './workbook'

type Kind = 'customer'|'vendor'
type ContactChoice = { id:string;name:string;phone?:string;gstin?:string }
type Period = { id:string;from:string;to:string }
type Entry = { id:string;kind:string;label:string;reference:string;memo:string;booked_on:string;debit:number;credit:number;balance:number }
type Statement = {
  name:string;party_kind:Kind;gstin:string;opening_balance:number;closing_balance:number;debit_total:number;credit_total:number;count:number;rows:Entry[]
}
type Format = 'xlsx'|'csv'|'pdf'
const pageSize=25
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const columns:Column[]=[{key:'date',label:'Date'},{key:'label',label:'Entry'},{key:'reference',label:'Reference'},
  {key:'memo',label:'Details'},{key:'debit',label:'Debit (INR)'},{key:'credit',label:'Credit (INR)'},{key:'balance',label:'Balance (INR)'}]

export function Statements({access}: {access:Access}) {
  const canExport=access.permissions.includes('payments.export')
  const canPrint=access.permissions.includes('payments.print')
  const lastDate=today()
  const [kind,setKind]=useState<Kind>('customer')
  const [selected,setSelected]=useState<ContactChoice>()
  const [from,setFrom]=useState(lastDate.slice(0,8)+'01')
  const [to,setTo]=useState(lastDate)
  const [period,setPeriod]=useState<Period>()
  const [page,setPage]=useState(0)
  const [statement,setStatement]=useState<Statement>()
  const [error,setError]=useState('')
  const [downloadError,setDownloadError]=useState('')
  const [downloading,setDownloading]=useState(false)

  useEffect(()=>{
    if(!period)return
    let active=true
    rpc<Statement>('erp_statement_read',{party_key:period.id,from_date:period.from,to_date:period.to,page_number:page})
      .then(result=>{if(active){setStatement(result);setError('')}})
      .catch(err=>{if(active){setStatement(undefined);setError(errorMessage(err))}})
    return()=>{active=false}
  },[period,page])

  function clear(){
    setPeriod(undefined);setStatement(undefined);setPage(0);setError('');setDownloadError('')
  }
  function view(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!selected)return
    setError('');setDownloadError('');setStatement(undefined);setPage(0)
    setPeriod({id:selected.id,from,to})
  }

  async function download(format:Format){
    if(!period)return
    setDownloading(true);setDownloadError('')
    try{
      const result=await rpc<Statement>('erp_statement_read',{party_key:period.id,from_date:period.from,to_date:period.to,output:format})
      const rows:ExportRow[]=[
        {date:period.from,label:'Opening balance',reference:result.name,memo:result.gstin?'GSTIN '+result.gstin:'',balance:result.opening_balance},
        ...result.rows.map(row=>({date:row.booked_on,label:row.label,reference:row.reference,memo:row.memo,debit:row.debit,credit:row.credit,balance:row.balance})),
        {date:period.to,label:'Period totals',debit:result.debit_total,credit:result.credit_total},
        {date:period.to,label:'Closing balance',reference:result.name,balance:result.closing_balance},
      ]
      const stem=result.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,55)
      const filename='sr-build-tech-'+result.party_kind+'-'+(stem || 'contact')+'-'+period.from+'-to-'+period.to
      if(format==='xlsx')await writeWorkbook(filename,columns,rows)
      else if(format==='csv')writeCsv(filename,columns,rows)
      else await writeReportPdf(filename,(result.party_kind==='customer'?'Customer':'Vendor')+' statement - '+result.name,columns,rows)
    }catch(err){setDownloadError(errorMessage(err))}
    finally{setDownloading(false)}
  }

  return <>
    <div className="page-heading"><div><h1>Customer & vendor statements</h1><p>Review debit and credit entries and the balance after each transaction.</p></div></div>
    <section className="panel statement-filter">
      <div className="panel-head"><h2>Statement filters</h2></div>
      <form className="exchange-form" onSubmit={view}>
        <div className="field-grid"><label>Contact type<select value={kind} onChange={event=>{
          setKind(event.target.value as Kind);setSelected(undefined);clear()
        }}><option value="customer">Customer</option><option value="vendor">Vendor</option></select></label>
          <ContactPicker key={kind} kind={kind} value={selected} select={contact=>{setSelected(contact);clear()}}/></div>
        <div className="field-grid"><label>From date<input type="date" value={from} max={to} required onChange={event=>setFrom(event.target.value)}/></label>
          <label>Through date<input type="date" value={to} min={from} max={lastDate} required onChange={event=>setTo(event.target.value)}/></label></div>
        <div><button className="primary" disabled={!selected}>View statement</button></div>
      </form>
    </section>
    {error && <div role="alert" className="notice error">{error}</div>}
    {period && !statement && !error && <div role="status" className="empty panel">Loading statement…</div>}
    {statement && period && <>
      <div className="stats statement-stats">
        {([['Opening balance',statement.opening_balance],['Debits in period',statement.debit_total],['Credits in period',statement.credit_total],
          ['Closing balance',statement.closing_balance]] as const).map(([label,amount])=><div className="stat" key={label}>
          <div><p>{label}</p><strong>{money.format(amount)}</strong></div><span className="feature-icon"><ReceiptText size={18}/></span>
        </div>)}
      </div>
      <section className="panel">
        <div className="panel-head"><div><h2>{statement.name}</h2><p>{period.from} through {period.to}{statement.gstin&&' ·GSTIN '+statement.gstin}</p></div>
          <div className="row-actions">
            {canExport&&<><button className="secondary" disabled={downloading} onClick={()=>download('xlsx')}><Download size={16}/> Excel</button>
              <button className="secondary" disabled={downloading} onClick={()=>download('csv')}>CSV</button></>}
            {canPrint&&<button className="secondary" disabled={downloading} onClick={()=>download('pdf')}>PDF</button>}
          </div></div>
        <p className="finance-hint">{statement.party_kind==='customer'?'Debit entries increase the amount owed by the customer.':'Credit entries increase the amount owed to the vendor.'}</p>
        {downloadError && <div role="alert" className="notice error">{downloadError}</div>}
        <Table headers={['Date','Entry','Reference','Debit','Credit','Running balance']} empty={!statement.rows.length&&'No transactions in this period.'}>
          {statement.rows.map(row=><tr key={row.kind+row.id}><td>{row.booked_on}</td><td>{row.label}</td>
            <td className="address-cell"><strong>{row.reference}</strong>{row.memo&&<small className="cell-meta">{row.memo}</small>}</td>
            <td>{row.debit?money.format(row.debit):'—'}</td><td>{row.credit?money.format(row.credit):'—'}</td>
            <td><strong>{money.format(row.balance)}</strong></td></tr>)}
        </Table>
        {statement.count>pageSize&&<div className="pager"><span>Page {page+1} of {Math.ceil(statement.count/pageSize)}</span>
          <button className="secondary" disabled={!page||downloading} onClick={()=>{setStatement(undefined);setPage(page-1)}}>Previous</button>
          <button className="secondary" disabled={statement.count<=(page+1)*pageSize||downloading} onClick={()=>{setStatement(undefined);setPage(page+1)}}>Next</button>
        </div>}
      </section>
    </>}
  </>
}

function ContactPicker({kind,value,select}: {kind:Kind;value?:ContactChoice;select:(value:ContactChoice)=>void}) {
  const [open,setOpen]=useState(false)
  const [term,setTerm]=useState('')
  const [options,setOptions]=useState<ContactChoice[]>()
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!open)return
    let active=true
    const timer=setTimeout(()=>{
      rpc<ContactChoice[]>('erp_statement_contacts',{party_kind:kind,search_term:term})
        .then(result=>{if(active){setOptions(result);setError('')}})
        .catch(err=>{if(active)setError(errorMessage(err))})
    },175)
    return()=>{active=false;clearTimeout(timer)}
  },[kind,open,term])
  function choose(contact:ContactChoice){select(contact);setOpen(false)}
  return <div className="picker"><label>{kind==='customer'?'Find customer':'Find vendor'}
    <input value={open?term:value?.name ?? ''} placeholder="Search name, phone or GSTIN" onFocus={()=>{if(!open){setTerm('');setOptions(undefined);setOpen(true)}}}
      onChange={event=>{setTerm(event.target.value);setOptions(undefined);setError('')}}
      onKeyDown={event=>{
        if(event.key==='Enter'&&open){event.preventDefault();if(options?.length===1)choose(options[0])}
        if(event.key==='Escape'&&open){event.preventDefault();setOpen(false)}
      }}/></label>
    {open&&<div className="picker-results">
      {error?<p role="alert">{error}</p>:!options?<p role="status">Searching…</p>:options.length?
        options.map(contact=><button type="button" key={contact.id} onClick={()=>choose(contact)}><strong>{contact.name}</strong>
          {(contact.phone || contact.gstin)&&<small>{[contact.phone,contact.gstin].filter(Boolean).join(' · ')}</small>}</button>):<p>No matching contacts.</p>}
      <button type="button" className="quiet" onClick={()=>setOpen(false)}>Close search</button>
    </div>}
  </div>
}
