import test from 'node:test'
import assert from 'node:assert/strict'
import { invitationEmail } from '../api/send-invitation.js'

test('invitation email includes the named recipient, effective duties, link, expiry, and PIN onboarding',()=>{
  const text = invitationEmail({name:'Sample Employee',role:'Inventory reader',
    token:'fixture-invite',permissions:['inventory.view']},'https://srbuildtech.com/admin')
  for (const value of ['Sample Employee','Inventory reader','Inventory: View',
    'https://srbuildtech.com/admin#invite=fixture-invite','3 days','six-digit portal PIN']) assert.ok(text.includes(value),value)
})
