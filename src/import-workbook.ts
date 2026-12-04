import type { Access } from './access'
import type { ExportRow } from './workbook'

export const imports = {
  categories: { module:'inventory', label:'Categories', fields:'name', required:'name', optional:{} },
  inventory: { module:'inventory', label:'Products', fields:'sku name category hsn_sac unit fractional low_stock sale_rate gst_rate max_discount opening_quantity opening_cost warehouse',
    required:'sku name unit sale_rate gst_rate', optional:{ fractional:'false',max_discount:'0' } },
  customers: { module:'customers', label:'Customers', fields:'name phone address gstin', required:'name', optional:{} },
  vendors: { module:'vendors', label:'Vendors', fields:'name contact_person phone email address gstin supplied_skus', required:'name', optional:{} },
  opening_stock: { module:'inventory', label:'Opening stock', fields:'sku quantity rate warehouse', required:'sku quantity rate', optional:{} },
  purchase_history: { module:'purchases', label:'Historical purchase lines', fields:'vendor reference invoice_date sku quantity rate gst freight_loading',
    required:'vendor reference invoice_date sku quantity rate', optional:{ gst:'0',freight_loading:'0' } },
  opening_receivables: { module:'payments', label:'Opening customer balances', fields:'customer reference as_of amount due_on',
    required:'customer reference as_of amount', optional:{} },
  opening_payables: { module:'payments', label:'Opening vendor balances', fields:'vendor reference as_of amount due_on',
    required:'vendor reference as_of amount', optional:{} },
  staff: { module:'hr', label:'Staff', fields:'code name designation phone alternate_phone email address emergency_contact joined_on',
    required:'code name joined_on', optional:{} },
} as const

export type ImportKey = keyof typeof imports
export const importKeys = Object.keys(imports) as ImportKey[]

export function canImport(access: Access, key: ImportKey) {
  const { module } = imports[key]
  const can = (permission: string) => access.permissions.includes(permission)
  if (!can('excel.view') || !can('excel.create') || !can(module+'.view')) return false
  if (module==='payments') return can('payments.manage_payments')
  if (key==='purchase_history') return can('purchases.create') && can('purchases.view_purchase_prices')
  if (key==='opening_stock') return can('inventory.edit') && can('inventory.view_purchase_prices')
  return can(module+'.create')
}

const specialHeadings: Record<string,string> = {
  sku:'SKU', hsn_sac:'HSN / SAC', gstin:'GSTIN', gst:'GST', gst_rate:'GST rate (%)', party:'Contact',
  joined_on:'Joining date', created_at:'Created at', opening_quantity:'Opening quantity', opening_cost:'Opening unit cost',
}
export const fieldLabel = (key: string) => specialHeadings[key] ?? key.replaceAll('_',' ').replace(/^./,char=>char.toUpperCase())
export function importFieldLabel(dataset: ImportKey, key: string) {
  if (key==='name') return ({
    inventory:'Product name', categories:'Category name', customers:'Customer name', vendors:'Firm name', staff:'Employee name',
  } as Partial<Record<ImportKey,string>>)[dataset] ?? fieldLabel(key)
  if (key==='rate' && dataset==='opening_stock') return 'Opening unit cost'
  if (key==='quantity' && dataset==='opening_stock') return 'Opening quantity'
  return fieldLabel(key)
}

const commonAliases: Record<string,string[]> = {
  sku:['item code','product code','stock code'], phone:['mobile','phone number','mobile number','contact number'],
  address:['billing address','registered address'], gstin:['gst number','gstin number','gst no','gst registration number'],
  hsn_sac:['hsn','sac','hsn code','sac code','hsn sac code'], unit:['stock unit','uom','unit of measure'],
  gst_rate:['gst %','gst percentage','tax rate'], sale_rate:['selling rate','selling price','sale price'],
  low_stock:['reorder level','low stock threshold'], fractional:['allow fractional quantities'],
  max_discount:['max discount %','maximum discount','maximum discount %'], category:['category name','product category'],
  opening_quantity:['opening stock','opening stock quantity','stock quantity','opening qty'],
  opening_cost:['opening cost','opening cost per unit','unit cost','average cost','cost price'],
  quantity:['qty'], warehouse:['warehouse name','stock location'], rate:['unit rate','unit price'],
  reference:['invoice number','invoice no','bill number','vendor reference','legacy reference'],
  invoice_date:['bill date','purchase date'], customer:['customer name'], vendor:['vendor name','supplier','supplier name'],
  as_of:['cutover date','balance date','as of date'], amount:['opening balance','outstanding amount','unpaid amount'],
  due_on:['due date'], code:['employee code','staff code','employee id'], joined_on:['joining date','date of joining'],
  alternate_phone:['alternate mobile','alternate contact number'], email:['email address'],
  freight_loading:['freight and loading','freight plus loading'],
}

const datasetAliases: Partial<Record<ImportKey,Record<string,string[]>>> = {
  inventory:{ name:['item name','material name'], opening_quantity:['stock','on hand'] },
  customers:{ name:['business name','company name','contact name'] },
  vendors:{ name:['vendor name','supplier name','business name','company name'], contact_person:['contact name'], supplied_skus:['skus','vendor skus'] },
  staff:{ name:['staff name','full name'] },
  opening_stock:{ quantity:commonAliases.opening_quantity, rate:commonAliases.opening_cost },
}

type Cell = string | number | boolean | Date | null
export type ImportBatch = {
  rows: ExportRow[]
  numbers: number[]
  mapped: { header: string; field: string }[]
  ignored: string[]
}
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'')
const blank = (cell: Cell | undefined) => cell == null || (typeof cell==='string' && !cell.trim())

export function mapImportSheet(dataset: ImportKey, sheet: Cell[][]): ImportBatch {
  const source = imports[dataset]
  const known = new Map<string,string>()
  for (const field of source.fields.split(' ')) {
    for (const name of [field, importFieldLabel(dataset,field), ...(commonAliases[field] ?? []), ...(datasetAliases[dataset]?.[field] ?? [])]) {
      known.set(normalize(name),field)
    }
  }

  const columns = new Map<string,number>()
  const mapped: ImportBatch['mapped'] = []
  const ignored: string[] = []
  const [header = [], ...records] = sheet
  header.forEach((value,index) => {
    const heading = String(value ?? '').trim()
    if (!heading) return
    const field = known.get(normalize(heading))
    if (!field) { ignored.push(heading); return }
    const previous = columns.get(field)
    if (previous!==undefined) {
      throw new Error('Columns “'+header[previous]+'” and “'+heading+'” both match '+importFieldLabel(dataset,field)+'. Keep one.')
    }
    columns.set(field,index)
    mapped.push({header:heading,field})
  })
  const missing = source.required.split(' ').filter(key => !columns.has(key))
  if (missing.length) throw new Error('Missing columns: '+missing.map(key=>importFieldLabel(dataset,key)).join(', '))

  const rows: ExportRow[] = []
  const numbers: number[] = []
  records.forEach((row,index) => {
    if (row.every(blank)) return
    if (row.some((cell,column)=>!blank(cell) && blank(header[column]))) {
      throw new Error('Workbook row '+(index+2)+' contains data under a blank column heading.')
    }
    if ([...columns.values()].every(column=>blank(row[column]))) return
    if (rows.length>=200) throw new Error('Import up to 200 data rows per workbook.')
    const entry: ExportRow = { ...source.optional }
    for (const [field,column] of columns) {
      const value = row[column]
      if (value instanceof Date) entry[field] = value.toISOString().slice(0,10)
      else if (!blank(value)) entry[field] = String(value).trim()
      else if (!(field in entry)) entry[field] = null
    }
    rows.push(entry)
    numbers.push(index+2)
  })
  if (!rows.length) throw new Error('Add at least one data row under the column headings.')
  return { rows,numbers,mapped,ignored }
}
