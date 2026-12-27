import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import { Download, Boxes, Clipboard, ChartNoAxesColumn, ClipboardList, FileText, History, LockKeyhole, LogOut, Mail, Plus, ReceiptText, Search, ShieldCheck, Truck, UserRoundPlus, UsersRound, Wallet, Warehouse, CalendarClock, Files, Scale, BadgeCheck, MapPinned, Gauge, FileSpreadsheet, Settings2, RotateCcw, Landmark, BookOpen, ScanLine, TrendingUp, CalendarDays, ListTree, ScrollText, PackageSearch, ChartSpline, ContactRound, Building, PackageCheck, ChartNoAxesCombined, Bell, RefreshCw, ChevronRight, KeyRound, Settings, PanelLeft, PanelLeftClose, FolderPlus, UserRound } from 'lucide-react'
import { errorMessage, permissionGroups, rpc, sendInvitationEmail, type Access, type Assignment, type Directory, type Member, type Role } from './access'

import { SearchableSelect, Modal, Table } from './controls'
import { TradeWorkspace, type TradeLaunch } from './trade'
import { WorkspaceSearch, type SearchCommand } from './workspace-search'
import type { Contact, DocumentRow, Product, TradeTab } from './trade-model'
import { FinanceWorkspace, type FinanceTab } from './finance'
import { OperationsWorkspace, type OperationsTab } from './operations'
import { Fulfilment, type FulfilTab } from './fulfilment'
import { ActionBell, ActionCenter, actionQueues } from './action-center'
import { writeWorkbook } from './workbook'
import { canImport, type ImportKey } from './import-workbook'
import { BillingSettings } from './billing'
import { ReturnsWorkspace } from './returns'
import { Treasury } from './treasury'
import { CommandDock, CustomerRail } from './command-dock'
import { WorkspaceDrawer } from './workspace-drawer'

type Appearance = 'light' | 'dark'
const appearanceKey = 'srb-workspace-appearance'
const drawerKey = 'srb-workspace-drawer-collapsed'

const Dashboard = lazy(() => import('./dashboard').then(module => ({ default: module.Dashboard })))
const Exchange = lazy(() => import('./exchange').then(module => ({ default: module.Exchange })))

const Aging = lazy(() => import('./aging').then(module => ({ default: module.Aging })))
const Profitability = lazy(() => import('./profitability').then(module => ({ default: module.Profitability })))
const DocumentRegister = lazy(() => import('./document-register').then(module => ({ default: module.DocumentRegister })))
const CalendarTrends = lazy(() => import('./calendar-trends').then(module => ({ default: module.CalendarTrends })))
const ProductSales = lazy(() => import('./product-sales').then(module => ({ default: module.ProductSales })))
const ProductPurchases = lazy(() => import('./product-purchases').then(module => ({ default: module.ProductPurchases })))
const VendorPurchasing = lazy(() => import('./vendor-purchasing').then(module => ({ default: module.VendorPurchasing })))
const CustomerSales = lazy(() => import('./customer-sales').then(module => ({ default: module.CustomerSales })))
const SalesVelocity = lazy(() => import('./sales-velocity').then(module => ({ default: module.SalesVelocity })))
const InventoryReport = lazy(() => import('./inventory-report').then(module => ({ default: module.InventoryReport })))
const StockLedger = lazy(() => import('./stock-ledger').then(module => ({ default: module.StockLedger })))
const StockCounts = lazy(() => import('./stock-counts').then(module => ({ default: module.StockCounts })))
const Statements = lazy(() => import('./statements').then(module => ({ default: module.Statements })))

type AccessTab = 'members' | 'roles' | 'audit'
type Tab = AccessTab | TradeTab | FinanceTab | OperationsTab | FulfilTab | 'dashboard' | 'excel' | 'settings' | 'workspace_settings' | 'returns' | 'supplier_returns' | 'treasury' | 'statements' | 'stock_counts' | 'profitability' | 'aging' | 'stock_ledger' | 'sales_register' | 'purchase_register' | 'inventory_report' | 'sales_velocity' | 'customer_sales' | 'vendor_purchasing' | 'product_purchases' | 'sales_trends' | 'purchase_trends' | 'product_sales' | 'action_center'
type Editor = { type: 'invite' } | { type: 'member'; member: Member } | { type: 'role'; role?: Role }
type Confirmation = { title: string; body: string; operation: string; id: string }
type InvitationLink = { email: string; url: string; id?: string; issue: string }

const titles = { members: 'Members', roles: 'Roles', audit: 'Activity', inventory: 'Inventory',
  customers: 'Customers', vendors: 'Vendors', purchases: 'Purchases', sales: 'Sales & invoices', payments: 'Payments & accounts', expenses: 'Expenses', reports: 'Financial reports', followups: 'CRM & follow-ups', quotations: 'Quotations', reorders: 'Reorders', rates: 'Vendor rates', staff: 'HR & staff', delivery: 'Delivery', warehouse: 'Warehouses', dashboard: 'Dashboard', excel: 'Import & export', settings: 'Invoice settings', workspace_settings: 'Settings', returns: 'Returns & credits', supplier_returns: 'Supplier returns', treasury: 'Cash & bank', statements: 'Statements', stock_counts: 'Stock adjustments', profitability: 'Product profitability', aging: 'Aging reports', stock_ledger: 'Stock movement ledger', sales_register: 'Sales register', purchase_register: 'Purchase register', inventory_report: 'Inventory report', sales_velocity: 'Stock sales activity', customer_sales: 'Customer sales', vendor_purchasing: 'Vendor purchasing', product_purchases: 'Product purchases', sales_trends: 'Sales trends', purchase_trends: 'Purchase trends', product_sales: 'Product sales', action_center: 'Action center' }
const moduleGroups = [
  { label:'Overview', icon:Gauge }, { label:'HR & logistics', icon:BadgeCheck },
  { label:'Finance', icon:Wallet }, { label:'Inventory & stock', icon:Boxes },
  { label:'Sales & customers', icon:UsersRound }, { label:'Purchasing', icon:Truck },
  { label:'Reports', icon:ChartNoAxesColumn }, { label:'Administration', icon:Settings },
] as const
type ModuleGroup = typeof moduleGroups[number]['label']
const groupByPage: Record<Tab, ModuleGroup> = {
  dashboard:'Overview', action_center:'Overview',
  staff:'HR & logistics', delivery:'HR & logistics',
  payments:'Finance', expenses:'Finance', treasury:'Finance', statements:'Finance', aging:'Finance',
  inventory:'Inventory & stock', warehouse:'Inventory & stock', stock_counts:'Inventory & stock',
  stock_ledger:'Inventory & stock', inventory_report:'Inventory & stock', sales_velocity:'Inventory & stock',
  customers:'Sales & customers', sales:'Sales & customers', followups:'Sales & customers', quotations:'Sales & customers', returns:'Sales & customers',
  vendors:'Purchasing', purchases:'Purchasing', reorders:'Purchasing', rates:'Purchasing', supplier_returns:'Purchasing',
  reports:'Reports', profitability:'Reports', sales_register:'Reports', purchase_register:'Reports', customer_sales:'Reports',
  vendor_purchasing:'Reports', product_purchases:'Reports', sales_trends:'Reports', purchase_trends:'Reports', product_sales:'Reports',
  members:'Administration', roles:'Administration', audit:'Administration', excel:'Administration',
  settings:'Administration', workspace_settings:'Administration',
}
const moduleDetails: Partial<Record<Tab, string>> = {
  staff:'Staff records, attendance, leave and payroll',
  delivery:'Scheduling, dispatch and proof of delivery',
  payments:'Receivables, payables and payment history',
  treasury:'Cash and bank reconciliation',
  warehouse:'Locations and stock transfers',
  purchases:'Purchase orders, goods receipts and historical purchases',
  excel:'Import, export and compare workbooks',
}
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

function AccountMenu({ access, busy, appearance, onAppearance, onPin, onPassword, onSettings, onInvoiceSettings, onActionCenter, onLock, onSignOut }: {
  access: Access; busy: boolean; onPin: () => void; onPassword?: () => void;
  appearance: Appearance; onAppearance: (value: Appearance) => void;
  onSettings: () => void; onInvoiceSettings?: () => void; onActionCenter?: () => void; onLock?: () => void; onSignOut: () => void
}) {
  const menu=useRef<HTMLDivElement>(null)
  const [imageFailed,setImageFailed]=useState(false)
  const [copied,setCopied]=useState('')
  const name = access.display_name || access.email.split('@')[0].replace(/[._-]+/g,' ')
  const initials = name.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase()
  useEffect(() => { setImageFailed(false) },[access.avatar_url])

  function choose(action: () => void) {
    menu.current?.hidePopover()
    action()
  }
  const avatar = access.avatar_url && !imageFailed
    ? <img className="avatar account-avatar" alt="" src={access.avatar_url} referrerPolicy="no-referrer" onError={()=>setImageFailed(true)}/>
    : <span className="avatar account-avatar" aria-hidden="true">{initials}</span>
  return <>
    <button type="button" className="account-profile" aria-label="Profile and security" popoverTarget="workspace-account" title="Profile and security">
      {avatar}
    </button>
    <div className="account-menu" popover="auto" id="workspace-account" ref={menu} role="group" aria-label="Account actions" onToggle={event => {
      if (event.newState === 'open') setCopied('')
    }}>
      <div className="account-menu-title">{avatar}<div><strong>{name}</strong><p>{access.role}</p></div></div>
      <div className="account-email">
        <Mail size={16} aria-hidden="true"/><span>{access.email}</span>
        <button type="button" className="icon-button" title="Copy email" aria-label="Copy email" onClick={async () => {
          try { await navigator.clipboard.writeText(access.email); setCopied('Email copied.') }
          catch { setCopied('Select the email address to copy it.') }
        }}><Clipboard size={15} aria-hidden="true"/></button>
      </div>
      {copied && <p className="account-copy-status" role="status">{copied}</p>}
      <div className="account-appearance">
        <span>Appearance</span>
        <div className="segmented-control" role="group" aria-label="Appearance">
          <button type="button" className="quiet" aria-pressed={appearance==='light'} onClick={()=>onAppearance('light')}>Light</button>
          <button type="button" className="quiet" aria-pressed={appearance==='dark'} onClick={()=>onAppearance('dark')}>Dark</button>
        </div>
      </div>
      <div className="account-menu-items">
        <button type="button" onClick={()=>choose(onPin)}><LockKeyhole size={16}/> Manage PIN</button>
        {onPassword && <button type="button" onClick={()=>choose(onPassword)}><KeyRound size={16}/> Change password</button>}
        <button type="button" onClick={()=>choose(onSettings)}><Settings size={16}/> Account settings</button>
        {onActionCenter && <button type="button" onClick={()=>choose(onActionCenter)}><Bell size={16}/> Action center</button>}
        {onInvoiceSettings && <button type="button" onClick={()=>choose(onInvoiceSettings)}><ReceiptText size={16}/> Invoice settings</button>}
        {onLock && <button type="button" disabled={busy} onClick={()=>choose(onLock)}><ShieldCheck size={16}/> Lock portal</button>}
        <button type="button" className="account-signout" disabled={busy} onClick={()=>choose(onSignOut)}><LogOut size={16}/> Sign out</button>
      </div>
    </div>
  </>
}

export function Workspace({ access, signOut, lock, openProfile, openPassword, openSettings, busy, accountError }: {
  access: Access; signOut: () => void; lock?: () => void; openProfile: () => void; openPassword?: () => void; openSettings: () => void; busy: boolean; accountError: string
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
    { key:'excel' as const, icon:FileSpreadsheet, allowed:can('excel.view') },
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
  const analyticsTabs: Tab[] = [...treasuryTabs.map(item=>item.key),...stockTabs.filter(item=>item.key!=='stock_counts').map(item=>item.key)]
  if (accountsTabs.some(item=>item.key==='reports')) analyticsTabs.push('reports')
  const allTabs = [
    ...overviewTabs,...businessTabs,...workflowTabs,...returnTabs,...accountsTabs,...treasuryTabs,...teamTabs,...stockTabs,...tabs,
    ...(hasActionQueues ? [{ key:'action_center' as const,icon:Bell }] : []),
    ...(can('settings.view') ? [{ key:'settings' as const,icon:Settings2 }] : []),
    {key:'workspace_settings' as const,icon:Settings},
  ]
  const canOpenCustomers = businessTabs.some(item=>item.key==='customers')
  const [returnInvoice,setReturnInvoice]=useState<DocumentRow>()
  const [reorderProduct,setReorderProduct] = useState<Product>()
  const tabStorageKey = 'srb-workspace-tab:' + access.email
  const allowedPages = allTabs.map(item=>item.key).join(',')
  const defaultPage = (can('dashboard.view') ? 'dashboard' : undefined) ?? tabs[0]?.key ?? businessTabs[0]?.key ??
    accountsTabs[0]?.key ?? workflowTabs[0]?.key ?? teamTabs[0]?.key ?? allTabs[0]?.key
  const [selected, setSelected] = useState<Tab | undefined>(() => {
    const requested = new URLSearchParams(window.location.search).get('page')
    if (requested) return allTabs.find(item=>item.key===requested)?.key ?? defaultPage
    try {
      const saved = sessionStorage.getItem(tabStorageKey)
      return allTabs.find(item=>item.key===saved)?.key ?? defaultPage
    } catch { return defaultPage }
  })
  const [pageRefresh, setPageRefresh] = useState(0)
  const [tradeLaunch,setTradeLaunch] = useState<TradeLaunch>()
  const [customerListRevision,setCustomerListRevision] = useState(0)
  const [searchOpen,setSearchOpen] = useState(false)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setOverlay(null)
      setSearchOpen(true)
    }
    document.addEventListener('keydown',shortcut)
    return () => document.removeEventListener('keydown',shortcut)
  },[])
  const tab = allTabs.some(item => item.key === selected) ? selected : allTabs[0]?.key
  const finance = isFinanceTab(tab) ? tab : undefined
  const operations = isOperationsTab(tab) ? tab : undefined
  const fulfil = isFulfilTab(tab) ? tab : undefined
  const [paymentSection,setPaymentSection] = useState<'receivables'|'payables'>('receivables')
  const trade = tab && tab!=='dashboard' && tab!=='excel' && tab!=='settings' && tab!=='workspace_settings' && tab!=='returns' && tab!=='supplier_returns' && tab!=='treasury' && tab!=='statements' && tab!=='stock_counts' && tab!=='profitability' && tab!=='aging' && tab!=='stock_ledger' && tab!=='sales_register' && tab!=='purchase_register' && tab!=='inventory_report' && tab!=='sales_velocity' && tab!=='customer_sales' && tab!=='vendor_purchasing' && tab!=='product_purchases' && tab!=='sales_trends' && tab!=='purchase_trends' && tab!=='product_sales' && tab!=='action_center' && !isAccessTab(tab) && !isFinanceTab(tab) && !isOperationsTab(tab) && !isFulfilTab(tab) ? tab : undefined
  const [overlay, setOverlay] = useState<'navigation' | 'customers' | null>(null)
  const openNavigation = useRef<HTMLButtonElement>(null)
  const openCustomers = useRef<HTMLButtonElement>(null)
  const closeOverlay = useRef<HTMLButtonElement>(null)
  const commandScroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (tab!=='customers' || tradeLaunch?.kind!=='contact' || overlay) return
    function back(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key!=='Escape' || document.querySelector('dialog[open], :popover-open')) return
      setTradeLaunch(undefined)
      setPageRefresh(value=>value+1)
    }
    document.addEventListener('keydown',back)
    return () => document.removeEventListener('keydown',back)
  },[tab,tradeLaunch,overlay])
  useEffect(() => {
    if (!overlay) return
    closeOverlay.current?.focus({preventScroll:true})
    function escape(event: KeyboardEvent) {
      if (event.key==='Escape' && !document.querySelector(':popover-open, dialog[open]')) setOverlay(null)
    }
    document.addEventListener('keydown',escape)
    return () => {
      document.removeEventListener('keydown',escape)
      const trigger = overlay==='navigation' ? openNavigation : openCustomers
      if (!document.querySelector('dialog[open]')) trigger.current?.focus({preventScroll:true})
    }
  },[overlay])
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try { return localStorage.getItem(drawerKey)==='true' }
    catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem(drawerKey,String(navCollapsed)) } catch { /* Keep the drawer usable this session. */ }
  },[navCollapsed])
  const [customersCollapsed, setCustomersCollapsed] = useState(false)
  const [appearance, setAppearance] = useState<Appearance>(() => {
    try { return localStorage.getItem(appearanceKey)==='dark' ? 'dark' : 'light' }
    catch { return 'light' }
  })
  function changeAppearance(value: Appearance) {
    setAppearance(value)
    try { localStorage.setItem(appearanceKey,value) } catch { /* The selected theme still applies this session. */ }
  }
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  const [wideNavigation, setWideNavigation] = useState(() => window.matchMedia('(min-width: 1120px)').matches)
  useEffect(() => {
    const viewport = window.matchMedia('(min-width: 768px)')
    const sidebar = window.matchMedia('(min-width: 1120px)')
    const update = (event: MediaQueryListEvent) => {
      setDesktop(event.matches)
      if (event.matches) setOverlay(current=>current==='customers'?null:current)
    }
    const updateSidebar = (event: MediaQueryListEvent) => {
      setWideNavigation(event.matches)
      if (event.matches) setOverlay(current=>current==='navigation'?null:current)
    }
    viewport.addEventListener('change',update)
    sidebar.addEventListener('change',updateSidebar)
    return () => {
      viewport.removeEventListener('change',update)
      sidebar.removeEventListener('change',updateSidebar)
    }
  },[])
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
      const result = await rpc<{ email?: string; token?: string; id?: string }>('erp_change_access', { operation, payload })
      setRevision(value => value + 1)
      setEditor(null)
      setConfirmation(null)
      if (result.token && result.email) {
        try {
          if (!result.id) throw new Error('Email delivery is unavailable.')
          await sendInvitationEmail(result.id)
          setNotice('Invitation emailed to '+result.email+'.')
          setRevision(value=>value+1)
        } catch (err) {
          setInvite({email:result.email,id:result.id,issue:errorMessage(err),
            url:window.location.origin+window.location.pathname+'#invite='+result.token})
          setNotice('')
        }
      } else setNotice({
        'role.save': 'Role saved.', 'role.delete': 'Role deleted.', 'member.update': 'Member access updated.',
        'invitation.revoke': 'Invitation revoked.',
      }[operation] || 'Changes saved.')
    } finally { setSaving(false) }
  }

  async function retryInvite(invitationId: string) {
    setSaving(true)
    try {
      await sendInvitationEmail(invitationId)
      setNotice('Invitation email sent.')
      setRevision(value=>value+1)
    } catch (err) {setError(errorMessage(err))}
    finally {setSaving(false)}
  }

  const roles = directory?.roles ?? []
  const roleOf = (id: string) => roles.find(role => role.id === id)
  const scope = (assignment: Assignment) => {
    const role = roleOf(assignment.role_id)
    return role && role.kind !== 'owner' && (role.kind !== 'admin' || can('access.manage_admins'))
      && [...role.permissions, ...assignment.grants].filter(p => !assignment.denials.includes(p)).every(can)
  }
  const matches = (...values: string[]) => values.join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const members = (directory?.members ?? []).filter(m => matches(m.display_name || '', m.email, roleOf(m.role_id)?.name || '', m.active ? 'Active' : 'Suspended'))
  const invitations = (directory?.invitations ?? []).filter(i => new Date(i.expires_at).getTime()>Date.now() && matches(i.display_name || '', i.email, roleOf(i.role_id)?.name || ''))
  useEffect(() => {
    if (tab!=='members' || !directory) return
    const expires = directory.invitations.map(item=>Date.parse(item.expires_at)).filter(time=>time>Date.now())
    if (!expires.length) return
    const timer = window.setTimeout(()=>setRevision(value=>value+1),Math.min(...expires)-Date.now()+250)
    return ()=>window.clearTimeout(timer)
  },[tab,directory])
  const shownRoles = roles.filter(r => matches(r.name, r.kind))
  const audit = (directory?.audit ?? []).filter(a => matches(a.actor_email, a.action, JSON.stringify(a.details)))
  const rows = tab === 'members' ? members.length : tab === 'roles' ? shownRoles.length : audit.length
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows / 12) - 1))
  const paged = <T,>(list: T[]) => list.slice(currentPage * 12, currentPage * 12 + 12)

  const restorePage = useCallback((next: Tab | undefined) => {
    if (next) {
      try { sessionStorage.setItem(tabStorageKey,next) } catch { /* Navigation still works this session. */ }
    }
    setSelected(next)
    setInitialSearch('')
    setTradeLaunch(undefined)
    setInitialImport(undefined)
    setInitialHistorical(false)
    setOverlay(null)
    setQuery('')
    setPage(0)
    setNotice('')
  },[tabStorageKey])

  useEffect(() => {
    function restoreHistory() {
      const requested = new URLSearchParams(window.location.search).get('page')
      const allowed = allowedPages.split(',').find(key=>key===requested) as Tab | undefined
      restorePage(allowed ?? defaultPage)
      setPageRefresh(value=>value+1)
      setReturnInvoice(undefined)
      setReorderProduct(undefined)
      setPaymentSection('receivables')
      setSearchOpen(false)
      setEditor(null)
      setConfirmation(null)
      setInvite(null)
    }
    window.addEventListener('popstate',restoreHistory)
    return () => window.removeEventListener('popstate',restoreHistory)
  },[allowedPages,defaultPage,restorePage])

  useEffect(() => {
    if (!tab) return
    const url = new URL(window.location.href)
    if (url.searchParams.get('page') !== tab || url.searchParams.has('sign-in')) {
      url.searchParams.set('page',tab)
      url.searchParams.delete('sign-in')
      history.replaceState(history.state,'',url)
    }
  },[tab])

  function select(next: Tab) {
    if (!allTabs.some(item=>item.key===next)) return
    if (next !== tab) {
      const url = new URL(window.location.href)
      url.searchParams.set('page',next)
      url.searchParams.delete('sign-in')
      history.pushState(null,'',url)
    }
    restorePage(next)
  }

  function openTrade(section: TradeTab, launch: TradeLaunch) {
    select(section)
    setTradeLaunch(launch)
    setPageRefresh(value=>value+1)
  }

  function openAccess(section: 'members' | 'roles', filter: string) {
    select(section)
    setQuery(filter)
  }

  const quickActions: SearchCommand[] = [
    ...(can('customers.create') ? [{ id:'new-customer',label:'Add customer',icon:UserRound,
      run:()=>openTrade('customers',{kind:'new-customer'}) }] : []),
    ...(can('inventory.create') ? [
      { id:'new-product',label:'Add product',icon:Boxes,run:()=>openTrade('inventory',{kind:'new-product'}) },
      { id:'new-category',label:'Add category',icon:FolderPlus,run:()=>openTrade('inventory',{kind:'new-category'}) },
    ] : []),
    ...(can('access.manage_users') ? [{ id:'new-member',label:'Add member',icon:UserRoundPlus,run:()=>{
      select('members')
      setEditor({ type:'invite' })
    } }] : []),
  ]

  function openPage(key: Tab) {
    if (key==='returns' || key==='supplier_returns') setReturnInvoice(undefined)
    select(key)
  }

  const pageGroups = moduleGroups.map(group => ({
    ...group,
    items:allTabs.filter(({key})=>groupByPage[key]===group.label).map(({key,icon})=>({
      id:'page-'+key, label:titles[key], href:'?page='+key, detail:moduleDetails[key], icon, run:()=>openPage(key),
    })),
  })).filter(group=>group.items.length)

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

  const selectedCustomer = trade==='customers' && tradeLaunch?.kind==='contact' ? tradeLaunch.record : undefined
  const analyticsPage = tab && analyticsTabs.includes(tab)
  const analyticsHome = analyticsTabs.find(page=>page==='sales_trends') ?? analyticsTabs[0]
  const activateCustomers = () => {
    openPage('customers')
    setPageRefresh(value=>value+1)
    if (!desktop) setOverlay('customers')
    else setCustomersCollapsed(false)
  }
  const navigationExpanded = wideNavigation ? !navCollapsed : overlay==='navigation'
  const navigationLabel = wideNavigation ? (navCollapsed?'Expand main sidebar':'Collapse main sidebar') : 'Open main sidebar'

  const breadcrumbHome = can('dashboard.view') ? 'dashboard' : defaultPage
  function breadcrumbLink(page: Tab, label: string) {
    function follow(event: MouseEvent<HTMLAnchorElement>) {
      if (event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      openPage(page)
      if (page===tab && selectedCustomer) setPageRefresh(value=>value+1)
      commandScroll.current?.scrollTo(0,0)
    }
    return <a href={'?page='+page} aria-current={page==='dashboard' && tab==='dashboard' ? 'page' : undefined} onClick={follow}>{label}</a>
  }

  return <div className="shell command-center" data-appearance={appearance} data-navigation-expanded={wideNavigation && navigationExpanded || undefined}>
    <aside className="main-sidebar" aria-label="Main sidebar">
      <CommandDock inert={Boolean(overlay)} customerButton={openCustomers}
        navigation={<button type="button" ref={openNavigation} aria-label={navigationLabel}
          aria-expanded={navigationExpanded} aria-controls="workspace-drawer" aria-haspopup={wideNavigation?undefined:'dialog'}
          onClick={()=>wideNavigation?setNavCollapsed(value=>!value):setOverlay('navigation')}>
          {wideNavigation && navigationExpanded ? <PanelLeftClose size={18} aria-hidden="true"/> : <PanelLeft size={18} aria-hidden="true"/>}
          <span className="dock-tooltip" aria-hidden="true">{navigationLabel}</span>
        </button>}
        active={analyticsPage?'analytics':tab==='workspace_settings'||tab==='settings'||isAccessTab(tab)?'settings':tab==='customers'||tab==='dashboard'?tab:undefined}
        actions={{
          dashboard: can('dashboard.view') ? () => openPage('dashboard') : undefined,
          customers: canOpenCustomers ? activateCustomers : undefined,
          analytics: analyticsHome ? () => openPage(analyticsHome) : undefined,
          settings: () => openPage('workspace_settings'),
        }}
        profile={<AccountMenu access={access} busy={busy} appearance={appearance} onAppearance={changeAppearance}
          onPin={openProfile} onPassword={openPassword} onLock={lock} onSettings={openSettings}
          onInvoiceSettings={can('settings.view') ? () => select('settings') : undefined}
          onActionCenter={hasActionQueues ? () => select('action_center') : undefined} onSignOut={signOut}/>}/>
      <WorkspaceDrawer groups={pageGroups} current={tab && 'page-'+tab} expanded={navigationExpanded}
        overlay={overlay==='navigation'} closeRef={closeOverlay} onClose={()=>setOverlay(null)}/>
    </aside>
    {overlay && <button className="workspace-drawer-scrim" aria-hidden="true" tabIndex={-1} onClick={()=>setOverlay(null)}/>}
    {canOpenCustomers && <CustomerRail key={customerListRevision} readable={can('customers.view')}
      collapsed={desktop && customersCollapsed} mobileOpen={overlay==='customers'} inert={Boolean(overlay && overlay!=='customers')}
      onToggle={()=>setCustomersCollapsed(value=>!value)} onClose={()=>setOverlay(null)} closeRef={closeOverlay}
      selectedId={selectedCustomer?.id} onSelect={record=>openTrade('customers',{kind:'contact',record})}
      activeDirectory={tab==='inventory'||tab==='members'||tab==='customers' ? tab : undefined}
      directories={{
        customers:()=>{openPage('customers');setPageRefresh(value=>value+1)},
        inventory:businessTabs.some(item=>item.key==='inventory') ? ()=>openPage('inventory') : undefined,
        members:can('access.manage_users') ? ()=>openPage('members') : undefined,
      }}
      onNew={quickActions.find(action=>action.id==='new-customer')?.run}/>}
    <div className="workspace command-stage" inert={Boolean(overlay)}>
      <header className="command-topbar">
        <div className="command-title">
          <nav className="command-breadcrumb" aria-label="Breadcrumb">
            <ol>
              {breadcrumbHome && <li>{breadcrumbLink(breadcrumbHome,breadcrumbHome==='dashboard'?'Dashboard':'Workspace')}</li>}
              {selectedCustomer && <li><ChevronRight size={13} aria-hidden="true"/>{breadcrumbLink('customers','Customers')}</li>}
              {tab!=='dashboard' && <li className="command-breadcrumb-current">
                {breadcrumbHome && <ChevronRight size={13} aria-hidden="true"/>}
                <span aria-current="page">{selectedCustomer?.name ?? (tab ? titles[tab] : 'SR Build Tech')}</span>
              </li>}
            </ol>
          </nav>
        </div>
        <div className="command-utilities">
          {hasActionQueues && <ActionBell active={tab==='action_center'} open={()=>openPage('action_center')}/>}
          <button className="workspace-search-trigger" type="button" onClick={()=>setSearchOpen(true)}
            aria-label="Search workspace" aria-haspopup="dialog">
            <Search size={16} aria-hidden="true"/><span>Search</span>
            <kbd aria-hidden="true">{/Mac|iPad|iPhone/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
        </div>
      </header>
      <div className="command-scroll" ref={commandScroll} key={tab}>
      <main className="content">
        <Suspense key={pageRefresh} fallback={<div className="panel empty" role="status">Loading page…</div>}>
        {tab==='action_center' ? <ActionCenter access={access} open={(destination,search,balance)=>{
          select(destination)
          setInitialSearch(search)
          if(destination==='payments')setPaymentSection(balance)
        }}/> : tab==='product_sales' ? <ProductSales access={access}/> : tab==='sales_trends' || tab==='purchase_trends' ? <CalendarTrends key={tab} access={access} kind={tab==='sales_trends'?'sales':'purchase'}/> : tab==='product_purchases' ? <ProductPurchases access={access}/> : tab==='vendor_purchasing' ? <VendorPurchasing access={access}/> : tab==='customer_sales' ? <CustomerSales access={access}/> : tab==='sales_velocity' ? <SalesVelocity access={access}/> : tab==='inventory_report' ? <InventoryReport access={access}/> : tab==='sales_register' || tab==='purchase_register' ? <DocumentRegister key={tab} register={tab==='sales_register'?'sales':'purchase'} access={access}/> : tab==='stock_ledger' ? <StockLedger access={access}/> : tab==='aging' ? <Aging access={access}/> : tab==='profitability' ? <Profitability access={access}/> : tab==='stock_counts' ? <StockCounts access={access} initialSearch={initialSearch}/> : tab==='statements' ? <Statements access={access}/> : tab==='treasury' ? <Treasury access={access}/> : tab==='returns' || tab==='supplier_returns' ? <ReturnsWorkspace key={tab+(returnInvoice?.id ?? 'directory')}
          supplier={tab==='supplier_returns'} initialDocument={returnInvoice} access={access}/> : tab==='dashboard' ? <Suspense fallback={<div className="panel empty" role="status">Loading dashboard…</div>}><Dashboard canExport={can('dashboard.export')} viewInvoices={can('sales.view') ? () => select('sales') : undefined}
          viewInvoice={can('sales.view') ? id=>openTrade('sales',{kind:'document',id}) : undefined} openActions={hasActionQueues ? () => select('action_center') : undefined} navigate={(destination,kind)=>{
          if(destination==='payments')setPaymentSection(kind==='payables'?'payables':'receivables')
          select(destination)
        }}/></Suspense> : tab==='excel' ? <Suspense fallback={<div className="panel empty" role="status">Loading import and export…</div>}>
          <Exchange access={access} initialDataset={initialImport} viewRecords={viewImportedRecords}/>
        </Suspense> : tab==='workspace_settings' ? <WorkspacePreferences access={access} appearance={appearance}
          onAppearance={changeAppearance} onProfile={openSettings}
          modules={[...(can('settings.view') ? [{ key:'settings' as const,icon:ReceiptText }] : []),...tabs]}
          onOpen={openPage}/> : tab==='settings' ? <BillingSettings access={access}/> : fulfil ? <Fulfilment key={fulfil} tab={fulfil} access={access} initialSearch={initialSearch} importAction={fulfil==='staff' ? importAction('staff') : undefined}/> : operations ? <OperationsWorkspace key={operations} tab={operations} access={access}
          initialSearch={initialSearch} initialProduct={reorderProduct} clearInitial={() => setReorderProduct(undefined)}/> : finance ? <FinanceWorkspace key={finance} section={finance} access={access} initialBalance={paymentSection} initialSearch={initialSearch}
          importAction={finance==='payments' ? balance=>importAction(balance==='payables'?'opening_payables':'opening_receivables') : undefined}/> : trade ? <>
          {accountError && <div className="notice error" role="alert">{accountError}</div>}
          <TradeWorkspace onCustomerBack={()=>openPage('customers')}
            onOpenCustomer={record=>openTrade('customers',{kind:'contact',record})}
            onCustomerUpdated={record=>setTradeLaunch({kind:'contact',record})} key={trade} section={trade} access={access} initialSearch={initialSearch} initialHistorical={initialHistorical} initialLaunch={tradeLaunch}
            onCustomersChanged={()=>setCustomerListRevision(value=>value+1)}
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
          <div className="row-actions">
            {directory && can('excel.export') && <button className="secondary" onClick={async()=>{
              try {
                const keys = tab==='members' ? ['name','email','role','status'] : tab==='roles'
                  ? ['role','type','permissions'] : ['actor','action','when']
                const rows = tab==='members' ? members.map(member=>({name:member.display_name ?? '',email:member.email,
                  role:roleOf(member.role_id)?.name ?? '',status:member.active?'Active':'Suspended'})) :
                  tab==='roles' ? shownRoles.map(role=>({role:role.name,type:role.kind,
                    permissions:role.kind==='owner'?'Full access':role.permissions.join(', ')})) :
                    audit.map(entry=>({actor:entry.actor_email,action:auditLabel(entry.action),when:entry.occurred_at}))
                await writeWorkbook('sr-build-tech-'+tab,keys.map(key=>({key,label:key[0].toUpperCase()+key.slice(1)})),rows)
              } catch(err){setError(errorMessage(err))}
            }}><Download size={16}/> Download Excel</button>}
            {directory && tab === 'members' && <button className="primary" onClick={() => setEditor({ type: 'invite' })}><UserRoundPlus size={18}/> Add member</button>}
            {directory && tab === 'roles' && <button className="primary" onClick={() => setEditor({ type: 'role' })}><Plus size={18}/> Create role</button>}
          </div>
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
            {tab === 'members' && <Table headers={['Name', 'Email', 'Role', 'Status', 'Actions']} empty={!members.length && 'No matching members.'}>
              {paged(members).map(member => <tr key={member.user_id}>
                <td className="identity"><span className="avatar" aria-hidden="true">{(member.display_name || member.email).slice(0, 2).toUpperCase()}</span><strong>{member.display_name || '—'}</strong></td>
                <td>{member.email}</td><td>{roleOf(member.role_id)?.name}</td><td><span className={'badge ' + (member.active ? 'green' : '')}>{member.active ? 'Active' : 'Suspended'}</span></td>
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
              {invitations.map(i => <tr key={i.id}><td>{i.display_name || i.email}{i.display_name && <small className="cell-meta">{i.email}</small>}</td><td>{roleOf(i.role_id)?.name}</td><td>{date(i.expires_at)} {new Date(i.expires_at).getTime() <= Date.now() && <span className="badge">Expired</span>}</td><td><div className="row-actions">{i.mail_sent_at ? <small>Email sent</small> :
                i.created_by && i.created_by===directory.members.find(member=>member.email===access.email)?.user_id &&
                <button className="quiet" disabled={saving} onClick={()=>retryInvite(i.id)}>Send email</button>}
                {scope(i) ? <button className="quiet danger" onClick={() => setConfirmation({ operation: 'invitation.revoke', id: i.id, title: 'Revoke invitation?', body: 'The existing link for ' + i.email + ' will stop working.' })}>Revoke</button> : '—'}</div></td></tr>)}
            </Table>
          </section>}
        </>}
        </>}
        </Suspense>
      </main>
      </div>
    </div>
    {searchOpen && <WorkspaceSearch close={()=>setSearchOpen(false)} permissions={access.permissions} actions={[
      ...quickActions,
      ...(tab ? [{ id:'refresh-page',label:'Refresh '+titles[tab],icon:RefreshCw,run:()=>{
        setTradeLaunch(undefined)
        setPageRefresh(value=>value+1)
        setRevision(value=>value+1)
      }}] : []),
      { id:'account-settings',label:'Account settings',icon:Settings,run:openSettings },
    ]}
      pageGroups={pageGroups}
      openRecord={openTrade} openAccess={openAccess}/>}
    {editor && directory && <AccessEditor editor={editor} close={() => setEditor(null)} change={change} roles={roles} access={access} saving={saving}/>}
    {confirmation && <Confirm confirmation={confirmation} close={() => setConfirmation(null)} change={change} saving={saving}/>}
    {invite && <ShareInvite invite={invite} close={() => setInvite(null)}/>}
  </div>
}

function WorkspacePreferences({ access, appearance, onAppearance, onProfile, modules, onOpen }: {
  access: Access; appearance: Appearance; onAppearance: (value: Appearance) => void;
  onProfile: () => void; modules: { key: Tab; icon: typeof Settings }[]; onOpen: (tab: Tab) => void
}) {
  return <div className="command-preferences">
    <div><h1>Settings</h1><p>Manage your SR Build Tech workspace preferences.</p></div>
    <section className="portal-card">
      <div className="portal-card-head"><UserRound size={17} aria-hidden="true"/><h2>Profile</h2></div>
      <div className="command-setting-row">
        <div><strong>{access.display_name || access.email}</strong><p>{access.role}</p></div>
        <button type="button" className="secondary" onClick={onProfile}>Edit profile</button>
      </div>
    </section>
    <section className="portal-card">
      <div className="portal-card-head"><Settings2 size={17} aria-hidden="true"/><h2>Appearance</h2></div>
      <div className="command-setting-row">
        <div><strong>Theme</strong><p>Choose your preferred colour scheme.</p></div>
        <div className="segmented-control" role="group" aria-label="Appearance">
          <button type="button" className="quiet" aria-pressed={appearance==='light'} onClick={()=>onAppearance('light')}>Light</button>
          <button type="button" className="quiet" aria-pressed={appearance==='dark'} onClick={()=>onAppearance('dark')}>Dark</button>
        </div>
      </div>
    </section>
    {modules.length>0 && <section className="portal-card">
      <div className="portal-card-head"><ShieldCheck size={17} aria-hidden="true"/><h2>Workspace</h2></div>
      <div className="command-settings-links">{modules.map(({key,icon:Icon})=>
        <button type="button" key={key} className="quiet" onClick={()=>onOpen(key)}><Icon size={16} aria-hidden="true"/>{titles[key]}</button>)}</div>
    </section>}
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
  const [displayName,setDisplayName] = useState('')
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
      else await change('invitation.create', { email, display_name:displayName.trim(), role_id: roleId, grants, denials })
    } catch (err) { setFailure(errorMessage(err)) }
  }
  return <Modal title={title} close={close} busy={saving}><form onSubmit={submit}>
    <div className="modal-body">
      {editor.type === 'role' ? <label>Role name<input required maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Branch manager"/></label> : <>
        {member ? <p className="member-email">{member.email}</p> : <><label>Full name<input value={displayName} required pattern={'.*\\S.*'} maxLength={120} onChange={event=>setDisplayName(event.target.value)}/></label><label>Email address<input required type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} placeholder="name@gmail.com"/></label></>}
        <label>Role<SearchableSelect required value={roleId} onChange={e => setRoleId(e.target.value)}><option value="">Select a role</option>{eligible.map(role => <option value={role.id} key={role.id}>{role.name}</option>)}</SearchableSelect></label>
        {member && <label>Account status<SearchableSelect value={String(active)} onChange={e => setActive(e.target.value === 'true')}><option value="true">Active</option><option value="false">Suspended</option></SearchableSelect></label>}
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
              <label className="permission-row" key={p.key}><span>{p.label}</span><SearchableSelect value={denials.includes(p.key) ? 'deny' : grants.includes(p.key) ? 'allow' : 'inherit'} onChange={e => {
                setGrants([...grants.filter(key => key !== p.key), ...(e.target.value === 'allow' ? [p.key] : [])])
                setDenials([...denials.filter(key => key !== p.key), ...(e.target.value === 'deny' ? [p.key] : [])])
              }}><option value="inherit">Role default ({base.includes(p.key) ? 'allowed' : 'denied'})</option><option value="allow" disabled={!access.permissions.includes(p.key)}>Allow</option><option value="deny">Deny</option></SearchableSelect></label>)}
          </div></details>
        })}
      </fieldset>}
      {failure && <div className="notice error" role="alert">{failure}</div>}
    </div><div className="modal-footer"><button type="button" className="secondary" disabled={saving} onClick={close}>Cancel</button><button className="primary" disabled={saving}>{saving ? 'Saving…' : editor.type === 'invite' ? 'Send invitation' : 'Save changes'}</button></div>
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
  const [message,setMessage] = useState(invite.issue)
  const [busy,setBusy] = useState(false)
  return <Modal title="Invitation ready" close={close} busy={busy}>
    <div className="modal-body">
      <p>The invitation for <strong>{invite.email}</strong> is valid for three days.</p>
      <p role="status">{message}</p>
      <label>Invitation link<input readOnly value={invite.url} onFocus={event=>event.target.select()}/></label>
    </div>
    <div className="modal-footer">
      <button className="secondary" onClick={async()=>{
        try {await navigator.clipboard.writeText(invite.url);setMessage('Link copied.')}
        catch {setMessage('Select and copy the invitation link above.')}
      }}><Clipboard size={17}/> Copy link</button>
      {invite.id && <button className="primary" disabled={busy} onClick={async()=>{
        setBusy(true)
        try {await sendInvitationEmail(invite.id!);setMessage('Invitation email sent.')}
        catch(err) {setMessage(errorMessage(err))}
        finally {setBusy(false)}
      }}><Mail size={17}/> Retry email</button>}
    </div>
  </Modal>
}
