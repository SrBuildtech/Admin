import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const ids = {
  owner: '10000000-0000-4000-8000-000000000001',
  admin: '10000000-0000-4000-8000-000000000002',
  employee: '10000000-0000-4000-8000-000000000003',
  stranger: '10000000-0000-4000-8000-000000000004',
  expired: '10000000-0000-4000-8000-000000000005',
  revoked: '10000000-0000-4000-8000-000000000006',
  unverified: '10000000-0000-4000-8000-000000000007',
}
const email = name => name + '@gmail.com'
let roles
let custom
let memberInvite
const sql = (query, params = []) => db.query(query, params)
const scalar = async (query, params) => (await sql(query, params)).rows[0]?.value
const change = (operation, payload) => scalar('select public.erp_change_access($1,$2) as value', [operation, JSON.stringify(payload)])
const accept = token => scalar('select public.erp_accept_invitation($1) as value', [token])
const session = () => scalar('select public.erp_session() as value')
const permission = key => scalar('select public.erp_has_permission($1) as value', [key])

async function as(name) {
  await db.exec('reset role')
  await sql("select set_config('test.uid',$1,false),set_config('test.jwt',$2,false)", [
    ids[name] || '', JSON.stringify({ session_id: name || undefined }),
  ])
  await db.exec(name ? 'set role authenticated' : 'set role anon')
}
async function createInvite(name, role, overrides = {}) {
  return change('invitation.create', { email: email(name), role_id: role, ...overrides })
}

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create table auth.identities(user_id uuid references auth.users(id),provider text,identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid',true),'')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select current_setting('test.jwt',true)::jsonb
    $$;
  `)
  const migration = await readFile(new URL('../supabase/migrations/20261203000000_access.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  for (const [name, id] of Object.entries(ids)) {
    await sql('insert into auth.users values($1,$2,now())',[id,email(name)])
    await sql("insert into auth.identities values($1,'google',$2)", [id, JSON.stringify({ email: email(name), email_verified: name !== 'unverified' })])
  }
  roles = Object.fromEntries((await sql('select name,id from erp_access.roles')).rows.map(r => [r.name,r.id]))
})
after(() => db.close())

test('anonymous and uninvited users cannot enter the workspace or read access tables', async () => {
  await as()
  await assert.rejects(session(), /permission denied/)
  await as('stranger')
  assert.equal(await session(), null)
  assert.equal(await permission('inventory.view'), false)
  await assert.rejects(scalar('select public.erp_access_directory() as value'), /Access denied/)
  await assert.rejects(sql('select * from erp_access.members'), /permission denied/)
  await assert.rejects(sql("select erp_access.bootstrap_owner('stranger@gmail.com')"), /permission denied/)
})

test('only database admins can bootstrap a verified Google owner once', async () => {
  await db.exec('reset role')
  await assert.rejects(sql("select erp_access.bootstrap_owner('unverified@gmail.com')"), /no rows/)
  await sql("select erp_access.bootstrap_owner('OWNER@gmail.com')")
  await assert.rejects(sql("select erp_access.bootstrap_owner('stranger@gmail.com')"), /already configured/)
  await as('owner')
  assert.equal((await session()).owner, true)
  assert.equal(await permission('reports.view_profit'), true)
  await assert.rejects(createInvite('stranger', roles['Super Admin']), /protected/)
  await assert.rejects(change('member.update', { id: ids.owner, role_id: roles.Admin, active: false }), /own membership/)
  await assert.rejects(change('role.delete', { id: roles['Super Admin'] }), /protected/)
})

test('owner builds custom roles, sends account-bound invites and delegates permissions', async () => {
  await as('owner')
  await change('role.save', { name: 'Sales desk', permissions: ['sales.view', 'sales.create', 'customers.view'] })
  custom = (await scalar('select public.erp_access_directory() as value')).roles.find(r => r.name === 'Sales desk').id
  memberInvite = await createInvite('employee', custom, { grants: ['sales.print'], denials: ['sales.create'] })
  await assert.rejects(createInvite('employee', custom), /duplicate key/)
  assert.equal((await scalar('select public.erp_access_directory() as value')).invitations[0].token, undefined)
  const admin = await createInvite('admin', roles.Admin, { grants: ['access.manage_users', 'access.manage_roles', 'sales.view'] })
  await as('admin')
  await accept(admin.token)
  assert.equal((await session()).role, 'Admin')
  await assert.rejects(createInvite('stranger', roles.Admin), /explicit permission/)
  await assert.rejects(createInvite('stranger', roles.Admin, { denials: ['dashboard.view'] }), /explicit permission/)
  await assert.rejects(change('role.save', { name: 'Another administrator', permissions: ['access.manage_users'] }), /explicit permission/)
  await assert.rejects(createInvite('stranger', roles.Salesperson), /only permissions/)
  await assert.rejects(change('role.save', { name: 'Raised privileges', permissions: ['reports.view_profit'] }), /only permissions/)
  await assert.rejects(change('member.update', { id: ids.owner, role_id: roles.Admin }), /protected/)
})

test('only the matching account can accept an invitation and reuse fails', async () => {
  await as('stranger')
  await assert.rejects(accept(memberInvite.token), /invalid, expired/)
  await as('employee')
  await accept(memberInvite.token)
  await assert.rejects(accept(memberInvite.token), /invalid, expired/)
  assert.equal(await permission('sales.view'), true)
  assert.equal(await permission('sales.create'), false)
  assert.equal(await permission('sales.print'), true)
  assert.equal(await permission('sales.view_purchase_prices'), false)
  await assert.rejects(change('role.save', { name: 'Unauthorized' }), /Access denied/)
})

test('expired, revoked and unverified invitations fail authorization', async () => {
  await as('owner')
  const expired = await createInvite('expired', roles.Salesperson)
  const revoked = await createInvite('revoked', roles.Salesperson)
  const unverified = await createInvite('unverified', roles.Salesperson)
  const directory = await scalar('select public.erp_access_directory() as value')
  await change('invitation.revoke', { id: directory.invitations.find(i => i.email === email('revoked')).id })
  await db.exec('reset role')
  await sql("update erp_access.invitations set expires_at=now()-interval '1 day' where token=$1", [expired.token])
  for (const [name, invitation] of Object.entries({ expired, revoked, unverified })) {
    await as(name)
    await assert.rejects(accept(invitation.token), /invalid, expired/)
    assert.equal(await session(), null)
  }
})

test('suspension takes effect with an existing JWT and audit data requires permission', async () => {
  await as('owner')
  await assert.rejects(change('role.delete', { id: custom }), /Reassign members/)
  await change('member.update', { id: ids.employee, role_id: custom, active: false })
  await as('employee')
  assert.equal(await session(), null)
  assert.equal(await permission('sales.view'), false)
  await as('admin')
  await assert.rejects(change('role.save', { id: custom, name: 'Changed', permissions: ['sales.view'] }), /only permissions|Super Admin/)
  const adminDirectory = await scalar('select public.erp_access_directory() as value')
  assert.deepEqual(adminDirectory.audit, [])
  await as('owner')
  await change('member.update', { id: ids.employee, role_id: custom, active: true })
  const logs = (await scalar('select public.erp_access_directory() as value')).audit
  assert.equal(logs.filter(a => a.action === 'session.opened' && a.actor === ids.owner).length, 1)
  assert.equal(logs.filter(a => a.action === 'member.update').length, 2)
  await as('employee')
  assert.equal(await permission('sales.view'), true)
})

test('admin creation works when explicitly delegated and stays within the grant ceiling', async () => {
  await as('owner')
  await change('member.update', { id: ids.admin, role_id: roles.Admin, grants: ['access.manage_users', 'access.manage_admins', 'sales.view'] })
  await as('admin')
  await assert.rejects(createInvite('stranger', roles.Admin, { grants: ['reports.view_profit'] }), /only permissions/)
  const invitation = await createInvite('stranger', roles.Admin, { grants: ['sales.view'] })
  await as('stranger')
  await accept(invitation.token)
  assert.equal((await session()).role, 'Admin')
  assert.equal(await permission('sales.view'), true)
  assert.equal(await permission('access.manage_users'), false)
})
