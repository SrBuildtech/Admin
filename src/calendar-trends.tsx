import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

const groups = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' } as const
type Group = keyof typeof groups
type Filters = { from_date: string; to_date: string; group_period: Group }
type TrendsKind = 'sales' | 'purchase'
const trendReports = {
  sales: { name: 'sales', title: 'Sales trends', documents: 'invoices', documentLabel: 'Invoices', credits: 'credits',
    creditLabel: 'Credit notes', amount: 'net_sales', netLabel: 'Net sales',
    description: 'Compare net sales and GST across periods, including posted credits and reversals.' },
  purchase: { name: 'purchases', title: 'Purchase trends', documents: 'purchases', documentLabel: 'Received purchases', credits: 'returns',
    creditLabel: 'Supplier returns', amount: 'net_purchases', netLabel: 'Net purchases',
    description: 'Track fully received purchases, supplier returns, and reversals across periods.' },
} as const
type TrendSettings = typeof trendReports[TrendsKind]
type Amounts = { reversals: number; gst: number; total: number } &
  Partial<Record<TrendSettings['documents'] | TrendSettings['credits'] | TrendSettings['amount'], number>>
type Period = Amounts & { first_day: string; last_day: string }
type Report = { count: number; rows: Period[]; totals: Amounts }
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})
const chartDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export function CalendarTrends({ access, kind }: { access: Access; kind: TrendsKind }) {
  const { name, title, documents, documentLabel, credits, creditLabel, amount, netLabel, description } = trendReports[kind]
  const rpcName = 'erp_' + kind + '_trends'
  const columns: Column[] = [
    { key: 'first_day', label: 'From date (IST)' }, { key: 'last_day', label: 'Through date (IST)' },
    { key: documents, label: documentLabel }, { key: credits, label: creditLabel }, { key: 'reversals', label: 'Reversals' },
    { key: amount, label: netLabel + ' before GST (INR)' }, { key: 'gst', label: 'GST (INR)' },
    { key: 'total', label: netLabel + ' including GST (INR)' },
  ]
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
    rpc<Report>(rpcName, { ...filters, page_number: page }).then(data => {
      if (current) setReport(data)
    }).catch(err => {
      if (current) setError(errorMessage(err))
    })
    return () => { current = false }
  }, [filters, page, rpcName])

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
      const data = await rpc<Report>(rpcName, { ...filters, output: format })
      const rows: ExportRow[] = [
        ...data.rows, { ...data.totals, first_day: 'Filtered totals', last_day: null },
      ]
      const filename = 'sr-build-tech-' + kind + '-trends-' + filters.group_period + '-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, columns, rows)
      else {
        const pdfRows = rows.map(row => ({
          ...row, [amount]: Number(row[amount]).toFixed(2), gst: Number(row.gst).toFixed(2), total: Number(row.total).toFixed(2),
        }))
        await writeReportPdf(filename,
          groups[filters.group_period] + ' ' + title.toLowerCase() + ' | ' + filters.from_date + ' to ' + filters.to_date, columns, pdfRows)
      }
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return <>
    <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div></div>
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
    {!report && !error && <div role="status" className="panel empty">Loading {title.toLowerCase()}…</div>}
    {report && <>
      <div className="stats statement-stats">
        {[
          [netLabel + ' before GST', money.format(report.totals[amount] ?? 0)], ['GST', money.format(report.totals.gst)],
          [netLabel + ' including GST', money.format(report.totals.total)],
        ].map(([label, value]) => <div className="stat" key={label}><div><p>{label}</p><strong>{value}</strong></div></div>)}
      </div>
      <TrendChart rows={report.rows} amount={amount} title={netLabel + ' before GST on this page'}/>
      <section className="panel">
        <div className="panel-head">
          <div><h2>{groups[filters.group_period]} {name}</h2><p>{filters.from_date} through {filters.to_date} (IST)</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['From', 'Through', documentLabel, creditLabel, 'Reversals', netLabel + ' before GST', 'GST', 'Including GST']}
          empty={!report.rows.length && 'No periods on this page.'}>
          {report.rows.map(row => <tr key={row.first_day}>
            <td>{row.first_day}</td><td>{row.last_day}</td><td>{row[documents]}</td><td>{row[credits]}</td><td>{row.reversals}</td>
            <td>{money.format(row[amount] ?? 0)}</td><td>{money.format(row.gst)}</td><td>{money.format(row.total)}</td>
          </tr>)}
          {report.rows.length > 0 && <tr><th scope="row" colSpan={2}>Filtered totals</th>
            <td>{report.totals[documents]}</td><td>{report.totals[credits]}</td><td>{report.totals.reversals}</td>
            <td><strong>{money.format(report.totals[amount] ?? 0)}</strong></td>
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

function TrendChart({ rows, amount, title }: { rows: Period[]; amount: TrendSettings['amount']; title: string }) {
  const max = Math.max(0, ...rows.map(row => Math.abs(row[amount] ?? 0)))
  if (max === 0) return null
  return <section className="panel">
    <div className="panel-head"><h2>{title}</h2></div>
    <ul className="trend-list calendar-trend-bars">
      {[...rows].reverse().map(row => {
        const value = (row[amount] ?? 0) / max * 50
        return <li key={row.first_day}>
          <time dateTime={row.first_day}>{chartDate.format(new Date(row.first_day + 'T00:00:00Z'))}</time>
          <div className="trend-track" aria-hidden="true">
            <span className={value < 0 ? 'negative' : undefined}
              style={{ left: Math.min(50, 50 + value) + '%', width: Math.abs(value) + '%' }}/>
          </div>
          <strong>{money.format(row[amount] ?? 0)}</strong>
        </li>
      })}
    </ul>
  </section>
}
