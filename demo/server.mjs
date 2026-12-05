import { randomUUID } from 'node:crypto'
import { readFile, mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { createDemoDatabase, demoOwner } from './seed.mjs'
import writeWorkbook from 'write-excel-file/node'

const root=fileURLToPath(new URL('../',import.meta.url))
const port=Number(process.env.DEMO_PORT ?? '3000')
const host=process.env.DEMO_HOST ?? '127.0.0.1'
const outDir=await mkdtemp(join(tmpdir(),'srbuildtech-demo-'))
const [db]=await Promise.all([createDemoDatabase(),build({
  root,
  define:{'import.meta.env.VITE_SUPABASE_URL':'window.location.origin','import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('isolated-demo')},
  build:{outDir,emptyOutDir:false},
})])
const html=await readFile(join(outDir,'index.html'),'utf8')
const workbooks={
  'sample-lookup.xlsx':await writeWorkbook([
    {sheet:'Stock A',data:[['SKU','Quantity'],['CEM-OPC-53',210],['CEM-PPC-50',175],['WATER-05',0]]},
    {sheet:'Stock B',data:[['SKU','Quantity'],['CEM-OPC-53',196],['CEM-PPC-50',175],['BLOCK-AAC-4',27]]},
    {sheet:'Rates A',data:[['SKU','CEM-OPC-53','CEM-PPC-50'],['Rate',410,385]]},
    {sheet:'Rates B',data:[['SKU','CEM-PPC-50','CEM-OPC-53'],['Rate',390,415]]},
  ]).toBuffer(),
  'sample-inventory-import.xlsx':await writeWorkbook([
    ['SKU','Product name','Unit','Selling price','GST rate (%)'],
    ['DEMO-MIX-01','Sample Ready-Mix Mortar','Bag',330,18],
    ['DEMO-PAVER-01','Sample Interlocking Paver','Piece',35,18],
  ]).toBuffer(),
}
const sessions=new Map()
const namePattern=/^[a-z][a-z0-9_]*$/
const {rows:rpcNames}=await db.query(`select distinct p.proname as name
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and left(p.proname,4)='erp_' and has_function_privilege('authenticated',p.oid,'execute')`)
const allowed=new Set(rpcNames.map(row=>row.name))
const contentTypes={js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',woff2:'font/woff2',wasm:'application/wasm'}

function createSession(){
  const id=randomUUID()
  const token=randomUUID()
  sessions.set(token,id)
  while(sessions.size>100)sessions.delete(sessions.keys().next().value)
  return {access_token:token,refresh_token:token,expires_at:Math.floor(Date.now()/1000)+43200,token_type:'bearer',
    user:{...demoOwner,role:'authenticated',aud:'authenticated',app_metadata:{provider:'demo'},user_metadata:{}}}
}
function json(res,status,value){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(value ?? null))
}
function redirect(res,to){
  res.writeHead(302,{Location:to,'Cache-Control':'no-store'}).end()
}
async function body(req){
  const chunks=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    if(size>4_000_000)throw new Error('Demo request is too large.')
    chunks.push(chunk)
  }
  const result=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}')
  if(!result||Array.isArray(result)||typeof result!=='object')throw new Error('Invalid request.')
  return result
}
async function queryRpc(session,name,args,tab){
  const entries=Object.entries(args)
  if(entries.some(([key])=>!namePattern.test(key)))throw new Error('Invalid argument name.')
  const params=entries.map(([key],i)=>'"'+key+'" => $'+(i+1)).join(',')
  // JSON RPC arguments use PostgreSQL's inferred function argument types.
  const values=entries.map(([key,value])=>key!=='documents'&&value!==null&&typeof value==='object'?JSON.stringify(value):value)
  return db.transaction(async(tx)=>{
    await tx.query(`select set_config('demo.uid',$1,true),set_config('demo.jwt',$2,true),set_config('request.headers',$3,true)`,
      [demoOwner.id,JSON.stringify({session_id:session}),JSON.stringify({'x-erp-unlock':tab})])
    await tx.exec('set local role authenticated')
    const {rows}=await tx.query('select public."'+name+'"('+params+') as value',values)
    return rows[0]?.value
  })
}

const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://demo.local')
  const path=url.pathname
  const token=req.headers.authorization?.replace(/^Bearer /,'')
  const session=sessions.get(token)
  try{
    if(path==='/')return redirect(res,'/admin')
    if(path==='/admin' && req.method==='GET'){
      const fresh=createSession()
      const demoScript='<script>{const key="sb-"+location.hostname.split(".")[0]+"-auth-token";'+
        'if(!sessionStorage.getItem("srbt-demo-session") || new URLSearchParams(location.search).has("demo-sign-in")){'+
        'localStorage.setItem(key,JSON.stringify('+JSON.stringify(fresh)+'));sessionStorage.setItem("srbt-demo-session","1");'+
        'if(location.search)history.replaceState(null,"",location.pathname);}}</script>'
      const banner='<div style="padding:8px 16px;text-align:center;background:#242424;color:#fff">Sample workspace · Practice data only'+
        ' · <a style="color:inherit" href="/demo/sample-lookup.xlsx">Lookup workbook</a> · '+
        '<a style="color:inherit" href="/demo/sample-inventory-import.xlsx">Import workbook</a></div>'
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'})
      return res.end(html.replace('</head>',demoScript+'</head>').replace('<body>','<body>'+banner))
    }
    if(path==='/auth/v1/authorize' && req.method==='GET')return redirect(res,'/admin?demo-sign-in=1')
    if(path==='/auth/v1/logout' && req.method==='POST'){
      sessions.delete(token)
      return res.writeHead(204).end()
    }
    if(path==='/auth/v1/token' && req.method==='POST')return json(res,200,createSession())
    if(path==='/api/send-invitation')return json(res,503,{error:'Email is disabled in the sample workspace. The invitation can still be reviewed here.'})
    if(path.startsWith('/demo/') && req.method==='GET'){
      const filename=path.slice('/demo/'.length)
      if(!Object.hasOwn(workbooks,filename))return json(res,404,{message:'Workbook not found.'})
      res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition':'attachment; filename="'+filename+'"'})
      return res.end(workbooks[filename])
    }
    if(path.startsWith('/rest/v1/rpc/') && req.method==='POST'){
      const name=path.split('/').at(-1)
      if(!session)return json(res,401,{message:'Open the sample portal to start a demo session.'})
      if(!allowed.has(name))return json(res,404,{message:'Unknown demo action.'})
      return json(res,200,await queryRpc(session,name,await body(req),req.headers['x-erp-unlock']))
    }
    const asset=path.match(/^\/admin\/assets\/([a-zA-Z0-9_.-]+\.(js|css|woff2|wasm))$/)
    if(asset && req.method==='GET'){
      const data=await readFile(join(outDir,'admin','assets',asset[1]))
      res.writeHead(200,{'Content-Type':contentTypes[asset[2]],'Cache-Control':'public,max-age=3600'})
      return res.end(data)
    }
    return json(res,404,{message:'Page not found.'})
  }catch(error){
    if(error.code==='ENOENT')return json(res,404,{message:'File not found.'})
    console.error(path,error.message)
    return json(res,400,{message:error.message,code:error.code||'DEMO'})
  }
})
server.listen(port,host,()=>console.log('Seeded SR Build Tech sample workspace at http://'+host+':'+port+'/admin'))
