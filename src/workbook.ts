import { rpc } from './access'

export type RecordValue = string | number | boolean | null
export type ExportRow = Record<string, RecordValue>
export type Column = { key: string; label: string }

export async function readExportPages<T extends { id: string }>(readPage: (page: number) => Promise<T[]>) {
  const pageSize = 25
  const records = new Map<string,T>()
  for (let page = 0; ; page++) {
    const rows = await readPage(page)
    const previousSize = records.size
    for (const row of rows.slice(0,pageSize)) records.set(row.id,row)
    if (rows.length <= pageSize) return [...records.values()]
    if (records.size === previousSize) throw new Error('Could not finish reading all records. Please retry the export.')
  }
}

export async function workbookRecordCode(dataset: string, id: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dataset+':'+id))
  return 'SR-'+Array.from(new Uint8Array(hash,0,12),byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase()
}

export async function writeWorkbook(filename: string, columns: Column[], rows: ExportRow[], title?: string) {
  const { default: write } = await import('write-excel-file/browser')
  const header = columns.map(column => ({ value: column.label, fontWeight: 'bold' as const, backgroundColor: '#E9F4EE', color: '#163E2D' }))
  const data = rows.map(row => columns.map(column => row[column.key] ?? null))
  const sheet = { sheet:'Data', data:[header,...data], stickyRowsCount:1,
    columns:columns.map(column=>({width:Math.max(18,column.label.length+4)})) }
  if (filename.endsWith('-template')) {
    await write(sheet.data,sheet).toFile(filename+'.xlsx')
    return
  }
  const identity = await rpc<{firm:string;gstin:string;exported_by:string}>('erp_export_identity')
  const timestamp = new Intl.DateTimeFormat('en-IN',{ dateStyle:'medium',timeStyle:'medium',timeZone:'Asia/Kolkata' })
    .format(new Date())
  const description = title ?? filename.replace(/^sr-build-tech[-_]?/i,'').replace(/[-_]+/g,' ').replace(/^./,char=>char.toUpperCase())
  await write([sheet,{sheet:'Export details',columns:[{width:24},{width:65}],data:[
    ['Firm name',identity.firm],['GSTIN',identity.gstin || 'Not configured'],['Exported by',identity.exported_by],
    ['Exported on (IST)',timestamp],['Data',description],['Rows',rows.length],
    ['Workbook ID','SRBT-'+crypto.randomUUID()],
  ]}]).toFile(filename+'.xlsx')
}

export function writeCsv(filename: string, columns: Column[], rows: ExportRow[]) {
  function cell(value: RecordValue) {
    let text = String(value ?? '')
    // Keep untrusted text literal when spreadsheet applications open the CSV.
    if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@]/u.test(text)) text = "'" + text
    return '"' + text.replaceAll('"','""') + '"'
  }
  const lines = [columns.map(column => cell(column.label)), ...rows.map(row => columns.map(column => cell(row[column.key] ?? null)))]
  const url = URL.createObjectURL(new Blob(['\uFEFF', lines.map(line=>line.join(',')).join('\r\n')],{ type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function writeReportPdf(filename: string, title: string, columns: Column[], rows: ExportRow[]) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation:'landscape', format:'a4' })
  doc.setFontSize(18)
  const titleLines=doc.splitTextToSize(title,doc.internal.pageSize.getWidth()-28) as string[]
  doc.text(titleLines,14,17)
  autoTable(doc,{
    startY:17+titleLines.length*7,
    head:[columns.map(column=>column.label)],
    body:rows.map(row=>columns.map(column=>String(row[column.key] ?? ''))),
    headStyles:{ fillColor:[22,62,45] },
    styles:{ fontSize:9, overflow:'linebreak' },
  })
  doc.save(filename + '.pdf')
}
