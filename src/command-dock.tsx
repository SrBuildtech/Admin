import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { LayoutDashboard, Users, BarChart3, Settings, Orbit, Plus, Search, ChevronDown, Boxes, UsersRound, BadgeCheck, FileText, Phone, Sparkles, PanelLeft, PanelLeftClose, X } from 'lucide-react'
import { rpc } from './access'
import type { Contact } from './trade-model'

const dockItems = [
  { id: 'dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { id: 'customers', icon: Users, label: 'Customers' },
  { id: 'analytics', icon: BarChart3, label: 'Analytics' },
  { id: 'settings', icon: Settings, label: 'Settings' },
] as const

type DockView = typeof dockItems[number]['id']

export function CommandDock({ actions, active, profile, inert, navigation, customerButton }: {
  actions: Partial<Record<DockView, () => void>>; active?: DockView; profile: ReactNode; inert: boolean;
  navigation: ReactNode; customerButton: Ref<HTMLButtonElement>
}) {
  return <div className="command-dock" inert={inert}>
    <div className="dock-logo" title="SR Build Tech"><Orbit size={18} strokeWidth={1.5} aria-hidden="true"/></div>
    <nav aria-label="Command dock">
      {navigation}
      {dockItems.map(({ id, icon: Icon, label }) => actions[id] && <button type="button" key={id}
        ref={id==='customers' ? customerButton : undefined}
        aria-label={label} aria-current={active===id ? 'page' : undefined} onClick={actions[id]}>
        <Icon size={18} strokeWidth={1.5} aria-hidden="true"/><span className="dock-tooltip" aria-hidden="true">{label}</span>
      </button>)}
    </nav>
    <div className="dock-profile">{profile}</div>
  </div>
}

const customerPageSize = 25
const customerFilters = [
  { id: 'all', label: 'All', icon: Sparkles, matches: () => true },
  { id: 'gstin', label: 'With GSTIN', icon: BadgeCheck, matches: (customer: Contact) => Boolean(customer.gstin?.trim()) },
  { id: 'no-gstin', label: 'No GSTIN', icon: FileText, matches: (customer: Contact) => !customer.gstin?.trim() },
  { id: 'phone', label: 'Has phone', icon: Phone, matches: (customer: Contact) => Boolean(customer.phone?.trim()) },
] as const

const customerTones = ['blue','violet','teal','amber','rose','indigo'] as const
function customerTone(id: string) {
  let hash = 0
  for (const character of id) hash = Math.imul(hash,31)+character.charCodeAt(0)
  return customerTones[(hash>>>0)%customerTones.length]
}

const directoryOptions = [
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'members', label: 'Members', icon: UsersRound },
] as const
type DirectoryPage = typeof directoryOptions[number]['id']

export function CustomerRail({ selectedId, readable, onSelect, onNew, directories, activeDirectory,
  collapsed, mobileOpen, inert, onToggle, onClose, closeRef }: {
  selectedId?: string; readable: boolean; onSelect: (customer: Contact) => void; onNew?: () => void;
  directories: Partial<Record<DirectoryPage, () => void>> & { customers: () => void }; activeDirectory?: DirectoryPage;
  collapsed: boolean; mobileOpen: boolean; inert: boolean; onToggle: () => void; onClose: () => void; closeRef: Ref<HTMLButtonElement>
}) {
  const directoryMenu = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState<typeof customerFilters[number]['id']>('all')
  const [scanToPage, setScanToPage] = useState(0)
  const [data, setData] = useState<{ term: string; page: number; rows: Contact[]; more: boolean }>()
  const term = query.trim()
  const currentData = data?.term===term ? data : undefined
  const predicate = customerFilters.find(option=>option.id===filter)!.matches
  const rows = currentData?.rows.filter(predicate) ?? []
  const loading = readable && !failed && (data?.term!==term || data.page!==page)
  const scanning = filter!=='all' && !loading && !failed && !rows.length && Boolean(currentData?.more) && page<scanToPage
  const hasDirectoryMenu = Boolean(directories.inventory || directories.members)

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

  useEffect(() => {
    if (scanning) setPage(page+1)
  },[page,scanning])

  function loadMore() {
    setScanToPage(page+4)
    setPage(page+1)
  }

  return <section className={'customer-rail'+(collapsed?' is-collapsed':'')+(mobileOpen?' is-open':'')}
    id="workspace-customers" aria-label="Customer list" inert={inert}
    role={mobileOpen?'dialog':undefined} aria-modal={mobileOpen || undefined}>
    <header className="customer-rail-head">
      <div className="customer-rail-heading">
        <h2>{hasDirectoryMenu ? <button className="customer-directory-toggle" type="button" popoverTarget="customer-directory-menu"
          aria-label="Customers dropdown">Customers <ChevronDown size={13} aria-hidden="true"/></button> : 'Customers'}</h2>
        {hasDirectoryMenu && <nav id="customer-directory-menu" className="customer-directory-menu" popover="auto"
          ref={directoryMenu} aria-label="Directories">
          {directoryOptions.map(({id,label,icon:Icon})=>{
            const open = directories[id]
            if (!open) return null
            return <a key={id} href={'?page='+id} aria-current={activeDirectory===id ? 'page' : undefined} onClick={event=>{
              if (event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              directoryMenu.current?.hidePopover()
              open()
            }}><Icon size={15} aria-hidden="true"/>{label}</a>
          })}
        </nav>}
        {onNew && <button className="customer-new" type="button" aria-label="Add customer" onClick={onNew}>
          <Plus size={14} aria-hidden="true"/><span>New</span></button>}
        <button className="customer-toggle" type="button" title={collapsed?'Expand customers':'Collapse customers'}
          aria-label={collapsed?'Expand customers':'Collapse customers'} aria-controls="customer-list" aria-expanded={!collapsed} onClick={onToggle}>
          {collapsed ? <PanelLeft size={16} aria-hidden="true"/> : <PanelLeftClose size={16} aria-hidden="true"/>}
        </button>
        {mobileOpen && <button className="customer-close" ref={closeRef} type="button" aria-label="Close customers" onClick={onClose}>
          <X size={16} aria-hidden="true"/></button>}
      </div>
      {readable && <label className="customer-search">
        <Search size={14} aria-hidden="true"/>
        <input aria-label="Search customer list" value={query} maxLength={100} placeholder="Search customers…"
          onChange={event=>{setQuery(event.target.value);setPage(0);setScanToPage(4);setFailed(false)}}/>
      </label>}
      {readable && <div className="customer-filters" role="group" aria-label="Filter customers">
        {customerFilters.map(({id,label,icon:Icon})=><button key={id} type="button" aria-pressed={filter===id} onClick={()=>{
          setFilter(id)
          setScanToPage(page+4)
          list.current?.scrollTo(0,0)
        }}><Icon size={12} aria-hidden="true"/>{label}</button>)}
      </div>}
    </header>
    <div id="customer-list" className="customer-rail-list" ref={list} aria-busy={loading || scanning}>
      {rows.map(customer => <button className="customer-entry" type="button" key={customer.id}
        title={customer.name} aria-label={customer.name} aria-current={selectedId===customer.id ? 'true' : undefined}
        data-customer-tone={customerTone(customer.id)}
        onClick={()=>onSelect(customer)}>
        <span className="customer-initial" aria-hidden="true">{customer.name.trim().charAt(0).toUpperCase()}</span>
        <span className="customer-entry-details">
          <span className="customer-entry-name">{customer.name}</span>
          {(customer.phone || customer.gstin) && <small><span>{customer.phone}</span><span>{customer.gstin}</span></small>}
        </span>
      </button>)}
      {(loading || scanning) && <p role="status">Loading customers…</p>}
      {failed && <button type="button" className="customer-list-action" onClick={()=>{setFailed(false);setRetry(value=>value+1)}}>Retry</button>}
      {readable && !loading && !scanning && !failed && !rows.length && <p>{currentData?.more ? 'No matches in the loaded customers.' : term || filter!=='all' ? 'No matches.' : 'No customers yet.'}</p>}
      {!loading && !scanning && !failed && currentData?.more && <button type="button" className="customer-list-action" onClick={loadMore}>Load more</button>}
    </div>
    <footer className="customer-rail-footer">
      <button type="button" className="customer-list-action" onClick={directories.customers}>View directory</button>
      <span>{rows.length}{currentData?.more ? '+' : ''}</span>
    </footer>
  </section>
}
