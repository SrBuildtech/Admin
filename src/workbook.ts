export type RecordValue = string | number | boolean | null
export type ExportRow = Record<string, RecordValue>
export type Column = { key: string; label: string }

export async function writeWorkbook(filename: string, columns: Column[], rows: ExportRow[]) {
  const { default: write } = await import('write-excel-file/browser')
  const header = columns.map(column => ({ value: column.label, fontWeight: 'bold' as const, backgroundColor: '#E9F4EE', color: '#163E2D' }))
  const data = rows.map(row => columns.map(column => row[column.key] ?? null))
  await write([header, ...data], { stickyRowsCount: 1, columns: columns.map(column => ({ width: Math.max(18,column.label.length+4) })) })
    .toFile(filename + '.xlsx')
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
