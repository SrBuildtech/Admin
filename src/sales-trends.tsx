import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

const groups = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' } as const
type Group = keyof typeof groups
type Filters = { from_date: string; to_date: string; group_period: Group }
type Amounts = { invoices: number; credits: number; reversals: number; net_sales: number; gst: number; total: number }
type Period = Amounts & { first_day: string; last_day: string }
type Report = { count: number; rows: Period[]; totals: Amounts }
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const columns: Column[] = [
  { key: 'first_day', label: 'From date (IST)' }, { key: 'last_day', label: 'Through date (IST)' },
  { key: 'invoices', label: 'Invoices' }, { key: 'credits', label: 'Credit notes' }, { key: 'reversals', label: 'Reversals' },
  { key: 'net_sales', label: 'Net sales before GST (INR)' }, { key: 'gst', label: 'GST (INR)' },
  { key: 'total', label: 'Net sales including GST (INR)' },
]
const chartDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export function SalesTrends({ access }: { access: Access }) {
  const today = dateFormat.format(new Date())
  const [draft, setDraft] = useState<Filters>(() => ({
    from_date: today.slice(0, 8) + '01', to_date: today, group_period: 'day',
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
    rpc<Report>('erp_sales_trends', { ...filters, page_number: page }).then(data => {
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
    setFilters({ ...draft })
  }

  function move(next: number) {
    setReport(undefined)
    setPage(next)
  }

  async function download(format: 'xlsx' | 'pdf') {
    setExporting(true)
    setExportError('')
    try {
      const data = await rpc<Report>('erp_sales_trends', { ...filters, output: format })
      const rows: ExportRow[] = [
        ...data.rows, { ...data.totals, first_day: 'Filtered totals', last_day: null },
      ]
      const filename = 'sr-build-tech-sales-trends-' + filters.group_period + '-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, columns, rows)
      else {
        const pdfRows = rows.map(row => ({
          ...row, net_sales: Number(row.net_sales).toFixed(2), gst: Number(row.gst).toFixed(2), total: Number(row.total).toFixed(2),
        }))
        await writeReportPdf(filename,
          groups[filters.group_period] + ' sales trends | ' + filters.from_date + ' to ' + filters.to_date, columns, pdfRows)
      }
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>Sales trends</h1><p>Compare net sales and GST across periods, including posted credits and reversals.</p></div></div>
    <form className="panel finance-filter" onSubmit={apply}>
      <label>From<input type="date" required max={draft.to_date} value={draft.from_date}
        onChange={event => setDraft({ ...draft, from_date: event.target.value })}/></label>
      <label>Through<input type="date" required min={draft.from_date} max={today} value={draft.to_date}
        onChange={event => setDraft({ ...draft, to_date: event.target.value })}/></label>
      <label>Group by<select aria-label="Group by" value={draft.group_period}
        onChange={event => setDraft({ ...draft, group_period: event.target.value as Group })}>
        {Object.entries(groups).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading sales trends…</div>}
    {report && <>
      <div className="stats statement-stats">
        {[
          ['Net sales before GST', money.format(report.totals.net_sales)], ['GST', money.format(report.totals.gst)],
          ['Net sales including GST', money.format(report.totals.total)],
        ].map(([label, value]) => <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
      </div>
      <SalesChart rows={report.rows}/>
      <section className="panel">
        <div className="panel-head">
          <div><h2>{groups[filters.group_period]} sales</h2><p>{filters.from_date} through {filters.to_date} (IST)</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['From', 'Through', 'Invoices', 'Credit notes', 'Reversals', 'Net sales before GST', 'GST', 'Including GST']}
          empty={!report.rows.length && 'No periods on this page.'}>
          {report.rows.map(row => <tr key={row.first_day}>
            <td>{row.first_day}</td><td>{row.last_day}</td><td>{row.invoices}</td><td>{row.credits}</td><td>{row.reversals}</td>
            <td>{money.format(row.net_sales)}</td><td>{money.format(row.gst)}</td><td>{money.format(row.total)}</td>
          </tr>)}
          {report.rows.length > 0 && <tr><th scope="row" colSpan={2}>Filtered totals</th>
            <td>{report.totals.invoices}</td><td>{report.totals.credits}</td><td>{report.totals.reversals}</td>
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

function SalesChart({ rows }: { rows: Period[] }) {
  if (!rows.some(row => row.net_sales !== 0)) return null
  const max = Math.max(...rows.map(row => Math.abs(row.net_sales)))
  return <section className="panel">
    <div className="panel-head"><h2>Net sales before GST on this page</h2></div>
    <ul className="trend-list sales-trend-bars">
      {[...rows].reverse().map(row => {
        const value = row.net_sales / max * 50
        return <li key={row.first_day}>
          <time dateTime={row.first_day}>{chartDate.format(new Date(row.first_day + 'T00:00:00Z'))}</time>
          <div className="trend-track" aria-hidden="true">
            <span className={value < 0 ? 'negative' : undefined}
              style={{ left: Math.min(50, 50 + value) + '%', width: Math.abs(value) + '%' }}/>
          </div>
          <strong>{money.format(row.net_sales)}</strong>
        </li>
      })}
    </ul>
  </section>
}
