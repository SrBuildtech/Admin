import { test } from 'node:test'
import assert from 'node:assert/strict'
import { amountInWords } from '../src/amount-words.ts'

test('invoice wording uses Indian number groupings and exact paise',()=>{
  assert.equal(amountInWords('12345678.04'),'One crore twenty three lakh forty five thousand six hundred seventy eight rupees and four paise only')
  assert.equal(amountInWords('1.01'),'One rupee and one paisa only')
  assert.equal(amountInWords('0.00'),'Zero rupees only')
  assert.equal(amountInWords('invalid'),'')
})
