import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Printer, Search } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { type Supplier } from './billing'
import { SearchableSelect, Modal, Table } from './controls'
import { useWarehouses } from './fulfil-fields'
import { documentNumber, formatDate, localGstName, money, quantities, stateName, type Contact, type DocumentRow } from './trade-model'

type SourceLine = { id:string; product_name:string; unit:string; fractional:boolean; remaining:number; open_delivery:boolean }
type Source = { id:string; number:number; invoice_ref?:string; party:string; lines:SourceLine[] }
type ReturnLine = { invoice_line_id?:string; purchase_line_id?:string; gst?:number; item:string; unit:string; quantity:number; hsn_sac?:string; restock:boolean; taxable:number; cgst:number; sgst:number; igst:number }
type Preview = { gst?:number; round_off?:number; lines:ReturnLine[]; taxable:number; cgst:number; sgst:number; igst:number; total:number; refund:number; warehouse?:string }
type Note = Omit<Preview,'refund'> & {
  id:string; number:number; invoice_number:number; invoice_ref?:string; invoice_date:string; purchase_number?:number; purchase_date?:string; supplier_reference?:string; vendor?:Contact; created_at:string; party:string; reason:string;
  supplier?:Supplier | null; customer:Contact; supplier_state:string; supply_state:string;
  refund?:number; refund_method?:string; refund_reference?:string; reversal_number?:number; reversed_at?:string; reversal_reason?:string
  refund_reversal_method?:string; refund_reversal_reference?:string
}
const methods = { cash:'Cash',upi:'UPI',bank_transfer:'Bank transfer',credit_card:'Credit card',debit_card:'Debit card' }
const noteNumber = (value:number,supplier:boolean) => (supplier?'SRN-':'CN-')+String(value).padStart(5,'0')
const reversalNumber = (value:number) => 'RR-'+String(value).padStart(5,'0')
const sourceNumber = (value:number,supplier:boolean,reference?:string) => reference ?? documentNumber(supplier?'purchases':'sales',value)
const returnsRpc = (operation:string,supplier:boolean) => (supplier?'erp_supplier_returns_':'erp_returns_')+operation

export function ReturnsWorkspace({access, initialDocument, supplier = false}: {access:Access;initialDocument?:DocumentRow;supplier?:boolean}) {
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(0)
  const [revision,refresh]=useState(0)
  const [rows,setRows]=useState<Note[]>()
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [create,setCreate]=useState(Boolean(initialDocument))
  const [selected,setSelected]=useState<string>()
  const canSeePrice=!supplier || access.permissions.includes('purchases.view_purchase_prices')
  const canApprove= supplier ? ['purchases.approve','purchases.view_purchase_prices','inventory.edit'].every(p=>access.permissions.includes(p)) : access.permissions.includes('sales.approve')
  const canPrint=access.permissions.includes(supplier?'purchases.print':'sales.print')
  const canRestock=access.permissions.includes('inventory.edit')
  const canRefund=access.permissions.includes('payments.manage_payments')

  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      rpc<Note[]>(returnsRpc('read',supplier),{search_term:query,page_number:page}).then(result=>{
        if(active){setRows(result);setError('')}
      }).catch(err=>{if(active){setRows(undefined);setError(errorMessage(err))}})
    },150)
    return()=>{active=false;clearTimeout(timer)}
  },[query,page,revision,supplier])

  return <>
    <div className="page-heading"><div><h1>{supplier?'Supplier returns':'Returns & credit notes'}</h1>
      <p>{supplier?'Return received goods from a warehouse and apply the supplier credit to the purchase.':'Credit posted invoices and route returned goods back to a warehouse when they can be resold.'}</p></div>
      {canApprove && <button className="primary" onClick={()=>setCreate(true)}><Plus size={18}/> New return</button>}</div>
    {notice && <div className="notice" role="status">{notice}</div>}
    <section className="panel">
      <div className="panel-head"><h2>{supplier?'Supplier return notes':'Credit notes'}</h2><label className="search"><Search size={18}/><input value={query} placeholder="Search…"
        aria-label={supplier?'Search supplier returns':'Search credit notes'} onChange={event=>{setRows(undefined);setPage(0);setQuery(event.target.value)}}/></label></div>
      {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>refresh(value=>value+1)}>Retry</button></div>}
      {!rows && !error && <div className="empty" role="status">{supplier?'Loading supplier returns…':'Loading credit notes…'}</div>}
      {rows && <Table headers={[supplier?'Return note':'Credit note',supplier?'Purchase order':'Original invoice',supplier?'Vendor':'Customer','Posted',...(canSeePrice?['Total credit']:[]),'Actions']}
        empty={!rows.length && (supplier?'No matching supplier returns.':'No matching credit notes.')}>
        {rows.slice(0,25).map(row=><tr key={row.id}><td><strong>{noteNumber(row.number,supplier)}</strong>{row.reversed_at && <small className="cell-meta">Reversed</small>}</td>
          <td>{sourceNumber(supplier?row.purchase_number!:row.invoice_number,supplier,row.invoice_ref)}{supplier && <small className="cell-meta">{row.supplier_reference}</small>}</td>
          <td>{row.party}</td><td>{formatDate(row.created_at)}</td>{canSeePrice && <td>{money.format(row.total)}</td>}
          <td><button className="quiet" onClick={()=>setSelected(row.id)}>Open</button></td></tr>)}</Table>}
      {(page>0 || (rows?.length ?? 0)>25) && <div className="pager"><span>Page {page+1}</span>
        <button className="secondary" disabled={!page} onClick={()=>{setRows(undefined);setPage(page-1)}}>Previous</button>
        <button className="secondary" disabled={(rows?.length ?? 0)<=25} onClick={()=>{setRows(undefined);setPage(page+1)}}>Next</button></div>}
    </section>
    {create && canApprove && <ReturnEditor supplier={supplier} initialDocument={initialDocument} canRestock={canRestock} canRefund={canRefund} close={()=>setCreate(false)}
      posted={id=>{setCreate(false);setSelected(id);setNotice(supplier?'Supplier return posted.':'Credit note posted.');refresh(value=>value+1)}}/>}
    {selected && <CreditDocument supplier={supplier} prices={canSeePrice} id={selected} close={()=>setSelected(undefined)}
      canPrint={canPrint} canReverse={canApprove} canRestock={canRestock} canRefund={canRefund} reversed={()=>{
        setNotice('Return reversal posted.');refresh(value=>value+1)
      }}/>}
  </>
}

function ReturnEditor({initialDocument,canRestock,canRefund,close,posted,supplier}: {
  supplier:boolean; initialDocument?:DocumentRow; canRestock:boolean; canRefund:boolean; close:()=>void; posted:(id:string)=>void
}) {
  const [source,setSource]=useState<Source>()
  const [document,setDocument]=useState(initialDocument)
  const [search,setSearch]=useState('')
  const [searching,setSearching]=useState(!initialDocument)
  const [choices,setChoices]=useState<DocumentRow[]>()
  const [quantity,setQuantity]=useState<Record<string,string>>({})
  const [restock,setRestock]=useState<Record<string,boolean>>({})
  const [warehouse,setWarehouse]=useState('')
  const [reason,setReason]=useState('')
  const [supplierReference,setSupplierReference]=useState('')
  const [review,setReview]=useState<Preview>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [searchError,setSearchError]=useState('')
  const request=useRef<{ id:string; input:string } | null>(null)
  const { locations,error:locationError }=useWarehouses(canRestock)
  const needsWarehouse=supplier || Object.values(restock).some(Boolean)

  useEffect(()=>{
    if (!searching) return
    let active=true
    const timer=setTimeout(()=>{
      const pending=supplier ? rpc<DocumentRow[]>('erp_supplier_returns_choices',{search_term:search}) :
        rpc<{ rows:DocumentRow[] }>('erp_trade_directory',{section:'sales',search_term:search,page_number:0}).then(result=>result.rows.slice(0,25))
      pending.then(result=>{if(active){setChoices(result);setSearchError('')}})
        .catch(err=>{if(active)setSearchError(errorMessage(err))})
    },175)
    return()=>{active=false;clearTimeout(timer)}
  },[search,searching,supplier])
  useEffect(()=>{
    if(!document)return
    let active=true
    rpc<Source>(returnsRpc('source',supplier),supplier?{purchase_key:document.id}:{invoice_key:document.id}).then(result=>{if(active)setSource(result)})
      .catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[document?.id,supplier])

  function payload() {
    const lines=Object.entries(quantity).filter(([,value])=>Number(value)>0)
    const common={warehouse_id:needsWarehouse?warehouse:'',reason}
    return supplier ? {...common,purchase_id:document!.id,supplier_reference:supplierReference,
      lines:lines.map(([key,value])=>({purchase_line_id:key,quantity:value}))}
      : {...common,invoice_id:document!.id,
        lines:lines.map(([key,value])=>({invoice_line_id:key,quantity:value,restock:restock[key] ?? false}))}
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(!document || !source)return
    setBusy(true);setError('')
    try {
      const input=payload()
      if(!review){
        const result=await rpc<Preview>(returnsRpc('preview',supplier),{payload:input})
        setReview(result);request.current=null
        return
      }
      const fields=Object.fromEntries(new FormData(event.currentTarget))
      const final={...input,...fields}
      const fingerprint=JSON.stringify(final)
      if(request.current?.input!==fingerprint)request.current={id:crypto.randomUUID(),input:fingerprint}
      const result=await rpc<{id:string}>(returnsRpc('post',supplier),{payload:final,request_id:request.current.id,expected:review})
      posted(result.id)
    } catch(err){setError(errorMessage(err))}
    finally{setBusy(false)}
  }

  const valid=Boolean(source && reason.trim() && (!supplier || supplierReference.trim()) && Object.values(quantity).some(value=>Number(value)>0) && (!needsWarehouse || warehouse))
  return <Modal title={review?supplier?'Review supplier return':'Review credit note':supplier?'New supplier return':'New customer return'} close={close} busy={busy} wide><form onSubmit={submit}>
    <div className="modal-body">
      {!review && <>
        <div className="picker"><label>{supplier?'Find received purchase':'Find invoice'}<input value={searching?search:document?sourceNumber(document.number,supplier,document.invoice_ref)+' · '+document.party:''}
          placeholder={supplier?'Purchase order number or vendor':'Invoice number or customer'} onFocus={()=>setSearching(true)}
          onChange={event=>{setChoices(undefined);setSearchError('');setSearch(event.target.value)}}
          onKeyDown={event=>{if(searching && event.key==='Enter')event.preventDefault();if(searching && event.key==='Escape'){event.stopPropagation();event.preventDefault();setSearching(false)}}}/></label>
          {searching && <div className="picker-results">
            {searchError?<p role="alert">{searchError}</p>:!choices?<p>Loading records…</p>:!choices.length?<p>{supplier?'No matching received purchases.':'No matching invoices.'}</p>:
              choices.map(row=><button key={row.id} type="button" onClick={()=>{
                if(row.id!==document?.id){setSource(undefined);setDocument(row);setQuantity({});setRestock({});setWarehouse('');setError('')}
                setSearching(false)
              }}><strong>{sourceNumber(row.number,supplier,row.invoice_ref)}</strong><small>{row.party}</small></button>)}
            <button className="quiet" type="button" onClick={()=>setSearching(false)}>Close search</button>
          </div>}
        </div>
        {source && <>
          <Table headers={['Item','Remaining','Return quantity',...(supplier?[]:['Disposition'])]} empty={false}>
            {source.lines.map(line=><tr key={line.id}><td><strong>{line.product_name}</strong>
              {line.open_delivery && <small className="cell-meta">Open delivery</small>}</td><td>{quantities.format(line.remaining)} {line.unit}</td>
              <td><input type="number" aria-label={'Return quantity for '+line.product_name} min="0" max={line.remaining}
                step={line.fractional?'.001':'1'} value={quantity[line.id] ?? ''} disabled={line.open_delivery || line.remaining<=0}
                onChange={event=>{const value=event.target.value;setQuantity(prev=>({...prev,[line.id]:value}));if(!Number(value))setRestock(prev=>({...prev,[line.id]:false}))}}/></td>
              {!supplier && <td>{canRestock?<label className="checkbox"><input type="checkbox" disabled={!Number(quantity[line.id])} checked={restock[line.id] ?? false}
                onChange={event=>setRestock(prev=>({...prev,[line.id]:event.target.checked}))}/> Restock</label>:'No restock'}</td>}</tr>)}</Table>
          {needsWarehouse && <label>{supplier?'Return from warehouse':'Return to warehouse'}<SearchableSelect value={warehouse} required onChange={event=>setWarehouse(event.target.value)}>
            <option value="">Select a warehouse</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</SearchableSelect>
            {locationError && <span role="alert">{locationError}</span>}</label>}
          {supplier && <label>Supplier credit reference<input required maxLength={150} value={supplierReference} onChange={event=>setSupplierReference(event.target.value)}/></label>}
          <label>Reason<textarea required maxLength={500} rows={3} value={reason} onChange={event=>setReason(event.target.value)}/></label>
        </>}
      </>}
      {review && <>
        <div className="notice">{sourceNumber(source!.number,supplier,source!.invoice_ref)} · {source?.party} · {reason}</div>
        {supplier && <p>Supplier credit reference · {supplierReference}</p>}
        {review.warehouse && <p>{supplier?'Returned from':'Restock location'} · {review.warehouse}</p>}
        <CreditLines lines={review.lines} supplier={supplier}/>
        <CreditTotals {...review} supplier={supplier} split={review.igst===0}/>
        {review.refund>0 && (canRefund?<fieldset className="finance-fields">
          <p>{supplier?'Record the supplier refund received of':'Record the completed refund of'} <strong>{money.format(review.refund)}</strong>.</p>
          <div className="field-grid"><label>Refund method<SearchableSelect name="refund_method" required defaultValue=""><option value="">Select method</option>
            {Object.entries(methods).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SearchableSelect></label>
            <label>Refund reference<input name="refund_reference" required maxLength={150}/></label></div>
        </fieldset>:<div className="notice error" role="alert">This credit requires a refund. A user with Manage payments permission must post it.</div>)}
      </>}
      {error && <div className="notice error" role="alert">{error}</div>}
    </div>
    <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={review?()=>{setReview(undefined);setError('')}:close}>
      {review?'Back to return':'Cancel'}</button>
      <button className="primary" disabled={busy || !valid || Boolean(review && review.refund>0 && !canRefund)}>
        {busy?'Working…':review?supplier?'Post supplier return':'Post credit note':supplier?'Review return':'Review credit'}</button></div>
  </form></Modal>
}

function CreditLines({lines,supplier=false,prices=true}: {lines:ReturnLine[];supplier?:boolean;prices?:boolean}) {
  return <Table headers={['Item',...(supplier?[]:['HSN / SAC']),'Quantity',...(supplier?[]:['Stock']),...(prices?['Taxable','GST','Line credit']:[])]} empty={false}>
    {lines.map(line=>{
      const gst=supplier?line.gst ?? 0:line.cgst+line.sgst+line.igst
      return <tr key={line.purchase_line_id ?? line.invoice_line_id}><td>{line.item}</td>
        {!supplier && <td>{line.hsn_sac || '—'}</td>}<td>{quantities.format(line.quantity)} {line.unit}</td>
        {!supplier && <td>{line.restock?'Restock':'No restock'}</td>}
        {prices && <><td>{money.format(line.taxable)}</td><td>{money.format(gst)}</td><td>{money.format(line.taxable+gst)}</td></>}
      </tr>
    })}</Table>
}
function CreditTotals({taxable,cgst,sgst,igst,total,split,state,refund,supplier=false,gst,round_off}: {
  taxable:number;cgst:number;sgst:number;igst:number;total:number;split:boolean;state?:string;refund?:number;supplier?:boolean;gst?:number;round_off?:number
}) {
  return <dl className="totals">
    <div><dt>Taxable credit</dt><dd>{money.format(taxable)}</dd></div>
    {!supplier && (split?<><div><dt>CGST</dt><dd>{money.format(cgst)}</dd></div><div><dt>{state?localGstName(state):'SGST / UTGST'}</dt><dd>{money.format(sgst)}</dd></div></>:
      <div><dt>IGST</dt><dd>{money.format(igst)}</dd></div>)}
    <div className="gst-total"><dt>GST</dt><dd>{money.format(supplier?gst ?? 0:cgst+sgst+igst)}</dd></div>
    {Boolean(round_off) && <div><dt>Round-off</dt><dd>{money.format(round_off!)}</dd></div>}
    <div className="grand-total"><dt>Total credit</dt><dd>{money.format(total)}</dd></div>
    {Boolean(refund) && <div><dt>Refund</dt><dd>{money.format(refund!)}</dd></div>}
  </dl>
}

function CreditDocument({id,close,canPrint,supplier,prices,canReverse,canRestock,canRefund,reversed}: {
  id:string;close:()=>void;canPrint:boolean;supplier:boolean;prices:boolean;
  canReverse:boolean;canRestock:boolean;canRefund:boolean;reversed:()=>void
}) {
  const [note,setNote]=useState<Note>()
  const [error,setError]=useState('')
  const [reversing,setReversing]=useState(false)
  const [revision,refresh]=useState(0)
  useEffect(()=>{
    let active=true
    rpc<Note[]>(returnsRpc('read',supplier),{note_key:id}).then(result=>{
      if(active){if(result[0])setNote(result[0]);else setError(supplier?'Supplier return note not found.':'Credit note not found.')}
    }).catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[id,supplier,revision])
  const needsGoods=supplier || Boolean(note?.lines.some(line=>line.restock))
  if(note && reversing) return <ReversalEditor note={note} supplier={supplier} needsGoods={needsGoods} close={()=>setReversing(false)}
    posted={()=>{setReversing(false);setNote(undefined);refresh(value=>value+1);reversed()}}/>
  return <Modal title={supplier?'Supplier return note':'Credit note'} close={close} wide>
    <div className="modal-body">
      {error && <div role="alert" className="notice error">{error}</div>}
      {!note && !error && <p role="status">{supplier?'Loading supplier return note…':'Loading credit note…'}</p>}
      {note && <article className="invoice-print">
        <div className="invoice-heading"><div><p>{note.supplier?.legal_name ?? 'SR Build Tech'}</p><h2>{supplier?'Supplier return':'Credit note'} {noteNumber(note.number,supplier)}</h2>
          {note.supplier?.address && <p className="invoice-address">{note.supplier.address}</p>}
          {note.supplier?.gstin && <p>GSTIN {note.supplier.gstin}</p>}</div><div>{formatDate(note.created_at)}</div></div>
        <div className="invoice-parties"><div><p>{supplier?'Vendor':'Customer'}</p><strong>{note.party}</strong>
          {(supplier?note.vendor?.address:note.customer?.address) && <p className="invoice-address">{supplier?note.vendor?.address:note.customer.address}</p>}
          {(supplier?note.vendor?.gstin:note.customer?.gstin) && <p>GSTIN {supplier?note.vendor?.gstin:note.customer.gstin}</p>}</div>
          <div><p>{supplier?'Purchase order':'Original invoice'}</p><strong>{sourceNumber(supplier?note.purchase_number!:note.invoice_number,supplier,note.invoice_ref)}</strong>
          <p>{formatDate(supplier?note.purchase_date!:note.invoice_date)}</p>
          {supplier ? <p>Supplier credit reference · {note.supplier_reference}</p> : <p>Place of supply · {stateName(note.supply_state)}</p>}</div></div>
        {note.reversed_at && <div className="notice invoice-reversal"><div><strong>Reversed by {reversalNumber(note.reversal_number!)}</strong>
          <p>{formatDate(note.reversed_at)} · {note.reversal_reason}</p>
          {note.refund_reversal_reference && <p>Refund reversal · {methods[note.refund_reversal_method as keyof typeof methods]} · {note.refund_reversal_reference}</p>}
        </div></div>}
        <p>Reason · {note.reason}</p>
        {note.warehouse && <p>{supplier?'Returned from':'Restock location'} · {note.warehouse}</p>}
        <CreditLines lines={note.lines} supplier={supplier} prices={prices}/>
        {prices && <CreditTotals {...note} supplier={supplier} state={note.supplier_state} split={note.supplier_state===note.supply_state}/>}
        {Boolean(note.refund) && note.refund_method && <p>Refund · {methods[note.refund_method as keyof typeof methods]} · {note.refund_reference}</p>}
      </article>}
    </div>
    <div className="modal-footer"><button className="secondary" onClick={close}>Close</button>
      {note && !note.reversed_at && canReverse && (!needsGoods || canRestock) && (!note.refund || canRefund) && <button type="button"
        className="secondary danger" onClick={()=>setReversing(true)}>{supplier?'Reverse supplier return':'Reverse credit note'}</button>}
      {note && canPrint && <button className="primary" onClick={()=>window.print()}><Printer size={17}/> {supplier?'Print return note':'Print credit note'}</button>}</div>
  </Modal>
}

function ReversalEditor({note,supplier,needsGoods,close,posted}: {
  note:Note;supplier:boolean;needsGoods:boolean;close:()=>void;posted:()=>void
}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const request=useRef<{id:string;input:string} | null>(null)
  async function reverse(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    const payload={kind:supplier?'supplier':'customer',note_id:note.id,reason:form.get('reason'),
      physical_confirmed:form.has('physical'),method:form.get('method'),reference:form.get('reference')}
    const input=JSON.stringify(payload)
    if(request.current?.input!==input)request.current={id:crypto.randomUUID(),input}
    setBusy(true);setError('')
    try {
      await rpc('erp_return_reverse',{payload,request_id:request.current.id})
      posted()
    } catch(err){setError(errorMessage(err))}
    finally{setBusy(false)}
  }
  return <Modal title={supplier?'Reverse supplier return':'Reverse credit note'} close={close} busy={busy}><form onSubmit={reverse}>
    <div className="modal-body">
      <p>{noteNumber(note.number,supplier)} · {note.party}. A reversal restores the original balance adjustment and keeps both records in the history.</p>
      <label>Reversal reason<textarea name="reason" required rows={3} maxLength={500}/></label>
      {needsGoods && <label className="checkbox"><input type="checkbox" name="physical" required/>
        {supplier?'The goods have been recovered into '+(note.warehouse ?? 'the original warehouse')+'.':'Remove the returned goods from '+(note.warehouse ?? 'the original warehouse')+'.'}</label>}
      {Boolean(note.refund) && <fieldset className="finance-fields">
        <p>{supplier?'Record the refund amount paid back to the supplier.':'Record the refund amount recovered from the customer.'} <strong>{money.format(note.refund!)}</strong></p>
        <div className="field-grid"><label>Reversal payment method<SearchableSelect name="method" required defaultValue=""><option value="">Select method</option>
          {Object.entries(methods).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SearchableSelect></label>
          <label>Reversal payment reference<input name="reference" required maxLength={150}/></label></div>
      </fieldset>}
      {error && <div className="notice error" role="alert">{error}</div>}
    </div>
    <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Back</button>
      <button className="primary destructive" disabled={busy}>{busy?'Posting…':'Post reversal'}</button></div>
  </form></Modal>
}
