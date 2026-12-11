import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUpRight, Bell, RefreshCw } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { SearchableSelect, Table } from './controls'
import { money, quantities } from './trade-model'

const queues = {
  followups: { label: 'Follow-ups due', tab: 'followups', permission: 'customers.view' },
  deliveries: { label: 'Deliveries due', tab: 'delivery', permission: 'delivery.view' },
  receivables: { label: 'Overdue receivables', tab: 'payments', permission: 'payments.view' },
  payables: { label: 'Payables due', tab: 'payments', permission: 'payments.view' },
  receipts: { label: 'Purchases awaiting receipt', tab: 'purchases', permission: 'purchases.view' },
  reorders: { label: 'Open reorder requests', tab: 'reorders', permission: 'reorders.view' },
  low_stock: { label: 'Low stock', tab: 'inventory', permission: 'inventory.view' },
  sold_out: { label: 'Out of stock', tab: 'inventory', permission: 'inventory.view' },
  stock_losses: { label: 'Stock losses today', tab: 'stock_counts', permission: 'inventory.view' },
} as const

type Kind = keyof typeof queues
export type ActionDestination = typeof queues[Kind]['tab']
type Query = { queue_kind: Kind | 'all'; search_term: string }
type Row = {
  id: string; kind: Kind; title: string; reference: string | null; due_on: string | null; note: string | null
  destination_search: string; quantity: number | null; unit: string | null; amount: number | null
}
type Queue = { as_of: string; count: number; rows: Row[] }

export function actionQueues(access: Access) {
  return (Object.keys(queues) as Kind[]).filter(kind =>
    access.permissions.includes(queues[kind].permission)
    || (queues[kind].tab === 'payments' && access.permissions.includes('payments.manage_payments')))
}

export function ActionBell({ open, active }: { open: () => void; active: boolean }) {
  const panel = useRef<HTMLDivElement>(null)
  const [data,setData] = useState<Queue>()
  const [failed,setFailed] = useState(false)
  const [revision,setRevision] = useState(0)
  const count = data?.count
  useEffect(() => {
    let current = true
    let loading = false
    async function refresh() {
      if (loading || document.hidden) return
      loading = true
      try {
        const result = await rpc<Queue>('erp_action_center', { queue_kind: 'all', page_number: 0, search_term: '' })
        if (current) { setData(result); setFailed(false) }
      } catch {
        if (current) { setData(undefined); setFailed(true) }
      } finally { loading = false }
    }
    void refresh()
    const timer = window.setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      current = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active,revision])

  const label = count === undefined ? 'Notifications' : `Notifications, ${count} pending ${count === 1 ? 'item' : 'items'}`
  return <>
    <button type="button" className="icon-button action-bell" popoverTarget="workspace-notifications"
      aria-haspopup="dialog" aria-label={label} title="Notifications">
      <Bell size={19} aria-hidden="true"/>{Boolean(count) && <span aria-hidden="true">{count! > 99 ? '99+' : count}</span>}
    </button>
    <div className="notification-menu" popover="auto" ref={panel} id="workspace-notifications" role="dialog"
      aria-labelledby="notification-title" onToggle={event=>{ if (event.newState==='open') setRevision(value=>value+1) }}>
      <header className="notification-header"><h2 id="notification-title">Notifications</h2>
        {count !== undefined && <span className="badge">{count} pending</span>}</header>
      {failed ? <p className="notification-status" role="status">Notifications could not be loaded.</p>
        : !data ? <p className="notification-status" role="status">Loading notifications…</p>
        : data.rows.length ? <ul className="notification-list">{data.rows.slice(0,5).map(row=><li key={row.kind+':'+row.id}>
          <strong>{row.title}</strong><p>{queues[row.kind].label}{row.reference ? ' · '+row.reference : ''}</p>
        </li>)}</ul>
        : <p className="notification-status">You’re up to date.</p>}
      <footer className="notification-footer"><button type="button" className="primary" onClick={()=>{
        panel.current?.hidePopover()
        open()
      }}>View details <ArrowUpRight size={16} aria-hidden="true"/></button></footer>
    </div>
  </>
}

export function ActionCenter({ access, open }: {
  access: Access
  open: (destination: ActionDestination, search: string, balance: 'receivables' | 'payables') => void
}) {
  const [draft, setDraft] = useState<Query>({ queue_kind: 'all', search_term: '' })
  const [filters, setFilters] = useState(draft)
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [data, setData] = useState<Queue>()
  const [error, setError] = useState('')
  const available = actionQueues(access)

  useEffect(() => {
    let current = true
    rpc<Queue>('erp_action_center', { ...filters, page_number: page }).then(result => {
      if (current) setData(result)
    }).catch(err => {
      if (current) setError(errorMessage(err))
    })
    return () => { current = false }
  }, [filters, page, revision])

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setData(undefined)
    setError('')
    setPage(0)
    setFilters({ ...draft, search_term: draft.search_term.trim() })
  }

  function refresh() {
    setData(undefined)
    setError('')
    setPage(0)
    setRevision(value => value + 1)
  }

  function move(next: number) {
    setData(undefined)
    setPage(next)
  }

  return <>
    <div className="page-heading"><div><h1>Action center</h1><p>Review work that needs attention and find the related records.</p></div>
      <button className="secondary" onClick={refresh}><RefreshCw size={16}/> Refresh</button>
    </div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>Queue<SearchableSelect aria-label="Queue" value={draft.queue_kind}
        onChange={e => setDraft({ ...draft, queue_kind: e.target.value as Query['queue_kind'] })}>
        <option value="all">All queues</option>
        {available.map(kind => <option key={kind} value={kind}>{queues[kind].label}</option>)}
      </SearchableSelect></label>
      <label>Search<input className="search-input" maxLength={100} placeholder="Name, reference, or status" value={draft.search_term}
        onChange={e => setDraft({ ...draft, search_term: e.target.value })}/></label>
      <button className="primary">Apply filters</button>
    </form>
    {error && <div role="alert" className="notice error">{error}</div>}
    {!data && !error && <div role="status" className="panel empty">Loading action center…</div>}
    {data && <section className="panel">
      <div className="panel-head"><div><h2>{filters.queue_kind === 'all' ? 'Needs attention' : queues[filters.queue_kind].label}</h2>
        <p>{data.count} matching items · {data.as_of} (IST)</p></div></div>
      <Table headers={['Record', 'Queue', 'Due date', 'Details', 'Actions']} empty={!data.rows.length && 'No items match these filters.'}>
        {data.rows.map(row => <tr key={row.kind + ':' + row.id}>
          <td><strong>{row.title}</strong>{row.reference && <small className="cell-meta">{row.reference}</small>}</td>
          <td>{queues[row.kind].label}</td>
          <td>{row.due_on ? <><time dateTime={row.due_on}>{row.due_on}</time>
            <small className="cell-meta">{row.due_on < data.as_of ? 'Overdue' : 'Due today'}</small></> : '—'}</td>
          <td>{row.note && <div>{row.note}</div>}
            {row.quantity !== null && <div>{quantities.format(row.quantity)} {row.unit}</div>}
            {row.amount !== null && <div>{money.format(row.amount)}</div>}
            {row.note === null && row.quantity === null && row.amount === null && '—'}</td>
          <td><button className="secondary" aria-label={'Find ' + (row.reference ?? row.title)}
            onClick={() => open(queues[row.kind].tab, row.destination_search, row.kind === 'payables' ? 'payables' : 'receivables')}>
            Find record <ArrowUpRight size={15}/></button></td>
        </tr>)}
      </Table>
      {data.count > 25 && <div className="pager">
        <span>Page {page + 1} of {Math.ceil(data.count / 25)}</span>
        <button className="secondary" disabled={!page} onClick={() => move(page - 1)}>Previous</button>
        <button className="secondary" disabled={(page + 1) * 25 >= data.count} onClick={() => move(page + 1)}>Next</button>
      </div>}
    </section>}
  </>
}
