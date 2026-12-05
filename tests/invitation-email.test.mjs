import test from 'node:test'
import assert from 'node:assert/strict'
import { invitationEmail } from '../api/send-invitation.js'

test('invitation email includes the named recipient, effective duties, link, expiry, and PIN onboarding',()=>{
  const text = invitationEmail({name:'Sample Employee',role:'Inventory reader',
    token:'fixture-invite',permissions:['inventory.view']},'https://srbuildtech.com/admin',true)
  for (const value of ['Sample Employee','Inventory reader','Inventory: View',
    'https://srbuildtech.com/admin#invite=fixture-invite','3 days','four-digit portal PIN','verify your email']) assert.ok(text.includes(value),value)
})
