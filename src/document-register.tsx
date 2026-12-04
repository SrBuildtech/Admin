import { useEffect, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { type Access, errorMessage, rpc } from './access'
import { Table } from './controls'
import { money } from './trade-model'
import { type Column, type ExportRow, writeReportPdf, writeWorkbook } from './workbook'

type Filters = { from_date: string; to_date: string; document_kind: string; search_term: string }
type AmountKey = 'net_sales' | 'net_purchases' | 'cgst' | 'sgst' | 'igst' | 'gst' | 'goods' | 'round_off' | 'freight' | 'loading' | 'total'
type Amounts = Partial<Record<AmountKey, number>> & { total: number }
type Document = Amounts & { id: string; reference: string; posted_on: string; kind: string;
  customer?: string; vendor?: string; supplier_reference?: string }
type Register = { rows: Document[]; count: number; totals: Amounts & { gst: number } }

type RegisterSettings = {
  name: 'sales' | 'purchase'
  title: string
  description: string
  party: 'customer' | 'vendor'
  partyLabel: string
  kinds: Record<string,string>
  amounts: ReadonlyArray<readonly [AmountKey, string]>
  beforeTax: 'net_sales' | 'net_purchases'
}

const registers: Record<RegisterSettings['name'], RegisterSettings> = {
  sales: {
    name: 'sales', title: 'Sales register', party: 'customer', partyLabel: 'Customer',
    description: 'Review posted invoices, credit notes, reversals, and recorded GST.',
    kinds: { all: 'All documents', invoice: 'Invoice', credit: 'Credit note', reversal: 'Credit note reversal' },
    amounts: [['net_sales', 'Before GST'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['igst', 'IGST'], ['round_off','Round-off'], ['total', 'Including GST']],
    beforeTax: 'net_sales',
  },
  purchase: {
    name: 'purchase', title: 'Purchase register', party: 'vendor', partyLabel: 'Vendor',
    description: 'Review fully received purchases, supplier returns, reversals, and recorded GST.',
    kinds: { all: 'All documents', purchase: 'Received purchase', return: 'Supplier return', reversal: 'Supplier return reversal' },
    amounts: [['goods', 'Goods before GST'], ['freight', 'Freight'], ['loading', 'Loading'], ['gst', 'GST'], ['total', 'Including GST']],
    beforeTax: 'net_purchases',
  },
}

const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function DocumentRegister({ access, register }: { access: Access; register: RegisterSettings['name'] }) {
  const { name, title, description, party, partyLabel, kinds, amounts, beforeTax } = registers[register]
  const rpcName = 'erp_' + name + '_register'
  const includeSupplierReference = register === 'purchase'
  const columns: Column[] = [
    { key: 'posted_on', label: 'Posted date (IST)' }, { key: 'reference', label: 'Reference' },
    { key: 'kind', label: 'Document type' }, { key: party, label: partyLabel },
    ...(includeSupplierReference ? [{ key: 'supplier_reference', label: 'Supplier reference' }] : []),
    ...amounts.map(([key, label]) => ({ key, label: label + ' (INR)' })),
  ]
  const today = dateFormat.format(new Date())
  const [draft, setDraft] = useState<Filters>(() => ({
    from_date: today.slice(0, 8) + '01', to_date: today, document_kind: 'all', search_term: '',
  }))
  const [filters, setFilters] = useState(draft)
  const [page, setPage] = useState(0)
  const [report, setReport] = useState<Register>()
  const [error, setError] = useState('')
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const canExport = access.permissions.includes('reports.export')

  useEffect(() => {
    let current = true
    rpc<Register>(rpcName, { ...filters, page_number: page }).then(data => {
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
      const data = await rpc<Register>(rpcName, { ...filters, output: format })
      const rows: ExportRow[] = [
        ...data.rows.map(row => ({ ...row, kind: kinds[row.kind] })),
        { ...data.totals, reference: 'Filtered totals' },
      ]
      const filename = 'sr-build-tech-' + name + '-register-' + filters.from_date + '-to-' + filters.to_date
      if (format === 'xlsx') await writeWorkbook(filename, columns, rows)
      else {
        const pdfRows = rows.map(row => ({
          ...row, ...Object.fromEntries(amounts.map(([key]) => [key, Number(row[key]).toFixed(2)])),
        }))
        await writeReportPdf(filename, title + ' | ' + filters.from_date + ' to ' + filters.to_date, columns, pdfRows)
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
      <label>Document type<select value={draft.document_kind}
        onChange={event => setDraft({ ...draft, document_kind: event.target.value })}>
        {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Search<input value={draft.search_term} maxLength={100} placeholder={partyLabel + ' or reference'}
        onChange={event => setDraft({ ...draft, search_term: event.target.value })}/></label>
      <button className="primary" disabled={exporting}>Apply filters</button>
    </form>
    {error && <div role="alert" className="notice error">{error}</div>}
    {!report && !error && <div role="status" className="panel empty">Loading {name} register…</div>}
    {report && <>
      <div className="stats statement-stats">
        {([
          ['Before GST', report.totals[beforeTax] ?? 0], ['Total GST', report.totals.gst], ['Including GST', report.totals.total],
        ] as const).map(([label, value]) =>
          <div className="stat" key={label}><div><p>{label}</p><strong>{money.format(value)}</strong></div></div>)}
      </div>
      <section className="panel">
        <div className="panel-head">
          <div><h2>Posted {name} documents</h2><p>{filters.from_date} through {filters.to_date} · {report.count} documents</p></div>
          {canExport && <div className="row-actions">
            <button className="secondary" disabled={exporting} onClick={() => download('xlsx')}><Download size={16}/> Excel</button>
            <button className="secondary" disabled={exporting} onClick={() => download('pdf')}>PDF</button>
          </div>}
        </div>
        {exportError && <div role="alert" className="notice error">{exportError}</div>}
        <Table headers={['Posted date (IST)', 'Document', partyLabel, ...(includeSupplierReference ? ['Supplier reference'] : []), ...amounts.map(([, label]) => label)]}
          empty={!report.rows.length && 'No ' + name + ' documents match these filters.'}>
          {report.rows.map(row => <tr key={row.id}>
            <td>{row.posted_on}</td><td><strong>{row.reference}</strong><small className="cell-meta">{kinds[row.kind]}</small></td>
            <td>{row[party]}</td>{includeSupplierReference && <td>{row.supplier_reference || '—'}</td>}
            {amounts.map(([key]) => <td key={key}>{money.format(row[key] ?? 0)}</td>)}
          </tr>)}
          {report.rows.length > 0 && <tr><th scope="row" colSpan={includeSupplierReference ? 4 : 3}>Filtered totals</th>
            {amounts.map(([key]) => <td key={key}><strong>{money.format(report.totals[key] ?? 0)}</strong></td>)}</tr>}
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
