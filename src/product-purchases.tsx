import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money, quantities } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

type Filters = { from_date: string; to_date: string; search_term: string; sort_by: 'cost' | 'name' }
type Amounts = { goods: number; gst: number; total: number }
type Product = Amounts & {
  id: string; name: string; sku: string; category: string | null; unit: string
  received: number; returned: number; net_quantity: number
}
type Report = { count: number; rows: Product[]; totals: Amounts }
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const columns: Column[] = [
  { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'category', label: 'Category' },
  { key: 'unit', label: 'Unit' }, { key: 'received', label: 'Received' }, { key: 'returned', label: 'Net returned' },
  { key: 'net_quantity', label: 'Net quantity' }, { key: 'goods', label: 'Goods before GST (INR)' },
  { key: 'gst', label: 'GST (INR)' }, { key: 'total', label: 'Goods including GST (INR)' },
]

export function ProductPurchases({ access }: { access: Access }) {
  const today = dateFormat.format(new Date())
  const [draft, setDraft] = useState<Filters>(() => ({
    from_date: today.slice(0, 8) + '01', to_date: today, search_term: '', sort_by: 'cost',
  }))
  const [filters, setFilters] = useState(draft)
  const [report, setReport] = useState<Report>()
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const canExport = access.permissions.includes('reports.export')

  useEffect(() => {
    let current = true
    rpc<Report>('erp_product_purchases', { ...filters, page_number: page }).then(data => {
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
      const data = await rpc<Report>('erp_product_purchases', { ...filters, output: format })
      const period = { from_date: filters.from_date, to_date: filters.to_date }
      const rows: ExportRow[] = [
        ...data.rows.map(row => ({ ...row, ...period })),
        { ...data.totals, ...period, name: 'Filtered totals' },
      ]
      const filename = 'sr-build-tech-product-purchases-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, [
        ...columns, { key: 'from_date', label: 'From date (IST)' }, { key: 'to_date', label: 'Through date (IST)' },
      ], rows)
      else {
        const pdfRows = rows.map(row => ({
          ...row, goods: Number(row.goods).toFixed(2), gst: Number(row.gst).toFixed(2), total: Number(row.total).toFixed(2),
        }))
        await writeReportPdf(filename, 'Product purchases | ' + filters.from_date + ' to ' + filters.to_date, columns, pdfRows)
      }
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>Product purchases</h1><p>Compare received goods, net quantities, and GST by product.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>From<input type="date" required max={draft.to_date} value={draft.from_date}
        onChange={event => setDraft({ ...draft, from_date: event.target.value })}/></label>
      <label>Through<input type="date" required min={draft.from_date} max={today} value={draft.to_date}
        onChange={event => setDraft({ ...draft, to_date: event.target.value })}/></label>
      <label>Sort by<select aria-label="Sort by" value={draft.sort_by}
        onChange={event => setDraft({ ...draft, sort_by: event.target.value as Filters['sort_by'] })}>
        <option value="cost">Highest goods cost</option><option value="name">Product name</option>
      </select></label>
      <label>Search<input value={draft.search_term} maxLength={100} placeholder="Product, SKU, or category"
        onChange={event => setDraft({ ...draft, search_term: event.target.value })}/></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading product purchases…</div>}
    {report && <>
      <div className="stats statement-stats">
        {[
          ['Goods before GST', money.format(report.totals.goods)], ['GST', money.format(report.totals.gst)],
          ['Goods including GST', money.format(report.totals.total)],
        ].map(([label, value]) => <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head">
          <div><h2>Purchases by product</h2><p>{filters.from_date} through {filters.to_date} (IST) · {report.count} product lines</p><p>Freight and loading appear in the Purchase register.</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['Product', 'Category', 'Unit', 'Received', 'Net returned', 'Net quantity', 'Goods before GST', 'GST', 'Including GST']}
          empty={!report.rows.length && 'No product purchases match these filters.'}>
          {report.rows.map(row => <tr key={row.id + ':' + row.unit}>
            <td><strong>{row.name}</strong><small className="cell-meta">{row.sku}</small></td><td>{row.category ?? '—'}</td>
            <td>{row.unit}</td><td>{quantities.format(row.received)}</td><td>{quantities.format(row.returned)}</td>
            <td><strong>{quantities.format(row.net_quantity)}</strong></td>
            <td>{money.format(row.goods)}</td><td>{money.format(row.gst)}</td><td>{money.format(row.total)}</td>
          </tr>)}
          {report.rows.length > 0 && <tr><th scope="row" colSpan={6}>Filtered totals</th>
            <td><strong>{money.format(report.totals.goods)}</strong></td>
            <td>{money.format(report.totals.gst)}</td><td>{money.format(report.totals.total)}</td></tr>}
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
