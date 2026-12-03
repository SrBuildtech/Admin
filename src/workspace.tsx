import { lazy, Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Boxes, Building2, Clipboard, ChartNoAxesColumn, ClipboardList, FileText, History, LockKeyhole, LogOut, Mail, Menu, Plus, ReceiptText, Search, ShieldCheck, Truck, UserRoundPlus, UsersRound, Wallet, Warehouse, CalendarClock, Files, Scale, BadgeCheck, MapPinned, Gauge, FileSpreadsheet, Settings2, RotateCcw, Landmark, BookOpen, ScanLine, TrendingUp, CalendarDays, ListTree, ScrollText, PackageSearch, ChartSpline, ContactRound, Building, PackageCheck, ChartNoAxesCombined, Bell } from 'lucide-react'
import { errorMessage, permissionGroups, rpc, type Access, type Assignment, type Directory, type Member, type Role } from './access'

import { Modal, Table } from './controls'
import { TradeWorkspace } from './trade'
import type { DocumentRow, Product, TradeTab } from './trade-model'
import { FinanceWorkspace, type FinanceTab } from './finance'
import { OperationsWorkspace, type OperationsTab } from './operations'
import { Fulfilment, type FulfilTab } from './fulfilment'
import { ActionBell, ActionCenter, actionQueues } from './action-center'
import { Dashboard } from './dashboard'
import { canImport, type ImportKey } from './import-workbook'
import { BillingSettings } from './billing'
import { ReturnsWorkspace } from './returns'
import { Treasury } from './treasury'
import { Aging } from './aging'
import { Profitability } from './profitability'
import { DocumentRegister } from './document-register'
import { CalendarTrends } from './calendar-trends'
import { ProductSales } from './product-sales'
import { ProductPurchases } from './product-purchases'
import { VendorPurchasing } from './vendor-purchasing'
import { CustomerSales } from './customer-sales'
import { SalesVelocity } from './sales-velocity'
import { InventoryReport } from './inventory-report'
import { StockLedger } from './stock-ledger'
import { StockCounts } from './stock-counts'
import { Statements } from './statements'

export function Brand() {
  return <div className="brand"><span className="brand-icon"><Building2 size={23}/></span><span>SR Build Tech<small>Business portal</small></span></div>
}

const Exchange = lazy(() => import('./exchange').then(module => ({ default: module.Exchange })))

type AccessTab = 'members' | 'roles' | 'audit'
type Tab = AccessTab | TradeTab | FinanceTab | OperationsTab | FulfilTab | 'dashboard' | 'excel' | 'settings' | 'returns' | 'supplier_returns' | 'treasury' | 'statements' | 'stock_counts' | 'profitability' | 'aging' | 'stock_ledger' | 'sales_register' | 'purchase_register' | 'inventory_report' | 'sales_velocity' | 'customer_sales' | 'vendor_purchasing' | 'product_purchases' | 'sales_trends' | 'purchase_trends' | 'product_sales' | 'action_center'
type Editor = { type: 'invite' } | { type: 'member'; member: Member } | { type: 'role'; role?: Role }
type Confirmation = { title: string; body: string; operation: string; id: string }
type InvitationLink = { email: string; url: string }

const titles = { members: 'Members', roles: 'Roles', audit: 'Activity', inventory: 'Inventory',
  customers: 'Customers', vendors: 'Vendors', purchases: 'Purchases', sales: 'Sales & invoices', payments: 'Payments & accounts', expenses: 'Expenses', reports: 'Financial reports', followups: 'CRM & follow-ups', quotations: 'Quotations', reorders: 'Reorders', rates: 'Vendor rates', staff: 'HR & staff', delivery: 'Delivery', warehouse: 'Warehouses', dashboard: 'Dashboard', excel: 'Import & export', settings: 'Invoice settings', returns: 'Returns & credits', supplier_returns: 'Supplier returns', treasury: 'Cash & bank', statements: 'Statements', stock_counts: 'Stock adjustments', profitability: 'Product profitability', aging: 'Aging reports', stock_ledger: 'Stock movement ledger', sales_register: 'Sales register', purchase_register: 'Purchase register', inventory_report: 'Inventory report', sales_velocity: 'Stock sales activity', customer_sales: 'Customer sales', vendor_purchasing: 'Vendor purchasing', product_purchases: 'Product purchases', sales_trends: 'Sales trends', purchase_trends: 'Purchase trends', product_sales: 'Product sales', action_center: 'Action center' }
const tradeTabs = [
  { key: 'inventory' as const, icon: Boxes },
  { key: 'sales' as const, icon: FileText },
  { key: 'customers' as const, icon: UsersRound },
  { key: 'vendors' as const, icon: Warehouse },
  { key: 'purchases' as const, icon: Truck },
]
const financeTabs = [
  { key: 'payments' as const, icon: Wallet }, { key: 'expenses' as const, icon: ReceiptText },
  { key: 'reports' as const, icon: ChartNoAxesColumn },
]
const operationsTabs = [
  { key: 'followups' as const, icon: CalendarClock, allow: (can: (p: string) => boolean) => can('customers.view') },
  { key: 'quotations' as const, icon: Files, allow: (can: (p: string) => boolean) => can('sales.view') || can('sales.create') },
  { key: 'reorders' as const, icon: ClipboardList, allow: (can: (p: string) => boolean) => can('reorders.view') },
  { key: 'rates' as const, icon: Scale, allow: (can: (p: string) => boolean) => can('vendors.view') && can('vendors.view_purchase_prices') },
]
const fulfilTabs = [
  { key: 'warehouse' as const, icon: Warehouse, allow: (can: (p: string) => boolean) => can('inventory.view') || can('inventory.create') },
  { key: 'delivery' as const, icon: MapPinned, allow: (can: (p: string) => boolean) => can('delivery.view') || can('delivery.create') },
  { key: 'staff' as const, icon: BadgeCheck, allow: (can: (p: string) => boolean) => can('hr.view') || can('hr.create') },
]
function isFulfilTab(tab: Tab | undefined): tab is FulfilTab {
  return tab === 'warehouse' || tab === 'delivery' || tab === 'staff'
}
function isOperationsTab(tab: Tab | undefined): tab is OperationsTab {
  return tab === 'followups' || tab === 'quotations' || tab === 'reorders' || tab === 'rates'
}
function isFinanceTab(tab: Tab | undefined): tab is FinanceTab {
  return tab === 'payments' || tab === 'expenses' || tab === 'reports'
}
function isAccessTab(tab: Tab | undefined): tab is AccessTab {
  return tab === 'members' || tab === 'roles' || tab === 'audit'
}
const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function Workspace({ access, signOut, lock, openProfile, busy, accountError }: {
  access: Access; signOut: () => void; lock?: () => void; openProfile: () => void; busy: boolean; accountError: string
}) {
  const can = (permission: string) => access.permissions.includes(permission)
  const tabs = [
    { key: 'members' as const, icon: UsersRound, allowed: can('access.manage_users') },
    { key: 'roles' as const, icon: ShieldCheck, allowed: can('access.manage_roles') },
    { key: 'audit' as const, icon: History, allowed: can('access.view_audit') },
  ].filter(item => item.allowed)
  const businessTabs = tradeTabs.filter(item => can(item.key + '.view') || can(item.key + '.create'))
  const accountsTabs = financeTabs.filter(item => can(item.key + '.view')
    || (item.key === 'payments' && can('payments.manage_payments'))
    || (item.key === 'expenses' && can('expenses.create')))
  const workflowTabs = operationsTabs.filter(item => item.allow(can))
  const teamTabs = fulfilTabs.filter(item => item.allow(can))
  const hasActionQueues = actionQueues(access).length > 0
  const overviewTabs = [
    { key:'dashboard' as const, icon:Gauge, allowed:can('dashboard.view') },
    { key:'action_center' as const, icon:Bell, allowed:hasActionQueues },
    { key:'excel' as const, icon:FileSpreadsheet, allowed:can('excel.view') },
    { key:'settings' as const, icon:Settings2, allowed:can('settings.view') },
  ].filter(item=>item.allowed)
  const returnTabs = [
    ...(can('sales.view')?[{key:'returns' as const,icon:RotateCcw}]:[]),
    ...(can('purchases.view')?[{key:'supplier_returns' as const,icon:RotateCcw}]:[]),
  ]
  const treasuryTabs = [
    ...(can('reports.view') && can('sales.view') ? [{key:'sales_trends' as const,icon:ChartNoAxesCombined},{key:'product_sales' as const,icon:PackageCheck}] : []),
    ...(can('reports.view') && can('purchases.view') && can('purchases.view_purchase_prices') ? [{key:'product_purchases' as const,icon:PackageCheck},{key:'purchase_trends' as const,icon:ChartNoAxesCombined}] : []),
    ...(can('reports.view') && can('vendors.view') && can('purchases.view') && can('purchases.view_purchase_prices') ? [{key:'vendor_purchasing' as const,icon:Building}] : []),
    ...(can('reports.view') && can('sales.view') && can('customers.view') ? [{key:'customer_sales' as const,icon:ContactRound}] : []),
    ...(can('reports.view') && can('purchases.view') && can('purchases.view_purchase_prices') ? [{key:'purchase_register' as const,icon:ScrollText}] : []),
    ...(can('reports.view') && can('sales.view') ? [{key:'sales_register' as const,icon:ScrollText}] : []),
    ...(can('reports.view') && can('reports.view_profit') ? [{key:'profitability' as const,icon:TrendingUp}] : []),
    ...(can('payments.view') || can('payments.manage_payments') ? [{key:'treasury' as const,icon:Landmark}] : []),
    ...(can('payments.view') ? [{key:'statements' as const,icon:BookOpen},{key:'aging' as const,icon:CalendarDays}] : []),
  ]
  const stockTabs=can('inventory.view')?[{key:'stock_counts' as const,icon:ScanLine},{key:'stock_ledger' as const,icon:ListTree},{key:'inventory_report' as const,icon:PackageSearch},{key:'sales_velocity' as const,icon:ChartSpline}]:[]
  const allTabs = [...stockTabs,...treasuryTabs,...returnTabs,...overviewTabs,...tabs, ...businessTabs, ...accountsTabs, ...workflowTabs, ...teamTabs]
  const [returnInvoice,setReturnInvoice]=useState<DocumentRow>()
  const [reorderProduct,setReorderProduct] = useState<Product>()
  const [selected, setSelected] = useState<Tab>(() => (can('dashboard.view') ? 'dashboard' : undefined) ?? tabs[0]?.key ?? businessTabs[0]?.key ?? accountsTabs[0]?.key ?? workflowTabs[0]?.key ?? teamTabs[0]?.key ?? 'members')
  const tab = allTabs.some(item => item.key === selected) ? selected : allTabs[0]?.key
  const finance = isFinanceTab(tab) ? tab : undefined
  const operations = isOperationsTab(tab) ? tab : undefined
  const fulfil = isFulfilTab(tab) ? tab : undefined
  const [paymentSection,setPaymentSection] = useState<'receivables'|'payables'>('receivables')
  const trade = tab && tab!=='dashboard' && tab!=='excel' && tab!=='settings' && tab!=='returns' && tab!=='supplier_returns' && tab!=='treasury' && tab!=='statements' && tab!=='stock_counts' && tab!=='profitability' && tab!=='aging' && tab!=='stock_ledger' && tab!=='sales_register' && tab!=='purchase_register' && tab!=='inventory_report' && tab!=='sales_velocity' && tab!=='customer_sales' && tab!=='vendor_purchasing' && tab!=='product_purchases' && tab!=='sales_trends' && tab!=='purchase_trends' && tab!=='product_sales' && tab!=='action_center' && !isAccessTab(tab) && !isFinanceTab(tab) && !isOperationsTab(tab) && !isFulfilTab(tab) ? tab : undefined
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [initialSearch,setInitialSearch] = useState('')
  const [initialImport,setInitialImport] = useState<ImportKey>()
  const [initialHistorical,setInitialHistorical] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [invite, setInvite] = useState<InvitationLink | null>(null)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!isAccessTab(tab)) return
    let current = true
    rpc<Directory>('erp_access_directory').then(data => {
      if (current) { setDirectory(data); setError('') }
    }).catch(err => {
      if (current) { setDirectory(null); setError(errorMessage(err)) }
    })
    return () => { current = false }
  }, [access, tab, revision])

  async function change(operation: string, payload: object) {
    setSaving(true)
    try {
      const result = await rpc<{ email?: string; token?: string }>('erp_change_access', { operation, payload })
      setRevision(value => value + 1)
      setEditor(null)
      setConfirmation(null)
      if (result.token && result.email) {
        setInvite({ email: result.email, url: window.location.origin + window.location.pathname + '#invite=' + result.token })
        setNotice('')
      } else setNotice({
        'role.save': 'Role saved.', 'role.delete': 'Role deleted.', 'member.update': 'Member access updated.',
        'invitation.revoke': 'Invitation revoked.',
      }[operation] || 'Changes saved.')
    } finally { setSaving(false) }
  }

  const roles = directory?.roles ?? []
  const roleOf = (id: string) => roles.find(role => role.id === id)
  const scope = (assignment: Assignment) => {
    const role = roleOf(assignment.role_id)
    return role && role.kind !== 'owner' && (role.kind !== 'admin' || can('access.manage_admins'))
      && [...role.permissions, ...assignment.grants].filter(p => !assignment.denials.includes(p)).every(can)
  }
  const matches = (...values: string[]) => values.join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const members = (directory?.members ?? []).filter(m => matches(m.email, roleOf(m.role_id)?.name || '', m.active ? 'Active' : 'Suspended'))
  const invitations = (directory?.invitations ?? []).filter(i => matches(i.email, roleOf(i.role_id)?.name || ''))
  const shownRoles = roles.filter(r => matches(r.name, r.kind))
  const audit = (directory?.audit ?? []).filter(a => matches(a.actor_email, a.action, JSON.stringify(a.details)))
  const rows = tab === 'members' ? members.length : tab === 'roles' ? shownRoles.length : audit.length
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows / 12) - 1))
  const paged = <T,>(list: T[]) => list.slice(currentPage * 12, currentPage * 12 + 12)

  function select(next: Tab) {
    setSelected(next)
    setInitialSearch('')
    setInitialImport(undefined)
    setInitialHistorical(false)
    setMobileOpen(false)
    setQuery('')
    setPage(0)
    setNotice('')
  }

  function importAction(dataset: ImportKey) {
    if (!canImport(access,dataset)) return undefined
    return <button className="secondary" onClick={() => {
      select('excel')
      setInitialImport(dataset)
    }}><FileSpreadsheet size={17}/> Import Excel</button>
  }

  function viewImportedRecords(dataset: ImportKey) {
    switch (dataset) {
      case 'staff':
      case 'customers':
      case 'vendors':
        select(dataset)
        break
      case 'purchase_history':
        select('purchases')
        setInitialHistorical(true)
        break
      case 'opening_receivables':
      case 'opening_payables':
        setPaymentSection(dataset==='opening_receivables'?'receivables':'payables')
        select('payments')
        break
      default:
        select('inventory')
    }
  }

  return <div className={collapsed ? 'shell collapsed' : 'shell'}>
    {mobileOpen && <button className="scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)}/>}
    <aside className={'sidebar' + (mobileOpen ? ' open' : '')}>
      <Brand/>
      {overviewTabs.length > 0 && <nav aria-label="Overview and data">
        <div className="nav-heading">Workspace</div>
        {overviewTabs.map(({ key,icon:Icon })=><button key={key} title={titles[key]} aria-label={titles[key]}
          aria-current={tab===key?'page':undefined} className={tab===key?'selected':''} onClick={()=>select(key)}><Icon size={19}/><span>{titles[key]}</span></button>)}
      </nav>}
      {businessTabs.length > 0 && <nav aria-label="Operations">
        <div className="nav-heading">Operations</div>
        {businessTabs.map(({ key, icon: Icon }) => <button key={key} title={titles[key]} aria-label={titles[key]}
          aria-current={tab === key ? 'page' : undefined} className={tab === key ? 'selected' : ''} onClick={() => select(key)}><Icon size={19}/><span>{titles[key]}</span></button>)}
      </nav>}
      {(workflowTabs.length > 0 || returnTabs.length > 0) && <nav aria-label="Sales and purchasing workflows">
        <div className="nav-heading">Sales & purchasing</div>
        {[...workflowTabs,...returnTabs].map(({ key, icon: Icon }) => <button key={key} title={titles[key]} aria-label={titles[key]}
          aria-current={tab === key ? 'page' : undefined} className={tab === key ? 'selected' : ''} onClick={() => {if(key==='returns' || key==='supplier_returns')setReturnInvoice(undefined);select(key)}}><Icon size={19}/><span>{titles[key]}</span></button>)}
      </nav>}
      {(accountsTabs.length > 0 || treasuryTabs.length > 0) && <nav aria-label="Finance">
        <div className="nav-heading">Finance</div>
        {[...accountsTabs,...treasuryTabs].map(({ key, icon: Icon }) => <button key={key} title={titles[key]} aria-label={titles[key]}
          aria-current={tab === key ? 'page' : undefined} className={tab === key ? 'selected' : ''} onClick={() => select(key)}><Icon size={19}/><span>{titles[key]}</span></button>)}
      </nav>}
      {(teamTabs.length > 0 || stockTabs.length>0) && <nav aria-label="Staff and logistics">
        <div className="nav-heading">Staff & logistics</div>
        {[...teamTabs,...stockTabs].map(({ key, icon: Icon }) => <button key={key} title={titles[key]} aria-label={titles[key]}
          aria-current={tab === key ? 'page' : undefined} className={tab === key ? 'selected' : ''} onClick={() => select(key)}><Icon size={19}/><span>{titles[key]}</span></button>)}
      </nav>}
      {tabs.length > 0 && <nav aria-label="Access management">
        <div className="nav-heading">Access management</div>
        {tabs.map(({ key, icon: Icon }) => <button key={key} title={titles[key]} aria-label={titles[key]} aria-current={tab === key ? 'page' : undefined} className={tab === key ? 'selected' : ''} onClick={() => select(key)}><Icon size={19}/><span>{titles[key]}</span></button>)}
      </nav>}
      <div className="sidebar-footer"><ShieldCheck size={18}/><span>Private workspace</span></div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <button className="icon-button desktop-toggle" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(!collapsed)}><Menu size={19}/></button>
        <button className="icon-button mobile-toggle" aria-label="Open navigation" onClick={() => setMobileOpen(!mobileOpen)}><Menu size={19}/></button>
        <span className="breadcrumb">{finance || tab==='treasury' || tab==='statements' || tab==='profitability' || tab==='aging' || tab==='sales_register' || tab==='purchase_register' || tab==='customer_sales' || tab==='vendor_purchasing' || tab==='product_purchases' || tab==='sales_trends' || tab==='purchase_trends' || tab==='product_sales' ? 'Finance' : fulfil || tab==='stock_ledger' || tab==='inventory_report' || tab==='sales_velocity' ? 'Staff & logistics' : trade || operations ? 'Operations' : tab && tab!=='action_center' ? 'Access management' : 'Workspace'}</span>
        <div className="account">{hasActionQueues && <ActionBell key={access.email} open={() => select('action_center')} active={tab==='action_center'}/>}
          <button className="account-profile" aria-label="Profile and security" title="Profile and security" onClick={openProfile}>
            <span className="avatar">{access.email.slice(0, 2).toUpperCase()}</span>
            <span className="account-details">{access.email}<small>{access.role} · Profile</small></span>
          </button>
          {lock && <button className="icon-button" title="Lock portal" aria-label="Lock portal" disabled={busy} onClick={lock}><LockKeyhole size={18}/></button>}
          <button className="icon-button" title="Sign out" aria-label="Sign out" disabled={busy} onClick={signOut}><LogOut size={18}/></button></div>
      </header>
      <main className="content">
        {tab==='action_center' ? <ActionCenter access={access} open={(destination,search,balance)=>{
          select(destination)
          setInitialSearch(search)
          if(destination==='payments')setPaymentSection(balance)
        }}/> : tab==='product_sales' ? <ProductSales access={access}/> : tab==='sales_trends' || tab==='purchase_trends' ? <CalendarTrends key={tab} access={access} kind={tab==='sales_trends'?'sales':'purchase'}/> : tab==='product_purchases' ? <ProductPurchases access={access}/> : tab==='vendor_purchasing' ? <VendorPurchasing access={access}/> : tab==='customer_sales' ? <CustomerSales access={access}/> : tab==='sales_velocity' ? <SalesVelocity access={access}/> : tab==='inventory_report' ? <InventoryReport access={access}/> : tab==='sales_register' || tab==='purchase_register' ? <DocumentRegister key={tab} register={tab==='sales_register'?'sales':'purchase'} access={access}/> : tab==='stock_ledger' ? <StockLedger access={access}/> : tab==='aging' ? <Aging access={access}/> : tab==='profitability' ? <Profitability access={access}/> : tab==='stock_counts' ? <StockCounts access={access} initialSearch={initialSearch}/> : tab==='statements' ? <Statements access={access}/> : tab==='treasury' ? <Treasury access={access}/> : tab==='returns' || tab==='supplier_returns' ? <ReturnsWorkspace key={tab+(returnInvoice?.id ?? 'directory')}
          supplier={tab==='supplier_returns'} initialDocument={returnInvoice} access={access}/> : tab==='dashboard' ? <Dashboard openActions={hasActionQueues ? () => select('action_center') : undefined} navigate={(destination,kind)=>{
          if(destination==='payments')setPaymentSection(kind==='payables'?'payables':'receivables')
          select(destination)
        }}/> : tab==='excel' ? <Suspense fallback={<div className="panel empty" role="status">Loading import and export…</div>}>
          <Exchange access={access} initialDataset={initialImport} viewRecords={viewImportedRecords}/>
        </Suspense> : tab==='settings' ? <BillingSettings access={access}/> : fulfil ? <Fulfilment key={fulfil} tab={fulfil} access={access} initialSearch={initialSearch} importAction={fulfil==='staff' ? importAction('staff') : undefined}/> : operations ? <OperationsWorkspace key={operations} tab={operations} access={access}
          initialSearch={initialSearch} initialProduct={reorderProduct} clearInitial={() => setReorderProduct(undefined)}/> : finance ? <FinanceWorkspace key={finance} section={finance} access={access} initialBalance={paymentSection} initialSearch={initialSearch}
          importAction={finance==='payments' ? balance=>importAction(balance==='payables'?'opening_payables':'opening_receivables') : undefined}/> : trade ? <>
          {accountError && <div className="notice error" role="alert">{accountError}</div>}
          <TradeWorkspace key={trade} section={trade} access={access} initialSearch={initialSearch} initialHistorical={initialHistorical}
            importAction={trade==='sales' ? undefined : importAction(trade==='purchases'?'purchase_history':trade)}
            onReturn={trade==='purchases'
              ? ['purchases.view','purchases.approve','purchases.view_purchase_prices','inventory.edit'].every(can)
                ? purchase=>{setReturnInvoice(purchase);select('supplier_returns')} : undefined
              : can('sales.view') && can('sales.approve') ? invoice=>{setReturnInvoice(invoice);select('returns')} : undefined}
            onReorder={can('reorders.view') && can('reorders.create') ? product => {
              setReorderProduct(product)
              select('reorders')
            } : undefined}/>
        </> : <>
        <div className="page-heading">
          <div><h1>{tab ? titles[tab] : 'Your workspace'}</h1><p>{tab === 'members' ? 'Invite staff and manage who can use the portal.' : tab === 'roles' ? 'Define which actions each role can perform.' : tab === 'audit' ? 'Review the 100 most recent sign-ins, access changes, and business events.' : 'Your account is active. Assigned modules will appear here as they become available.'}</p></div>
          {directory && tab === 'members' && <button className="primary" onClick={() => setEditor({ type: 'invite' })}><UserRoundPlus size={18}/> Add member</button>}
          {directory && tab === 'roles' && <button className="primary" onClick={() => setEditor({ type: 'role' })}><Plus size={18}/> Create role</button>}
        </div>
        {(error || accountError) && <div className="notice error" role="alert">{error || accountError}{error && <button className="secondary" onClick={() => setRevision(revision + 1)}>Retry</button>}</div>}
        {notice && <div className="notice" role="status">{notice}</div>}
        {!tab && <section className="panel empty"><LockKeyhole/><h2>{access.role}</h2><p>{access.email}</p></section>}
        {tab && !directory && !error && <section className="panel empty" role="status">Loading access records…</section>}
        {tab && directory && <>
          {tab === 'members' && <div className="stats">
            <Stat title="Active members" count={directory.members.filter(m => m.active).length} icon={<UsersRound size={20}/>}/>
            <Stat title="Pending invitations" count={directory.invitations.filter(i => new Date(i.expires_at).getTime() > Date.now()).length} icon={<Mail size={20}/>}/>
            <Stat title="Suspended members" count={directory.members.filter(m => !m.active).length} icon={<LockKeyhole size={20}/>}/>
          </div>}
          <section className="panel">
            <div className="panel-head"><h2>{tab === 'members' ? 'Team directory' : tab === 'roles' ? 'Role directory' : 'Audit history'}</h2><label className="search"><Search size={18}/><input aria-label={'Search ' + titles[tab].toLowerCase()} placeholder="Search…" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }}/></label></div>
            {tab === 'members' && <Table headers={['Member', 'Role', 'Status', 'Actions']} empty={!members.length && 'No matching members.'}>
              {paged(members).map(member => <tr key={member.user_id}><td className="identity"><span className="avatar">{member.email.slice(0, 2).toUpperCase()}</span>{member.email}</td><td>{roleOf(member.role_id)?.name}</td><td><span className={'badge ' + (member.active ? 'green' : '')}>{member.active ? 'Active' : 'Suspended'}</span></td>
                <td>{roleOf(member.role_id)?.kind === 'owner' ? <span className="protected"><LockKeyhole size={14}/> Protected</span> : scope(member) && member.email !== access.email ? <button className="quiet" onClick={() => setEditor({ type: 'member', member })}>Edit access</button> : '—'}</td></tr>)}
            </Table>}
            {tab === 'roles' && <Table headers={['Role', 'Type', 'Permissions', 'Actions']} empty={!shownRoles.length && 'No matching roles.'}>
              {paged(shownRoles).map(role => <tr key={role.id}><td><strong>{role.name}</strong></td><td><span className="badge">{role.kind === 'custom' ? 'Custom' : 'Built in'}</span></td><td>{role.kind === 'owner' ? 'Full access' : role.permissions.length}</td><td>
                {role.kind === 'custom' && role.permissions.every(can) && (access.owner || !directory.members.some(m => m.role_id === role.id) && !directory.invitations.some(i => i.role_id === role.id)) ? <div className="row-actions"><button className="quiet" onClick={() => setEditor({ type: 'role', role })}>Edit</button><button className="quiet danger" onClick={() => setConfirmation({ operation: 'role.delete', id: role.id, title: 'Delete role?', body: role.name + ' will be removed if it has no members or pending invitations.' })}>Delete</button></div> : '—'}
              </td></tr>)}
            </Table>}
            {tab === 'audit' && <Table headers={['When', 'Actor', 'Action', 'Details']} empty={!audit.length && 'No matching activity.'}>
              {paged(audit).map(log => <tr key={log.id}><td>{date(log.occurred_at)}</td><td>{log.actor_email}</td><td>{auditLabel(log.action)}</td><td>{Object.keys(log.details).length ? <details><summary>View details</summary><pre>{JSON.stringify(log.details, null, 2)}</pre></details> : '—'}</td></tr>)}
            </Table>}
            {rows > 12 && <div className="pager"><span>{currentPage * 12 + 1}–{Math.min((currentPage + 1) * 12, rows)} of {rows}</span><button className="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button><button className="secondary" disabled={(currentPage + 1) * 12 >= rows} onClick={() => setPage(currentPage + 1)}>Next</button></div>}
          </section>
          {tab === 'members' && <section className="panel">
            <div className="panel-head"><h2>Invitations</h2></div>
            <Table headers={['Email', 'Role', 'Expires', 'Actions']} empty={!invitations.length && 'No outstanding invitations.'}>
              {invitations.map(i => <tr key={i.id}><td>{i.email}</td><td>{roleOf(i.role_id)?.name}</td><td>{date(i.expires_at)} {new Date(i.expires_at).getTime() <= Date.now() && <span className="badge">Expired</span>}</td><td>{scope(i) ? <button className="quiet danger" onClick={() => setConfirmation({ operation: 'invitation.revoke', id: i.id, title: 'Revoke invitation?', body: 'The existing link for ' + i.email + ' will stop working.' })}>Revoke</button> : '—'}</td></tr>)}
            </Table>
          </section>}
        </>}
        </>}
      </main>
    </div>
    {editor && <AccessEditor editor={editor} close={() => setEditor(null)} change={change} roles={roles} access={access} saving={saving}/>}
    {confirmation && <Confirm confirmation={confirmation} close={() => setConfirmation(null)} change={change} saving={saving}/>}
    {invite && <ShareInvite invite={invite} close={() => setInvite(null)}/>}
  </div>
}

function auditLabel(action: string) {
  return ({
    'session.opened': 'Signed in', 'owner.bootstrapped': 'Super Admin activated',
    'invitation.accepted': 'Invitation accepted', 'invitation.create': 'Invitation created',
    'invitation.revoke': 'Invitation revoked', 'member.update': 'Member access updated',
    'role.save': 'Role saved', 'role.delete': 'Role deleted',
    'category.create': 'Category added', 'product.create': 'Product added', 'product.edit': 'Product updated',
    'customer.create': 'Customer added', 'customer.edit': 'Customer updated', 'vendor.create': 'Vendor added',
    'vendor.edit': 'Vendor updated', 'stock.opening': 'Opening stock recorded', 'inventory.count': 'Stock adjustment posted',
    'followup.create': 'Follow-up added', 'followup.update': 'Follow-up updated',
    'quotation.create': 'Quotation created', 'quotation.status': 'Quotation status changed', 'quotation.convert': 'Quotation invoiced',
    'reorder.create': 'Reorder requested', 'reorder.update': 'Reorder updated', 'reorder.status': 'Reorder status changed',
    'reorder.order': 'Purchase order created from request', 'rate.create': 'Vendor rate recorded',
    'warehouse.create': 'Warehouse added', 'warehouse.transfer': 'Stock transferred',
    'staff.create': 'Staff record added', 'staff.update': 'Staff record updated', 'staff.archive': 'Staff record deactivated',
    'staff.link': 'Staff portal link updated', 'attendance.save': 'Attendance recorded', 'leave.create': 'Leave requested',
    'leave.decide': 'Leave decision recorded', 'payroll.create': 'Staff payment recorded',
    'delivery.create': 'Delivery scheduled', 'delivery.update': 'Delivery updated', 'delivery.cancel': 'Delivery cancelled',
    'treasury.account': 'Cash or bank account added', 'treasury.assign': 'Cash or bank movement assigned',
    'treasury.transfer': 'Internal transfer recorded', 'treasury.transfer_reverse': 'Internal transfer reversed',
    'treasury.reconcile': 'Account reconciled', 'treasury.reopen': 'Account reconciliation reopened',
    'return.reverse': 'Return reversal posted', 'purchase.return': 'Supplier return posted', 'sales.return': 'Credit note posted', 'billing.profile': 'Invoice settings updated', 'excel.import': 'Excel import saved', 'payment.due_date': 'Payment due date updated',
    'finance.post': 'Finance entry posted', 'finance.reverse': 'Finance entry reversed',
    'purchase.create': 'Purchase ordered', 'purchase.receive': 'Goods received', 'invoice.post': 'Invoice posted',
  } as Record<string, string>)[action] || action
}
function Stat({ title, count, icon }: { title: string; count: number; icon: ReactNode }) {
  return <div className="stat"><div><p>{title}</p><strong>{count}</strong></div><span className="feature-icon">{icon}</span></div>
}
function AccessEditor({ editor, close, change, access, roles, saving }: {
  editor: Editor; close: () => void; change: (operation: string, payload: object) => Promise<void>; access: Access; roles: Role[]; saving: boolean
}) {
  const originalRole = editor.type === 'role' ? editor.role : undefined
  const member = editor.type === 'member' ? editor.member : undefined
  const eligible = roles.filter(role => role.kind !== 'owner' && (role.kind !== 'admin' || access.permissions.includes('access.manage_admins')))
  const [roleId, setRoleId] = useState(member?.role_id ?? '')
  const [name, setName] = useState(originalRole?.name ?? '')
  const [email, setEmail] = useState('')
  const [active, setActive] = useState(member?.active ?? true)
  const [permissions, setPermissions] = useState(originalRole?.permissions ?? [])
  const [grants, setGrants] = useState(member?.grants ?? [])
  const [denials, setDenials] = useState(member?.denials ?? [])
  const [failure, setFailure] = useState('')
  const base = roles.find(role => role.id === roleId)?.permissions ?? []
  const title = editor.type === 'role' ? originalRole ? 'Edit role' : 'Create role' : member ? 'Edit member access' : 'Add member'
  const isRole = editor.type === 'role'
  const adminPermissions = ['access.manage_users', 'access.manage_roles', 'access.manage_admins']
  const roleScope = access.permissions.includes('access.manage_admins') ? access.permissions
    : access.permissions.filter(key => !adminPermissions.includes(key))
  const visibleScope = new Set(isRole ? roleScope : [...access.permissions, ...base, ...grants, ...denials])
  const visibleGroups = permissionGroups.map(group => ({
    ...group, permissions: group.permissions.filter(permission => visibleScope.has(permission.key)),
  })).filter(group => group.permissions.length > 0)
  const selected = new Set(permissions)
  const allKeys = visibleGroups.flatMap(group => group.permissions.map(permission => permission.key))

  function selectPermissions(keys: string[], checked: boolean) {
    setPermissions(previous => {
      const next = new Set(previous)
      for (const key of keys) {
        if (checked) next.add(key)
        else next.delete(key)
      }
      return [...next]
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFailure('')
    try {
      if (editor.type === 'role') await change('role.save', { id: originalRole?.id, name: name.trim(), permissions })
      else if (member) await change('member.update', { id: member.user_id, role_id: roleId, active, grants, denials })
      else await change('invitation.create', { email, role_id: roleId, grants, denials })
    } catch (err) { setFailure(errorMessage(err)) }
  }
  return <Modal title={title} close={close} busy={saving}><form onSubmit={submit}>
    <div className="modal-body">
      {editor.type === 'role' ? <label>Role name<input required maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Branch manager"/></label> : <>
        {member ? <p className="member-email">{member.email}</p> : <label>Google account email<input required type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} placeholder="name@gmail.com"/></label>}
        <label>Role<select required value={roleId} onChange={e => setRoleId(e.target.value)}><option value="">Select a role</option>{eligible.map(role => <option value={role.id} key={role.id}>{role.name}</option>)}</select></label>
        {member && <label>Account status<select value={String(active)} onChange={e => setActive(e.target.value === 'true')}><option value="true">Active</option><option value="false">Suspended</option></select></label>}
      </>}
      {(editor.type === 'role' || roleId) && <fieldset className="permission-set"><legend>{editor.type === 'role' ? 'Role permissions' : 'Individual permissions'}</legend>
        {isRole ? <PermissionSelection label="Select all permissions" keys={allKeys} selected={selected}
          disabled={saving} onSelect={selectPermissions}/> : <p className="hint">Use the role defaults or allow and deny specific actions.</p>}
        {visibleGroups.map(group => {
          const entries = group.permissions
          const keys = entries.map(permission => permission.key)
          return <details key={group.label}><summary>{group.label}{isRole && <span className="permission-count">
            {keys.filter(key => selected.has(key)).length} / {keys.length}
          </span>}</summary><div className="permissions">
            {isRole && <PermissionSelection label={'Select all in ' + group.label} keys={keys} selected={selected}
              disabled={saving} onSelect={selectPermissions}/>}
            {entries.map(p => isRole ?
              <label key={p.key} className="checkbox"><input type="checkbox" checked={selected.has(p.key)} disabled={saving}
                onChange={e => selectPermissions([p.key], e.target.checked)}/>{p.label}</label> :
              <label className="permission-row" key={p.key}><span>{p.label}</span><select value={denials.includes(p.key) ? 'deny' : grants.includes(p.key) ? 'allow' : 'inherit'} onChange={e => {
                setGrants([...grants.filter(key => key !== p.key), ...(e.target.value === 'allow' ? [p.key] : [])])
                setDenials([...denials.filter(key => key !== p.key), ...(e.target.value === 'deny' ? [p.key] : [])])
              }}><option value="inherit">Role default ({base.includes(p.key) ? 'allowed' : 'denied'})</option><option value="allow" disabled={!access.permissions.includes(p.key)}>Allow</option><option value="deny">Deny</option></select></label>)}
          </div></details>
        })}
      </fieldset>}
      {failure && <div className="notice error" role="alert">{failure}</div>}
    </div><div className="modal-footer"><button type="button" className="secondary" disabled={saving} onClick={close}>Cancel</button><button className="primary" disabled={saving}>{saving ? 'Saving…' : editor.type === 'invite' ? 'Create invitation' : 'Save changes'}</button></div>
  </form></Modal>
}

function PermissionSelection({ label, keys, selected, disabled, onSelect }: {
  label: string; keys: string[]; selected: Set<string>; disabled: boolean
  onSelect: (keys: string[], checked: boolean) => void
}) {
  const count = keys.filter(key => selected.has(key)).length
  return <label className="checkbox permission-selection">
    <input type="checkbox" checked={keys.length > 0 && count === keys.length} disabled={disabled || keys.length === 0}
      ref={input => { if (input) input.indeterminate = count > 0 && count < keys.length }}
      onChange={event => onSelect(keys, event.target.checked)}/>
    <span>{label}</span><span className="permission-count" aria-hidden="true">{count} / {keys.length}</span>
  </label>
}

function Confirm({ confirmation, close, change, saving }: { confirmation: Confirmation; close: () => void; change: (operation: string, payload: object) => Promise<void>; saving: boolean }) {
  const [failure, setFailure] = useState('')
  return <Modal title={confirmation.title} busy={saving} close={close}>
    <div className="modal-body"><p>{confirmation.body}</p>{failure && <div className="notice error" role="alert">{failure}</div>}</div>
    <div className="modal-footer"><button className="secondary" disabled={saving} onClick={close}>Cancel</button><button className="primary destructive" disabled={saving} onClick={() => change(confirmation.operation, { id: confirmation.id }).catch(err => setFailure(errorMessage(err)))}>{saving ? 'Saving…' : confirmation.operation === 'role.delete' ? 'Delete role' : 'Revoke invitation'}</button></div>
  </Modal>
}
function ShareInvite({ invite, close }: { invite: InvitationLink; close: () => void }) {
  const [message, setMessage] = useState('')
  const gmail = new URL('https://mail.google.com/mail/')
  gmail.search = new URLSearchParams({ view: 'cm', fs: '1', to: invite.email, su: 'Your SR Build Tech invitation',
    body: 'You have been invited to the SR Build Tech portal. Open this link and sign in using the Google account that received this email. The link expires in seven days and can be used once.\n\n' + invite.url }).toString()
  return <Modal title="Invitation ready" close={close}>
    <div className="modal-body">
      <p>Send the invitation to <strong>{invite.email}</strong> from Gmail. The link can be used once and expires in seven days.</p>
      <label>Invitation link<input readOnly value={invite.url} onFocus={e => e.target.select()}/></label>
      {message && <p role="status">{message}</p>}
    </div>
    <div className="modal-footer">
      <button className="secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(invite.url); setMessage('Link copied.') }
        catch { setMessage('Select and copy the invitation link above.') }
      }}><Clipboard size={17}/> Copy link</button>
      <a className="primary" href={gmail.href} target="_blank" rel="noopener noreferrer"><Mail size={18}/> Open Gmail draft</a>
    </div>
  </Modal>
}
