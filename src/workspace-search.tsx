import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Search, FileText, Building2, Package, Users, Shield } from 'lucide-react'
import { rpc, type Directory } from './access'
import { Modal } from './controls'
import { documentNumber, type Contact, type DocumentRow, type Product, type TradeTab } from './trade-model'
import type { TradeLaunch } from './trade'

export type SearchCommand = { id: string; label: string; detail?: string; icon?: typeof Search; run: () => void }
export type SearchGroup = { label: string; items: SearchCommand[] }

const sections = {
  customers: 'Customers', inventory: 'Products', vendors: 'Vendors', sales: 'Invoices', purchases: 'Purchases',
} satisfies Record<TradeTab,string>
type OpenRecord = (section: TradeTab, launch: TradeLaunch) => void

async function tradeMatches(section: TradeTab, term: string, open: OpenRecord): Promise<SearchGroup> {
  const { rows } = await rpc<{ rows: (Product | Contact | DocumentRow)[] }>('erp_trade_directory', {
    section, page_number:0, search_term:term.replace(/[\\%_]/g,'\\$&'),
  })
  const items = rows.slice(0,4).map(row => {
    const id = section+'-'+row.id
    if ('number' in row) {
      const label = row.invoice_ref || documentNumber(section === 'sales' ? 'sales' : 'purchases',row.number)
      return { id,label, icon:FileText, detail:row.party, run:()=>open(section,{kind:'document',id:row.id}) }
    }
    if ('sku' in row) return { id,label:row.name,icon:Package,detail:row.sku,run:()=>open(section,{kind:'document',id:row.id}) }
    return { id,label:row.name,icon:Building2,detail:row.phone || row.gstin,run:()=>open(section,{kind:'contact',record:row}) }
  })
  return { label:sections[section], items }
}

export function WorkspaceSearch({ pageGroups, mode, actions, permissions, close, openRecord, openAccess }: {
  pageGroups: SearchGroup[]; mode: 'search' | 'modules'; actions: SearchCommand[]; permissions: string[]; close: () => void;
  openRecord: OpenRecord; openAccess: (section: 'members' | 'roles', query: string) => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const accessDirectory = useRef<Promise<Directory> | undefined>(undefined)
  useEffect(() => { field.current?.focus() },[])
  const [query,setQuery] = useState('')
  const [highlight,setHighlight] = useState(0)
  const [found,setFound] = useState<{ term:string; groups:SearchGroup[]; incomplete:boolean }>()
  const browsing = mode==='modules'
  const term = query.trim().toLowerCase()
  const pending = !browsing && term.length >= 2 && found?.term !== term

  useEffect(() => {
    if (browsing || term.length < 2) return
    let active = true
    const timer = window.setTimeout(async () => {
      const requests = (Object.keys(sections) as TradeTab[])
        .filter(section => permissions.includes(section+'.view'))
        .map(section => tradeMatches(section,term,openRecord).then(group=>[group]))
      const membersAllowed = permissions.includes('access.manage_users')
      const rolesAllowed = permissions.includes('access.manage_roles')
      if (membersAllowed || rolesAllowed) {
        accessDirectory.current ??= rpc<Directory>('erp_access_directory').catch(error=>{
          accessDirectory.current = undefined
          throw error
        })
        requests.push(accessDirectory.current.then(directory => [
          { label:'Members',items:membersAllowed ? directory.members.filter(member =>
            [member.display_name,member.email].some(value=>value?.toLowerCase().includes(term))).slice(0,4).map(member=>({
            id:'member-'+member.user_id,icon:Users,label:member.display_name || member.email,detail:member.display_name ? member.email : undefined,
            run:()=>openAccess('members',member.email),
          })) : [] },
          { label:'Roles',items:rolesAllowed ? directory.roles.filter(role=>role.name.toLowerCase().includes(term)).slice(0,4).map(role=>({
            id:'role-'+role.id,icon:Shield,label:role.name,run:()=>openAccess('roles',role.name),
          })) : [] },
        ]))
      }
      const results = await Promise.allSettled(requests)
      if (active) setFound({
        term, groups:results.flatMap(result=>result.status === 'fulfilled' ? result.value : []),
        incomplete:results.some(result=>result.status === 'rejected'),
      })
    },230)
    return () => { active = false; window.clearTimeout(timer) }
  },[browsing, term, permissions, openRecord, openAccess])

  function matches(item: SearchCommand) {
    return item.label.toLowerCase().includes(term) || item.detail?.toLowerCase().includes(term)
  }
  const groups = [
    ...(!browsing ? [{ label:'Quick actions',items:actions.filter(matches) }] : []),
    ...pageGroups.map(group => ({
      label:group.label,
      items:group.label.toLowerCase().includes(term) ? group.items : group.items.filter(matches),
    })),
    ...(found?.term === term ? found.groups : []),
  ].filter(group=>group.items.length)
  const options = groups.flatMap(group=>group.items)
  const selected = options[Math.min(highlight,options.length-1)]
  function choose(item: SearchCommand) { close(); item.run() }

  return <Modal title={browsing ? 'Workspace modules' : 'Search workspace'} close={close}>
    <div className="modal-body workspace-search">
      <label className="workspace-search-field"><Search size={19} aria-hidden="true"/><input ref={field} type="text" role="combobox"
        aria-label={browsing ? 'Filter modules' : 'Search pages and records'} aria-controls="workspace-search-results" aria-expanded="true"
        aria-autocomplete="list" aria-activedescendant={selected ? 'search-option-'+selected.id : undefined}
        autoFocus autoComplete="off" placeholder={browsing ? 'Filter modules…' : 'Search pages, products, invoices…'} maxLength={100}
        value={query} onChange={event=>{setQuery(event.target.value);setHighlight(0)}}
        onKeyDown={event=>{
          if (event.key === 'Enter' && selected) { event.preventDefault(); choose(selected) }
          if (!options.length || !['ArrowDown','ArrowUp'].includes(event.key)) return
          event.preventDefault()
          const current = selected ? options.indexOf(selected) : 0
          const next = (current + (event.key==='ArrowDown' ? 1 : options.length-1)) % options.length
          setHighlight(next)
          document.getElementById('search-option-'+options[next].id)?.scrollIntoView({block:'nearest'})
        }}/></label>
      <div className="workspace-search-results" id="workspace-search-results" role="listbox" aria-label={browsing ? 'Available modules' : 'Search results'}>
        {groups.map(group=><div className="workspace-search-group" role="group" aria-label={group.label} key={group.label}>
          <p aria-hidden="true">{group.label}</p>
          {group.items.map(item=>{
            const Icon = item.icon ?? FileText
            return <button type="button" role="option" tabIndex={-1} id={'search-option-'+item.id}
            aria-selected={selected?.id === item.id} key={item.id} onMouseMove={()=>setHighlight(options.indexOf(item))}
            onClick={()=>choose(item)}>
            <Icon size={16} className="command-result-icon" aria-hidden="true"/><span>{item.label}{item.detail && <small>{item.detail}</small>}</span><ArrowUpRight size={14} aria-hidden="true"/>
          </button>})}
        </div>)}
      </div>
      {pending && <p role="status">Searching records…</p>}
      {!pending && !options.length && <p role="status">{!browsing && term.length < 2 ? 'Type at least two characters to search records.' : 'No matches found.'}</p>}
      {found?.term === term && found.incomplete && <p role="status">Some records could not be searched. Try again.</p>}
    </div>
  </Modal>
}
