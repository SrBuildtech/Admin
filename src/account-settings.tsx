import { useState, type FormEvent } from 'react'
import { errorMessage, supabase, type Access } from './access'
import { Modal } from './controls'

export function accountPhoto(value: unknown) {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && url.hostname.endsWith('.googleusercontent.com') && !url.username && !url.password) return url.href
  } catch { /* Accounts without a valid photo use initials. */ }
}

export function AccountSettings({ access, close }: { access: Access; close: () => void }) {
  const [working,setWorking]=useState(false)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || working) return
    const name = String(new FormData(event.currentTarget).get('display_name') ?? '').trim()
    if (!name) { setError('Enter a display name.'); return }
    setError('')
    setMessage('')
    setWorking(true)
    try {
      const { error } = await supabase.auth.updateUser({data:{display_name:name}})
      if (error) throw error
      setMessage('Display name saved.')
    } catch (err) { setError(errorMessage(err)) }
    finally { setWorking(false) }
  }

  return <Modal title="Account settings" close={close} busy={working}>
    <form onSubmit={save}>
      <div className="modal-body">
        <div><p className="member-email">{access.email}</p><p>{access.role}</p></div>
        <label>Display name<input name="display_name" autoComplete="name" required maxLength={120} defaultValue={access.display_name}/></label>
        {message && <div className="notice" role="status">{message}</div>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
      <div className="modal-footer"><button className="primary" disabled={working}>{working?'Saving…':'Save display name'}</button></div>
    </form>
  </Modal>
}
