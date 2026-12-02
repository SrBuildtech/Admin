const small = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven',
  'twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen']
const tens = ['', '', 'twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety']

function underThousand(value: number): string {
  if (value<20) return small[value]
  if (value<100) return tens[Math.floor(value/10)] + (value%10 ? ' '+small[value%10] : '')
  return small[Math.floor(value/100)]+' hundred'+(value%100 ? ' '+underThousand(value%100) : '')
}

function wholeWords(value: bigint): string {
  if (value<1000n) return underThousand(Number(value))
  const groups: [bigint,string][] = [[10000000n,'crore'],[100000n,'lakh'],[1000n,'thousand']]
  const [threshold,label] = groups.find(([threshold])=>value>=threshold)!
  const remainder=value%threshold
  return wholeWords(value/threshold)+' '+label+(remainder?' '+wholeWords(remainder):'')
}

export function amountInWords(decimal: string): string {
  if (!/^\d{1,16}(\.\d{1,2})?$/.test(decimal)) return ''
  const [whole,fraction=''] = decimal.split('.')
  const rupees=BigInt(whole)
  const paise=Number(fraction.padEnd(2,'0'))
  const base=wholeWords(rupees)+(rupees===1n?' rupee':' rupees')
  const words=base+(paise?' and '+underThousand(paise)+(paise===1?' paisa':' paise'):'')+' only'
  return words[0].toUpperCase()+words.slice(1)
}
