const modules = {
  hr: 'HR and staff', excel: 'Excel tools', access: 'Access administration',
  sales: 'Sales and invoices', payments: 'Payments and accounts',
}
const title = value => value.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase())

export function invitationEmail(invitation, portalUrl, passwordSetup = false) {
  const link = new URL(portalUrl)
  link.hash = 'invite=' + invitation.token
  const duties = new Map()
  for (const permission of invitation.permissions) {
    const [module, action] = permission.split('.')
    if (!duties.has(module)) duties.set(module,[])
    duties.get(module).push(title(action))
  }
  return [
    invitation.name ? 'Hi '+invitation.name+',' : 'Hello,',
    '', 'You have been invited to the SR Build Tech portal.', '', 'Role: '+invitation.role,
    'Duties and access:',
    ...(duties.size ? Array.from(duties,([module,actions])=>'- '+(modules[module] ?? title(module))+': '+actions.join(', '))
      : ['- No module permissions are assigned yet.']),
    '', 'Accept your invitation: '+link,
    passwordSetup ? 'Use the email address that received this invitation. Create a password and verify your email, or sign in if you already have an account.'
      : 'Sign in with the Google account that received this email.',
    'The invitation can be used once and expires after 3 days.',
    '', 'After accepting, open Profile → Security and create your '+(passwordSetup ? 'four' : 'six')+'-digit portal PIN.',
    '', 'SR Build Tech',
  ].join('\n')
}

export default async function sendInvitation(req,res) {
  if (req.method!=='POST') return res.status(405).json({error:'Use POST.'})
  const authorization = req.headers.authorization
  const unlock = req.headers['x-erp-unlock']
  if (!authorization?.startsWith('Bearer ')) return res.status(401).json({error:'Sign in to send an invitation.'})
  const invitationId = req.body?.invitation_id
  if (typeof invitationId!=='string' || !/^[0-9a-f-]{36}$/i.test(invitationId)) {
    return res.status(400).json({error:'Invalid invitation.'})
  }
  const base = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
  const providerKey = process.env.RESEND_API_KEY
  const sender = process.env.INVITATION_FROM
  if (!base || !key || !providerKey || !sender) {
    return res.status(503).json({error:'Automatic invitation email is waiting for a verified sender to be configured.'})
  }
  const supabase = async markSent => fetch(new URL('/rest/v1/rpc/erp_invitation_email',base),{
    method:'POST',
    headers:{authorization,apikey:key,'Content-Type':'application/json',...(typeof unlock==='string'&&{'x-erp-unlock':unlock})},
    body:JSON.stringify({invitation_id:invitationId,mark_sent:markSent}),signal:AbortSignal.timeout(8000),
  })
  try {
    const data = await supabase(false)
    if (!data.ok) return res.status(403).json({error:'The invitation is expired or you do not have permission to send it.'})
    const invitation = await data.json()
    if (invitation.sent) return res.status(200).json({sent:true})
    const passwordSetup = await fetch(new URL('/rest/v1/rpc/erp_password_login_available',base), {
      method:'POST', headers:{authorization,apikey:key}, signal:AbortSignal.timeout(4000),
    }).then(async response => response.ok && await response.json() === true).catch(()=>false)
    const sent = await fetch('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer '+providerKey,'Content-Type':'application/json','Idempotency-Key':'erp-invitation/'+invitationId},
      body:JSON.stringify({from:sender,to:[invitation.email],subject:'Your SR Build Tech portal invitation',
        text:invitationEmail(invitation, process.env.PORTAL_URL ?? 'https://srbuildtech.com/admin',passwordSetup)}),
      signal:AbortSignal.timeout(8000),
    })
    if (!sent.ok) return res.status(502).json({error:'The email provider could not send the invitation. Try again or copy the link.'})
    await supabase(true).catch(()=>{})
    return res.status(200).json({sent:true})
  } catch {
    return res.status(502).json({error:'Invitation email delivery could not be confirmed. Try again or copy the link.'})
  }
}
