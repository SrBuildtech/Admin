import { useEffect, useState, type FormEvent } from 'react'
import { LockKeyhole } from 'lucide-react'
import { errorMessage, rpc } from './access'
import { Modal } from './controls'

export type PinState = { enabled: boolean; locked: boolean; retry_at?: string | null; message?: string | null }
export const off: PinState = { enabled:false, locked:false }
export const pinEvent = 'srb-portal-pin-change'

export function portalPin(operation: 'status' | 'enable' | 'unlock' | 'lock' | 'change' | 'remove', pin?: string, nextPin?: string) {
  return rpc<PinState>('erp_portal_pin', { operation, pin:pin ?? null, next_pin:nextPin ?? null })
}

export function announcePinChange() {
  // Only a change marker is shared with other tabs. The unlock token stays in memory.
  try { localStorage.setItem(pinEvent, crypto.randomUUID()) } catch { /* Other tabs still check on focus. */ }
}

function PinField({ label, name, newPin = false, autoFocus = false }: {
  label: string; name: string; newPin?: boolean; autoFocus?: boolean
}) {
  return <label>{label}<input name={name} type="password" inputMode="numeric" autoComplete={newPin?'new-password':'off'}
    pattern="[0-9]{6}" minLength={6} maxLength={6} autoFocus={autoFocus} required/></label>
}

export function PinUnlock({ state, onUpdate, signOut, working }: {
  state: PinState; onUpdate: (next: PinState) => void; signOut: () => void; working: boolean
}) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [now,setNow] = useState(Date.now)
  const retryAt = state.retry_at ? Date.parse(state.retry_at) : 0
  const waiting = retryAt>now

  useEffect(() => {
    if (retryAt<=Date.now()) { setNow(Date.now()); return }
    const timer = window.setTimeout(() => setNow(Date.now()), retryAt-Date.now()+100)
    return () => window.clearTimeout(timer)
  },[retryAt])

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (waiting || busy) return
    const form = event.currentTarget
    const pin = String(new FormData(form).get('pin') ?? '')
    form.reset()
    setBusy(true)
    setError('')
    try {
      const next = await portalPin('unlock',pin)
      setError(next.retry_at ? '' : next.message ?? '')
      onUpdate(next)
      if (next.retry_at) announcePinChange()
    } catch (err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  return <>
    <h1>Unlock your workspace</h1>
    <p>Enter the six-digit PIN for this browser session.</p>
    {waiting ? <div className="notice" role="status">Too many attempts. Try again after {new Date(retryAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})} or sign in with Google.</div> :
      <form className="pin-form" onSubmit={unlock}>
        <PinField label="Portal PIN" name="pin" autoFocus/>
        {error && <div className="notice error" role="alert">{error}</div>}
        <button className="primary" disabled={busy || working}><LockKeyhole size={17}/>{busy?'Checking PIN…':'Unlock portal'}</button>
      </form>}
    <button className="secondary" disabled={busy || working} onClick={signOut}>Sign out to use Google</button>
  </>
}

export function PinSettings({ email, enabled, onUpdate, close }: {
  email: string; enabled: boolean; onUpdate: (next: PinState) => void; close: () => void
}) {
  const [mode,setMode] = useState<'change'|'remove'>('change')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const actual = enabled ? mode : 'enable'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const nextPin = String(fields.get('next_pin') ?? '')
    if (actual!=='remove' && nextPin!==fields.get('confirm_pin')) {
      setError('The new PIN and confirmation must match.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const next = await portalPin(actual,String(fields.get('pin') ?? ''),nextPin)
      form.reset()
      onUpdate(next)
      if (next.message) {
        if (next.retry_at) announcePinChange()
        setError(next.message)
        return
      }
      announcePinChange()
      close()
    } catch (err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  return <Modal title="Profile security" close={close} busy={busy}>
    <form onSubmit={save}>
      <div className="modal-body">
        <div><p className="member-email">{email}</p><p>PIN lock is {enabled?'on':'off'} for this browser session.</p></div>
        <p className="hint">Reopening or refreshing the portal asks for your PIN. Signing out ends this session and requires Google sign-in.</p>
        {enabled && <label>Manage PIN<select value={mode} disabled={busy} onChange={event => { setMode(event.target.value as typeof mode);setError('') }}>
          <option value="change">Change PIN</option><option value="remove">Turn off PIN lock</option>
        </select></label>}
        <fieldset className="pin-form" key={actual} disabled={busy}>
          {enabled && <PinField label="Current PIN" name="pin"/>}
          {actual!=='remove' && <>
            <PinField label="New six-digit PIN" name="next_pin" newPin/>
            <PinField label="Confirm PIN" name="confirm_pin" newPin/>
          </>}
        </fieldset>
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
      <div className="modal-footer">
        <button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy}>{busy?'Saving…':actual==='remove'?'Turn off PIN lock':'Save PIN'}</button>
      </div>
    </form>
  </Modal>
}
