import { useEffect,useState } from 'react'
import { Download, Search } from 'lucide-react'
import { errorMessage,rpc,type Access } from './access'
import { Table } from './controls'
import { ToolbarButton } from './toolbar-button'
import { money } from './trade-model'
import { type Column,type ExportRow,writeCsv,writeWorkbook } from './workbook'

const buckets = {
  all:'All balances',current:'Current',d1_30:'1–30 days',d31_60:'31–60 days',d61_90:'61–90 days',d91_plus:'91+ days',undated:'No due date',
} as const
type Bucket=keyof typeof buckets
type Side='receivables'|'payables'
type Row={id:string;reference:string;external_reference:string;party:string;document_date:string;opening:boolean;
  due_on:string|null;days_past_due:number|null;balance:number;bucket:Exclude<Bucket,'all'>}
type Report={as_of:string;totals:Record<Exclude<Bucket,'all'>|'overdue'|'total',number>;count:number;rows:Row[]}
const columns:Column[]=[
  {key:'as_of',label:'As of'},{key:'reference',label:'Document'},{key:'external_reference',label:'Supplier reference'},
  {key:'party',label:'Contact'},{key:'document_date',label:'Document date'},{key:'due_on',label:'Due date'},
  {key:'bucket',label:'Aging bucket'},{key:'overdue_days',label:'Days overdue'},{key:'balance',label:'Outstanding (INR)'},
]
export function Aging({access}: {access:Access}){
  const canExport=access.permissions.includes('payments.export')
  const [side,setSide]=useState<Side>('receivables')
  const [bucket,setBucket]=useState<Bucket>('all')
  const [term,setTerm]=useState('')
  const [page,setPage]=useState(0)
  const [revision,refresh]=useState(0)
  const [report,setReport]=useState<Report>()
  const [error,setError]=useState('')
  const [downloadError,setDownloadError]=useState('')
  const [busy,setBusy]=useState(false)

  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      rpc<Report>('erp_aging_read',{side,bucket_key:bucket,search_term:term,page_number:page})
        .then(result=>{if(active){setReport(result);setError('')}})
        .catch(err=>{if(active){setReport(undefined);setError(errorMessage(err))}})
    },150)
    return()=>{active=false;clearTimeout(timer)}
  },[side,bucket,term,page,revision])

  function reset(){setReport(undefined);setPage(0);setError('');setDownloadError('')}
  function chooseSide(next:Side){
    if(next===side)return
    reset();setSide(next);setBucket('all');setTerm('')
  }
  function chooseBucket(next:Bucket){
    if(next===bucket)return
    reset();setBucket(next)
  }
  async function download(format:'xlsx'|'csv'){
    setBusy(true);setDownloadError('')
    try{
      const result=await rpc<Report>('erp_aging_read',{side,bucket_key:bucket,search_term:term,output:format})
      const records:ExportRow[]=result.rows.map(row=>({...row,as_of:result.as_of,
        bucket:buckets[row.bucket],overdue_days:row.days_past_due===null?null:Math.max(0,row.days_past_due)}))
      const filename='sr-build-tech-'+side+'-aging-'+result.as_of
      if(format==='xlsx')await writeWorkbook(filename,columns,records)
      else writeCsv(filename,columns,records)
    }catch(err){setDownloadError(errorMessage(err))}
    finally{setBusy(false)}
  }
  return <>
    <div className="page-heading"><div><h1>Receivables & payables aging</h1><p>Review open customer and vendor balances by due date.</p></div></div>
    <div className="finance-tabs" aria-label="Aging reports">
      <button className={side==='receivables'?'primary':'secondary'} aria-pressed={side==='receivables'} onClick={()=>chooseSide('receivables')}>Receivables</button>
      <button className={side==='payables'?'primary':'secondary'} aria-pressed={side==='payables'} onClick={()=>chooseSide('payables')}>Payables</button>
    </div>
    {error&&<div role="alert" className="notice error">{error}<button className="secondary" onClick={()=>refresh(value=>value+1)}>Retry</button></div>}
    {report&&<div className="stats statement-stats">
      {([['Total outstanding',report.totals.total],['Overdue',report.totals.overdue],['No due date',report.totals.undated]] as const)
        .map(([label,value])=><div className="stat" key={label}><div><p>{label}</p><strong>{money.format(value)}</strong></div></div>)}
    </div>}
    <section className="panel">
      <div className="panel-head">
        <div><h2>{side==='receivables'?'Customer balances':'Vendor balances'}</h2>
          {report&&<p>As of {report.as_of} · {report.count} matching balances</p>}</div>
        <div className="row-actions">
          <label className="search"><Search size={16}/><input aria-label="Search balances" placeholder="Contact or reference"
            value={term} maxLength={100} onChange={event=>{reset();setTerm(event.target.value)}}/></label>
          {canExport&&<><ToolbarButton icon={Download} disabled={busy||!report} onClick={()=>download('xlsx')}>Excel</ToolbarButton>
            <ToolbarButton icon={Download} disabled={busy||!report} onClick={()=>download('csv')}>CSV</ToolbarButton></>}
        </div>
      </div>
      <div className="finance-tabs aging-buckets" aria-label="Aging buckets">
        {(Object.keys(buckets) as Bucket[]).map(key=><button key={key} type="button" aria-pressed={key===bucket}
          className={key===bucket?'primary':'secondary'} onClick={()=>chooseBucket(key)}>
          {buckets[key]}{report&&key!=='all'&&<span> · {money.format(report.totals[key])}</span>}</button>)}
      </div>
      {downloadError&&<div role="alert" className="notice error">{downloadError}</div>}
      {!report&&!error&&<div role="status" className="empty">Loading balances…</div>}
      {report&&<>
        <Table headers={['Document','Contact','Document date','Due date','Aging','Outstanding']} empty={!report.rows.length&&'No matching open balances.'}>
          {report.rows.map(row=><tr key={row.id}><td><strong>{row.reference}</strong>
            {row.external_reference&&<small className="cell-meta">{row.external_reference}</small>}
            {row.opening&&<small className="cell-meta">Opening balance</small>}</td>
            <td>{row.party}</td><td>{row.document_date}</td><td>{row.due_on??'—'}</td>
            <td><span className={'badge '+((row.days_past_due??0)>0?'amber':'')}>{buckets[row.bucket]}</span>
              {(row.days_past_due??0)>0&&<small className="cell-meta">{row.days_past_due} days overdue</small>}</td>
            <td><strong>{money.format(row.balance)}</strong></td></tr>)}
        </Table>
        {report.count>25&&<div className="pager"><span>Page {page+1} of {Math.ceil(report.count/25)}</span>
          <button className="secondary" disabled={!page||busy} onClick={()=>{setReport(undefined);setPage(page-1)}}>Previous</button>
          <button className="secondary" disabled={(page+1)*25>=report.count||busy} onClick={()=>{setReport(undefined);setPage(page+1)}}>Next</button></div>}
      </>}
    </section>
  </>
}
