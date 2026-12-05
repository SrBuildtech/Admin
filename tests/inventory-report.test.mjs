import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { openDatabase } from './support/database.mjs'

const db = openDatabase()
const owner = randomUUID()
const clerk = randomUUID()
const outsider = randomUUID()
const scalar = async (query, params = []) => (await db.query(query, params)).rows[0]?.value
const change = (operation, payload, request = randomUUID()) => scalar('select public.erp_trade_change($1,$2,$3) as value', [operation, request, JSON.stringify(payload)])
let category, product, unstocked, main, secondary

async function as(id) {
  await db.exec('reset role')
  await db.query("select set_config('test.uid',$1,false)",[id || ''])
  await db.exec(id ? 'set role authenticated' : 'set role anon')
}

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,confirmation_sent_at timestamptz);
    create table auth.identities(user_id uuid references auth.users(id),provider text,identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid',true),'')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  `)
  const migrations=new URL('../supabase/migrations/',import.meta.url)
  for(const file of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
    await db.exec(await readFile(new URL(file,migrations),'utf8'))
  }
  for (const [id,name] of [[owner,'owner'],[clerk,'clerk'],[outsider,'outsider']]) {
    const email = name + '@gmail.com'
    await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,email])
    await db.query("insert into auth.identities values($1,'google',$2)",[id,JSON.stringify({ email,email_verified:true })])
  }
  await db.exec("select erp_access.bootstrap_owner('owner@gmail.com')")
  await db.exec("insert into erp_access.roles(name) values('Stock viewer')")
  await db.query(`insert into erp_access.members(user_id,email,role_id,grants)
    select $1,'clerk@gmail.com',id,'{inventory.view}' from erp_access.roles where name='Stock viewer'`,[clerk])
  assert.equal(await scalar('select count(*)::int as value from erp_access.members where user_id=$1',[clerk]),1)
  await as(owner)
  category=(await change('category.create',{name:'Materials'})).id
  product=(await makeProduct('AGG','Aggregate',category)).id
  unstocked=(await makeProduct('CEMENT','Cement',null)).id
  await change('stock.opening',{id:product,quantity:'10',rate:'50'})
  main=(await rpc('erp_fulfil_read',['warehouse',null])).find(row=>row.main).id
  secondary=(await fulfil('warehouse.create',{name:'Godown 1'})).id
  await fulfil('warehouse.transfer',{product_id:product,from_warehouse:main,to_warehouse:secondary,quantity:'7.5'})

})
after(() => db.close())


const rpc=(name,args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
const fulfil=(operation,payload)=>rpc('erp_fulfil_change',[operation,randomUUID(),JSON.stringify(payload)])
const makeProduct=(sku,name,category_id)=>change('product.create',{
  sku,name,category_id,unit:'Tonne',fractional:true,sale_rate:'100',gst_rate:'18',max_discount:'10',low_stock:'5',
})
const report=({warehouse=null,category=null,status='all',term='',sort='name',page=0,output='view'}={})=>
  rpc('erp_inventory_report',[warehouse,category,status,term,sort,page,output])

test('inventory report reconciles warehouse quantities, valuations, and shortage filters',async()=>{
  const company=await report()
  const shop=await report({warehouse:main})
  const godown=await report({warehouse:secondary})
  assert.deepEqual(company.categories,[{id:category,name:'Materials'}])
  assert.deepEqual([company.count,company.low_count,company.out_count,company.value],[2,0,1,500])
  assert.deepEqual([shop.low_count,shop.out_count,shop.value],[1,1,125])
  assert.equal(godown.value+shop.value,company.value)
  for(const [location,result] of [[main,shop],[secondary,godown]]){
    const live=(await rpc('erp_fulfil_read',['warehouse_stock',location])).find(row=>row.id===product)
    const row=result.rows.find(item=>item.id===product)
    assert.deepEqual([row.quantity,row.value,row.unit_cost],[live.quantity,live.value,50])
  }
  const low=(await report({warehouse:main,category,status:'low',term:'agg'})).rows
  assert.deepEqual(low.map(row=>[row.id,row.quantity,row.status]),[[product,2.5,'low']])
  assert.deepEqual((await report({warehouse:main,status:'out'})).rows.map(row=>[row.id,row.quantity]),[[unstocked,0]])
  assert.equal((await report({term:'%'})).count,0)
  assert.deepEqual((await report({warehouse:main,sort:'status'})).rows.map(row=>row.status),['out','low'])
  assert.equal((await report({sort:'value'})).rows[0].id,product)
  await assert.rejects(report({warehouse:randomUUID()}),/existing warehouse/)
})

test('exports use the same full result set and protect both cost values and cost ordering',async()=>{
  for(let index=0;index<24;index++) await makeProduct('QA-'+index,'Stock test '+index,null)
  const first=await report()
  const second=await report({page:1})
  const excel=await report({page:1,output:'xlsx'})
  assert.equal(first.count,26)
  assert.equal(first.rows.length,25)
  assert.deepEqual(excel.rows,[...first.rows,...second.rows])
  assert.equal(second.value,first.value)
  assert.deepEqual((await report({output:'pdf'})).rows,excel.rows)

  await as(clerk)
  const visible=await report()
  assert.equal(visible.value,null)
  assert.equal(visible.rows[0].unit_cost,null)
  assert.equal(visible.rows[0].value,null)
  await assert.rejects(report({sort:'value'}),/Access denied/)
  await assert.rejects(report({output:'xlsx'}),/Access denied/)
  await db.exec('reset role')
  await db.query("update erp_access.members set grants=array_append(grants,'inventory.export') where user_id=$1",[clerk])
  await as(clerk)
  const masked=await report({output:'xlsx'})
  assert.equal(masked.count,26)
  assert.equal(masked.value,null)
  assert.ok(masked.rows.every(row=>row.unit_cost===null && row.value===null))
  await as(outsider)
  await assert.rejects(report(),/Access denied/)
  await as(null)
  await assert.rejects(report(),/permission denied/)
})
