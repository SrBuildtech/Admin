import { useEffect, useState, type ReactNode, type Ref } from 'react'
import { ChevronDown, PanelLeft, PanelLeftClose, X, type LucideIcon } from 'lucide-react'
import type { SearchCommand } from './workspace-search'

type PageLink = SearchCommand & { href: string }
type PageGroup = { label: string; icon: LucideIcon; items: PageLink[] }

export function WorkspaceDrawer({ groups, current, collapsed, mobileOpen, onToggle, onClose, closeRef, children }: {
  groups: PageGroup[]; current?: string; collapsed: boolean; mobileOpen: boolean;
  onToggle: () => void; onClose: () => void; closeRef: Ref<HTMLButtonElement>; children?: ReactNode
}) {
  const activeGroup = groups.find(group => group.items.some(item => item.id === current))?.label
  const [expandedGroup, setExpandedGroup] = useState(activeGroup)
  useEffect(() => { setExpandedGroup(activeGroup) }, [activeGroup])

  return <aside id="workspace-drawer" className={'workspace-drawer'+(collapsed?' is-collapsed':'')+(mobileOpen?' is-open':'')}
    aria-label="Workspace drawer" role={mobileOpen?'dialog':undefined} aria-modal={mobileOpen || undefined}>
    <header className="workspace-drawer-head">
      <h2>Workspace</h2>
      <button type="button" className="workspace-drawer-toggle"
        title={collapsed?'Expand side drawer':'Collapse side drawer'} aria-label={collapsed?'Expand side drawer':'Collapse side drawer'}
        aria-controls="workspace-drawer-content" aria-expanded={!collapsed} onClick={onToggle}>
        {collapsed ? <PanelLeft size={16} aria-hidden="true"/> : <PanelLeftClose size={16} aria-hidden="true"/>}
      </button>
      <button ref={closeRef} type="button" className="workspace-drawer-close" aria-label="Close workspace drawer" onClick={onClose}>
        <X size={16} aria-hidden="true"/>
      </button>
    </header>
    <div className="workspace-drawer-content" id="workspace-drawer-content">
      <nav className="workspace-drawer-nav" aria-label="Workspace pages">
        {groups.map(({ label, icon: Icon, items }, index) => {
          const open = !collapsed && expandedGroup === label
          const listId = 'workspace-drawer-group-'+index
          return <div className="workspace-drawer-group" key={label}>
            <button type="button" className="workspace-drawer-section" aria-label={label} title={collapsed?label:undefined}
              aria-expanded={open} aria-controls={listId} data-current={activeGroup===label || undefined} onClick={()=>{
                setExpandedGroup(open?undefined:label)
                if (collapsed) onToggle()
              }}>
              <Icon size={16} aria-hidden="true"/><span>{label}</span>
              <ChevronDown className="workspace-drawer-chevron" size={14} aria-hidden="true"/>
            </button>
            <ul id={listId} hidden={!open}>
              {items.map(item => <li key={item.id}>
                <a href={item.href} aria-current={current===item.id ? 'page' : undefined} onClick={event=>{
                  if (event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  item.run()
                }}>{item.label}</a>
              </li>)}
            </ul>
          </div>
        })}
      </nav>
      {children}
    </div>
  </aside>
}
