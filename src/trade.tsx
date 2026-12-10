import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Download, ArrowLeft, Building2, Boxes, ClipboardCopy, Ellipsis, History, Pencil, Plus, Printer, RotateCcw, Search, Trash2, Truck } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import {
  type Category, type Contact, type DocumentRow, type DraftLine, type Invoice,
  type Movements, type Product, type Purchase, type TradeTab, documentNumber,
  formatDate, localGstName, money, previewTotals, quantities, stateName, states, unitDiscount,
} from './trade-model'
import { SearchableSelect, Modal, Table } from './controls'
import { ToolbarButton } from './toolbar-button'
import { PurchaseHistory } from './purchase-history'
import { useSupplier, type InvoiceMeta } from './billing'
import { amountInWords } from './amount-words'
import { writeWorkbook } from './workbook'
import { WarehouseField } from './fulfil-fields'

const copy = {
  inventory: { title: 'Inventory', description: 'Track materials, stock levels, and every receipt or sale.', add: 'Add product' },
  customers: { title: 'Customers', description: 'Manage billing contacts for sales and invoices.', add: 'Add customer' },
  vendors: { title: 'Vendors', description: 'Manage suppliers and their purchasing details.', add: 'Add vendor' },
  purchases: { title: 'Purchases', description: 'Create purchase orders and record goods as they arrive.', add: 'New purchase' },
  sales: { title: 'Sales & invoices', description: 'Build GST invoices and deduct stock when you post a sale.', add: 'New invoice' },
}
type Row = Product | Contact | DocumentRow
type Directory = { rows: Row[]; categories?: Category[] }
type Editor = { kind: 'category' | 'record'; row?: Row }
type Submit = (operation: string, payload: object) => Promise<void>
export type TradeLaunch = { kind:'new-product' | 'new-category' | 'new-customer' }
  | { kind:'document'; id:string } | { kind:'contact'; record:Contact }
const PAGE_SIZE = 25

export function TradeWorkspace({ section, access, onReorder, onReturn, initialSearch = '', initialHistorical = false, initialLaunch, importAction, onCustomersChanged, onCustomerBack, onOpenCustomer, onCustomerUpdated }: { section: TradeTab; access: Access; initialSearch?: string; initialHistorical?: boolean; initialLaunch?: TradeLaunch; importAction?: ReactNode; onCustomersChanged?: () => void; onCustomerBack?: () => void; onOpenCustomer?: (record: Contact) => void; onCustomerUpdated?: (record: Contact) => void; onReorder?: (product: Product) => void; onReturn?:(invoice:DocumentRow)=>void }) {
  const can = (action: string) => access.permissions.includes(section + '.' + action)
  const canRead = can('view')
  const [data, setData] = useState<Directory | null>(null)
  const [historical,setHistorical]=useState(initialHistorical)
  const [query, setQuery] = useState(initialSearch)
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<Editor | undefined>(() => {
    if (!can('create')) return
    if (section === 'inventory' && initialLaunch?.kind === 'new-category') return { kind:'category' }
    if (section === 'inventory' && initialLaunch?.kind === 'new-product' ||
      section === 'customers' && initialLaunch?.kind === 'new-customer') return { kind:'record' }
  })
  const [detailId, setDetailId] = useState(canRead && initialLaunch?.kind === 'document' ? initialLaunch.id : undefined)
  const [contactPreview, setContactPreview] = useState(canRead && initialLaunch?.kind === 'contact' ? initialLaunch.record : undefined)
  const [busy, setBusy] = useState(false)
  const request = useRef<{ key: string; input: string } | null>(null)
  const labels = copy[section]
  const isDocument = section === 'sales' || section === 'purchases'
  const hasInventoryCost = access.permissions.includes('inventory.view_purchase_prices')
  const hasPurchaseCost = access.permissions.includes('purchases.view_purchase_prices')

  useEffect(() => {
    if (!canRead || historical) return
    let current = true
    const timer = setTimeout(() => {
      rpc<Directory>('erp_trade_directory', { section, page_number: page, search_term: query }).then(value => {
        if (current) { setData(value); setError('') }
      }).catch(err => {
        if (current) { setData(null); setError(errorMessage(err)) }
      })
    }, 175)
    return () => { current = false; clearTimeout(timer) }
  }, [canRead, historical, page, query, revision, section])

  async function submit(operation: string, payload: object) {
    const input = JSON.stringify([operation, payload])
    if (request.current?.input !== input) request.current = { key: crypto.randomUUID(), input }
    setBusy(true)
    try {
      const endpoint = 'hsn_sac' in payload ? 'erp_billing_item' : 'warehouse_id' in payload && payload.warehouse_id ? 'erp_fulfil_trade_change' : 'erp_trade_change'
      const { id } = await rpc<{ id: string }>(endpoint, { operation, request_id: request.current.key, payload })
      request.current = null
      setEditor(undefined)
      setRevision(value => value + 1)
      if (section === 'customers') onCustomersChanged?.()
      if (operation==='customer.edit' && contactPreview?.id===id) {
        const fields = payload as Partial<Contact>
        const updated = { ...contactPreview, name:fields.name?.trim() ?? contactPreview.name,
          phone:fields.phone?.trim() ?? '', gstin:fields.gstin?.trim().toUpperCase() ?? '', address:fields.address?.trim() ?? '' }
        setContactPreview(updated)
        onCustomerUpdated?.(updated)
      }
      setNotice({
        'invoice.post': 'Invoice posted and stock deducted.',
        'purchase.create': 'Purchase order saved. Receive the goods when they arrive.',
        'purchase.receive': 'Goods received and stock updated.',
      }[operation] || 'Record saved.')
      if (canRead && (operation === 'invoice.post' || operation === 'purchase.create')) setDetailId(id)
    } finally { setBusy(false) }
  }

  function showEditor(next: Editor) {
    request.current = null
    setNotice('')
    setEditor(next)
  }

  const rows = data?.rows.slice(0, PAGE_SIZE) ?? []
  const categories = data?.categories ?? []
  const headers = section === 'inventory'
    ? ['Product name', 'Category', 'On hand', 'Status', 'Selling rate', ...(hasInventoryCost ? ['Cost price'] : []), 'Max discount', 'Action', 'More']
    : isDocument
    ? ['Document', section === 'sales' ? 'Customer' : 'Vendor', 'Date', 'Status', ...(section === 'sales' || hasPurchaseCost ? ['Total'] : []), 'Actions']
    : section==='vendors' ? ['Firm name','Contact person','Contact number','Email','Address','GSTIN','Supplied SKUs','Actions']
    : ['Name', 'Phone', 'GSTIN', 'Address', 'Actions']

  const editorDialog = editor && (isDocument
    ? <DocumentEditor section={section} close={() => setEditor(undefined)} submit={submit} busy={busy}/>
    : <RecordEditor section={section} editor={editor} categories={categories} close={() => setEditor(undefined)} submit={submit} busy={busy}/>)

  if (canRead && section==='customers' && contactPreview) return <>
    <div className="command-contact-head">
      <button type="button" className="icon-button" aria-label="Back to customers" onClick={()=>{
        setContactPreview(undefined)
        onCustomerBack?.()
      }}><ArrowLeft size={16} aria-hidden="true"/></button>
      <div><h1>{contactPreview.name}</h1><p><Building2 size={14} aria-hidden="true"/> Customer</p></div>
      {can('edit') && <button className="secondary" type="button" onClick={()=>showEditor({kind:'record',row:contactPreview})}>
        <Pencil size={16} aria-hidden="true"/> Edit customer</button>}
    </div>
    {notice && <div className="notice" role="status">{notice}</div>}
    <section className="command-contact-card" aria-labelledby="customer-details-title">
      <h2 id="customer-details-title">Customer details</h2>
      <ContactFields contact={contactPreview}/>
    </section>
    {editorDialog}
  </>

  return <>
    <div className="page-heading">
      <div><h1>{labels.title}</h1><p>{labels.description}</p></div>
      {(can('create') || importAction) && <div className="row-actions">
        {importAction}
        {can('create') && section === 'inventory' && <button className="secondary" onClick={() => showEditor({ kind: 'category' })}>Add category</button>}
        {can('create') && <button className="primary" onClick={() => showEditor({ kind: 'record' })}><Plus size={18}/>{labels.add}</button>}
      </div>}
    </div>
    {notice && <div className="notice" role="status">{notice}</div>}
    {error && <div className="notice error" role="alert">{error}<button className="secondary" onClick={() => setRevision(value => value + 1)}>Retry</button></div>}
    {section==='purchases' && canRead && <div className="finance-tabs" aria-label="Purchase views">
      <button className={historical?'secondary':'primary'} aria-pressed={!historical} onClick={()=>setHistorical(false)}>Purchase orders</button>
      <button className={historical?'primary':'secondary'} aria-pressed={historical} onClick={()=>setHistorical(true)}>Historical purchases</button>
    </div>}
    {historical && canRead && <PurchaseHistory prices={hasPurchaseCost}/>}
    {canRead && !historical && <section className={section === 'inventory' ? 'panel inventory-directory' : 'panel'}>
      <div className="panel-head"><h2>{section === 'sales' ? 'Invoice directory' : section === 'purchases' ? 'Purchase orders' : section === 'inventory' ? 'Product directory' : 'Contact directory'}</h2>
        <label className="search"><Search size={18}/><input aria-label={'Search ' + labels.title.toLowerCase()} value={query} placeholder="Search…" onChange={event => { setQuery(event.target.value); setPage(0) }}/></label>
      </div>
      {!data && !error && <div className="empty" role="status">Loading records…</div>}
      {data && <Table headers={headers} empty={!rows.length && (query ? 'No matching records.' : 'No records yet.')}>
        {rows.map(row => {
          if (section === 'inventory') {
            const item = row as Product
            const status = item.stock === 0 ? 'Out of stock' : item.stock <= item.low_stock ? 'Low stock' : 'In stock'
            const discount = unitDiscount(item.sale_rate, item.max_discount)
            return <tr key={item.id}><td><strong>{item.name}</strong><small className="cell-meta">{item.sku}</small></td>
              <td>{categories.find(category => category.id === item.category_id)?.name ?? '—'}</td>
              <td>{quantities.format(item.stock)} {item.unit}</td><td><span className={'badge ' + (status === 'In stock' ? 'green' : status === 'Low stock' ? 'amber' : '')}>{status}</span></td>
              <td>{money.format(item.sale_rate)}</td>{hasInventoryCost && <td>{item.average_cost === undefined ? '—' : money.format(item.average_cost)}</td>}
              <td><strong>{item.max_discount}%</strong>
                <small className="cell-meta">Discount {money.format(discount.amount)}</small>
                <small className="cell-meta">After discount {money.format(discount.finalRate)}</small></td>
              <td>{onReorder ? <button type="button" className="primary inventory-reorder" onClick={() => onReorder(item)}>Reorder</button> : '—'}</td>
              <td><ProductActions product={item} onHistory={() => setDetailId(item.id)}
                onEdit={can('edit') ? () => showEditor({ kind: 'record', row }) : undefined}/></td></tr>
          }
          if (isDocument) {
            const item = row as DocumentRow
            return <tr key={item.id}><td><strong>{item.invoice_ref ?? documentNumber(section,item.number)}</strong>{item.vendor_reference && <small className="cell-meta">{item.vendor_reference}</small>}</td>
              <td>{item.party}</td><td>{formatDate(item.created_at)}</td><td><span className={'badge ' + (item.status === 'Received' || section === 'sales' ? 'green' : '')}>{item.status ?? 'Posted'}</span></td>
              {(section === 'sales' || hasPurchaseCost) && <td>{item.total === undefined ? '—' : money.format(item.total)}</td>}
              <td><button className="quiet" onClick={() => setDetailId(item.id)}>Open</button></td></tr>
          }
          const item = row as Contact
          return <tr key={item.id}><td><strong>{item.name}</strong></td>{section==='vendors' ? <>
            <td>{item.contact_person || '—'}</td><td>{item.phone || '—'}</td><td>{item.email || '—'}</td>
            <td className="address-cell">{item.address || '—'}</td><td>{item.gstin || '—'}</td><td className="address-cell">{item.supplied_skus || '—'}</td>
          </> : <><td>{item.phone || '—'}</td><td>{item.gstin || '—'}</td><td className="address-cell">{item.address || '—'}</td></>}
            <td><div className="row-actions">
              {section === 'customers' && <button className="quiet" onClick={() => onOpenCustomer ? onOpenCustomer(item) : setContactPreview(item)}>View details</button>}
              {can('edit') && <button className="quiet" onClick={() => showEditor({ kind: 'record', row })}>Edit</button>}
              {section === 'vendors' && !can('edit') && '—'}
            </div></td></tr>
        })}
      </Table>}
      {(page > 0 || (data?.rows.length ?? 0) > PAGE_SIZE) && <div className="pager"><span>Page {page + 1}</span>
        <button className="secondary" disabled={page === 0} onClick={() => { setData(null); setPage(value => value - 1) }}>Previous</button>
        <button className="secondary" disabled={(data?.rows.length ?? 0) <= PAGE_SIZE} onClick={() => { setData(null); setPage(value => value + 1) }}>Next</button></div>}
    </section>}
    {editorDialog}
    {canRead && detailId && (section === 'inventory' || isDocument) && <TradeDetail section={section} id={detailId} revision={revision}
      close={() => setDetailId(undefined)} canReceive={can('approve')} canOpenStock={can('edit') && hasInventoryCost} canPrint={can('print')} canCopy={can('export')} onReturn={onReturn} busy={busy} submit={submit}/>}
  </>
}

function ContactFields({ contact }: { contact: Contact }) {
  return <dl className="details-list customer-fields">
    {contact.contact_person && <div><dt>Contact person</dt><dd>{contact.contact_person}</dd></div>}
    <div><dt>Phone</dt><dd>{contact.phone ? <a href={'tel:'+contact.phone}>{contact.phone}</a> : '—'}</dd></div>
    {contact.email && <div><dt>Email</dt><dd><a href={'mailto:'+contact.email}>{contact.email}</a></dd></div>}
    <div><dt>GSTIN</dt><dd>{contact.gstin || '—'}</dd></div>
    <div><dt>Billing address</dt><dd className="invoice-address">{contact.address || '—'}</dd></div>
  </dl>
}

function ProductActions({ product, onHistory, onEdit }: { product: Product; onHistory: () => void; onEdit?: () => void }) {
  const actions = useRef<HTMLDivElement>(null)
  const actionsId = 'product-actions-' + product.id
  function choose(action: () => void) {
    actions.current?.hidePopover()
    action()
  }
  return <>
    <button type="button" className="icon-button" aria-label={'More actions for ' + product.name} popoverTarget={actionsId}>
      <Ellipsis size={22} aria-hidden="true"/>
    </button>
    <div popover="auto" id={actionsId} ref={actions} role="group" aria-label={'Actions for ' + product.name} className="product-actions">
      <button type="button" className="quiet" onClick={() => choose(onHistory)}><History size={16} aria-hidden="true"/>History</button>
      {onEdit && <button type="button" className="quiet" onClick={() => choose(onEdit)}><Pencil size={16} aria-hidden="true"/>Edit</button>}
    </div>
  </>
}

function RecordEditor({ section, editor, categories, close, submit, busy }: {
  section: 'inventory' | 'customers' | 'vendors'; editor: Editor; categories: Category[]; close: () => void; submit: Submit; busy: boolean
}) {
  const isProduct = section === 'inventory' && editor.kind === 'record'
  const isCategory = editor.kind === 'category'
  const product = isProduct ? editor.row as Product | undefined : undefined
  const contact = !isProduct && !isCategory ? editor.row as Contact | undefined : undefined
  const [fractional,setFractional] = useState(product?.fractional ?? false)
  const [reorderThreshold,setReorderThreshold] = useState<number>()
  useEffect(() => {
    if (!isProduct || product) return
    let current = true
    rpc<number>('erp_inventory_reorder_default').then(defaultValue => {
      if (current) setReorderThreshold(defaultValue)
    }).catch(() => {})
    return () => { current = false }
  }, [isProduct, product])
  const [error,setError] = useState('')
  const fieldName = isCategory ? 'category' : isProduct ? 'product' : section === 'customers' ? 'customer' : 'vendor'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    if (isProduct && !product && fields.low_stock === '') delete fields.low_stock
    if (!fields.hsn_sac && product?.hsn_sac===undefined) delete fields.hsn_sac
    const payload = { ...fields, ...(editor.row && { id: editor.row.id }), ...(isProduct && { fractional }) }
    try { await submit(fieldName + (editor.row ? '.edit' : '.create'),payload) }
    catch (err) { setError(errorMessage(err)) }
  }
  return <Modal title={(editor.row ? 'Edit ' : 'Add ') + fieldName} close={close} busy={busy}>
    <form onSubmit={save}>
      <div className="modal-body">
        <label>{section==='vendors'?'Firm name':'Name'}<input name="name" required maxLength={isCategory ? 100 : 150} defaultValue={product?.name ?? contact?.name}/></label>
        {isProduct && <>
          <div className="field-grid"><label>SKU<input name="sku" required maxLength={40} defaultValue={product?.sku}/></label>
            <label>Category<SearchableSelect name="category_id" defaultValue={product?.category_id ?? ''}><option value="">Uncategorised</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</SearchableSelect></label></div>
          <div className="field-grid"><label>Stock unit<input name="unit" required maxLength={40} placeholder="e.g. Bag or tonne" defaultValue={product?.unit}/></label>
            <label>Low-stock threshold<input name="low_stock" type="number" min="0" required={Boolean(product)} step={fractional ? '.001' : '1'} defaultValue={product?.low_stock}
              placeholder={product ? undefined : 'Default: ' + (reorderThreshold ?? 'business setting')}/></label></div>
          <label className="checkbox"><input type="checkbox" checked={fractional} onChange={event => setFractional(event.target.checked)}/> Allow fractional quantities</label>
          <div className="field-grid"><label>Selling rate (₹)<input name="sale_rate" type="number" min="0" step=".01" required defaultValue={product?.sale_rate}/></label>
            <label>GST rate (%)<input name="gst_rate" type="number" min="0" max="100" step=".01" required defaultValue={product?.gst_rate ?? 0}/></label></div>
          <label>HSN or SAC code<input name="hsn_sac" inputMode="numeric" maxLength={8} pattern="([0-9]{4}|[0-9]{6}|[0-9]{8})" defaultValue={product?.hsn_sac} placeholder="4, 6, or 8 digits"/></label>
          <label>Maximum discount (%)<input name="max_discount" type="number" min="0" max="100" step=".01" required defaultValue={product?.max_discount ?? 0}/></label>
        </>}
        {!isProduct && !isCategory && <>
          {section==='vendors' && <div className="field-grid">
            <label>Contact person<input name="contact_person" maxLength={150} defaultValue={contact?.contact_person}/></label>
            <label>Email<input name="email" type="email" maxLength={254} defaultValue={contact?.email}/></label>
          </div>}
          <label>{section==='vendors'?'Contact number':'Phone'}<input type="tel" name="phone" maxLength={50} defaultValue={contact?.phone}/></label>
          <label>GSTIN <span className="optional">Optional</span><input name="gstin" maxLength={15} minLength={15} autoCapitalize="characters" defaultValue={contact?.gstin}/></label>
          <label>Billing address<textarea name="address" maxLength={1000} rows={3} defaultValue={contact?.address}/></label>
          {section==='vendors' && <label>Supplied SKUs<textarea name="supplied_skus" rows={3} maxLength={10500}
            defaultValue={contact?.supplied_skus} placeholder="Enter existing SKUs separated by commas or new lines."/></label>}
        </>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
      <FormFooter busy={busy} close={close} label="Save record"/>
    </form>
  </Modal>
}

function FormFooter({ busy, close, label, disabled = false }: { busy: boolean; close: () => void; label: string; disabled?: boolean }) {
  return <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
    <button className="primary" disabled={busy || disabled}>{busy ? 'Saving…' : label}</button></div>
}

function RecordPicker<T extends Contact | Product>({ section, choice, label, selected, onSelect, available }: {
  section: 'sales' | 'purchases'; choice: 'products' | 'parties'; label: string;
  selected?: T; onSelect: (record: T) => void; available?: (record: T) => boolean
}) {
  const [term,setTerm] = useState('')
  const [records,setRecords] = useState<T[]>([])
  const [open,setOpen] = useState(false)
  const [error,setError] = useState('')
  const [loading,setLoading] = useState(false)
  useEffect(() => {
    if (!open) return
    let current = true
    const timer = setTimeout(() => {
      setLoading(true)
      rpc<T[]>('erp_trade_choices',{ section, choice, search_term: term }).then(value => {
        if (current) { setRecords(value); setError('') }
      }).catch(err => {
        if (current) { setRecords([]); setError(errorMessage(err)) }
      }).finally(() => { if (current) setLoading(false) })
    },200)
    return () => { current = false; clearTimeout(timer) }
  },[section,choice,term,open])
  const options = records.filter(row => !available || available(row))
  return <div className="picker">
    <label>{label}<input value={open ? term : selected?.name ?? ''} placeholder={'Search ' + label.toLowerCase()} onFocus={() => { if (!open) { setRecords([]); setLoading(true); setTerm(''); setOpen(true) } }}
      onChange={event => { setRecords([]); setError(''); setLoading(true); setTerm(event.target.value) }} onKeyDown={event => {
        if (event.key === 'Escape' && open) { event.stopPropagation(); event.preventDefault(); setOpen(false) }
        if (event.key === 'Enter' && open) { event.preventDefault(); if (options.length === 1) { onSelect(options[0]); setOpen(false) } }
      }}/></label>
    {open && <div className="picker-results">
      {error ? <p role="alert">{error}</p> : loading ? <p role="status">Searching…</p> : options.length ? options.map(row =>
        <button key={row.id} type="button" onClick={() => { onSelect(row); setOpen(false) }}><strong>{row.name}</strong>{'sku' in row ? <small>{row.sku} · {quantities.format(row.stock)} {row.unit} on hand</small> : row.phone && <small>{row.phone}</small>}</button>) :
        <p>No selectable records.</p>}
      <button className="quiet" type="button" onClick={() => setOpen(false)}>Close search</button>
    </div>}
  </div>
}

const newLine = (): DraftLine => ({ key: crypto.randomUUID(), quantity: '1', rate: '', gst: '0', discount: '0' })

function StateField({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return <label>{label}<SearchableSelect value={value} onChange={event => change(event.target.value)} required><option value="">Select a state</option>
    {states.map(([code,name]) => <option key={code} value={code}>{name}</option>)}</SearchableSelect></label>
}

export function DocumentEditor({ section, close, submit, busy, quote = false }: {
  section: 'purchases' | 'sales'; close: () => void; submit: Submit; busy: boolean; quote?: boolean
}) {
  const sale = section === 'sales'
  const [party,setParty] = useState<Contact>()
  const [lines,setLines] = useState<DraftLine[]>(() => [newLine()])
  const [reference,setReference] = useState('')
  const [validThrough,setValidThrough] = useState('')
  const [warehouse,setWarehouse] = useState('')
  const [chosenSupplierState,setSupplierState] = useState('')
  const supplier=useSupplier(sale)
  const supplierState=supplier?.state_code ?? chosenSupplierState
  const [supplyState,setSupplyState] = useState('')
  const [extra,setExtra] = useState('0')
  const [extraGst,setExtraGst] = useState('0')
  const [gstMode,setGstMode] = useState('')
  const [roundTotal,setRoundTotal] = useState(false)
  const [error,setError] = useState('')
  const [review,setReview] = useState(false)
  const sameState = supplierState === supplyState
  const chooseGst = !quote
  const matchingGst = !sale || quote || gstMode===(sameState?'split':'igst')
  const splitTax = sale ? sameState : gstMode==='split' || gstMode==='utgst'
  const localTaxName = sale ? localGstName(supplierState) : gstMode==='utgst' ? 'UTGST' : 'SGST'
  const taxLabel = gstMode==='igst' ? 'IGST' : 'CGST + '+localTaxName
  const totals = previewTotals(lines,sale,extra,extraGst,splitTax,sale && !quote && roundTotal)
  const canSave = Boolean(party && lines.every(line => line.product) && totals && (!sale || supplierState && supplyState)
    && (!chooseGst || gstMode && matchingGst))
  const missingGstin=sale && !quote && supplier!==undefined && (!supplier || !supplier.gstin)
    && Boolean(totals && totals.cgst+totals.sgst+totals.igst>0)
  function patch(key: string, update: Partial<DraftLine>) {
    setLines(previous => previous.map(line => line.key === key ? { ...line,...update } : line))
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (!party || !canSave || missingGstin && supplier) return
    if (sale && !quote && !review) { setReview(true); return }
    const payload = {
      party_id: party.id,
      ...(sale && !quote && warehouse && { warehouse_id:warehouse }),
      ...(chooseGst && { gst_mode:gstMode }),
      ...(sale && !quote && { round_total:roundTotal }),
      ...(quote && { customer_id:party.id, valid_through:validThrough }),
      ...(sale ? { supplier_state: supplierState, supply_state: supplyState, charges:extra || '0', charge_gst_rate:extraGst || '0' } :
        { reference, freight:extra || '0', loading:extraGst || '0' }),
      lines: lines.map(line => ({
        product_id:line.product!.id, quantity:line.quantity, ...(sale ?
          { discount:line.discount || '0', expected_rate:line.product!.sale_rate, expected_gst_rate:line.product!.gst_rate, ...(chooseGst && { applied_gst_rate:line.appliedGst ?? String(line.product!.gst_rate) }) } :
          { rate:line.rate, gst_rate:line.gst }),
      })),
    }
    try { await submit(quote ? 'quotation.create' : sale ? 'invoice.post' : 'purchase.create',payload) }
    catch(err) { setError(errorMessage(err)); setReview(false) }
  }
  return <Modal title={quote ? 'New quotation' : sale ? review ? 'Review invoice' : 'New invoice' : 'New purchase order'} close={close} busy={busy} wide>
    <form onSubmit={save}>
      <div className="modal-body">
        {review ? <div className="notice">Posting this invoice for {party?.name} will deduct its quantities from stock.</div> :
          <>
            <div className="field-grid">
              <RecordPicker<Contact> section={section} choice="parties" label={sale ? 'Customer' : 'Vendor'} selected={party} onSelect={record => {
                setParty(record)
                if (sale && states.some(([code]) => code === record.gstin.slice(0,2))) setSupplyState(record.gstin.slice(0,2))
              }}/>
              {quote && <label>Valid through<input required type="date" value={validThrough} onChange={event => setValidThrough(event.target.value)}/></label>}
              {!sale && <label>Vendor invoice reference<input value={reference} onChange={event => setReference(event.target.value)} maxLength={120}/></label>}
            </div>
            {sale && !quote && <WarehouseField label="Dispatch stock from" value={warehouse} select={setWarehouse}/>}
            {sale && <div className="field-grid">{supplier ? <div className="read-value"><span>Supplier state</span><strong>{stateName(supplier.state_code)}</strong></div> :
              <StateField label="Supplier state" value={supplierState} change={setSupplierState}/>}
              <StateField label="Place of supply" value={supplyState} change={setSupplyState}/></div>}
            {chooseGst && <label>GST type<SearchableSelect value={gstMode} required onChange={event=>setGstMode(event.target.value)}>
              <option value="">Select GST type</option><option value="split">{sale?'CGST + SGST / UTGST':'CGST + SGST'}</option>
              {!sale && <option value="utgst">CGST + UTGST</option>}<option value="igst">IGST</option>
            </SearchableSelect>{sale && gstMode && supplierState && supplyState && !matchingGst && <small role="status">
              {sameState?'Same-state supply requires CGST plus SGST or UTGST.':'Interstate supply requires IGST.'}
            </small>}</label>}
          </>}
        <div className="document-lines">
          {lines.map((line,index) => <fieldset key={line.key} className="document-line">
            <legend>{review ? line.product?.name : 'Item ' + (index + 1)}</legend>
            {review ? <p>{quantities.format(Number(line.quantity))} {line.product?.unit} × {money.format(line.product?.sale_rate ?? 0)} · {line.appliedGst ?? line.product?.gst_rate}% GST{Number(line.discount) > 0 ? ' · ' + line.discount + '% discount' : ''}</p> :
              <>
                <div className="line-picker"><RecordPicker<Product> section={section} choice="products" label="Product" selected={line.product}
                  available={record => !lines.some(other => other.key !== line.key && other.product?.id === record.id)}
                  onSelect={product => patch(line.key,{ product, gst:String(product.gst_rate), appliedGst:String(product.gst_rate), discount:'0' })}/>
                  {lines.length > 1 && <button type="button" className="icon-button danger" aria-label={'Remove item ' + (index + 1)} onClick={() => setLines(lines.filter(other => other.key !== line.key))}><Trash2 size={17}/></button>}
                </div>
                <div className="field-grid line-fields">
                  <label>Quantity{line.product && ' (' + line.product.unit + ')'}<input type="number" required
                    min={line.product?.fractional ? '.001' : '1'} step={line.product?.fractional ? '.001' : '1'}
                    max={sale && !quote && line.product ? line.product.stock : undefined} value={line.quantity}
                    onChange={event => patch(line.key,{ quantity:event.target.value })}/></label>
                  {sale ? <>
                    <div className="read-value"><span>Selling rate</span><strong>{line.product ? money.format(line.product.sale_rate) : '—'}</strong></div>
                    <label>Discount (%)<input type="number" min="0" max={line.product?.max_discount ?? 0} step=".01" value={line.discount} onChange={event => patch(line.key,{ discount:event.target.value })}/></label>
                    {chooseGst ? <label>{gstMode ? taxLabel+' rate (%)' : 'GST rate (%)'}<input
                      type="number" min="0" max="100" step=".01" required disabled={!gstMode}
                      value={line.appliedGst ?? ''} onChange={event=>patch(line.key,{appliedGst:event.target.value})}/></label>
                      : <div className="read-value"><span>GST rate</span><strong>{line.product ? line.product.gst_rate + '%' : '—'}</strong></div>}
                  </> : <>
                    <label>Cost per unit (₹)<input type="number" min="0" step=".01" required value={line.rate} onChange={event => patch(line.key,{ rate:event.target.value })}/></label>
                    <label>{gstMode ? taxLabel+' rate (%)' : 'GST rate (%)'}<input type="number" min="0" max="100" step=".01" required disabled={!gstMode}
                      value={line.gst} onChange={event => patch(line.key,{ gst:event.target.value })}/></label>
                  </>}
                </div>
              </>}
            </fieldset>)}
        </div>
        {!review && <>
          <div><button type="button" className="secondary" disabled={lines.length >= 100} onClick={() => setLines([...lines,newLine()])}><Plus size={17}/> Add item</button></div>
          {!quote && <div className="field-grid"><label>{sale ? 'Additional charges (₹)' : 'Freight (₹)'}<input type="number" min="0" step=".01" value={extra} onChange={event => setExtra(event.target.value)}/></label>
            <label>{sale ? (gstMode ? taxLabel+' on charges (%)' : 'GST on charges (%)') : 'Loading (₹)'}<input type="number" min="0" max={sale ? '100' : undefined} step=".01" value={extraGst} disabled={chooseGst && !gstMode} onChange={event => setExtraGst(event.target.value)}/></label></div>}
          {sale && !quote && <label className="checkbox"><input type="checkbox" checked={roundTotal}
            onChange={event=>setRoundTotal(event.target.checked)}/> Round grand total to the nearest rupee</label>}
        </>}
        {missingGstin && <div className="notice">{supplier
          ? 'Configure your supplier GSTIN in Invoice settings before posting taxable invoices.'
          : 'Supplier GST details are missing. Configure Invoice settings before issuing this as a tax invoice.'}</div>}
        {totals && <Totals {...totals} split={splitTax} localTaxName={localTaxName} sale={sale} showComponents={sale || Boolean(gstMode)}/>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
      {review ? <div className="modal-footer"><button type="button" className="secondary" disabled={busy} onClick={() => setReview(false)}>Back to editing</button>
        <button className="primary" disabled={busy}>{busy ? 'Posting…' : 'Post invoice'}</button></div> :
        <FormFooter busy={busy} close={close} disabled={!canSave || Boolean(missingGstin && supplier)} label={quote ? 'Save quotation' : sale ? 'Review invoice' : 'Save purchase order'}/>}
    </form>
  </Modal>
}

type Summary = { taxable: number; charges: number; discount?: number; roundOff?: number; cgst: number; sgst: number; igst: number; total: number; split: boolean; sale: boolean; showComponents?: boolean; localTaxName?: string }
function Totals({ taxable,charges,discount,roundOff,cgst,sgst,igst,total,split,sale,showComponents=sale,localTaxName }: Summary) {
  const gst = cgst + sgst + igst
  return <dl className="totals">
    <div><dt>{sale ? 'Taxable items' : 'Subtotal'}</dt><dd>{money.format(taxable)}</dd></div>
    {Boolean(discount) && <div><dt>Discount applied</dt><dd>{money.format(discount!)}</dd></div>}
    <div><dt>{sale ? 'Additional charges' : 'Freight and loading'}</dt><dd>{money.format(charges)}</dd></div>
    {showComponents && (split ? <>
      <div><dt>CGST</dt><dd>{money.format(cgst)}</dd></div>
      <div><dt>{localTaxName || 'SGST'}</dt><dd>{money.format(sgst)}</dd></div>
    </> : <div><dt>IGST</dt><dd>{money.format(igst)}</dd></div>)}
    <div className="gst-total"><dt>GST</dt><dd>{money.format(gst)}</dd></div>
    {Boolean(roundOff) && <div><dt>Round-off</dt><dd>{money.format(roundOff!)}</dd></div>}
    <div className="grand-total"><dt>Grand total</dt><dd>{money.format(total)}</dd></div>
  </dl>
}

function TradeDetail({ section,id,revision,close,canReceive,canOpenStock,canPrint,canCopy,onReturn,busy,submit }: {
  section: 'inventory' | 'purchases' | 'sales'; id: string; revision: number; close: () => void
  canReceive: boolean; canOpenStock: boolean; canPrint: boolean; canCopy:boolean; onReturn?:(invoice:DocumentRow)=>void; busy: boolean; submit: Submit
}) {
  const [data,setData] = useState<Movements | Purchase | Invoice>()
  const [invoiceMeta,setInvoiceMeta]=useState<InvoiceMeta>()
  const invoiceText=useRef<HTMLElement>(null)
  const [logo, setLogo] = useState<{ id: string; url: string | null }>()
  const [logoError, setLogoError] = useState('')
  const logoId = section==='sales' ? (data as Invoice | undefined)?.supplier_snapshot?.logo_id : undefined
  useEffect(() => {
    if (!logoId) return
    let current = true
    setLogoError('')
    rpc<string | null>('erp_invoice_logo', { invoice_key: id }).then(url => {
      if (current) setLogo({ id, url })
    }).catch(err => { if (current) setLogoError(errorMessage(err)) })
    return () => { current = false }
  }, [id, logoId])
  const [clipboardMessage,setClipboardMessage]=useState('')
  useEffect(()=>{
    if(section!=='sales')return
    let active=true
    setInvoiceMeta(undefined)
    rpc<InvoiceMeta>('erp_billing_invoice_meta',{ invoice_id:id }).then(meta=>{if(active)setInvoiceMeta(meta)}).catch(()=>{})
    return()=>{active=false}
  },[id,section,revision])
  const [error,setError] = useState('')
  const [receive,setReceive] = useState(false)
  const [location,setLocation] = useState('')
  const [opening,setOpening] = useState(false)
  const [receiving,setReceiving] = useState<Record<string,string>>({})
  useEffect(() => {
    let current = true
    rpc<Movements | Purchase | Invoice>('erp_trade_detail',{ section,record_id:id }).then(record => {
      if (current) { setData(record); setError('') }
    }).catch(err => { if (current) setError(errorMessage(err)) })
    return () => { current = false }
  },[section,id,revision])

  async function saveReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (opening) {
      const fields = Object.fromEntries(new FormData(event.currentTarget))
      try { await submit('stock.opening',{ id,...fields,...(location && { warehouse_id:location }) }); setOpening(false) }
      catch(err) { setError(errorMessage(err)) }
      return
    }
    if (!receive) return
    const lines = Object.entries(receiving).filter(([,quantity]) => Number(quantity) > 0).map(([line_id,quantity]) => ({ line_id,quantity }))
    if (!lines.length) { setError('Enter a received quantity for at least one line.'); return }
    try { await submit('purchase.receive',{ id,lines,...(location && { warehouse_id:location }) }); setReceive(false); setReceiving({}) }
    catch(err) { setError(errorMessage(err)) }
  }

  let body: ReactNode = <p role="status">Loading record…</p>
  let footer: ReactNode = <button type="button" className="secondary" onClick={close}>Close</button>
  if (data && section === 'inventory') {
    const item = data as Movements
    body = <><div className="detail-header"><span className="feature-icon"><Boxes size={22}/></span><div><h2>{item.name}</h2><p>{quantities.format(item.stock)} {item.unit} on hand</p></div></div>
      <Table headers={['Date','Movement','Quantity']} empty={!item.lines.length && 'No stock movements recorded.'}>
        {item.lines.map(line => <tr key={line.id}><td>{formatDate(line.created_at)}</td><td>{line.source === 'opening' ? 'Opening stock' : line.source === 'receipt' ? 'Purchase receipt' : line.source==='return'?'Customer return':line.source==='supplier_return'?'Supplier return':line.source==='customer_return_reversal'?'Customer return reversal':line.source==='supplier_return_reversal'?'Supplier return reversal':line.source==='adjustment'?'Stock adjustment':'Sale'}</td>
          <td>{line.quantity > 0 ? '+' : ''}{quantities.format(line.quantity)} {item.unit}</td></tr>)}
      </Table>
      {opening && <div className="field-grid"><label>Opening quantity ({item.unit})<input required name="quantity" type="number" min={item.fractional ? '.001' : '1'} step={item.fractional ? '.001' : '1'}/></label>
        <label>Opening cost per unit (₹)<input required name="rate" type="number" min="0" step=".01"/></label></div>}</>
    if (opening) footer = <><button type="button" className="secondary" disabled={busy} onClick={() => { setOpening(false); setError('') }}>Cancel</button>
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Confirm opening stock'}</button></>
    else if (canOpenStock && !item.lines.length) footer = <>{footer}<button type="button" className="primary" onClick={() => setOpening(true)}>Record opening stock</button></>
  } else if (data && section === 'purchases') {
    const order = data as Purchase
    const split = order.gst_mode==='split' || order.gst_mode==='utgst'
    const central = split ? order.lines.reduce((sum,line)=>sum+Math.round((line.cgst ?? 0)*100),0)/100 : 0
    const localName = order.gst_mode==='utgst' ? 'UTGST' : 'SGST'
    body = <><div className="detail-header"><span className="feature-icon"><Truck size={22}/></span><div><h2>{documentNumber(section,order.number)}</h2><p>{order.party} · {order.status}</p>{order.vendor_reference && <p>Vendor reference {order.vendor_reference}</p>}</div></div>
      <Table headers={['Product','Ordered','Received',...(order.total !== undefined ? ['Rate','GST'] : []),...(receive ? ['Receive now'] : [])]} empty={false}>
        {order.lines.map(line => {
          const outstanding = (Math.round(line.quantity * 1000) - Math.round(line.received * 1000)) / 1000
          return <tr key={line.id}><td>{line.name}</td><td>{quantities.format(line.quantity)} {line.unit}</td><td>{quantities.format(line.received)} {line.unit}</td>
            {order.total !== undefined && <><td>{money.format(line.rate ?? 0)}</td><td>{money.format(line.tax ?? 0)}
              {split ? <small className="cell-meta">CGST {money.format(line.cgst ?? 0)} · {localName} {money.format((line.tax ?? 0)-(line.cgst ?? 0))}</small>
                : order.gst_mode==='igst' && <small className="cell-meta">IGST {line.gst_rate}%</small>}</td></>}
            {receive && <td>{outstanding > 0 ? <input aria-label={'Receive ' + line.name} type="number" min="0" max={outstanding}
              step={line.fractional ? '.001' : '1'} placeholder={'Up to ' + outstanding} value={receiving[line.id] ?? ''}
              onChange={event => setReceiving({ ...receiving,[line.id]:event.target.value })}/> : 'Complete'}</td>}
          </tr>
        })}
      </Table>
      {order.total !== undefined && <Totals taxable={order.subtotal ?? 0} charges={(order.freight ?? 0) + (order.loading ?? 0)}
        cgst={central} sgst={split ? (order.gst ?? 0)-central : 0} igst={split ? 0 : order.gst ?? 0}
        total={order.total} split={split} sale={false} localTaxName={localName} showComponents={Boolean(order.gst_mode)}/>}</>
    if (receive) footer = <><button type="button" className="secondary" disabled={busy} onClick={() => { setReceive(false); setReceiving({}); setError('') }}>Cancel receipt</button>
      <button className="primary" disabled={busy}>{busy ? 'Receiving…' : 'Confirm receipt'}</button></>
    else if (order.status==='Received' && onReturn) footer = <>{footer}<button type="button" className="secondary"
      onClick={()=>onReturn(order)}><RotateCcw size={17}/> Create supplier return</button></>
    else if (canReceive && order.status !== 'Received') footer = <>{footer}<button type="button" className="primary" onClick={() => setReceive(true)}><Truck size={18}/> Receive goods</button></>
  } else if (data && section === 'sales') {
    const invoice = data as Invoice
    const supplier=invoice.supplier_snapshot
    const words=amountInWords(invoiceMeta?.total_decimal ?? invoice.total.toFixed(2))
    body = <><article className="invoice-print invoice-document" ref={invoiceText}>
      <header className="invoice-heading">
        <div className="invoice-reference">
          <p className="invoice-label">{supplier?.gstin && invoice.cgst+invoice.sgst+invoice.igst>0 ? 'Tax invoice' : 'Invoice'}</p>
          <h2>{invoice.invoice_ref ?? documentNumber(section,invoice.number)}</h2>
        </div>
        <div className="invoice-issuer">
          {logo?.id === id && logo.url && <img className="invoice-logo" alt="" src={logo.url}/>}
          <strong>{supplier?.trading_name || supplier?.legal_name || 'SR Build Tech'}</strong>
          {supplier?.trading_name && supplier.trading_name !== supplier.legal_name && <p>{supplier.legal_name}</p>}
          {supplier?.address && <p className="invoice-address">{supplier.address}</p>}
          {supplier?.gstin && <p>GSTIN {supplier.gstin}</p>}
          {(supplier?.phone || supplier?.email) && <p>{[supplier.phone,supplier.email].filter(Boolean).join(' · ')}</p>}
        </div>
      </header>
      <div className="invoice-parties">
        <div className="invoice-info">
          <p className="invoice-label">Bill to</p>
          <strong>{invoice.party}</strong>
          {invoice.customer_snapshot.address && <p className="invoice-address">{invoice.customer_snapshot.address}</p>}
          {invoice.customer_snapshot.phone && <p>{invoice.customer_snapshot.phone}</p>}
          {invoice.customer_snapshot.gstin && <p>GSTIN {invoice.customer_snapshot.gstin}</p>}
        </div>
        <dl className="invoice-info invoice-dates">
          <div><dt className="invoice-label">Issue date</dt><dd>{new Date(invoice.created_at).toLocaleString('en-IN',{
            dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata',
          })}</dd></div>
          {invoiceMeta?.due_on && <div><dt className="invoice-label">Due date</dt><dd>{new Date(invoiceMeta.due_on).toLocaleDateString('en-IN',{
            dateStyle:'medium',timeZone:'UTC',
          })}</dd></div>}
          {supplier?.payment_days != null && <div><dt className="invoice-label">Payment terms</dt><dd>
            {supplier.payment_days === 0 ? 'Due on receipt' : 'Net '+supplier.payment_days+' days'}</dd></div>}
          <div><dt className="invoice-label">Supplier state</dt><dd>{stateName(invoice.supplier_state)}</dd></div>
          <div><dt className="invoice-label">Place of supply</dt><dd>{stateName(invoice.supply_state)}</dd></div>
        </dl>
      </div>
      <Table headers={['Description','Qty','Unit rate','Discount','Taxable','GST','Amount']} empty={false}>
        {invoice.lines.map(line => <tr key={line.id}>
          <td><strong>{line.product_name}</strong>{line.hsn_sac && <small className="cell-meta">HSN / SAC {line.hsn_sac}</small>}</td>
          <td>{quantities.format(line.quantity)} {line.unit}</td><td>{money.format(line.rate)}</td>
          <td>{money.format(line.discount)}</td><td>{money.format(line.taxable_amount)}</td><td>
            {invoice.supplier_state===invoice.supply_state ? <>
              <small className="cell-meta">CGST {line.gst_rate/2}% · {money.format(line.cgst)}</small>
              <small className="cell-meta">{localGstName(invoice.supplier_state)} {line.gst_rate/2}% · {money.format(line.sgst)}</small>
            </> : <small className="cell-meta">IGST {line.gst_rate}% · {money.format(line.igst)}</small>}</td>
          <td><strong>{money.format(line.taxable_amount+line.cgst+line.sgst+line.igst)}</strong></td>
        </tr>)}
      </Table>
      <div className="invoice-bottom">
        <div className="invoice-notes">
          {words && <div><p className="invoice-label">Amount in words</p><strong>{words}</strong></div>}
          {supplier?.terms && <div><h3 className="invoice-label">Invoice terms</h3><p className="invoice-address">{supplier.terms}</p></div>}
          {supplier?.return_policy && <div><h3 className="invoice-label">Return policy</h3><p className="invoice-address">{supplier.return_policy}</p></div>}
        </div>
        <div className="invoice-summary">
          <Totals taxable={invoice.taxable_amount} charges={invoice.charges} discount={invoice.discount} roundOff={invoice.round_off}
            cgst={invoice.cgst} sgst={invoice.sgst} igst={invoice.igst} total={invoice.total} split={invoice.supplier_state === invoice.supply_state} localTaxName={localGstName(invoice.supplier_state)} sale/>
          {(Boolean(invoiceMeta?.credited) || (invoiceMeta?.paid!==undefined && invoiceMeta.balance!==undefined)) &&
            <dl className="details-list invoice-settlement">
              {Boolean(invoiceMeta?.credited) && <div><dt>Credit notes applied</dt><dd>{money.format(invoiceMeta!.credited!)}</dd></div>}
              {invoiceMeta?.paid!==undefined && invoiceMeta.balance!==undefined && <>
                <div><dt>Payment status</dt><dd>{invoiceMeta.balance===0?'Paid':invoiceMeta.paid>0?'Partially paid':'Unpaid'}</dd></div>
                <div><dt>Amount paid</dt><dd>{money.format(invoiceMeta.paid)}</dd></div>
                <div><dt>Balance due</dt><dd>{money.format(invoiceMeta.balance)}</dd></div>
              </>}
            </dl>}
        </div>
      </div>
      {supplier && <div className="invoice-signature">Authorised signature</div>}
    </article>{clipboardMessage && <p className="no-print" role="status">{clipboardMessage}</p>}{logoError && <p className="notice error no-print" role="alert">{logoError}</p>}</>
    footer = <>{footer}{onReturn && <button type="button" className="secondary" onClick={()=>onReturn(invoice)}><RotateCcw size={17}/> Create return</button>}{canCopy && <button type="button" className="secondary" onClick={async()=>{
      try {
        const text=invoiceText.current?.innerText
        if(!text)throw new Error('Invoice is unavailable')
        await navigator.clipboard.writeText(text)
        setClipboardMessage('Invoice copied.')
      } catch {setClipboardMessage('Clipboard access is unavailable. Select the invoice text to copy it.')}
    }}><ClipboardCopy size={17}/> Copy invoice</button>}
    {canCopy && <ToolbarButton icon={Download} onClick={() => {
      const columns = [['item','Item'],['hsn','HSN / SAC'],['quantity','Quantity'],['rate','Unit rate'],['discount','Discount'],
        ['taxable','Taxable amount'],['cgst','CGST'],['sgst',localGstName(invoice.supplier_state)],['igst','IGST'],['total','Total']]
        .map(([key,label])=>({key,label}))
      const rows = invoice.lines.map(line=>({item:line.product_name,hsn:line.hsn_sac ?? '',quantity:line.quantity,rate:line.rate,
        discount:line.discount,taxable:line.taxable_amount,cgst:line.cgst,sgst:line.sgst,igst:line.igst,
        total:line.taxable_amount+line.cgst+line.sgst+line.igst}))
      void writeWorkbook(invoice.invoice_ref ?? documentNumber(section,invoice.number),columns,[
        ...rows,{item:'Invoice total',hsn:'',quantity:0,rate:0,discount:invoice.discount,
          taxable:invoice.taxable_amount+invoice.charges,cgst:invoice.cgst,sgst:invoice.sgst,igst:invoice.igst,total:invoice.total},
      ],'Invoice '+(invoice.invoice_ref ?? documentNumber(section,invoice.number))).catch(err=>setError(errorMessage(err)))
    }}>Download Excel</ToolbarButton>}
    {canPrint && <button type="button" className="primary" disabled={Boolean(logoId && logo?.id !== id && !logoError)}
      onClick={async () => {
        const image = invoiceText.current?.querySelector('img')
        await image?.decode().catch(() => {})
        window.print()
      }}><Printer size={18}/> Print invoice</button>}</>
  }

  return <Modal title={section === 'inventory' ? 'Stock history' : section === 'purchases' ? 'Purchase order' : 'Posted invoice'} close={close} busy={busy} wide>
    <form onSubmit={saveReceipt}>
      <div className="modal-body">{error && <div className="notice error" role="alert">{error}</div>}{(!error || data) && body}{(opening || receive) && <WarehouseField label={receive ? 'Receive into warehouse' : 'Opening stock warehouse'} value={location} select={setLocation}/>}</div>
      <div className="modal-footer">{footer}</div>
    </form>
  </Modal>
}
