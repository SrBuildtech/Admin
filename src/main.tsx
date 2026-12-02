import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LockKeyhole, LogOut, ShieldCheck } from 'lucide-react'
import { supabase, rpc, errorMessage, type Access } from './access'
import { Brand, Workspace } from './workspace'
import './style.css'

const inviteKey = 'sr-build-tech-invitation'
const fragment = new URLSearchParams(window.location.hash.slice(1))
const invitation = fragment.get('invite')
if (invitation && /^[a-f0-9-]{36}$/i.test(invitation)) {
  sessionStorage.setItem(inviteKey, invitation)
  history.replaceState(null, '', window.location.pathname + window.location.search)
}

function App() {
  const [signedIn, setSignedIn] = useState(false)
  const [access, setAccess] = useState<Access | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(supabase ? 'loading' : 'ready')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!supabase) return
    let current = true
    let generation = 0
    let subject: string | undefined
    let lookup: ReturnType<typeof setTimeout>
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        clearTimeout(lookup)
        const version = ++generation
        setSignedIn(Boolean(session))
        const nextSubject = session?.user.id
        if (subject !== nextSubject) {
          subject = nextSubject
          setAccess(null)
          setError('')
          if (session) setStatus('loading')
        }
        if (!session) {
          setAccess(null)
          setStatus('ready')
          return
        }
        lookup = setTimeout(async () => {
          try {
            const token = sessionStorage.getItem(inviteKey)
            let inviteError = ''
            if (token) {
              try {
                await rpc('erp_accept_invitation', { invite_token: token })
                sessionStorage.removeItem(inviteKey)
              } catch (err) { inviteError = errorMessage(err) }
            }
            const membership = await rpc<Access | null>('erp_session')
            if (current && version === generation) {
              setAccess(membership)
              setError(membership ? '' : inviteError)
              setStatus('ready')
            }
          } catch (err) {
            if (current && version === generation) {
              setAccess(null)
              setError(errorMessage(err))
              setStatus('error')
            }
          }
        }, 0)
      }
    })
    return () => { current = false; clearTimeout(lookup); data.subscription.unsubscribe() }
  }, [attempt])

  async function signIn() {
    if (!supabase) return
    setWorking(true)
    setError('')
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin + window.location.pathname, queryParams: { prompt: 'select_account' } },
      })
      if (error) throw new Error(error.message)
    } catch (err) { setError(errorMessage(err)); setWorking(false) }
  }

  async function signOut() {
    setWorking(true)
    setError('')
    try {
      const result = await supabase?.auth.signOut({ scope: 'local' })
      if (result?.error) throw new Error(result.error.message)
      setSignedIn(false)
      setAccess(null)
    } catch (err) { setError(errorMessage(err)) }
    finally { setWorking(false) }
  }

  if (access) return <Workspace access={access} signOut={signOut} busy={working} accountError={error}/>

  const invited = Boolean(sessionStorage.getItem(inviteKey))
  const callbackError = new URLSearchParams(window.location.search).get('error_description')
  return <div className="entry">
    <aside className="entry-brand">
      <Brand/>
      <div className="building-grid" aria-hidden="true"><i/><i/><i/><i/><i/><i/><i/><i/><i/></div>
      <div className="brand-caption"><span><ShieldCheck size={18}/> Private workspace</span><p>SR Build Tech<br/>Business Management</p></div>
    </aside>
    <main className="entry-main">
      <div className="mobile-brand"><Brand/></div>
      <section className="entry-card" aria-busy={status === 'loading'}>
        <span className="feature-icon"><LockKeyhole size={24}/></span>
        <h1>{signedIn ? 'Portal access' : invited ? 'Accept your invitation' : 'Sign in to your workspace'}</h1>
        <p>{status === 'loading' ? 'Checking your session…' : signedIn ? 'An active membership is required to open the portal.' : invited ? 'Continue with the Google account that received the invitation.' : 'Continue with your approved Google account.'}</p>
        {(error || callbackError) && <div className="notice error" role="alert">{error || callbackError}</div>}
        {!supabase && <div className="notice">Connect this installation to Supabase to enable sign-in.</div>}
        {status !== 'loading' && supabase && (signedIn ? <div className="entry-actions">
          {status === 'error' && <button className="primary" onClick={() => { setStatus('loading'); setAttempt(attempt + 1) }}>Retry</button>}
          <button className="secondary" disabled={working} onClick={signOut}><LogOut size={17}/> Sign out</button>
        </div> : <button className="primary google" onClick={signIn} disabled={working}><span aria-hidden="true">G</span>{working ? 'Opening Google…' : 'Continue with Google'}</button>)}
        {!signedIn && !invited && <p className="entry-note">New to the portal? Ask your administrator for an invitation.</p>}
      </section>
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
