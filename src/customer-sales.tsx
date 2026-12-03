import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

const statuses = { new: 'New', returning: 'Returning', inactive: 'Inactive', none: 'No invoice yet' } as const
type Status = keyof typeof statuses
type Filters = {
  from_date: string; to_date: string; customer_status: 'all' | Status; search_term: string
  sort_by: 'sales' | 'name' | 'recent'
}
type Amounts = { invoices: number; net_sales: number; gst: number; total: number }
type Customer = Amounts & { id: string; name: string; status: Status; first_invoice: string | null; last_invoice: string | null }
type Report = {
  count: number; rows: Customer[]
  totals: Amounts & { new_count: number; returning_count: number; inactive_count: number }
}
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const columns: Column[] = [
  { key: 'name', label: 'Customer' }, { key: 'status', label: 'Status' },
  { key: 'first_invoice', label: 'First invoice (IST)' }, { key: 'last_invoice', label: 'Last invoice (IST)' },
  { key: 'invoices', label: 'Invoices in period' }, { key: 'net_sales', label: 'Net sales before GST (INR)' },
  { key: 'gst', label: 'GST (INR)' }, { key: 'total', label: 'Net sales including GST (INR)' },
]

export function CustomerSales({ access }: { access: Access }) {
  const today = dateFormat.format(new Date())
  const [draft, setDraft] = useState<Filters>(() => ({
    from_date: today.slice(0, 8) + '01', to_date: today,
    customer_status: 'all', search_term: '', sort_by: 'sales',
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
    rpc<Report>('erp_customer_sales', { ...filters, page_number: page }).then(data => {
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
      const data = await rpc<Report>('erp_customer_sales', { ...filters, output: format })
      const period = { from_date: filters.from_date, to_date: filters.to_date }
      const rows: ExportRow[] = [
        ...data.rows.map(row => ({ ...row, ...period, status: statuses[row.status] })),
        { ...data.totals, ...period, name: 'Filtered totals' },
      ]
      const filename = 'sr-build-tech-customer-sales-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, [
        ...columns, { key: 'from_date', label: 'From date (IST)' }, { key: 'to_date', label: 'Through date (IST)' },
      ], rows)
      else {
        const pdfRows = rows.map(row => ({
          ...row, net_sales: Number(row.net_sales).toFixed(2), gst: Number(row.gst).toFixed(2), total: Number(row.total).toFixed(2),
        }))
        await writeReportPdf(filename, 'Customer sales | ' + filters.from_date + ' to ' + filters.to_date, columns, pdfRows)
      }
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>Customer sales</h1><p>Compare customer purchases and net sales for the selected period.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>From<input type="date" required max={draft.to_date} value={draft.from_date}
        onChange={event => setDraft({ ...draft, from_date: event.target.value })}/></label>
      <label>Through<input type="date" required min={draft.from_date} max={today} value={draft.to_date}
        onChange={event => setDraft({ ...draft, to_date: event.target.value })}/></label>
      <label>Customer status<select aria-label="Customer status" value={draft.customer_status}
        onChange={event => setDraft({ ...draft, customer_status: event.target.value as Filters['customer_status'] })}>
        <option value="all">All customers</option>
        {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Sort by<select aria-label="Sort by" value={draft.sort_by}
        onChange={event => setDraft({ ...draft, sort_by: event.target.value as Filters['sort_by'] })}>
        <option value="sales">Highest net sales</option><option value="name">Customer name</option><option value="recent">Latest invoice</option>
      </select></label>
      <label>Search<input value={draft.search_term} maxLength={100} placeholder="Customer name"
        onChange={event => setDraft({ ...draft, search_term: event.target.value })}/></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading customer sales…</div>}
    {report && <>
      <div className="stats statement-stats">
        {[
          ['New customers', report.totals.new_count], ['Returning customers', report.totals.returning_count],
          ['Inactive customers', report.totals.inactive_count], ['Net sales before GST', money.format(report.totals.net_sales)],
        ].map(([label, value]) => <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head">
          <div><h2>Sales by customer</h2><p>{filters.from_date} through {filters.to_date} (IST) · {report.count} customers</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['Customer', 'Status', 'First invoice', 'Last invoice', 'Invoices in period', 'Net sales before GST', 'GST', 'Including GST']}
          empty={!report.rows.length && 'No customers match these filters.'}>
          {report.rows.map(row => <tr key={row.id}>
            <td><strong>{row.name}</strong></td>
            <td><span className={'badge ' + (row.status === 'new' || row.status === 'returning' ? 'green' : '')}>{statuses[row.status]}</span></td>
            <td>{row.first_invoice ?? '—'}</td><td>{row.last_invoice ?? '—'}</td><td>{row.invoices}</td>
            <td>{money.format(row.net_sales)}</td><td>{money.format(row.gst)}</td><td>{money.format(row.total)}</td>
          </tr>)}
          {report.rows.length > 0 && <tr><th scope="row" colSpan={4}>Filtered totals</th><td>{report.totals.invoices}</td>
            <td><strong>{money.format(report.totals.net_sales)}</strong></td>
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
