import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ClipboardPlus, Search } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { SearchableSelect, Modal, Table } from './controls'
import { useWarehouses } from './fulfil-fields'
import { SearchChoice } from './fulfilment'
import { formatDate, money, quantities } from './trade-model'

type Product = { id:string;name:string;unit?:string }
type Count = { id:string;sku:string;product_name:string;unit:string;warehouse:string;reason_kind:string;reason:string;
  before_quantity:number;counted_quantity:number;delta:number;value?:number;actor:string;created_at:string }
type Balance = { quantity:number;unit:string;fractional:boolean }
const kinds:Record<string,string>={count:'Count correction',damage:'Damaged stock',loss:'Stock loss'}
const signed=(value:number)=>(value>0?'+':'')+quantities.format(value)

export function StockCounts({access,initialSearch = ''}: {access:Access;initialSearch?:string}) {
  const mayPost=access.permissions.includes('inventory.edit') && access.permissions.includes('inventory.approve')
  const maySeeValue=access.permissions.includes('inventory.view_purchase_prices')
  const [rows,setRows]=useState<Count[]>()
  const [query,setQuery]=useState(initialSearch)
  const [page,setPage]=useState(0)
  const [revision,refresh]=useState(0)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [editing,setEditing]=useState(false)
  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      rpc<Count[]>('erp_stock_counts_read',{search_term:query,page_number:page}).then(result=>{
        if(active){setRows(result);setError('')}
      }).catch(err=>{if(active){setRows(undefined);setError(errorMessage(err))}})
    },150)
    return()=>{active=false;clearTimeout(timer)}
  },[query,page,revision])
  return <>
    <div className="page-heading"><div><h1>Stock adjustments</h1><p>Record physical counts, damaged stock, and losses by warehouse.</p></div>
      {mayPost&&<button className="primary" onClick={()=>setEditing(true)}><ClipboardPlus size={18}/> Record count</button>}</div>
    {notice&&<div role="status" className="notice">{notice}</div>}
    {error&&<div role="alert" className="notice error">{error}<button className="secondary" onClick={()=>refresh(value=>value+1)}>Retry</button></div>}
    <section className="panel">
      <div className="panel-head"><h2>Adjustment history</h2><label className="search"><Search size={18}/><input aria-label="Search adjustments"
        placeholder="Search…" value={query} onChange={event=>{setQuery(event.target.value);setRows(undefined);setPage(0)}}/></label></div>
      {!rows&&!error&&<div className="empty" role="status">Loading adjustments…</div>}
      {rows&&<Table headers={['Posted','Product','Warehouse','Previous','Counted','Change',...(maySeeValue?['Stock value change']:[]),'Reason','Recorded by']}
        empty={!rows.length&&'No matching adjustments.'}>
        {rows.slice(0,25).map(row=><tr key={row.id}><td>{formatDate(row.created_at)}</td><td><strong>{row.product_name}</strong><small className="cell-meta">{row.sku}</small></td>
          <td>{row.warehouse}</td><td>{quantities.format(row.before_quantity)} {row.unit}</td><td>{quantities.format(row.counted_quantity)} {row.unit}</td>
          <td><span className={'badge '+(row.delta<0?'amber':'green')}>{signed(row.delta)} {row.unit}</span></td>
          {maySeeValue&&<td>{row.value===undefined?'—':money.format(row.value)}</td>}
          <td className="address-cell"><strong>{kinds[row.reason_kind]}</strong><small className="cell-meta">{row.reason}</small></td><td>{row.actor}</td></tr>)}
      </Table>}
      {(page>0||(rows?.length??0)>25)&&<div className="pager"><span>Page {page+1}</span>
        <button className="secondary" disabled={!page} onClick={()=>{setRows(undefined);setPage(page-1)}}>Previous</button>
        <button className="secondary" disabled={(rows?.length??0)<=25} onClick={()=>{setRows(undefined);setPage(page+1)}}>Next</button></div>}
    </section>
    {editing&&<CountEditor close={()=>setEditing(false)} posted={()=>{setEditing(false);setNotice('Stock adjustment posted.');refresh(value=>value+1)}}/>}
  </>
}

function CountEditor({close,posted}: {close:()=>void;posted:()=>void}) {
  const {locations,error:warehouseError}=useWarehouses(true)
  const [warehouse,setWarehouse]=useState('')
  const [product,setProduct]=useState<Product>()
  const [balance,setBalance]=useState<Balance>()
  const [count,setCount]=useState('')
  const [kind,setKind]=useState('count')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [revision,refresh]=useState(0)
  const request=useRef<{key:string;input:string}|null>(null)
  useEffect(()=>{
    if(!product||!warehouse)return
    let current=true
    rpc<Balance|null>('erp_stock_count_balance',{product_key:product.id,warehouse_key:warehouse}).then(result=>{
      if(current){if(result)setBalance(result);else setError('Product or warehouse is unavailable.')}
    }).catch(err=>{if(current)setError(errorMessage(err))})
    return()=>{current=false}
  },[product?.id,warehouse,revision])
  function clear(){setBalance(undefined);setCount('');setError('')}
  const delta=balance&&count!==''?Math.round((Number(count)-balance.quantity)*1000)/1000:undefined
  async function post(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!product||!balance||!warehouse||!delta)return
    const payload={product_id:product.id,warehouse_id:warehouse,expected_quantity:String(balance.quantity),
      counted_quantity:count,reason_kind:kind,reason:new FormData(event.currentTarget).get('reason')}
    const input=JSON.stringify(payload)
    if(request.current?.input!==input)request.current={input,key:crypto.randomUUID()}
    setBusy(true);setError('')
    try {await rpc('erp_stock_count_post',{payload,request_id:request.current.key});posted()}
    catch(err){setError(errorMessage(err))}
    finally{setBusy(false)}
  }
  return <Modal title="Record physical count" close={close} busy={busy}><form onSubmit={post}>
    <div className="modal-body">
      <fieldset className="finance-fields" disabled={busy}>
        <SearchChoice label="Product" choice="products" value={product} select={record=>{if(record.id!==product?.id)clear();setProduct(record)}}/>
        <label>Warehouse<SearchableSelect value={warehouse} required onChange={event=>{clear();setWarehouse(event.target.value)}}>
          <option value="">Select a warehouse</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
        </SearchableSelect></label>
        {balance&&<div className="field-grid"><div className="read-value"><span>Recorded quantity</span><strong>{quantities.format(balance.quantity)} {balance.unit}</strong></div>
          <label>Counted quantity<input type="number" required min="0" step={balance.fractional?'.001':'1'} value={count} onChange={event=>setCount(event.target.value)}/></label></div>}
        {product&&warehouse&&!balance&&!error&&<p role="status">Checking warehouse stock…</p>}
        <label>Adjustment type<SearchableSelect value={kind} onChange={event=>setKind(event.target.value)}>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SearchableSelect></label>
        <label>Reason<textarea name="reason" rows={3} maxLength={500} required/></label>
      </fieldset>
      {delta!==undefined&&<p>{delta===0?'The count matches recorded stock.':'Warehouse adjustment · '+signed(delta)+' '+balance?.unit}</p>}
      {(error||warehouseError)&&<div role="alert" className="notice error">{error||warehouseError}
        {product&&warehouse&&<button type="button" className="secondary" onClick={()=>{clear();refresh(value=>value+1)}}>Refresh balance</button>}</div>}
    </div>
    <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
      <button className="primary" disabled={busy||!delta||(kind!=='count'&&delta>0)}>{busy?'Posting…':'Post adjustment'}</button></div>
  </form></Modal>
}
