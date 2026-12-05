import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { jsPDF } from 'jspdf'
import { openDatabase } from '../tests/support/database.mjs'

export const demoOwner = { id:'7766dc84-1c28-4b34-90e8-af5bb4b36ca9', email:'owner@srbuildtech.example.test' }
const employees = [
  { name:'Asha Deshmukh', email:'asha@srbuildtech.example.test', role:'Salesperson', designation:'Sales coordinator' },
  { name:'Dev Patel', email:'dev@srbuildtech.example.test', role:'Inventory Manager', designation:'Warehouse lead' },
  { name:'Nisha Rao', email:'nisha@srbuildtech.example.test', role:'Accountant', designation:'Accounts executive' },
  { name:'Rohan Mehta', email:'rohan@srbuildtech.example.test', role:'Manager', designation:'Operations manager' },
]
const dateShift=(today,days)=>new Date(Date.parse(today)+days*86400000).toISOString().slice(0,10)

export async function createDemoDatabase({ empty = false } = {}) {
  const db=openDatabase()
  const scalar=async(sql,values=[])=>(await db.query(sql,values)).rows[0]?.value
  const rpc=async(name,args=[])=>{
    try {
      return await scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
    } catch(error) {
      throw new Error(name+' '+(typeof args[0]==='string' && !args[0].startsWith('{') ? args[0]+' ' : '')+error.message,{cause:error})
    }
  }
  const command=(module,operation,payload)=>rpc('erp_'+module+'_change',[operation,randomUUID(),JSON.stringify(payload)])
  const trade=(op,body)=>command('trade',op,body)
  const fulfil=(op,body)=>command('fulfil',op,body)
  const operations=(op,body)=>command('operations',op,body)
  const treasury=(op,body)=>rpc('erp_treasury_change',[op,JSON.stringify(body),randomUUID()])

  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,confirmation_sent_at timestamptz);
      create table auth.identities(user_id uuid references auth.users(id),provider text,identity_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('demo.uid',true),'')::uuid
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('demo.jwt',true),'')::jsonb,'{}')
      $$;
    `)
    const migrations=new URL('../supabase/migrations/',import.meta.url)
    for(const file of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
      await db.exec(await readFile(new URL(file,migrations),'utf8'))
    }
    const sampleUsers=[{...demoOwner,name:'Demo Administrator'},...employees.map(employee=>({...employee,id:randomUUID()}))]
    for(const user of sampleUsers) {
      await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[user.id,user.email])
      await db.query("insert into auth.identities values($1,'google',$2)",[user.id,{ email:user.email,email_verified:true }])
    }
    await db.query('select erp_access.bootstrap_owner($1)',[demoOwner.email])
    await db.query("update erp_access.members set display_name='Demo Administrator' where user_id=$1",[demoOwner.id])
    for(const user of sampleUsers.slice(1)){
      await db.query(`insert into erp_access.members(user_id,email,role_id,display_name,active)
        select $1,$2,id,$3,$5 from erp_access.roles where name=$4`,[user.id,user.email,user.name,user.role,user.role!=='Manager'])
    }
    if (empty) return db

    const today=await scalar('select erp_finance.today()::text as value')
    const day=days=>dateShift(today,days)
    const sampleMark=(await readFile(new URL('./branding.png',import.meta.url))).toString('base64')
    const useRole=async(id=demoOwner.id)=>{
      await db.exec('reset role')
      await db.query("select set_config('demo.uid',$1,false)",[id])
      await db.exec('set role authenticated')
    }
    await useRole()
    const finance=(body)=>command('finance','finance.post',{booked_on:today,method:'cash',...body})
    await rpc('erp_change_access',['role.save',JSON.stringify({name:'Yard coordinator',permissions:['dashboard.view','inventory.view','delivery.view','delivery.edit']})])
    const role=(await rpc('erp_access_directory')).roles.find(item=>item.name==='Yard coordinator')
    await rpc('erp_change_access',['invitation.create',JSON.stringify({email:'new-staff@srbuildtech.example.test',display_name:'Sample New Starter',role_id:role.id})])

    const main=(await rpc('erp_fulfil_read',['warehouse'])).find(row=>row.main).id
    const yard=(await fulfil('warehouse.create',{name:'East Dispatch Yard',address:'Sample address · Industrial Park East'})).id
    const branch=(await fulfil('warehouse.create',{name:'West Storage Yard',address:'Sample address · Industrial Park West'})).id
    await rpc('erp_billing_save',[JSON.stringify({legal_name:'SR Build Tech Demo',address:'Sample address · Pune, Maharashtra',state_code:'27',
      gstin:'27ABCDE1234F1Z0',phone:'0000000000',email:'billing@srbuildtech.example.test',terms:'Payment within 15 days.',
      return_policy:'Sample terms. Quote the demo invoice number on returns.',payment_days:'15'}),null])
    const settings=await rpc('erp_business_settings')
    await rpc('erp_business_settings_save',[JSON.stringify({trading_name:'SR Build Tech Demo',warehouse_id:main,
      next_invoice_number:'1000',invoice_prefix:'DEMO-',reorder_threshold:'10',logo_base64:sampleMark,logo_type:'image/png'}),settings.revision])

    const groups={}
    for(const name of ['Cement & aggregates','Steel & reinforcement','Masonry & blocks','Adhesives & waterproofing']) {
      groups[name]=(await trade('category.create',{name})).id
    }
    const materials=[
      ['CEM-OPC-53','OPC 53 Grade Cement','Bag',410,320,18,210,45,'Cement & aggregates','252329'],
      ['CEM-PPC-50','Portland Pozzolana Cement','Bag',385,303,18,175,36,'Cement & aggregates','252329'],
      ['AGG-20MM','20 mm Crushed Aggregate','Tonne',1420,1050,5,52,12,'Cement & aggregates','251710'],
      ['SAND-M','Washed M-Sand','Tonne',1650,1230,5,48,10,'Cement & aggregates','250510'],
      ['TMT-08','TMT Reinforcement Bar 8 mm','Piece',395,280,18,160,25,'Steel & reinforcement','721420'],
      ['TMT-12','TMT Reinforcement Bar 12 mm','Piece',840,655,18,118,22,'Steel & reinforcement','721420'],
      ['WIRE-01','Binding Wire 1 kg','Piece',92,65,18,42,12,'Steel & reinforcement','721710'],
      ['BLOCK-AAC-6','AAC Block 6 inch','Piece',65,46,5,410,70,'Masonry & blocks','681011'],
      ['BLOCK-AAC-4','AAC Block 4 inch','Piece',49,35,5,27,60,'Masonry & blocks','681011'],
      ['BRICK-FLY','Fly Ash Brick','Piece',12,8,5,920,200,'Masonry & blocks','681011'],
      ['ADH-TILE-20','Tile Adhesive 20 kg','Bag',690,502,18,19,25,'Adhesives & waterproofing','350691'],
      ['WATER-05','Waterproofing Compound 5 L','Piece',980,710,18,0,10,'Adhesives & waterproofing','382440'],
    ]
    const products={}
    for (const [sku,name,unit,sell,cost,gst,stock,low,category,hsn_sac] of materials) {
      const id=(await trade('product.create',{sku,name,unit,sale_rate:sell,gst_rate:gst,low_stock:low,
        category_id:groups[category],fractional:unit==='Tonne',max_discount:10,hsn_sac})).id
      products[sku]={id,sell,cost,gst,stock}
      if(stock)await trade('stock.opening',{id,quantity:stock,rate:cost})
    }
    const customerNames=['Aarav Siteworks','Bluebrick Projects','Cedar Civil Works','Delta Infrastructure Demo','Evergreen Habitat','Foothill Renovations']
    const customers=[]
    for(const [index,name] of customerNames.entries())customers.push((await trade('customer.create',{
      name,phone:String(2000000100+index),address:'Sample project address · Site '+(index+1),
      gstin:index===5?'':(index===3?'24':'27')+'ZZZZZ'+(1001+index)+'Z1Z0',
    })).id)
    const vendorNames=['Atlas Cement Supply','Beacon Steel Traders','Crescent Aggregates','Everline Building Products']
    const vendors=[]
    for(const [index,name] of vendorNames.entries())vendors.push((await trade('vendor.create',{
      name,phone:String(2000000200+index),contact_person:['Neel Anand','Ira Joshi','Kabir Jain','Lina Sen'][index],
      email:'sales'+(index+1)+'@supplier.example.test',address:'Sample industrial plot '+(index+1),
      gstin:(index===1?'29':'27')+'ZZZZZ'+(2001+index)+'Z1Z0',
      supplied_skus:materials.slice(index*3,index*3+3).map(row=>row[0]).join(', '),
    })).id)

    const line=(sku,quantity)=>({product_id:products[sku].id,quantity})
    const received=[]
    for(const [index,sku,quantity,take,gstMode] of [
      [0,'CEM-OPC-53',100,100,'split'],[1,'TMT-12',60,60,'igst'],
      [2,'AGG-20MM',18,8,'split'],[3,'ADH-TILE-20',24,0,'split'],
    ]){
      const order=(await trade('purchase.create',{party_id:vendors[index],reference:'DEMO-SUP-'+(index+101),
        freight:index?750:1250,loading:250,gst_mode:gstMode,
        lines:[{...line(sku,quantity),rate:products[sku].cost,gst_rate:products[sku].gst}]})).id
      const detail=await rpc('erp_trade_detail',['purchases',order])
      if(take)await trade('purchase.receive',{id:order,lines:[{line_id:detail.lines[0].id,quantity:take}]})
      if(take===quantity)received.push({id:order,lineId:detail.lines[0].id})
    }
    for(const [sku,location,quantity] of [['CEM-OPC-53',yard,40],['BLOCK-AAC-6',yard,120],['TMT-12',branch,35]]){
      await fulfil('warehouse.transfer',{from_warehouse:main,to_warehouse:location,product_id:products[sku].id,quantity})
    }

    const invoices=[]
    for(const [index,customer] of customers.entries()){
      const sale=[['CEM-OPC-53',35,'TMT-12',12],['BLOCK-AAC-6',95,'SAND-M',5],
        ['CEM-PPC-50',28,'WIRE-01',18],['AGG-20MM',7,'BRICK-FLY',180],
        ['TMT-08',25,'CEM-OPC-53',20],['ADH-TILE-20',4,'BLOCK-AAC-4',8]][index]
      const id=(await trade('invoice.post',{party_id:customer,supplier_state:'27',supply_state:index===3?'24':'27',
        gst_mode:index===3?'igst':'split',round_total:index%2===0,charges:250,charge_gst_rate:18,
        lines:[line(sale[0],sale[1]),line(sale[2],sale[3])]})).id
      invoices.push(await rpc('erp_trade_detail',['sales',id]))
    }
    for(const [index,customer] of customers.slice(0,4).entries()) {
      const quote=(await operations('quotation.create',{customer_id:customer,supplier_state:'27',supply_state:'27',
        valid_through:day(14),lines:[line('CEM-OPC-53',10+index*4),line('TMT-08',6)]})).id
      if(index>0)await operations('quotation.status',{id:quote,status:'Sent'})
      if(index>1)await operations('quotation.status',{id:quote,status:'Accepted'})
      if(index===3)await operations('quotation.convert',{id:quote})
    }
    for(const [index,customer] of customers.entries()){
      await operations('followup.create',{customer_id:customer,due_on:day(index-2),stage:['Interested','Quotation sent','Follow-up pending','Not contacted','Contacted','Converted'][index],
        source:['Phone','Website','Referral','Site visit'][index%4],expected_value:24500+index*8500,
        notes:['Confirm delivery access','Review revised estimate','Ask for drawings','Initial enquiry','Confirm project schedule','Send project handover'][index]})
    }
    for(const [sku,index,quantity] of [['WATER-05',3,48],['BLOCK-AAC-4',3,220],['ADH-TILE-20',3,38]]){
      const id=(await operations('reorder.create',{...line(sku,quantity),vendor_id:vendors[index]})).id
      if(sku==='BLOCK-AAC-4')await operations('reorder.status',{id,status:'Approved'})
    }
    for(const [sku,index,rate] of [['CEM-OPC-53',0,318],['CEM-OPC-53',3,343],['TMT-12',1,648],['AGG-20MM',2,1040],['ADH-TILE-20',3,501]]) {
      await operations('rate.create',{product_id:products[sku].id,vendor_id:vendors[index],rate,freight:12,reference:'Demo supplier rate card'})
    }
    const balance=await rpc('erp_stock_count_balance',[products['BRICK-FLY'].id,main])
    await rpc('erp_stock_count_post',[JSON.stringify({product_id:products['BRICK-FLY'].id,warehouse_id:main,
      expected_quantity:String(balance.quantity),counted_quantity:String(balance.quantity-7),reason_kind:'damage',reason:'Seven sample bricks chipped during unloading'}),randomUUID()])

    const customerReturn={invoice_id:invoices[4].id,warehouse_id:main,reason:'Client returned surplus cement bags',
      lines:[{invoice_line_id:invoices[4].lines.find(row=>row.product_name==='OPC 53 Grade Cement').id,quantity:'2',restock:true}]}
    const returnPreview=await rpc('erp_returns_preview',[JSON.stringify(customerReturn)])
    await rpc('erp_returns_post',[JSON.stringify(customerReturn),randomUUID(),JSON.stringify(returnPreview)])
    const supplierReturn={purchase_id:received[0].id,warehouse_id:main,supplier_reference:'DEMO-SC-014',reason:'Short-weight bags returned to supplier',
      lines:[{purchase_line_id:received[0].lineId,quantity:'4'}]}
    const supplierPreview=await rpc('erp_supplier_returns_preview',[JSON.stringify(supplierReturn)])
    await rpc('erp_supplier_returns_post',[JSON.stringify(supplierReturn),randomUUID(),JSON.stringify(supplierPreview)])

    for(const [index,state] of ['Delivered','Dispatched','Preparing','Scheduled'].entries()){
      const delivery=(await fulfil('delivery.create',{invoice_line_id:invoices[index].lines[0].id,quantity:'5',
        address:'Sample delivery address · Gate '+(index+1),scheduled_on:day(index-1),vehicle:'DEMO-TRUCK-'+(index+1),driver:'Demo driver '+(index+1),transport:'650',loading:'150'})).id
      if(index<3)await fulfil('delivery.update',{id:delivery,status:'Preparing'})
      if(index<2)await fulfil('delivery.update',{id:delivery,status:'Dispatched'})
      if(index===0){
        await fulfil('delivery.update',{id:delivery,status:state,delivered:'5',proof:'Synthetic proof · Sample site supervisor signed'})
        const receipt=new jsPDF()
        receipt.setFontSize(21)
        receipt.text('Sample delivery receipt',20,25)
        receipt.setFontSize(12)
        receipt.text(['SR Build Tech Demo','Invoice: '+invoices[index].invoice_ref,'Date: '+day(index-1),
          'Delivered: 5 '+invoices[index].lines[0].unit,'Received by: Demo site supervisor','Training example. No actual delivery.'],20,45)
        const proof=Buffer.from(receipt.output('arraybuffer')).toString('base64')
        await rpc('erp_delivery_proof_add',[delivery,randomUUID(),'demo-delivery-receipt.pdf','application/pdf',proof])
      }
    }

    const cash=(await treasury('treasury.account',{name:'Site cash drawer',kind:'cash',opening_date:day(-30),amount:'18500'})).id
    const bank=(await treasury('treasury.account',{name:'Demo current account',kind:'bank',opening_date:day(-30),amount:'165000'})).id
    const financeItems=[
      {kind:'customer_payment',document_id:invoices[0].id,amount:invoices[0].total,method:'bank_transfer',memo:'Demo customer payment in full'},
      {kind:'customer_payment',document_id:invoices[1].id,amount:'5000',method:'upi',memo:'Demo part payment'},
      {kind:'customer_payment',document_id:invoices[2].id,amount:'3000',method:'cash',memo:'Demo counter receipt'},
      {kind:'vendor_payment',document_id:received[0].id,amount:'12500',method:'bank_transfer',memo:'Demo vendor part payment'},
      {kind:'vendor_payment',document_id:received[1].id,amount:'9500',method:'bank_transfer',memo:'Demo steel supplier payment'},
      {kind:'expense',category:'Fuel',amount:'2200',method:'cash',memo:'Demo diesel and local transport'},
      {kind:'expense',category:'Warehouse rent',amount:'6500',method:'bank_transfer',memo:'Demo warehouse overhead allocation'},
      {kind:'expense',category:'Packing supplies',amount:'980',method:'cash',memo:'Demo sacks and strapping'},
    ]
    for(const [index,item] of financeItems.entries()){
      const {id}=await finance(item)
      if(index!==7)await treasury('treasury.assign',{source_id:id,account_id:item.method==='cash'?cash:bank,kind:'finance'})
    }
    await treasury('treasury.transfer',{from_account:cash,to_account:bank,amount:'2400',booked_on:today,reference:'DEMO-DEP-01'})
    const bankBalance=await rpc('erp_treasury_balance',[bank,today])
    await treasury('treasury.reconcile',{account_id:bank,booked_on:today,reference:'DEMO-BANK-STATEMENT',amount:bankBalance})

    for(const [index,employee] of sampleUsers.slice(1).entries()){
      const {id}=await fulfil('staff.create',{name:employee.name,code:'DEMO-E'+(101+index),designation:employee.designation,joined_on:day(-75-index*30),
        email:employee.email,phone:String(2000000300+index),address:'Sample residential address',emergency_contact:'Demo emergency contact'})
      if(index<3)await fulfil('staff.link',{id,portal_user:employee.id})
      for(const [offset,status] of [[0,index===3?'On leave':'Present'],[-1,index===0?'Half day':'Present'],[-2,'Present']]){
        await fulfil('attendance.save',{staff_id:id,work_date:day(offset),status})
      }
      const leave=(await fulfil('leave.create',{staff_id:id,starts_on:day(index+3),ends_on:day(index+4),reason:'Sample annual leave request'})).id
      if(index<2)await fulfil('leave.decide',{id:leave,status:index===0?'Approved':'Declined'})
      await rpc('erp_salary_with_expense',[randomUUID(),JSON.stringify({staff_id:id,kind:'Salary',amount:String(26000+index*3500),
        booked_on:day(-1),reference:'DEMO-PAY-'+(101+index),expense_method:'bank_transfer'})])
      if(index===1)await fulfil('payroll.create',{staff_id:id,kind:'Advance',amount:'2000',booked_on:today,reference:'DEMO-ADV-102'})
    }

    async function importRows(dataset,rows) {
      const key=randomUUID()
      const preview=await rpc('erp_exchange_import',[dataset,'new',JSON.stringify(rows),true,key,null])
      if(preview.errors)throw new Error('Demo '+dataset+' import: '+JSON.stringify(preview.rows))
      await rpc('erp_exchange_import',[dataset,'new',JSON.stringify(rows),false,key,preview.preview_token])
    }
    await importRows('purchase_history',[{vendor:vendorNames[0],reference:'DEMO-LEG-006',invoice_date:day(-20),sku:'CEM-OPC-53',
      quantity:'40',rate:'310',gst:'2232',freight_loading:'450'}])
    await importRows('opening_receivables',[{customer:customerNames[5],reference:'DEMO-OPEN-R1',as_of:day(-18),amount:'8250',due_on:day(-5)}])
    await importRows('opening_payables',[{vendor:vendorNames[2],reference:'DEMO-OPEN-P1',as_of:day(-18),amount:'11600',due_on:day(-4)}])

    // Spread document activity across the current month for example charts and registers.
    await db.exec('reset role')
    const dayOfMonth=Number(today.slice(-2))
    for(const [index,invoice] of invoices.entries()){
      const offset=index===2 ? -2 : -Math.min(dayOfMonth-1,index%5)
      const timestamp=day(offset)+' 09:00:00+05:30'
      await db.query('update erp_trade.invoices set created_at=$2 where id=$1',[invoice.id,timestamp])
      await db.query('update erp_trade.stock_moves set created_at=$2 where invoice_id=$1 and source=\'sale\'',[invoice.id,timestamp])
    }
    for(const [index,purchase] of received.entries()){
      const timestamp=day(index===0?-2:0)+' 08:00:00+05:30'
      await db.query('update erp_trade.purchases set created_at=$2 where id=$1',[purchase.id,timestamp])
      await db.query('update erp_trade.receipts set created_at=$2 where purchase_id=$1',[purchase.id,timestamp])
    }
    await db.query('update erp_trade.invoices set created_by=$2 where id=$1',[invoices[0].id,sampleUsers[1].id])
    await db.query('update erp_access.audit set actor=$2 where target=$1',[invoices[0].id,sampleUsers[1].id])
    await useRole()
    await rpc('erp_insights_due_set',['receivables',invoices[2].id,day(-1)])
    await rpc('erp_insights_due_set',['payables',received[0].id,day(-1)])
    await db.exec('reset role')
    return db
  } catch(error) {
    await db.close()
    throw error
  }
}
