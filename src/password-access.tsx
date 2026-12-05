import { useState, type FormEvent } from 'react'
import { errorMessage, rpc, supabase } from './access'

type Mode = 'sign-in' | 'invite' | 'reset'

export function PasswordAccess({ invitation, fallback, onVerifyInvite }: {
  invitation?: string; fallback: React.ReactNode; onVerifyInvite: (email: string | null) => void
}) {
  const [mode, setMode] = useState<Mode>(invitation ? 'invite' : 'sign-in')
  const [email, setEmail] = useState('')
  const [challenge, setChallenge] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  function open(next: Mode) {
    setMode(next)
    setChallenge(false)
    setError('')
    setMessage('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || working) return
    const data = new FormData(event.currentTarget)
    const address = email.trim().toLowerCase()
    setWorking(true)
    setError('')
    setMessage('')
    try {
      const portal = window.location.origin + window.location.pathname
      if (challenge) {
        if (mode === 'invite' && !await matches(invitation, address)) throw new Error(invitationError)
        if (mode === 'invite') onVerifyInvite(address)
        try {
          const { data: verification, error } = await supabase.auth.verifyOtp({
            email:address, token:String(data.get('code')).trim(), type:mode === 'invite' ? 'email' : 'recovery',
          })
          if (error) throw error
          if (!verification.session) throw new Error('Email verification did not complete. Try again.')
        } catch (err) {
          if (mode === 'invite') onVerifyInvite(null)
          throw err
        }
      } else if (mode === 'sign-in') {
        const { error } = await supabase.auth.signInWithPassword({ email:address, password:String(data.get('password')) })
        if (error) throw error
      } else if (mode === 'invite') {
        if (!await matches(invitation, address)) throw new Error(invitationError)
        const { error } = await supabase.auth.signInWithOtp({
          email:address, options:{ emailRedirectTo:portal, shouldCreateUser:true },
        })
        if (error) throw error
        setEmail(address)
        setChallenge(true)
        setMessage('Enter the verification code sent to your email to continue.')
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(address,{ redirectTo:portal })
        if (error) throw error
        setEmail(address)
        setChallenge(true)
        setMessage('If your email has an account, you’ll receive a password reset code.')
      }
    } catch (err) { setError(errorMessage(err)) }
    finally { setWorking(false) }
  }

  return <>
    {mode === 'invite' && <h2>Accept your invitation</h2>}
    {mode === 'reset' && <h2>Reset your password</h2>}
    {mode === 'sign-in' && <p>Sign in with your approved email address.</p>}
    {mode === 'invite' && !challenge && <p>Use the email address that received your invitation.</p>}
    <form className="entry-auth-form" key={mode + challenge} onSubmit={submit}>
      {!challenge && <label>Email<input name="email" type="email" autoComplete="username" required
        value={email} onChange={event => setEmail(event.target.value)} disabled={working}/></label>}
      {challenge ? <label>Verification code<input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required autoFocus/></label> :
        mode === 'sign-in' ? <label>Password<input name="password" type="password" autoComplete="current-password" required/></label> : null}
      {message && <p role="status">{message}</p>}
      {error && <div className="notice error" role="alert">{error}</div>}
      <button className="primary google" disabled={working}>{working?'Please wait…':challenge?'Verify email':
        mode==='invite'?'Send verification code':mode==='reset'?'Send reset code':'Sign in'}</button>
    </form>
    <div className="entry-auth-links">
      {mode === 'reset' || challenge ? <button className="quiet" disabled={working} onClick={() => open(invitation ? 'invite' : 'sign-in')}>Back</button> :
        <button className="quiet" disabled={working} onClick={() => open('reset')}>Forgot password?</button>}
      {invitation && mode !== 'sign-in' && <button className="quiet" disabled={working} onClick={() => open('sign-in')}>Use existing account</button>}
      {invitation && mode === 'sign-in' && <button className="quiet" disabled={working} onClick={() => open('invite')}>Back to invitation</button>}
    </div>
    {mode !== 'reset' && !challenge && fallback}
  </>
}

const invitationError = 'This invitation is invalid, expired, or belongs to a different email address.'
const matches = (invitation: string | undefined, email: string) => rpc<boolean>('erp_invitation_matches', { invite_token:invitation, address:email })

function NewPasswordFields() {
  return <>
    <label>New password<input name="password" type="password" autoComplete="new-password" minLength={12} required/></label>
    <label>Confirm password<input name="confirm_password" type="password" autoComplete="new-password" minLength={12} required/></label>
    <p className="entry-note">Use at least 12 characters.</p>
  </>
}

function readNewPassword(data: FormData) {
  const password = String(data.get('password') ?? '')
  if (password.length < 12 || new TextEncoder().encode(password).length > 72) throw new Error('Use at least 12 characters and no more than 72 bytes.')
  if (password !== data.get('confirm_password')) throw new Error('The passwords must match.')
  return password
}

export function PasswordSettings({ purpose = 'profile', onSaved }: { purpose?: 'profile' | 'invite' | 'reset'; onSaved?: () => void }) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [needsCode,setNeedsCode] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || working) return
    const form = event.currentTarget
    setWorking(true)
    setError('')
    setMessage('')
    try {
      const fields = new FormData(form)
      const password = readNewPassword(fields)
      const nonce = String(fields.get('code') ?? '').trim()
      const { error } = await supabase.auth.updateUser({password, ...(nonce && {nonce})})
      if (error?.code === 'reauthentication_needed' && !nonce) {
        const { error: challengeError } = await supabase.auth.reauthenticate()
        if (challengeError) throw challengeError
        setNeedsCode(true)
        setMessage('Enter the security code sent to your email.')
        return
      }
      if (error) throw error
      form.reset()
      setNeedsCode(false)
      setMessage('Password saved.')
      onSaved?.()
    } catch (err) { setError(errorMessage(err)) }
    finally { setWorking(false) }
  }
  return <form className="entry-auth-form" onSubmit={save}>
    <h2>{purpose==='invite'?'Create your password':purpose==='reset'?'Set a new password':'Set or change your password'}</h2>
    <NewPasswordFields/>
    {needsCode && <label>Security code<input name="code" inputMode="numeric" autoComplete="one-time-code" required/></label>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {message && <p role="status">{message}</p>}
    <button className="primary google" disabled={working}>{working?'Saving…':'Save password'}</button>
  </form>
}
