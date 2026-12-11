import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { StockDonut } from './report-charts'
import { SearchableSelect, Table } from './controls'
import { useWarehouses } from './fulfil-fields'
import { money, quantities } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

const statuses = { in_stock: 'In stock', low: 'Low stock', out: 'Out of stock' } as const
type Status = keyof typeof statuses
type Filters = {
  warehouse_key: string | null
  category_key: string | null
  stock_status: 'all' | Status
  search_term: string
  sort_by: 'name' | 'status' | 'value'
}
type Category = { id: string; name: string }
type Row = {
  id: string; sku: string; name: string; category: string; unit: string; low_stock: number
  quantity: number; status: Status; unit_cost: number | null; value: number | null
}
type InventoryReportData = {
  warehouse: string; rows: Row[]; count: number; low_count: number; out_count: number
  value: number | null; categories?: Category[]
}

export function InventoryReport({ access }: { access: Access }) {
  const [draft, setDraft] = useState<Filters>({
    warehouse_key: null, category_key: null, stock_status: 'all', search_term: '', sort_by: 'name',
  })
  const [filters, setFilters] = useState(draft)
  const [report, setReport] = useState<InventoryReportData>()
  const [categories, setCategories] = useState<Category[]>([])
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const { locations, error: warehouseError } = useWarehouses(true)
  const canValue = access.permissions.includes('inventory.view_purchase_prices')
  const canExport = access.permissions.includes('inventory.export')

  useEffect(() => {
    let current = true
    rpc<InventoryReportData>('erp_inventory_report', { ...filters, page_number: page }).then(data => {
      if (current) {
        setReport(data)
        setCategories(data.categories ?? [])
      }
    }).catch(err => {
      if (current) setError(errorMessage(err))
    })
    return () => { current = false }
  }, [filters, page])

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setReport(undefined)
    setError('')
    setExportError('')
    setPage(0)
    setFilters({ ...draft, search_term: draft.search_term.trim() })
  }

  function move(next: number) {
    setReport(undefined)
    setPage(next)
  }

  async function download(format: 'xlsx' | 'pdf') {
    setExporting(true)
    setExportError('')
    try {
      const data = await rpc<InventoryReportData>('erp_inventory_report', { ...filters, output: format })
      const columns: Column[] = [
        { key: 'warehouse', label: 'Warehouse' }, { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' },
        { key: 'category', label: 'Category' }, { key: 'quantity', label: 'On hand' }, { key: 'unit', label: 'Unit' },
        { key: 'low_stock', label: 'Low stock threshold' }, { key: 'status', label: 'Stock status' },
        ...(data.value !== null ? [{ key: 'unit_cost', label: 'Average cost (INR)' }, { key: 'value', label: 'Stock value (INR)' }] : []),
      ]
      const rows: ExportRow[] = data.rows.map(row => ({ ...row, warehouse: data.warehouse, status: statuses[row.status] }))
      if (data.value !== null) rows.push({ name: 'Filtered stock value', value: data.value })
      const filename = 'sr-build-tech-inventory-report'
      if (format === 'xlsx') await writeWorkbook(filename, columns, rows)
      else await writeReportPdf(filename, 'Inventory report | ' + data.warehouse, columns, rows)
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>Inventory report</h1><p>Check stock on hand and low-stock thresholds across warehouses.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>Warehouse<SearchableSelect aria-label="Warehouse" value={draft.warehouse_key ?? ''} disabled={Boolean(warehouseError)}
        onChange={event => setDraft({ ...draft, warehouse_key: event.target.value || null })}>
        <option value="">All warehouses</option>
        {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
      </SearchableSelect></label>
      <label>Category<SearchableSelect aria-label="Category" value={draft.category_key ?? ''} onChange={event => setDraft({ ...draft, category_key: event.target.value || null })}>
        <option value="">All categories</option>
        {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
      </SearchableSelect></label>
      <label>Stock status<SearchableSelect aria-label="Stock status" value={draft.stock_status}
        onChange={event => setDraft({ ...draft, stock_status: event.target.value as Filters['stock_status'] })}>
        <option value="all">All statuses</option>
        {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </SearchableSelect></label>
      <label>Sort by<SearchableSelect aria-label="Sort by" value={draft.sort_by} onChange={event => setDraft({ ...draft, sort_by: event.target.value as Filters['sort_by'] })}>
        <option value="name">Product name</option><option value="status">Shortages first</option>
        {canValue && <option value="value">Highest stock value</option>}
      </SearchableSelect></label>
      <label>Search<input className="search-input" value={draft.search_term} maxLength={100} placeholder="Product, SKU, or category"
        onChange={event => setDraft({ ...draft, search_term: event.target.value })}/></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {warehouseError && <div role="alert" className="notice error">{warehouseError}</div>}
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading inventory report…</div>}
    {report && <>
      <div className="stats statement-stats">
        {[
          ['Products', report.count], ['Low stock', report.low_count], ['Out of stock', report.out_count],
        ].map(([label, value]) => <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
        {report.value !== null && <div className="stat"><div><p>Stock value</p><strong>{money.format(report.value)}</strong></div></div>}
      </div>
      {report.count > 0 && <section className="panel">
        <div className="panel-head"><h2>Stock status by product</h2></div>
        <StockDonut total={report.count} low={report.low_count} out={report.out_count}/>
      </section>}
      <section className="panel">
        <div className="panel-head">
          <div><h2>{report.warehouse}</h2><p>Stock status uses the product’s threshold for the selected warehouse scope.</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}><Download size={16}/> PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['Product', 'Category', 'On hand', 'Low stock threshold', 'Status',
          ...(report.value !== null ? ['Average cost', 'Stock value'] : [])]} empty={!report.rows.length && 'No products match these filters.'}>
          {report.rows.map(row => <tr key={row.id}>
            <td><strong>{row.name}</strong><small className="cell-meta">{row.sku}</small></td>
            <td>{row.category}</td><td>{quantities.format(row.quantity)} {row.unit}</td><td>{quantities.format(row.low_stock)} {row.unit}</td>
            <td><span className={'badge ' + (row.status === 'in_stock' ? 'green' : row.status === 'low' ? 'amber' : '')}>{statuses[row.status]}</span></td>
            {report.value !== null && <><td>{row.unit_cost === null ? '—' : money.format(row.unit_cost)}</td>
              <td>{row.value === null ? '—' : money.format(row.value)}</td></>}
          </tr>)}
        </Table>
        {report.count > 25 && <div className="pager">
          <span>Page {page + 1} of {Math.ceil(report.count / 25)}</span>
          <button className="secondary" disabled={!page || exporting} onClick={() => move(page - 1)}>Previous</button>
          <button className="secondary" disabled={(page + 1) * 25 >= report.count || exporting} onClick={() => move(page + 1)}>Next</button>
        </div>}
      </section>
    </>}
  </>
}
