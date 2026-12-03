import { useEffect, useState, type FormEvent } from 'react'
import { Building2, Save } from 'lucide-react'
import { errorMessage, rpc, type Access } from './access'
import { states } from './trade-model'

export type Supplier = {
  legal_name:string; address:string; state_code:string; gstin:string; phone:string; email:string
  trading_name?:string; terms:string; return_policy:string; payment_days:number | null; revision?:string
}
export type InvoiceMeta = { due_on?:string | null; total_decimal?:string; paid?:number; balance?:number; credited?:number }

export function useSupplier(enabled: boolean) {
  const [supplier,setSupplier]=useState<Supplier | null>()
  useEffect(()=>{
    if (!enabled) return
    let active=true
    rpc<Supplier | null>('erp_billing_profile').then(data=>{ if(active)setSupplier(data) }).catch(()=>{})
    return()=>{active=false}
  },[enabled])
  return supplier
}

export function BillingSettings({ access }: { access:Access }) {
  const mayEdit=access.permissions.includes('settings.edit')
  const [supplier,setSupplier]=useState<Supplier | null>()
  const [revision,refresh]=useState(0)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)

  useEffect(()=>{
    let active=true
    rpc<Supplier | null>('erp_billing_profile').then(data=>{
      if(active){setSupplier(data);setError('')}
    }).catch(err=>{if(active)setError(errorMessage(err))})
    return()=>{active=false}
  },[revision])

  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true);setError('');setSaved(false)
    try {
      const payload=Object.fromEntries(new FormData(event.currentTarget))
      const updated=await rpc<Supplier>('erp_billing_save',{ payload,expected_revision:supplier?.revision ?? null })
      setSupplier(updated);setSaved(true)
    } catch(err) {setError(errorMessage(err))}
    finally{setBusy(false)}
  }

  return <>
    <div className="page-heading"><div><h1>Invoice settings</h1><p>Manage the supplier details and terms used on newly posted invoices.</p></div></div>
    {error && <div className="notice error" role="alert">{error}<button className="secondary" disabled={busy} onClick={()=>{setError('');setSaved(false);refresh(value=>value+1)}}>Reload settings</button></div>}
    {saved && <div className="notice" role="status">Invoice settings saved.</div>}
    {supplier===undefined && !error && <div className="panel empty" role="status">Loading invoice settings…</div>}
    {supplier!==undefined && <section className="panel billing-panel">
      <div className="panel-head"><h2><Building2 size={18}/> Supplier profile</h2></div>
      <form key={supplier?.revision ?? 'new'} onSubmit={save} className="exchange-form">
        <fieldset className="finance-fields" disabled={!mayEdit || busy}>
          <label>Legal business name<input name="legal_name" required maxLength={150} defaultValue={supplier?.legal_name ?? 'SR Build Tech'}/></label>
          <label>Registered address<textarea name="address" maxLength={600} rows={3} required defaultValue={supplier?.address}/></label>
          <div className="field-grid"><label>Supplier state<select name="state_code" required defaultValue={supplier?.state_code ?? ''}>
            <option value="" disabled>Select state</option>{states.map(([code,name])=><option key={code} value={code}>{code} · {name}</option>)}</select></label>
            <label>Supplier GSTIN<input name="gstin" maxLength={15} minLength={15} autoCapitalize="characters" defaultValue={supplier?.gstin} placeholder="Required to charge GST"/></label></div>
          <div className="field-grid"><label>Phone<input type="tel" name="phone" maxLength={50} defaultValue={supplier?.phone}/></label>
            <label>Email<input type="email" name="email" maxLength={254} defaultValue={supplier?.email}/></label></div>
          <label>Default payment term (days)<input type="number" name="payment_days" min={0} max={365} step={1}
            defaultValue={supplier?.payment_days ?? ''} placeholder="Leave blank for no default due date"/></label>
          <label>Invoice terms<textarea name="terms" rows={3} maxLength={1200} defaultValue={supplier?.terms}/></label>
          <label>Return policy<textarea name="return_policy" rows={3} maxLength={1200} defaultValue={supplier?.return_policy}/></label>
        </fieldset>
        {mayEdit && <div><button className="primary" disabled={busy}><Save size={17}/>{busy?'Saving…':'Save invoice settings'}</button></div>}
      </form>
    </section>}
    <BusinessSettingsPanel mayEdit={mayEdit}/>
  </>
}

type BusinessSettings = {
  trading_name: string
  warehouse_id: string | null
  revision: string
  next_invoice_number: number
  warehouses: { id: string; name: string; main: boolean }[]
}

function BusinessSettingsPanel({ mayEdit }: { mayEdit: boolean }) {
  const [settings, setSettings] = useState<BusinessSettings>()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let current = true
    rpc<BusinessSettings>('erp_business_settings').then(result => {
      if (current) setSettings(result)
    }).catch(err => { if (current) setError(errorMessage(err)) })
    return () => { current = false }
  }, [reload])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings || busy) return
    const form = event.currentTarget
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const updated = await rpc<BusinessSettings>('erp_business_settings_save', {
        payload: Object.fromEntries(new FormData(form)), expected_revision: settings.revision,
      })
      form.reset()
      setSettings(updated)
      setSaved(true)
    } catch (err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  return <section className="panel billing-panel">
    <div className="panel-head"><h2>Invoice numbering, branding, and stock defaults</h2></div>
    {error && <div className="notice error" role="alert">{error} <button className="secondary" disabled={busy}
      onClick={() => { setError(''); setSaved(false); setReload(value => value + 1) }}>Reload business settings</button></div>}
    {saved && <div className="notice" role="status">Business settings saved.</div>}
    {settings ? <form key={settings.revision} className="exchange-form" onSubmit={save}>
      <fieldset className="finance-fields" disabled={!mayEdit || busy}>
        <label>Trading name on invoices<input name="trading_name" maxLength={150} defaultValue={settings.trading_name}/></label>
        <label>Next invoice sequence number<input name="next_invoice_number" type="number" step={1}
          min={settings.next_invoice_number} max={999999999} placeholder={String(settings.next_invoice_number)}/>
          <small>Invoices use INV- followed by the sequence number. Leave this blank to continue the current sequence.</small></label>
        <label>Default warehouse for new stock transactions<select name="warehouse_id" defaultValue={settings.warehouse_id ?? ''}>
          <option value="">Use {settings.warehouses.find(location => location.main)?.name ?? 'Main Shop'}</option>
          {settings.warehouses.filter(location => !location.main).map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
        </select></label>
      </fieldset>
      {mayEdit && <div><button className="primary" disabled={busy}><Save size={17}/>{busy ? 'Saving…' : 'Save business settings'}</button></div>}
    </form> : !error && <div className="empty" role="status">Loading business settings…</div>}
  </section>
}
