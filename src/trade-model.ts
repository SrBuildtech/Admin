import type { Supplier } from './billing'

export type TradeTab = 'inventory' | 'customers' | 'vendors' | 'purchases' | 'sales'
export type Product = {
  id: string; name: string; sku: string; category_id?: string; unit: string; fractional: boolean
  stock: number; low_stock: number; sale_rate: number; gst_rate: number; max_discount: number; average_cost?: number; hsn_sac?: string
}
export type Contact = { id: string; name: string; phone: string; contact_person?: string; email?: string; supplied_skus?: string; address?: string; gstin: string }
export type Category = { id: string; name: string }
export type DocumentRow = { id: string; number: number; invoice_ref?: string; party: string; created_at: string; status?: string; vendor_reference?: string; total?: number }
export type PurchaseLine = { id: string; name: string; unit: string; fractional: boolean; quantity: number; received: number; rate?: number; gst_rate?: number; tax?: number; cgst?: number | null; taxable_amount?: number }
export type InvoiceLine = { id: string; product_name: string; unit: string; quantity: number; rate: number; discount: number; taxable_amount: number; gst_rate: number; hsn_sac?:string; cgst: number; sgst: number; igst: number }
export type Purchase = DocumentRow & { subtotal?: number; gst?: number; gst_mode?: 'split' | 'utgst' | 'igst' | null; freight?: number; loading?: number; lines: PurchaseLine[] }
export type Invoice = DocumentRow & { customer_snapshot: Contact; supplier_snapshot?:Supplier | null; supplier_state: string; supply_state: string; taxable_amount: number; discount: number; charges: number; round_off?: number; cgst: number; sgst: number; igst: number; total: number; lines: InvoiceLine[] }
export type Movements = { name: string; unit: string; stock: number; fractional: boolean; lines: { id: number; source: string; quantity: number; created_at: string }[] }
export type DraftLine = { key: string; product?: Product; quantity: string; rate: string; gst: string; discount: string; appliedGst?: string }

export const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
export const quantities = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 })
export const formatDate = (value: string) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
export function documentNumber(section: 'purchases' | 'sales', value: number) {
  return (section === 'sales' ? 'INV-' : 'PO-') + String(value).padStart(5, '0')
}

export const states: [string,string][] = [
  ['01','Jammu and Kashmir'],['02','Himachal Pradesh'],['03','Punjab'],['04','Chandigarh'],
  ['05','Uttarakhand'],['06','Haryana'],['07','Delhi'],['08','Rajasthan'],['09','Uttar Pradesh'],
  ['10','Bihar'],['11','Sikkim'],['12','Arunachal Pradesh'],['13','Nagaland'],['14','Manipur'],
  ['15','Mizoram'],['16','Tripura'],['17','Meghalaya'],['18','Assam'],['19','West Bengal'],
  ['20','Jharkhand'],['21','Odisha'],['22','Chhattisgarh'],['23','Madhya Pradesh'],['24','Gujarat'],
  ['26','Dadra and Nagar Haveli and Daman and Diu'],['27','Maharashtra'],['29','Karnataka'],
  ['30','Goa'],['31','Lakshadweep'],['32','Kerala'],['33','Tamil Nadu'],['34','Puducherry'],
  ['35','Andaman and Nicobar Islands'],['36','Telangana'],['37','Andhra Pradesh'],['38','Ladakh'],
]
states.sort((a,b)=>a[1].localeCompare(b[1],'en'))
const stateNames = new Map(states)
export const localGstName = (state: string) => ['04','26','31','35','38'].includes(state) ? 'UTGST' : 'SGST'
export const stateName = (code: string) => stateNames.get(code) ?? code

function scaled(value: string | number, places: number) {
  const raw = String(value || '0')
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(raw)) throw new Error('Invalid number')
  const [whole, fraction = ''] = raw.split('.')
  if (fraction.length > places) throw new Error('Invalid precision')
  return BigInt(whole + fraction.padEnd(places, '0'))
}
function roundRatio(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / 2n) / denominator
}
function discountInPaise(base: bigint, rate: string | number) {
  return roundRatio(base * scaled(rate, 2), 10000n)
}
export function unitDiscount(sellingRate: number, discountRate: number) {
  const base = scaled(sellingRate, 2)
  const discount = discountInPaise(base, discountRate)
  return { amount: Number(discount) / 100, finalRate: Number(base - discount) / 100 }
}
export function previewTotals(lines: DraftLine[], sale: boolean, extra: string, extraGst: string, sameState: boolean, roundTotal = false) {
  const totals = { taxable: 0n, discount: 0n, cgst: 0n, sgst: 0n, igst: 0n, charges: 0n }
  function addGst(base: bigint, rate: bigint) {
    const wholeTax = roundRatio(base * rate, 10000n)
    if (sameState) {
      const central = roundRatio(base * rate, 20000n)
      totals.cgst += central
      // Purchase orders record one input-tax total. Apportion the original amount to the two components.
      totals.sgst += sale ? central : wholeTax-central
    } else totals.igst += wholeTax
  }
  try {
    for (const line of lines) {
      if (!line.product) continue
      const quantity = scaled(line.quantity, 3)
      const base = roundRatio(quantity * scaled(sale ? line.product.sale_rate : line.rate, 2), 1000n)
      const discount = sale ? discountInPaise(base, line.discount) : 0n
      if (discount > base) return null
      totals.discount += discount
      totals.taxable += base - discount
      addGst(base - discount, scaled(sale ? line.appliedGst ?? line.product.gst_rate : line.gst, 2))
    }
    totals.charges = scaled(extra, 2) + (sale ? 0n : scaled(extraGst, 2))
    if (sale) addGst(totals.charges, scaled(extraGst, 2))
    const { taxable, discount, cgst, sgst, igst, charges } = totals
    const amount = taxable + charges + cgst + sgst + igst
    const roundOff = roundTotal ? roundRatio(amount,100n)*100n-amount : 0n
    return {
      taxable: Number(taxable) / 100, discount: Number(discount) / 100, charges: Number(charges) / 100,
      cgst: Number(cgst) / 100, sgst: Number(sgst) / 100, igst: Number(igst) / 100,
      roundOff: Number(roundOff)/100, total: Number(amount+roundOff)/100,
    }
  } catch { return null }
}
