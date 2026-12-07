import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
let portalTabToken = crypto.randomUUID()

export function clearPortalTabToken() {
  portalTabToken = crypto.randomUUID()
}

export const supabase = url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true },
  global: {
    fetch: (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input)
      if (target.origin !== new URL(url).origin || !target.pathname.startsWith('/rest/v1/')) return fetch(input, init)
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      headers.set('x-erp-unlock', portalTabToken)
      return fetch(input, { ...init, headers })
    },
  },
}) : null

export const modules = {
  dashboard: 'Dashboard', inventory: 'Inventory', sales: 'Sales & invoices',
  customers: 'Customers', vendors: 'Vendors', purchases: 'Purchases',
  reorders: 'Reorders', payments: 'Payments & accounts', expenses: 'Expenses',
  delivery: 'Delivery', reports: 'Reports', hr: 'HR & staff', excel: 'Excel tools',
  settings: 'Settings', access: 'Access administration',
}
export const actions = {
  view: 'View', create: 'Create', edit: 'Edit', archive: 'Archive', export: 'Export',
  print: 'Print', approve: 'Approve', manage_payments: 'Manage payments',
  view_purchase_prices: 'View purchase prices', view_profit: 'View profit',
  manage_users: 'Manage users', manage_roles: 'Manage roles', manage_admins: 'Manage admins',
  view_audit: 'View audit history',
}
export const permissionGroups = Object.entries(modules).map(([module, label]) => ({
  label,
  permissions: (module === 'access' ? Object.keys(actions).slice(10) : Object.keys(actions).slice(0, 10))
    .map(action => ({ key: module + '.' + action, label: actions[action as keyof typeof actions] })),
}))
export type Access = { email: string; role: string; owner: boolean; permissions: string[]; display_name?: string; avatar_url?: string }
export type Role = { id: string; name: string; kind: 'owner' | 'admin' | 'preset' | 'custom'; permissions: string[] }
export type Assignment = { role_id: string; grants: string[]; denials: string[] }
export type Member = Assignment & { display_name?: string; user_id: string; email: string; active: boolean }
export type Invitation = Assignment & { display_name?: string; mail_sent_at?: string | null; created_by?: string; id: string; email: string; expires_at: string }
export type Audit = { id: number; actor_email: string; action: string; target: string; occurred_at: string; details: Record<string, unknown> }
export type Directory = { members: Member[]; roles: Role[]; invitations: Invitation[]; audit: Audit[] }

export async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('Supabase configuration is required.')
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw new Error(error.code === '23505' ? 'That name or pending invitation already exists.' : error.message)
  return data as T
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

export async function sendInvitationEmail(invitationId: string) {
  const { data } = await supabase!.auth.getSession()
  if (!data.session) throw new Error('Sign in to send the invitation.')
  const response = await fetch('/api/send-invitation',{method:'POST',headers:{
    Authorization:'Bearer '+data.session.access_token, 'Content-Type':'application/json', 'x-erp-unlock':portalTabToken,
  },body:JSON.stringify({invitation_id:invitationId})})
  const result = await response.json().catch(()=>null)
  if (!response.ok || !result?.sent) throw new Error(result?.error ?? 'The invitation email could not be sent.')
}
