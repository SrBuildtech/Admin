import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money, quantities } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

type Filters = { from_date: string; to_date: string; search_term: string; sort_by: 'sales' | 'name'; group_by: 'product' | 'category' }
type Amounts = { net_sales: number; gst: number; total: number }
type Row = Amounts & {
  id: string | null; name: string; sku: string | null; category: string; unit: string | null; quantity: number | null
}
type Report = { count: number; rows: Row[]; totals: Amounts; charges?: Amounts; register_total?: Amounts }
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const productColumns: Column[] = [
  { key: 'sku', label: 'SKU' }, { key: 'category', label: 'Current category' },
  { key: 'quantity', label: 'Net quantity' }, { key: 'unit', label: 'Unit' },
]
const salesColumns: Column[] = [
  { key: 'net_sales', label: 'Net sales before GST (INR)' }, { key: 'gst', label: 'GST (INR)' },
  { key: 'total', label: 'Net sales including GST (INR)' },
]

export function ProductSales({ access }: { access: Access }) {
  const today = dateFormat.format(new Date())
  const [draft, setDraft] = useState<Filters>(() => ({
    from_date: today.slice(0, 8) + '01', to_date: today, search_term: '', sort_by: 'sales', group_by: 'product',
  }))
  const [filters, setFilters] = useState(draft)
  const [report, setReport] = useState<Report>()
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const byProduct = filters.group_by === 'product'
  const canExport = access.permissions.includes('reports.export')

  useEffect(() => {
    let current = true
    rpc<Report>('erp_product_sales', { ...filters, page_number: page }).then(data => {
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
      const data = await rpc<Report>('erp_product_sales', { ...filters, output: format })
      const period = { from_date: filters.from_date, to_date: filters.to_date }
      const rows: ExportRow[] = [...data.rows, { ...data.totals, name: 'Filtered line totals' }]
      if (data.charges && data.register_total) {
        rows.push({ ...data.charges, name: 'Invoice-level charges' }, { ...data.register_total, name: 'Sales register total' })
      }
      const columns = [
        { key: 'name', label: byProduct ? 'Product' : 'Current category' },
        ...(byProduct ? productColumns : []), ...salesColumns,
      ]
      const filename = 'sr-build-tech-product-sales-' + filters.group_by + '-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, [
        ...columns, { key: 'from_date', label: 'From date (IST)' }, { key: 'to_date', label: 'Through date (IST)' },
      ], rows.map(row => ({ ...row, ...period })))
      else {
        const pdfRows = rows.map(row => ({
          ...row, net_sales: Number(row.net_sales).toFixed(2), gst: Number(row.gst).toFixed(2), total: Number(row.total).toFixed(2),
        }))
        await writeReportPdf(filename, 'Sales by ' + filters.group_by + ' | ' + filters.from_date + ' to ' + filters.to_date, columns, pdfRows)
      }
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>Product sales</h1><p>Compare net quantities, sales, and GST by product or current category.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>From<input type="date" required max={draft.to_date} value={draft.from_date}
        onChange={event => setDraft({ ...draft, from_date: event.target.value })}/></label>
      <label>Through<input type="date" required min={draft.from_date} max={today} value={draft.to_date}
        onChange={event => setDraft({ ...draft, to_date: event.target.value })}/></label>
      <label>Group by<select aria-label="Group by" value={draft.group_by}
        onChange={event => setDraft({ ...draft, group_by: event.target.value as Filters['group_by'] })}>
        <option value="product">Product</option><option value="category">Category</option>
      </select></label>
      <label>Sort by<select aria-label="Sort by" value={draft.sort_by}
        onChange={event => setDraft({ ...draft, sort_by: event.target.value as Filters['sort_by'] })}>
        <option value="sales">Highest net sales</option><option value="name">Name</option>
      </select></label>
      <label>Search<input value={draft.search_term} maxLength={100} placeholder={draft.group_by === 'product' ? 'Product, SKU, or category' : 'Category name'}
        onChange={event => setDraft({ ...draft, search_term: event.target.value })}/></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading product sales…</div>}
    {report && <>
      <div className="stats statement-stats">
        {[
          ['Line sales before GST', money.format(report.totals.net_sales)], ['GST', money.format(report.totals.gst)],
          ['Line sales including GST', money.format(report.totals.total)],
        ].map(([label, value]) => <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head">
          <div><h2>Sales by {filters.group_by}</h2><p>{filters.from_date} through {filters.to_date} (IST) · {report.count} {byProduct ? 'product lines' : 'categories'}</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={[byProduct ? 'Product' : 'Current category', ...(byProduct ? ['Current category', 'Net quantity'] : []),
          'Net sales before GST', 'GST', 'Including GST']} empty={!report.rows.length && 'No sales lines match these filters.'}>
          {report.rows.map(row => <tr key={(row.id ?? 'uncategorised') + ':' + (row.unit ?? '')}>
            <td><strong>{row.name}</strong>{row.sku && <small className="cell-meta">{row.sku}</small>}</td>
            {byProduct && <><td>{row.category}</td><td>{quantities.format(row.quantity ?? 0)} {row.unit}</td></>}
            <td>{money.format(row.net_sales)}</td><td>{money.format(row.gst)}</td><td>{money.format(row.total)}</td>
          </tr>)}
          {report.rows.length > 0 && <tr><th scope="row" colSpan={byProduct ? 3 : 1}>Filtered line totals</th>
            <td><strong>{money.format(report.totals.net_sales)}</strong></td>
            <td>{money.format(report.totals.gst)}</td><td>{money.format(report.totals.total)}</td></tr>}
        </Table>
        {report.charges && report.register_total && report.count > 0 && <div className="panel-head">
          <div><h3>Invoice-level charges</h3><p>{money.format(report.charges.total)} including GST</p></div>
          <div><h3>Sales register total</h3><p>{money.format(report.register_total.total)} including GST</p></div>
        </div>}
        {report.count > 25 && <div className="pager">
          <span>Page {page + 1} of {Math.ceil(report.count / 25)}</span>
          <button className="secondary" disabled={!page || exporting} onClick={() => move(page - 1)}>Previous</button>
          <button className="secondary" disabled={(page + 1) * 25 >= report.count || exporting} onClick={() => move(page + 1)}>Next</button>
        </div>}
      </section>
    </>}
  </>
}
