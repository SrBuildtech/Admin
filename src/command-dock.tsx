import { useEffect, useState, type ReactNode, type Ref } from 'react'
import { LayoutDashboard, Users, BarChart3, Settings, Orbit, Plus, Search, PanelLeft, PanelLeftClose, X } from 'lucide-react'
import { rpc } from './access'
import type { Contact } from './trade-model'

const dockItems = [
  { id: 'dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { id: 'customers', icon: Users, label: 'Customers' },
  { id: 'analytics', icon: BarChart3, label: 'Analytics' },
  { id: 'settings', icon: Settings, label: 'Settings' },
] as const

type DockView = typeof dockItems[number]['id']

export function CommandDock({ actions, active, profile, inert }: {
  actions: Partial<Record<DockView, () => void>>; active?: DockView; profile: ReactNode; inert: boolean
}) {
  return <aside className="command-dock" aria-label="SR Build Tech" inert={inert}>
    <div className="dock-logo" title="SR Build Tech"><Orbit size={18} strokeWidth={1.5} aria-hidden="true"/></div>
    <nav aria-label="Command dock">
      {dockItems.map(({ id, icon: Icon, label }) => actions[id] && <button type="button" key={id}
        aria-label={label} aria-current={active===id ? 'page' : undefined} onClick={actions[id]}>
        <Icon size={18} strokeWidth={1.5} aria-hidden="true"/><span className="dock-tooltip" aria-hidden="true">{label}</span>
      </button>)}
    </nav>
    <div className="dock-profile">{profile}</div>
  </aside>
}

const customerPageSize = 25

export function CustomerRail({ collapsed, mobileOpen, selectedId, readable, onToggle, onClose, onSelect, onNew, onDirectory, closeRef }: {
  collapsed: boolean; mobileOpen: boolean; selectedId?: string; readable: boolean;
  onToggle: () => void; onClose: () => void; onSelect: (customer: Contact) => void;
  onNew?: () => void; onDirectory: () => void; closeRef: Ref<HTMLButtonElement>
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  const [data, setData] = useState<{ term: string; page: number; rows: Contact[]; more: boolean }>()
  const term = query.trim()
  const rows = data?.term===term ? data.rows : []
  const loading = readable && !failed && (data?.term!==term || data.page!==page)

  useEffect(() => {
    if (!readable) return
    let active = true
    const timer = window.setTimeout(() => {
      rpc<{ rows: Contact[] }>('erp_trade_directory',{
        section:'customers', page_number:page, search_term:term.replace(/[\\%_]/g,'\\$&'),
      }).then(({ rows }) => {
        if (!active) return
        setData(previous => {
          const loaded = page && previous?.term===term ? previous.rows : []
          const contacts = [...loaded,...rows.slice(0,customerPageSize)]
          return { term, page, rows:Array.from(new Map(contacts.map(customer=>[customer.id,customer])).values()), more:rows.length>customerPageSize }
        })
      }).catch(() => { if (active) setFailed(true) })
    }, term ? 180 : 0)
    return () => { active=false; clearTimeout(timer) }
  },[term,page,readable,retry])

  return <aside className={'customer-rail'+(collapsed?' is-collapsed':'')+(mobileOpen?' is-open':'')}
    id="workspace-customers" aria-label="Customer list">
    <header className="customer-rail-head">
      <div className="customer-rail-heading">
        <h2>Customers</h2>
        {onNew && <button className="customer-new" type="button" aria-label="Add customer" onClick={onNew}>
          <Plus size={14} aria-hidden="true"/><span>New</span></button>}
        <button className="customer-toggle" type="button" title={collapsed?'Expand customers':'Collapse customers'}
          aria-label={collapsed?'Expand customers':'Collapse customers'} aria-controls="customer-list" aria-expanded={!collapsed} onClick={onToggle}>
          {collapsed ? <PanelLeft size={16} aria-hidden="true"/> : <PanelLeftClose size={16} aria-hidden="true"/>}
        </button>
        <button className="customer-close" ref={closeRef} type="button" aria-label="Close customers" onClick={onClose}>
          <X size={16} aria-hidden="true"/></button>
      </div>
      {readable && <label className="customer-search">
        <Search size={14} aria-hidden="true"/>
        <input aria-label="Search customer list" value={query} maxLength={100} placeholder="Search customers…"
          onChange={event=>{setQuery(event.target.value);setPage(0);setFailed(false)}}/>
      </label>}
    </header>
    <div id="customer-list" className="customer-rail-list" aria-busy={loading}>
      {rows.map(customer => <button className="customer-entry" type="button" key={customer.id}
        title={customer.name} aria-label={customer.name} aria-current={selectedId===customer.id ? 'true' : undefined}
        onClick={()=>onSelect(customer)}>
        <span className="customer-initial" aria-hidden="true">{customer.name.trim().charAt(0).toUpperCase()}</span>
        <span className="customer-entry-details">
          <span className="customer-entry-name">{customer.name}</span>
          {(customer.phone || customer.gstin) && <small><span>{customer.phone}</span><span>{customer.gstin}</span></small>}
        </span>
      </button>)}
      {loading && <p role="status">Loading customers…</p>}
      {failed && <button type="button" className="customer-list-action" onClick={()=>{setFailed(false);setRetry(value=>value+1)}}>Retry</button>}
      {readable && !loading && !failed && !rows.length && <p>{term ? 'No matches.' : 'No customers yet.'}</p>}
      {!loading && !failed && data?.more && <button type="button" className="customer-list-action" onClick={()=>setPage(value=>value+1)}>Load more</button>}
    </div>
    <footer className="customer-rail-footer">
      <button type="button" className="customer-list-action" onClick={onDirectory}>View directory</button>
      <span>{rows.length}{data?.more ? '+' : ''}</span>
    </footer>
  </aside>
}
