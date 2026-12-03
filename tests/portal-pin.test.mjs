import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { openDatabase } from './support/database.mjs'

const db = openDatabase()
const owner = randomUUID()
const outsider = randomUUID()
const session = randomUUID()
const firstTab = randomUUID()
const secondTab = randomUUID()

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create table auth.identities(user_id uuid references auth.users,provider text,identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid',true),'')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select jsonb_build_object('session_id', nullif(current_setting('test.session',true),''))
    $$;
  `)
  for (const file of ['20261203000000_access.sql','20261203000100_trade.sql','20261203003200_portal_pin.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'))
  }
  for (const [id,email] of [[owner,'owner@gmail.com'],[outsider,'outsider@gmail.com']]) {
    await db.query('insert into auth.users values($1,$2,now())',[id,email])
    await db.query("insert into auth.identities(user_id,provider,identity_data) values($1,'google',$2)",
      [id,JSON.stringify({ email,email_verified:true })])
  }
  await db.exec("select erp_access.bootstrap_owner('owner@gmail.com')")
})
after(() => db.close())

async function context(tab, sessionId=session, user=owner) {
  await db.exec('reset role')
  await db.query("select set_config('test.uid',$1,false),set_config('test.session',$2,false),set_config('request.headers',$3,false)",
    [user ?? '',sessionId,JSON.stringify(tab ? {'x-erp-unlock':tab} : {})])
  await db.exec(user ? 'set role authenticated' : 'set role anon')
}
async function rpc(sql,params=[]) {
  return (await db.query('select '+sql+' as result',params)).rows[0].result
}
const pin = (operation,current=null,next=null) => rpc('public.erp_portal_pin($1,$2,$3)',[operation,current,next])
const access = () => rpc("public.erp_has_permission('inventory.view')")
const membership = () => rpc('public.erp_session()')
const directory = () => rpc("public.erp_trade_directory('inventory')")

test('PIN is opt-in and a reopened tab must unlock before reading business data',async () => {
  await context(firstTab)
  assert.equal(await access(),true)
  assert.equal((await pin('status')).enabled,false)
  await assert.rejects(pin('enable',null,'1234'),/six digits/)
  assert.equal((await pin('enable',null,'012345')).locked,false)
  assert.equal((await membership()).owner,true)
  await context(null)
  assert.equal((await pin('status')).locked,true)
  assert.equal(await membership(),null)
  assert.equal(await access(),false)
  await assert.rejects(directory(),/Access denied/)
  await assert.rejects(pin('enable',null,'987654'),/Open the portal/)
  await context(secondTab)
  assert.equal((await pin('unlock','012345')).locked,false)
  assert.equal(await access(),true)
  await context(firstTab)
  assert.equal(await access(),true)
  assert.equal((await pin('lock')).locked,true)
  await context(secondTab)
  assert.equal(await access(),false)
  await assert.rejects(pin('remove','012345'),/Unlock this tab/)
})

test('wrong attempts survive reloads, and a fresh Google session can recover',async () => {
  for (let attempt=1;attempt<=5;attempt++) {
    await context(randomUUID())
    const result = await pin('unlock','234567')
    assert.equal(result.locked,true)
    assert.equal(Boolean(result.retry_at),attempt===5)
  }
  await context(secondTab)
  assert.match((await pin('unlock','012345')).message,/Too many attempts/)
  const fresh = randomUUID()
  await context(secondTab,fresh)
  assert.equal((await pin('status')).enabled,false)
  assert.equal(await access(),true)
  await context(secondTab,session,outsider)
  await assert.rejects(pin('unlock','012345'),/active Google session/)
  await context(secondTab,session,null)
  await assert.rejects(pin('status'),/permission denied/)
})

test('changing or removing the PIN requires the current PIN',async () => {
  await db.exec("reset role; update erp_access.portal_pins set retry_at=now()-interval '1 second'")
  await context(secondTab)
  assert.equal((await pin('unlock','012345')).locked,false)
  assert.match((await pin('change','234567','654321')).message,/incorrect/)
  assert.equal((await pin('change','012345','654321')).locked,false)
  await context(randomUUID())
  assert.match((await pin('unlock','012345')).message,/incorrect/)
  assert.equal((await pin('unlock','654321')).locked,false)
  assert.equal((await pin('remove','654321')).enabled,false)
  await context(randomUUID())
  assert.equal(await access(),true)
})
