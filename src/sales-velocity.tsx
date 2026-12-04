import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { SearchableSelect, Table } from './controls'
import { useWarehouses } from './fulfil-fields'
import { quantities } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

const bands = { fast: 'Fast-moving', slow: 'Slow-moving', none: 'No sales' } as const
type Band = keyof typeof bands
type Filters = {
  from_date: string; to_date: string; warehouse_key: string | null; fast_days: number
  movement_band: 'all' | Band; search_term: string
}
type Row = {
  id: string; name: string; sku: string; category: string | null; unit: string; sold: number
  selling_days: number; last_sale: string | null; on_hand: number; band: Band
}
type Report = Record<Band, number> & { warehouse: string; count: number; rows: Row[] }
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const columns: Column[] = [
  { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'category', label: 'Category' },
  { key: 'band', label: 'Sales frequency' }, { key: 'sold', label: 'Gross sold' }, { key: 'unit', label: 'Unit' },
  { key: 'selling_days', label: 'Selling days' }, { key: 'last_sale', label: 'Last sold in period (IST)' },
  { key: 'on_hand', label: 'Current stock' },
]

export function SalesVelocity({ access }: { access: Access }) {
  const today = dateFormat.format(new Date())
  const [draft, setDraft] = useState<Filters>(() => ({
    from_date: new Date(Date.parse(today) - 29 * 86_400_000).toISOString().slice(0, 10), to_date: today,
    warehouse_key: null, fast_days: 5, movement_band: 'all', search_term: '',
  }))
  const [filters, setFilters] = useState(draft)
  const [report, setReport] = useState<Report>()
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const { locations, error: warehouseError } = useWarehouses(true)
  const canExport = access.permissions.includes('inventory.export')

  useEffect(() => {
    let current = true
    rpc<Report>('erp_sales_velocity', { ...filters, page_number: page }).then(data => {
      if (current) setReport(data)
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
      const data = await rpc<Report>('erp_sales_velocity', { ...filters, output: format })
      const rows: ExportRow[] = data.rows.map(row => ({
        ...row, band: bands[row.band], warehouse: data.warehouse, from_date: filters.from_date,
        to_date: filters.to_date, fast_days: filters.fast_days,
      }))
      const filename = 'sr-build-tech-stock-sales-activity-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, [
        { key: 'warehouse', label: 'Warehouse' }, { key: 'from_date', label: 'From date (IST)' },
        { key: 'to_date', label: 'Through date (IST)' }, { key: 'fast_days', label: 'Fast-moving threshold (days)' },
        ...columns,
      ], rows)
      else await writeReportPdf(filename,
        'Stock sales activity | ' + data.warehouse + ' | ' + filters.from_date + ' to ' + filters.to_date
        + ' | Fast-moving from ' + filters.fast_days + ' selling days', columns, rows)
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>Stock sales activity</h1><p>Compare sales frequency with current stock. Gross sold uses posted sales quantities before returns.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>From<input type="date" required max={draft.to_date} value={draft.from_date}
        onChange={event => setDraft({ ...draft, from_date: event.target.value })}/></label>
      <label>Through<input type="date" required min={draft.from_date} max={today} value={draft.to_date}
        onChange={event => setDraft({ ...draft, to_date: event.target.value })}/></label>
      <label>Warehouse<SearchableSelect aria-label="Warehouse" value={draft.warehouse_key ?? ''} disabled={Boolean(warehouseError)}
        onChange={event => setDraft({ ...draft, warehouse_key: event.target.value || null })}>
        <option value="">All warehouses</option>
        {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
      </SearchableSelect></label>
      <label>Fast-moving from (selling days)<input type="number" min={1} max={366} step={1} required value={draft.fast_days || ''}
        onChange={event => setDraft({ ...draft, fast_days: Number(event.target.value) })}/></label>
      <label>Sales frequency<SearchableSelect aria-label="Sales frequency" value={draft.movement_band}
        onChange={event => setDraft({ ...draft, movement_band: event.target.value as Filters['movement_band'] })}>
        <option value="all">All products</option>
        {Object.entries(bands).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </SearchableSelect></label>
      <label>Search<input value={draft.search_term} maxLength={100} placeholder="Product, SKU, or category"
        onChange={event => setDraft({ ...draft, search_term: event.target.value })}/></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {warehouseError && <div role="alert" className="notice error">{warehouseError}</div>}
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading stock sales activity…</div>}
    {report && <>
      <div className="stats statement-stats">
        {(Object.keys(bands) as Band[]).map(band =>
          <div className="stat" key={band}><div><p>{bands[band]}</p><strong>{report[band]}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head">
          <div><h2>{report.warehouse}</h2>
            <p>{filters.from_date} through {filters.to_date} · Fast-moving from {filters.fast_days} selling {filters.fast_days === 1 ? 'day' : 'days'} (IST)</p>
          </div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['Product', 'Category', 'Sales frequency', 'Gross sold', 'Selling days', 'Last sold in period (IST)', 'Current stock']}
          empty={!report.rows.length && 'No products match these filters.'}>
          {report.rows.map(row => <tr key={row.id}>
            <td><strong>{row.name}</strong><small className="cell-meta">{row.sku}</small></td>
            <td>{row.category ?? '—'}</td>
            <td><span className={'badge ' + (row.band === 'fast' ? 'green' : row.band === 'slow' ? 'amber' : '')}>{bands[row.band]}</span></td>
            <td>{quantities.format(row.sold)} {row.unit}</td><td>{row.selling_days}</td><td>{row.last_sale ?? '—'}</td>
            <td>{quantities.format(row.on_hand)} {row.unit}</td>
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
