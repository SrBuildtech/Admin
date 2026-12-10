import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Download, Plus, ReceiptText, Search } from 'lucide-react'
import { DateRangePicker } from './date-range-picker'
import { type Access, errorMessage, rpc } from './access'
import { SearchableSelect, Modal, Table } from './controls'
import { ToolbarButton } from './toolbar-button'
import { writeWorkbook } from './workbook'
import { money } from './trade-model'

const MetricBars = lazy(()=>import('./report-charts').then(module=>({default:module.MetricBars})))

export type FinanceTab = 'payments' | 'expenses' | 'reports'
type Section = 'receivables' | 'payables' | 'payments' | 'expenses'
type Kind = 'customer_payment' | 'vendor_payment' | 'expense'
type Balance = { id: string; number: string; party: string; total: number; paid: number; due: number; opening?:boolean; credit?:number }
type Entry = {
  id: string; entry_number: number; kind: Kind; amount: number; method: keyof typeof methods; booked_on: string
  memo: string; category?: string; reversal_of?: string; reversed: boolean; party?: string; document?: string; opening?:boolean; refund_entry?:boolean; refund_reversal?:boolean
}
type Editor = { kind: Kind; balance?: Balance; entry?: Entry }
type Report = {
  revenue: number; gst: number; receipts: number; vendor_payments: number; expense_payments: number
  cash_net: number; noncash_net: number; supplier_return_variance?:number; stock_adjustment_value?:number; cogs?: number; gross_profit?: number; operating_result?: number
}
const methods = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer', credit_card: 'Credit card', debit_card: 'Debit card' }
const label = { receivables: 'Receivables', payables: 'Payables', payments: 'Payment history', expenses: 'Expenses' }
const indianDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

export function FinanceWorkspace({ section, access, initialBalance = 'receivables', initialSearch = '', importAction }: { section: FinanceTab; importAction?: (balance: 'receivables' | 'payables') => ReactNode; access: Access; initialSearch?: string; initialBalance?:'receivables'|'payables' }) {
  if (section === 'reports') return <FinanceReport canExport={access.permissions.includes('reports.export')}/>
  return <FinanceDirectory key={section} section={section} access={access} initialBalance={initialBalance} initialSearch={initialSearch} importAction={importAction}/>
}

function FinanceDirectory({ section, access, initialBalance, initialSearch, importAction }: { section: 'payments' | 'expenses'; importAction?: (balance: 'receivables' | 'payables') => ReactNode; access: Access; initialSearch: string; initialBalance:'receivables'|'payables' }) {
  const isExpense = section === 'expenses'
  const can = (permission: string) => access.permissions.includes(permission)
  const managesPayments = can('payments.manage_payments')
  const canViewPayments = can('payments.view')
  const canViewExpenses = can('expenses.view')
  const canAddExpense = can('expenses.create')
  const canReverse = isExpense ? can('expenses.archive') : managesPayments
  const [selected, setSelected] = useState<Section>(isExpense ? 'expenses' : initialBalance)
  const canRead = selected === 'expenses' ? canViewExpenses
    : selected === 'payments' ? canViewPayments : canViewPayments || managesPayments
  const isBalance = selected === 'receivables' || selected === 'payables'
  const [dueDates,setDueDates] = useState<Record<string,string>>({})
  const [calendar,setCalendar] = useState<Balance>()
  const [dueDateAvailable,setDueDateAvailable] = useState(false)
  const [rows, setRows] = useState<Balance[] | Entry[]>()
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState(initialSearch)
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<Editor>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!canRead) return
    let current = true
    const timer = setTimeout(() => {
      rpc<Balance[] | Entry[]>('erp_finance_directory', { section: selected, page_number: page, search_term: query })
        .then(async data => {
          if (current) { setRows(data); setError('') }
          if (!isBalance) return
          try {
            const dates=await rpc<Record<string,string>>('erp_insights_due_get',{kind:selected,documents:data.map(row=>row.id)})
            if(current){setDueDates(dates);setDueDateAvailable(true)}
          } catch { if(current){setDueDates({});setDueDateAvailable(false)} }
        })
        .catch(err => { if (current) { setRows(undefined); setError(errorMessage(err)) } })
    }, 160)
    return () => { current = false; clearTimeout(timer) }
  }, [selected, page, query, revision, canRead,isBalance])

  function switchTo(next: Section) {
    if (selected === next) return
    setRows(undefined)
    setDueDates({})
    setError('')
    setPage(0)
    setQuery('')
    setSelected(next)
  }

  return <>
    <div className="page-heading">
      <div><h1>{isExpense ? 'Expenses' : 'Payments & accounts'}</h1>
        <p>{isExpense ? 'Record operating expenses and review their payment history.' : 'Track customer balances, vendor balances, and payment activity.'}</p></div>
      {importAction?.(selected==='payables'?'payables':'receivables')}
      {isExpense && canAddExpense && <button className="primary" onClick={() => setEditor({ kind: 'expense' })}><Plus size={18}/> Record expense</button>}
    </div>
    {notice && <div className="notice" role="status">{notice}</div>}
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={() => setRevision(value => value + 1)}>Retry</button></div>}
    {!isExpense && <div className="finance-tabs" aria-label="Payment sections">
      {(['receivables', 'payables', ...(canViewPayments ? ['payments'] : [])] as Section[]).map(key =>
        <button key={key} className={selected === key ? 'primary' : 'secondary'} aria-pressed={selected === key} onClick={() => switchTo(key)}>{label[key]}</button>)}
    </div>}
    {canRead && <section className="panel">
      <div className="panel-head"><h2>{label[selected]}</h2>
        <label className="search"><Search size={18}/><input aria-label={'Search ' + label[selected].toLowerCase()} placeholder="Search…" value={query} onChange={event => { setQuery(event.target.value); setPage(0); setRows(undefined) }}/></label></div>
      {selected === 'payables' && <p className="finance-hint">Vendor balances appear once the purchase is fully received.</p>}
      {!rows && !error && <div className="empty" role="status">Loading records…</div>}
      {rows && (isBalance ?
        <Table headers={['Document', selected === 'receivables' ? 'Customer' : 'Vendor', 'Total', 'Paid', 'Balance due', ...(dueDateAvailable?['Due date']:[]), 'Actions']} empty={!rows.length && 'No matching documents.'}>
          {(rows as Balance[]).slice(0,25).map(row => <tr key={row.id}>
            <td><strong>{row.number}</strong>{row.opening && <small className="cell-meta">Opening balance</small>}</td><td>{row.party}</td><td>{money.format(row.total)}{Boolean(row.credit) && <small className="cell-meta">{money.format(row.credit!)} credited</small>}</td><td>{money.format(row.paid)}</td>
            <td><strong>{money.format(row.due)}</strong></td>{dueDateAvailable && <td>
              {dueDates[row.id] ?? '—'}{row.due>0 && dueDates[row.id] && dueDates[row.id]<indianDate() && <small className="cell-meta">Overdue</small>}
              {managesPayments && <button className="quiet" onClick={()=>setCalendar(row)}>Edit due date</button>}</td>}
            <td>{managesPayments && row.due > 0 ? <button className="quiet" onClick={() => setEditor({ kind: selected === 'receivables' ? 'customer_payment' : 'vendor_payment', balance: row })}>Record payment</button> :
              row.due === 0 ? <span className="badge green">Settled</span> : '—'}</td></tr>)}
        </Table> :
        <Table headers={['Date', isExpense ? 'Category' : 'Document', 'Amount', 'Method', 'Memo', 'Actions']} empty={!rows.length && 'No matching entries.'}>
          {(rows as Entry[]).slice(0,25).map(row => <tr key={row.id}>
            <td>{row.booked_on}</td><td><strong>{row.category || row.document}</strong>{row.opening && <small className="cell-meta">Opening balance</small>}{row.party && <small className="cell-meta">{row.party}</small>}</td>
            <td>{money.format(row.amount)}{row.reversal_of && <small className="cell-meta">Reversal</small>}{row.reversed && <small className="cell-meta">Reversed</small>}{row.refund_entry && <small className="cell-meta">{row.refund_reversal?'Refund reversal':'Refund'}</small>}</td>
            <td>{methods[row.method]}</td><td className="address-cell">{row.memo || '—'}</td>
            <td>{canReverse && !row.reversed && !row.reversal_of && !row.refund_entry ? <button className="quiet danger" onClick={() => setEditor({ kind: row.kind, entry: row })}>Reverse</button> : '—'}</td></tr>)}
        </Table>)}
      {(page > 0 || (rows?.length ?? 0) > 25) && <div className="pager"><span>Page {page + 1}</span>
        <button className="secondary" disabled={!page} onClick={() => { setRows(undefined); setPage(value => value - 1) }}>Previous</button>
        <button className="secondary" disabled={(rows?.length ?? 0) <= 25} onClick={() => { setRows(undefined); setPage(value => value + 1) }}>Next</button></div>}
    </section>}
    {calendar && <DueDateEditor kind={selected} row={calendar} date={dueDates[calendar.id]} close={()=>setCalendar(undefined)} saved={()=>{
      setCalendar(undefined);setRevision(value=>value+1);setNotice('Due date updated.')
    }}/>}
    {editor && <FinanceEditor editor={editor} close={() => setEditor(undefined)} done={message => {
      setRevision(value => value + 1)
      setEditor(undefined)
      setNotice(message)
    }}/>}
  </>
}

function DueDateEditor({kind,row,date,close,saved}: {kind:Section;row:Balance;date?:string;close:()=>void;saved:()=>void}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError('')
    try {
      const value=new FormData(event.currentTarget).get('due_on')
      await rpc('erp_insights_due_set',{kind,document_id:row.id,due_on:value || null})
      saved()
    } catch(err){setError(errorMessage(err))}
    finally{setBusy(false)}
  }
  return <Modal title="Edit payment due date" busy={busy} close={close}><form onSubmit={submit}>
    <div className="modal-body"><p>{row.number} · {row.party}</p><label>Due date<input name="due_on" type="date" defaultValue={date}/></label>
      <p className="hint">Clear the date to remove the reminder.</p>{error && <div className="notice error" role="alert">{error}</div>}</div>
    <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>Save due date</button></div>
  </form></Modal>
}

function FinanceEditor({ editor, close, done }: { editor: Editor; close: () => void; done: (message: string) => void }) {
  const expense = editor.kind === 'expense'
  const reverse = Boolean(editor.entry)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<{ key: string; input: string } | null>(null)
  const title = reverse ? 'Reverse entry' : expense ? 'Record expense' : 'Record payment'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const payload = { kind: editor.kind, ...Object.fromEntries(new FormData(event.currentTarget)),
      ...(editor.entry && { entry_id: editor.entry.id }), ...(editor.balance && { document_id: editor.balance.id }) }
    const input = JSON.stringify(payload)
    if (request.current?.input !== input) request.current = { key: crypto.randomUUID(), input }
    setBusy(true)
    try {
      await rpc('erp_finance_change', { operation: reverse ? 'finance.reverse' : 'finance.post', request_id: request.current.key, payload })
      done(reverse ? 'Reversal recorded. The original entry is retained.' : expense ? 'Expense recorded.' : 'Payment recorded.')
    } catch (err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  return <Modal title={title} close={close} busy={busy}>
    <form onSubmit={save}>
      <div className="modal-body">
        {editor.balance && <div className="notice">{editor.balance.number} · {editor.balance.party} · {money.format(editor.balance.due)} due</div>}
        {editor.entry && <div className="notice">This posts an offsetting entry of {money.format(editor.entry.amount)} and keeps the original in history.</div>}
        <fieldset className="finance-fields" disabled={busy}>
          {expense && !reverse && <label>Category<input name="category" maxLength={80} placeholder="e.g. Rent or utilities" required/></label>}
          {!reverse && <div className="field-grid">
            <label>Amount (₹)<input name="amount" type="number" min=".01" step=".01" max={editor.balance?.due ?? 9999999999} required/></label>
            <label>Payment method<SearchableSelect name="method" defaultValue="" required><option value="" disabled>Select method</option>
              {Object.entries(methods).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</SearchableSelect></label>
          </div>}
          <label>Booking date<input name="booked_on" type="date" min={editor.entry?.booked_on ?? '2000-01-01'} max={indianDate()} defaultValue={indianDate()} required/></label>
          <label>{reverse ? 'Reason for reversal' : expense ? 'Description' : 'Reference or memo'}<textarea name="memo" maxLength={300} rows={3} required={reverse || expense}/></label>
        </fieldset>
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
      <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
        <button className={'primary' + (reverse ? ' destructive' : '')} disabled={busy}>{busy ? 'Saving…' : reverse ? 'Confirm reversal' : 'Save entry'}</button></div>
    </form>
  </Modal>
}

function FinanceReport({canExport}:{canExport:boolean}) {
  const today = indianDate()
  const [period,setPeriod] = useState({ from:today.slice(0,8)+'01', to:today })
  const [report,setReport] = useState<Report>()
  const [error,setError] = useState('')
  useEffect(() => {
    let current = true
    rpc<Report>('erp_finance_report', { from_date: period.from, to_date: period.to })
      .then(result => { if (current) { setReport(result); setError('') } })
      .catch(err => { if (current) { setReport(undefined); setError(errorMessage(err)) } })
    return () => { current = false }
  }, [period])
  const results = report ? [
    ['Net sales before GST',report.revenue], ['Sales GST',report.gst],
    ...(report.cogs === undefined ? [] : [['Cost of goods sold',report.cogs], ['Gross profit',report.gross_profit!], ...(report.supplier_return_variance===undefined?[]:[['Supplier return variance',report.supplier_return_variance]]), ...(report.stock_adjustment_value===undefined?[]:[['Stock adjustment value',report.stock_adjustment_value]]), ['Net profit (operations)',report.operating_result!]] as [string,number][]),
  ] as [string,number][] : []
  const profitMetrics = report && report.gross_profit!==undefined && report.operating_result!==undefined ? [
    {label:'Net sales before GST',value:report.revenue}, {label:'Gross profit',value:report.gross_profit},
    {label:'Net profit (operations)',value:report.operating_result},
  ] : []
  return <>
    <div className="page-heading"><div><h1>Financial reports</h1><p>Review sales, costs, and payment activity by date.</p></div>
      {canExport && report && <ToolbarButton icon={Download} onClick={()=>{
        const labels: Record<string,string> = {operating_result:'Net profit (operations)',gross_profit:'Gross profit'}
        const rows=Object.entries(report).map(([key,value])=>({metric:labels[key] ?? key.replaceAll('_',' '),amount:value}))
        void writeWorkbook('sr-build-tech-financial-report',[{key:'metric',label:'Metric'},{key:'amount',label:'Amount (INR)'}],
          rows,'Financial report '+period.from+' to '+period.to).catch(err=>setError(errorMessage(err)))
      }}>Download Excel</ToolbarButton>}</div>
    <div className="panel finance-filter">
      <DateRangePicker from={period.from} to={period.to} onChange={value=>{setError('');setReport(undefined);setPeriod(value)}}/>
    </div>
    {error && <div className="notice error" role="alert">{error}</div>}
    {!report && !error && <div className="panel empty" role="status">Loading report…</div>}
    {report && <>
      <div className="stats finance-stats">{results.map(([title,value]) => <div className="stat" key={title}><div><p>{title}</p><strong>{money.format(value)}</strong></div><span className="feature-icon"><ReceiptText size={19}/></span></div>)}</div>
      {profitMetrics.some(item=>item.value!==0) && <section className="panel">
        <div className="panel-head"><h2>Sales and profit</h2></div>
        <Suspense fallback={null}><MetricBars title="Sales and profit chart" series="Amount" rows={profitMetrics}/></Suspense>
      </section>}
      <section className="panel">
        <div className="panel-head"><h2>Payment activity</h2><span className="hint">Indian Standard Time</span></div>
        <Table headers={['Activity', 'Amount']} empty={false}>
          {([
            ['Customer receipts net of refunds',report.receipts],['Vendor payments net of refunds',report.vendor_payments],
            ['Expense payments',report.expense_payments],['Net cash movement',report.cash_net],
            ['Net non-cash movement',report.noncash_net],
          ] as [string,number][]).map(([title,value]) => <tr key={title}><td>{title}</td><td>{money.format(value)}</td></tr>)}
        </Table>
      </section>
    </>}
  </>
}
