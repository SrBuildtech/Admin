import { useEffect, useState, type Ref } from 'react'
import { ChevronDown, X, type LucideIcon } from 'lucide-react'
import type { SearchCommand } from './workspace-search'

type PageLink = SearchCommand & { href: string }
type PageGroup = { label: string; icon: LucideIcon; items: PageLink[] }

export function WorkspaceDrawer({ groups, current, expanded, overlay, onClose, closeRef }: {
  groups: PageGroup[]; current?: string; expanded: boolean; overlay: boolean;
  onClose: () => void; closeRef: Ref<HTMLButtonElement>
}) {
  const activeGroup = groups.find(group => group.items.some(item => item.id === current))?.label
  const [expandedGroup, setExpandedGroup] = useState(activeGroup)
  useEffect(() => { setExpandedGroup(activeGroup) }, [activeGroup])

  return <section id="workspace-drawer" className={'workspace-drawer'+(overlay?' is-open':'')}
    aria-label="Workspace navigation" role={overlay?'dialog':undefined} aria-modal={overlay || undefined} hidden={!expanded}>
    <header className="workspace-drawer-head">
      <h2>Workspace</h2>
      {overlay && <button ref={closeRef} type="button" className="workspace-drawer-close" aria-label="Close main sidebar" onClick={onClose}>
        <X size={16} aria-hidden="true"/>
      </button>}
    </header>
    <div className="workspace-drawer-content" id="workspace-drawer-content">
      <nav className="workspace-drawer-nav" aria-label="Workspace pages">
        {groups.map(({ label, icon: Icon, items }, index) => {
          const open = expandedGroup === label
          const listId = 'workspace-drawer-group-'+index
          return <div className="workspace-drawer-group" key={label}>
            <button type="button" className="workspace-drawer-section" aria-expanded={open} aria-controls={listId}
              data-current={activeGroup===label || undefined} onClick={()=>setExpandedGroup(open?undefined:label)}>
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
    </div>
  </section>
}
