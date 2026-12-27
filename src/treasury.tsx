import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeftRight, Landmark, Plus, Search } from 'lucide-react'
import { type Access, rpc, errorMessage } from './access'
import { SearchableSelect, Modal, Table } from './controls'
import { money } from './trade-model'

type AccountChoice = { id:string;name:string;kind:'cash'|'bank';opening_date:string }
type Account = AccountChoice & { opening_balance:number;balance:number;closed_through?:string }
type Movement = { id:string;source_kind:string;source_id:string;booked_on:string;method?:string;amount:number;
  label:string;reference:string;transfer_id?:string;transfer_reversed?:boolean;transfer_reversal?:boolean }
type Reconciliation = { id:string;closed_through:string;statement_balance:number;reference:string;reopened_at?:string;reason?:string;can_reopen?:boolean }
type Section = 'accounts'|'unassigned'|'activity'|'reconciliations'
type Row = Account | Movement | Reconciliation
type Editor = { type:'account' } | { type:'transfer'; movement?:Movement } | { type:'assign'; movement:Movement; account?:AccountChoice }
  | { type:'reconcile'; account:AccountChoice } | { type:'reopen'; reconciliation:Reconciliation }
const titles = { accounts:'Accounts',unassigned:'Unassigned movements',activity:'Account activity',reconciliations:'Reconciliation history' }
const labels:Record<string,string> = { cash:'Cash',bank:'Bank',upi:'UPI',bank_transfer:'Bank transfer',credit_card:'Credit card',debit_card:'Debit card' }
const today = () => new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Kolkata'}).format(new Date())

export function Treasury({access}: {access:Access}) {
  const manage=access.permissions.includes('payments.manage_payments')
  const [section,setSection]=useState<Section>('accounts')
  const [account,setAccount]=useState<AccountChoice>()
  const [rows,setRows]=useState<Row[]>()
  const [choices,setChoices]=useState<AccountChoice[]>([])
  const [page,setPage]=useState(0)
  const [query,setQuery]=useState('')
  const [revision,refresh]=useState(0)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [editor,setEditor]=useState<Editor>()
  const showingAccount=section==='activity' || section==='reconciliations'

  useEffect(()=>{
    let active=true
    rpc<AccountChoice[]>('erp_treasury_read',{section:'choices'}).then(result=>{if(active)setChoices(result)})
      .catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[revision])

  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      rpc<Row[]>('erp_treasury_read',{section,account_key:account?.id ?? null,page_number:page,search_term:query})
        .then(result=>{if(active){setRows(result);setError('')}})
        .catch(err=>{if(active){setRows(undefined);setError(errorMessage(err))}})
    },150)
    return()=>{active=false;clearTimeout(timer)}
  },[section,account?.id,page,query,revision])

  function navigate(next:Section,to?:AccountChoice) {
    if (next === section && to?.id === account?.id && page === 0 && !query) return
    setSection(next);setAccount(to);setRows(undefined);setPage(0);setQuery('');setError('')
  }
  const columns = section==='accounts' ? ['Account','Opening date','Opening balance','Recorded balance','Reconciled through','Actions']
    : section==='reconciliations' ? ['Through','Statement balance','Reference','Status','Actions']
    : ['Date','Movement','Reference','Method','Amount','Actions']

  return <>
    <div className="page-heading"><div><h1>Cash & bank</h1><p>Track recorded balances, internal transfers, and statement reconciliations.</p></div>
      {manage && <div className="row-actions">
        {choices.length>1 && <button className="secondary" onClick={()=>setEditor({type:'transfer'})}><ArrowLeftRight size={18}/> Record transfer</button>}
        <button className="primary" onClick={()=>setEditor({type:'account'})}><Plus size={18}/> Add account</button>
      </div>}
    </div>
    {notice && <div className="notice" role="status">{notice}</div>}
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={()=>refresh(value=>value+1)}>Retry</button></div>}
    <div className="finance-tabs" aria-label="Cash and bank views">
      <button className={section==='accounts'?'primary':'secondary'} onClick={()=>navigate('accounts')}>Accounts</button>
      <button className={section==='unassigned'?'primary':'secondary'} onClick={()=>navigate('unassigned')}>Unassigned movements</button>
      {account && <>
        <button className={section==='activity'?'primary':'secondary'} onClick={()=>navigate('activity',account)}>Account activity</button>
        <button className={section==='reconciliations'?'primary':'secondary'} onClick={()=>navigate('reconciliations',account)}>Reconciliation history</button>
      </>}
    </div>
    <section className="panel">
      <div className="panel-head"><div><h2>{account?account.name+' · '+titles[section]:titles[section]}</h2>
        {section==='accounts' && <p className="hint">Balances include assigned movements and transfers.</p>}
        {section==='unassigned' && <p className="hint">Assign payments and refunds to include them in the recorded balance.</p>}</div>
        <div className="row-actions">{showingAccount && account && manage &&
          <button className="secondary" onClick={()=>setEditor({type:'reconcile',account})}>Reconcile account</button>}
          {(section==='activity' || section==='unassigned') && <label className="search"><Search size={18}/><input value={query}
            aria-label="Search movements" placeholder="Search movements…" onChange={event=>{setRows(undefined);setPage(0);setQuery(event.target.value)}}/></label>}
        </div></div>
      {!rows && !error && <div className="empty" role="status">Loading records…</div>}
      {rows && <Table headers={columns} empty={!rows.length && 'No matching records.'}>
        {rows.slice(0,25).map(item=>{
          if(section==='accounts'){
            const row=item as Account
            return <tr key={row.id}><td><strong>{row.name}</strong><small className="cell-meta">{labels[row.kind]}</small></td>
              <td>{row.opening_date}</td><td>{money.format(row.opening_balance)}</td><td><strong>{money.format(row.balance)}</strong></td>
              <td>{row.closed_through || '—'}</td><td><button className="quiet" onClick={()=>navigate('activity',row)}>Open account</button></td></tr>
          }
          if(section==='reconciliations'){
            const row=item as Reconciliation
            return <tr key={row.id}><td>{row.closed_through}</td><td>{money.format(row.statement_balance)}</td><td>{row.reference}</td>
              <td><span className={'badge '+(!row.reopened_at?'green':'')}>{row.reopened_at?'Reopened':'Reconciled'}</span>
                {row.reason && <small className="cell-meta">{row.reason}</small>}</td>
              <td>{manage && row.can_reopen?
                <button className="quiet danger" onClick={()=>setEditor({type:'reopen',reconciliation:row})}>Reopen</button>:'—'}</td></tr>
          }
          const row=item as Movement
          return <tr key={row.id}><td>{row.booked_on}</td><td><strong>{row.label}</strong>{row.transfer_reversed && <small className="cell-meta">Reversed</small>}</td>
            <td className="address-cell">{row.reference || '—'}</td><td>{row.method?labels[row.method] ?? row.method:'—'}</td><td>{money.format(row.amount)}</td>
            <td>{manage && (row.transfer_id?
              !row.transfer_reversed && !row.transfer_reversal && <button className="quiet danger" onClick={()=>setEditor({type:'transfer',movement:row})}>Reverse transfer</button>
              : <button className="quiet" onClick={()=>setEditor({type:'assign',movement:row,account})}>{account?'Change account':'Assign account'}</button>)}</td></tr>
        })}
      </Table>}
      {(page>0 || (rows?.length ?? 0)>25) && <div className="pager"><span>Page {page+1}</span>
        <button className="secondary" disabled={!page} onClick={()=>{setRows(undefined);setPage(page-1)}}>Previous</button>
        <button className="secondary" disabled={(rows?.length ?? 0)<=25} onClick={()=>{setRows(undefined);setPage(page+1)}}>Next</button></div>}
    </section>
    {editor && <TreasuryEditor editor={editor} accounts={choices} close={()=>setEditor(undefined)} posted={message=>{
      setEditor(undefined);setNotice(message);refresh(value=>value+1)
    }}/>}
  </>
}

const formTitles = { account:'Add cash or bank account',assign:'Assign movement',transfer:'Record internal transfer',reconcile:'Reconcile account',reopen:'Reopen reconciliation' }
function TreasuryEditor({editor,accounts,close,posted}: {editor:Editor;accounts:AccountChoice[];close:()=>void;posted:(message:string)=>void}) {
  const dateToday=today()
  const [booked,setBooked]=useState(dateToday)
  const [estimate,setEstimate]=useState<number|null>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const retry=useRef<{input:string;id:string}|null>(null)
  const reverse=editor.type==='transfer' && Boolean(editor.movement)
  const account=editor.type==='reconcile'?editor.account:undefined
  const assignChoices=editor.type==='assign'?accounts.filter(row=>row.kind===(editor.movement.method==='cash'?'cash':'bank')):[]
  const allAccountOptions=accounts.map(row=><option key={row.id} value={row.id}>{row.name}</option>)

  useEffect(()=>{
    if(!account || !booked || booked<account.opening_date || booked>dateToday)return
    let active=true
    rpc<number|string|null>('erp_treasury_balance',{account_key:account.id,through_date:booked}).then(value=>{if(active)setEstimate(value===null?null:Number(value))})
      .catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[account?.id,account?.opening_date,booked,dateToday])

  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    setBusy(true);setError('')
    const fields=Object.fromEntries(new FormData(event.currentTarget))
    const payload:Record<string,unknown>={...fields}
    let operation:string='treasury.'+editor.type
    if(editor.type==='assign'){
      payload.source_id=editor.movement.source_id;payload.kind=editor.movement.source_kind
      payload.account_id=fields.account_id==='unassign'?null:fields.account_id
    }
    if(editor.type==='transfer' && editor.movement){
      operation='treasury.transfer_reverse';payload.source_id=editor.movement.transfer_id
    }
    if(editor.type==='reopen')payload.source_id=editor.reconciliation.id
    if(editor.type==='reconcile')payload.account_id=editor.account.id
    const input=JSON.stringify([operation,payload])
    if(retry.current?.input!==input)retry.current={input,id:crypto.randomUUID()}
    try{
      await rpc('erp_treasury_change',{operation,payload,request_id:retry.current.id})
      posted(({account:'Account added.',assign:'Account assignment updated.',transfer:reverse?'Transfer reversed.':'Internal transfer recorded.',
        reconcile:'Account reconciled.',reopen:'Reconciliation reopened.'})[editor.type])
    }catch(err){setError(errorMessage(err))}
    finally{setBusy(false)}
  }

  return <Modal title={reverse?'Reverse internal transfer':formTitles[editor.type]} close={close} busy={busy}><form onSubmit={save}>
    <div className="modal-body">
      {editor.type==='account' && <>
        <label>Account name<input name="name" required maxLength={100}/></label>
        <label>Account type<SearchableSelect name="kind"><option value="cash">Cash</option><option value="bank">Bank</option></SearchableSelect></label>
        <div className="field-grid"><label>Opening date<input name="opening_date" type="date" required defaultValue={dateToday} max={dateToday}/></label>
          <label>Opening balance (₹)<input name="amount" type="number" step=".01" defaultValue="0" required/></label></div>
        <p className="hint">Use the balance immediately before the opening date’s movements.</p></>}
      {editor.type==='assign' && <>
        <p>{editor.movement.label} · {money.format(editor.movement.amount)} · {editor.movement.booked_on}</p>
        <label>Account<SearchableSelect name="account_id" aria-label="Account" required defaultValue={editor.account?.id ?? ''}><option value="">Select an account</option>
          {assignChoices.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
          {editor.account && <option value="unassign">Remove assignment</option>}</SearchableSelect></label>
        {!assignChoices.length && <p className="hint">Add a matching {editor.movement.method==='cash'?'cash':'bank'} account first.</p>}
        {editor.movement.source_kind==='finance' && <p className="hint">Any reversal of this payment follows the same account.</p>}</>}
      {editor.type==='transfer' && <>
        {!reverse ? <><div className="field-grid">
          <label>From account<SearchableSelect name="from_account" required defaultValue=""><option value="">Select account</option>{allAccountOptions}</SearchableSelect></label>
          <label>To account<SearchableSelect name="to_account" required defaultValue=""><option value="">Select account</option>{allAccountOptions}</SearchableSelect></label></div>
          <label>Amount (₹)<input name="amount" required type="number" min=".01" step=".01"/></label>
          <p className="hint">Use bank and cash accounts for completed deposits or withdrawals.</p></> :
          <p>{money.format(Math.abs(editor.movement?.amount ?? 0))} · {editor.movement?.reference}. This records the opposite transfer in both accounts.</p>}
        <label>{reverse?'Reversal date':'Transfer date'}<input name="booked_on" type="date" defaultValue={dateToday}
          min={editor.movement?.booked_on} max={dateToday} required/></label>
        <label>{reverse?'Reversal reason':'Transfer reference'}<input name="reference" maxLength={150} required/></label>
      </>}
      {editor.type==='reconcile' && <>
        <p>{editor.account.name}</p>
        <label>Reconcile through<input name="booked_on" type="date" value={booked} min={editor.account.opening_date} max={dateToday}
          onChange={event=>{setBooked(event.target.value);setEstimate(undefined)}} required/></label>
        <div className="field-grid"><div className="read-value"><span>Recorded balance</span><strong>{estimate==null?'—':money.format(estimate)}</strong></div>
          <label>Statement or counted balance (₹)<input name="amount" required type="number" step=".01"/></label></div>
        <label>Statement or cash-count reference<input name="reference" required maxLength={150}/></label>
        <p className="hint">Matching the balance locks changes through this date.</p>
      </>}
      {editor.type==='reopen' && <>
        <p>Reopen the reconciliation through {editor.reconciliation.closed_through}. The original reconciliation remains in history.</p>
        <label>Reopening reason<textarea name="reference" required maxLength={150} rows={3}/></label>
      </>}
      {error && <div className="notice error" role="alert">{error}</div>}
    </div>
    <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
      <button className="primary" disabled={busy}>{busy?'Saving…':editor.type==='reconcile'?'Close reconciliation':editor.type==='reopen'?'Reopen period':'Save record'}</button></div>
  </form></Modal>
}
