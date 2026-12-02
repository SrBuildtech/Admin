import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Printer, Search } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { type Supplier } from './billing'
import { Modal, Table } from './controls'
import { useWarehouses } from './fulfil-fields'
import { documentNumber, formatDate, localGstName, money, quantities, stateName, type Contact, type DocumentRow } from './trade-model'

type SourceLine = { id:string; product_name:string; unit:string; fractional:boolean; remaining:number; open_delivery:boolean }
type Source = { id:string; number:number; party:string; lines:SourceLine[] }
type ReturnLine = { invoice_line_id:string; item:string; unit:string; quantity:number; hsn_sac?:string; restock:boolean; taxable:number; cgst:number; sgst:number; igst:number }
type Preview = { lines:ReturnLine[]; taxable:number; cgst:number; sgst:number; igst:number; total:number; refund:number; warehouse?:string }
type Note = Omit<Preview,'refund'> & {
  id:string; number:number; invoice_number:number; invoice_date:string; created_at:string; party:string; reason:string;
  supplier?:Supplier | null; customer:Contact; supplier_state:string; supply_state:string;
  refund?:number; refund_method?:string; refund_reference?:string
}
type ReturnInput = { invoice_id:string; warehouse_id:string; reason:string; lines:{ invoice_line_id:string; quantity:string; restock:boolean }[] }
const methods = { cash:'Cash',upi:'UPI',bank_transfer:'Bank transfer',credit_card:'Credit card',debit_card:'Debit card' }
const noteNumber = (value:number) => 'CN-'+String(value).padStart(5,'0')

export function ReturnsWorkspace({access, initialInvoice}: {access:Access;initialInvoice?:DocumentRow}) {
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(0)
  const [revision,refresh]=useState(0)
  const [rows,setRows]=useState<Note[]>()
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [create,setCreate]=useState(Boolean(initialInvoice))
  const [selected,setSelected]=useState<string>()
  const canApprove=access.permissions.includes('sales.approve')
  const canPrint=access.permissions.includes('sales.print')
  const canRestock=access.permissions.includes('inventory.edit')
  const canRefund=access.permissions.includes('payments.manage_payments')

  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      rpc<Note[]>('erp_returns_read',{search_term:query,page_number:page}).then(result=>{
        if(active){setRows(result);setError('')}
      }).catch(err=>{if(active){setRows(undefined);setError(errorMessage(err))}})
    },150)
    return()=>{active=false;clearTimeout(timer)}
  },[query,page,revision])

  return <>
    <div className="page-heading"><div><h1>Returns & credit notes</h1>
      <p>Credit posted invoices and route returned goods back to a warehouse when they can be resold.</p></div>
      {canApprove && <button className="primary" onClick={()=>setCreate(true)}><Plus size={18}/> New return</button>}</div>
    {notice && <div className="notice" role="status">{notice}</div>}
    <section className="panel">
      <div className="panel-head"><h2>Credit notes</h2><label className="search"><Search size={18}/><input value={query} placeholder="Search…"
        aria-label="Search credit notes" onChange={event=>{setRows(undefined);setPage(0);setQuery(event.target.value)}}/></label></div>
      {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>refresh(value=>value+1)}>Retry</button></div>}
      {!rows && !error && <div className="empty" role="status">Loading credit notes…</div>}
      {rows && <Table headers={['Credit note','Original invoice','Customer','Posted','Total credit','Actions']} empty={!rows.length && 'No matching credit notes.'}>
        {rows.slice(0,25).map(row=><tr key={row.id}><td><strong>{noteNumber(row.number)}</strong></td><td>{documentNumber('sales',row.invoice_number)}</td>
          <td>{row.party}</td><td>{formatDate(row.created_at)}</td><td>{money.format(row.total)}</td>
          <td><button className="quiet" onClick={()=>setSelected(row.id)}>Open</button></td></tr>)}</Table>}
      {(page>0 || (rows?.length ?? 0)>25) && <div className="pager"><span>Page {page+1}</span>
        <button className="secondary" disabled={!page} onClick={()=>{setRows(undefined);setPage(page-1)}}>Previous</button>
        <button className="secondary" disabled={(rows?.length ?? 0)<=25} onClick={()=>{setRows(undefined);setPage(page+1)}}>Next</button></div>}
    </section>
    {create && canApprove && <ReturnEditor initialInvoice={initialInvoice} canRestock={canRestock} canRefund={canRefund} close={()=>setCreate(false)}
      posted={id=>{setCreate(false);setSelected(id);setNotice('Credit note posted.');refresh(value=>value+1)}}/>}
    {selected && <CreditDocument id={selected} close={()=>setSelected(undefined)} canPrint={canPrint}/>}
  </>
}

function ReturnEditor({initialInvoice,canRestock,canRefund,close,posted}: {
  initialInvoice?:DocumentRow; canRestock:boolean; canRefund:boolean; close:()=>void; posted:(id:string)=>void
}) {
  const [source,setSource]=useState<Source>()
  const [invoice,setInvoice]=useState(initialInvoice)
  const [search,setSearch]=useState('')
  const [searching,setSearching]=useState(!initialInvoice)
  const [choices,setChoices]=useState<DocumentRow[]>()
  const [quantity,setQuantity]=useState<Record<string,string>>({})
  const [restock,setRestock]=useState<Record<string,boolean>>({})
  const [warehouse,setWarehouse]=useState('')
  const [reason,setReason]=useState('')
  const [review,setReview]=useState<Preview>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [searchError,setSearchError]=useState('')
  const request=useRef<{ id:string; input:string } | null>(null)
  const { locations,error:locationError }=useWarehouses(canRestock)
  const needsWarehouse=Object.values(restock).some(Boolean)

  useEffect(()=>{
    if (!searching) return
    let active=true
    const timer=setTimeout(()=>{
      rpc<{ rows:DocumentRow[] }>('erp_trade_directory',{section:'sales',search_term:search,page_number:0}).then(result=>{
        if(active){setChoices(result.rows.slice(0,25));setSearchError('')}
      }).catch(err=>{if(active)setSearchError(errorMessage(err))})
    },175)
    return()=>{active=false;clearTimeout(timer)}
  },[search,searching])
  useEffect(()=>{
    if(!invoice)return
    let active=true
    rpc<Source>('erp_returns_source',{invoice_key:invoice.id}).then(result=>{if(active)setSource(result)})
      .catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[invoice?.id])

  function payload():ReturnInput {
    return {
      invoice_id:invoice!.id,warehouse_id:needsWarehouse?warehouse:'',reason,
      lines:Object.entries(quantity).filter(([,value])=>Number(value)>0).map(([key,value])=>({invoice_line_id:key,quantity:value,restock:restock[key] ?? false})),
    }
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(!invoice || !source)return
    setBusy(true);setError('')
    try {
      const input=payload()
      if(!review){
        const result=await rpc<Preview>('erp_returns_preview',{payload:input})
        setReview(result);request.current=null
        return
      }
      const fields=Object.fromEntries(new FormData(event.currentTarget))
      const final={...input,...fields}
      const fingerprint=JSON.stringify(final)
      if(request.current?.input!==fingerprint)request.current={id:crypto.randomUUID(),input:fingerprint}
      const result=await rpc<{id:string}>('erp_returns_post',{payload:final,request_id:request.current.id,expected:review})
      posted(result.id)
    } catch(err){setError(errorMessage(err))}
    finally{setBusy(false)}
  }

  const valid=Boolean(source && reason.trim() && Object.values(quantity).some(value=>Number(value)>0) && (!needsWarehouse || warehouse))
  return <Modal title={review?'Review credit note':'New customer return'} close={close} busy={busy} wide><form onSubmit={submit}>
    <div className="modal-body">
      {!review && <>
        <div className="picker"><label>Find invoice<input value={searching?search:invoice?documentNumber('sales',invoice.number)+' · '+invoice.party:''}
          placeholder="Invoice number or customer" onFocus={()=>setSearching(true)}
          onChange={event=>{setChoices(undefined);setSearchError('');setSearch(event.target.value)}}
          onKeyDown={event=>{if(searching && event.key==='Enter')event.preventDefault();if(searching && event.key==='Escape'){event.stopPropagation();event.preventDefault();setSearching(false)}}}/></label>
          {searching && <div className="picker-results">
            {searchError?<p role="alert">{searchError}</p>:!choices?<p>Loading invoices…</p>:!choices.length?<p>No matching invoices.</p>:
              choices.map(row=><button key={row.id} type="button" onClick={()=>{
                if(row.id!==invoice?.id){setSource(undefined);setInvoice(row);setQuantity({});setRestock({});setWarehouse('');setError('')}
                setSearching(false)
              }}><strong>{documentNumber('sales',row.number)}</strong><small>{row.party}</small></button>)}
            <button className="quiet" type="button" onClick={()=>setSearching(false)}>Close search</button>
          </div>}
        </div>
        {source && <>
          <Table headers={['Item','Remaining','Return quantity','Disposition']} empty={false}>
            {source.lines.map(line=><tr key={line.id}><td><strong>{line.product_name}</strong>
              {line.open_delivery && <small className="cell-meta">Open delivery</small>}</td><td>{quantities.format(line.remaining)} {line.unit}</td>
              <td><input type="number" aria-label={'Return quantity for '+line.product_name} min="0" max={line.remaining}
                step={line.fractional?'.001':'1'} value={quantity[line.id] ?? ''} disabled={line.open_delivery || line.remaining<=0}
                onChange={event=>{const value=event.target.value;setQuantity(prev=>({...prev,[line.id]:value}));if(!Number(value))setRestock(prev=>({...prev,[line.id]:false}))}}/></td>
              <td>{canRestock?<label className="checkbox"><input type="checkbox" disabled={!Number(quantity[line.id])} checked={restock[line.id] ?? false}
                onChange={event=>setRestock(prev=>({...prev,[line.id]:event.target.checked}))}/> Restock</label>:'No restock'}</td></tr>)}</Table>
          {needsWarehouse && <label>Return to warehouse<select value={warehouse} required onChange={event=>setWarehouse(event.target.value)}>
            <option value="">Select a warehouse</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select>
            {locationError && <span role="alert">{locationError}</span>}</label>}
          <label>Reason<textarea required maxLength={500} rows={3} value={reason} onChange={event=>setReason(event.target.value)}/></label>
        </>}
      </>}
      {review && <>
        <div className="notice">{documentNumber('sales',source!.number)} · {source?.party} · {reason}</div>
        <CreditLines lines={review.lines}/>
        <CreditTotals {...review} split={review.igst===0}/>
        {review.refund>0 && (canRefund?<fieldset className="finance-fields">
          <p>Record the completed refund of <strong>{money.format(review.refund)}</strong>.</p>
          <div className="field-grid"><label>Refund method<select name="refund_method" required defaultValue=""><option value="">Select method</option>
            {Object.entries(methods).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
            <label>Refund reference<input name="refund_reference" required maxLength={150}/></label></div>
        </fieldset>:<div className="notice error" role="alert">This credit requires a refund. A user with Manage payments permission must post it.</div>)}
      </>}
      {error && <div className="notice error" role="alert">{error}</div>}
    </div>
    <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={review?()=>{setReview(undefined);setError('')}:close}>
      {review?'Back to return':'Cancel'}</button>
      <button className="primary" disabled={busy || !valid || Boolean(review && review.refund>0 && !canRefund)}>
        {busy?'Working…':review?'Post credit note':'Review credit'}</button></div>
  </form></Modal>
}

function CreditLines({lines}: {lines:ReturnLine[]}) {
  return <Table headers={['Item','HSN / SAC','Quantity','Stock','Taxable','GST','Line credit']} empty={false}>
    {lines.map(line=><tr key={line.invoice_line_id}><td>{line.item}</td><td>{line.hsn_sac || '—'}</td><td>{quantities.format(line.quantity)} {line.unit}</td>
      <td>{line.restock?'Restock':'No restock'}</td><td>{money.format(line.taxable)}</td><td>{money.format(line.cgst+line.sgst+line.igst)}</td>
      <td>{money.format(line.taxable+line.cgst+line.sgst+line.igst)}</td></tr>)}</Table>
}
function CreditTotals({taxable,cgst,sgst,igst,total,split,state,refund}: {
  taxable:number;cgst:number;sgst:number;igst:number;total:number;split:boolean;state?:string;refund?:number
}) {
  return <dl className="totals">
    <div><dt>Taxable credit</dt><dd>{money.format(taxable)}</dd></div>
    {split?<><div><dt>CGST</dt><dd>{money.format(cgst)}</dd></div><div><dt>{state?localGstName(state):'SGST / UTGST'}</dt><dd>{money.format(sgst)}</dd></div></>:
      <div><dt>IGST</dt><dd>{money.format(igst)}</dd></div>}
    <div className="gst-total"><dt>GST</dt><dd>{money.format(cgst+sgst+igst)}</dd></div>
    <div className="grand-total"><dt>Total credit</dt><dd>{money.format(total)}</dd></div>
    {Boolean(refund) && <div><dt>Refund</dt><dd>{money.format(refund!)}</dd></div>}
  </dl>
}

function CreditDocument({id,close,canPrint}: {id:string;close:()=>void;canPrint:boolean}) {
  const [note,setNote]=useState<Note>()
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    rpc<Note[]>('erp_returns_read',{note_key:id}).then(result=>{
      if(active){if(result[0])setNote(result[0]);else setError('Credit note not found.')}
    }).catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[id])
  return <Modal title="Credit note" close={close} wide>
    <div className="modal-body">
      {error && <div role="alert" className="notice error">{error}</div>}
      {!note && !error && <p role="status">Loading credit note…</p>}
      {note && <article className="invoice-print">
        <div className="invoice-heading"><div><p>{note.supplier?.legal_name ?? 'SR Build Tech'}</p><h2>Credit note {noteNumber(note.number)}</h2>
          {note.supplier?.address && <p className="invoice-address">{note.supplier.address}</p>}
          {note.supplier?.gstin && <p>GSTIN {note.supplier.gstin}</p>}</div><div>{formatDate(note.created_at)}</div></div>
        <div className="invoice-parties"><div><p>Customer</p><strong>{note.party}</strong>
          {note.customer?.address && <p className="invoice-address">{note.customer.address}</p>}
          {note.customer?.gstin && <p>GSTIN {note.customer.gstin}</p>}</div>
          <div><p>Original invoice</p><strong>{documentNumber('sales',note.invoice_number)}</strong><p>{formatDate(note.invoice_date)}</p>
          <p>Place of supply · {stateName(note.supply_state)}</p></div></div>
        <p>Reason · {note.reason}</p>
        {note.warehouse && <p>Restock location · {note.warehouse}</p>}
        <CreditLines lines={note.lines}/>
        <CreditTotals {...note} state={note.supplier_state} split={note.supplier_state===note.supply_state}/>
        {Boolean(note.refund) && note.refund_method && <p>Refund · {methods[note.refund_method as keyof typeof methods]} · {note.refund_reference}</p>}
      </article>}
    </div>
    <div className="modal-footer"><button className="secondary" onClick={close}>Close</button>
      {note && canPrint && <button className="primary" onClick={()=>window.print()}><Printer size={17}/> Print credit note</button>}</div>
  </Modal>
}
