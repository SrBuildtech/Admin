import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LockKeyhole, LogOut, ShieldCheck } from 'lucide-react'
import { supabase, rpc, errorMessage, clearPortalTabToken, type Access } from './access'
import { Workspace } from './workspace'
import { announcePinChange, off, pinEvent, portalPin, PinSettings, PinUnlock, type PinState } from './portal-pin'
import loginArtwork from './assets/login-building-1800.webp'
import compactLoginArtwork from './assets/login-building-864.webp'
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
  const [pin,setPin] = useState<PinState>(off)
  const [profile,setProfile] = useState(false)
  const subject = useRef<string | undefined>(undefined)
  const accessEpoch = useRef(0)

  useEffect(() => {
    function pause(event: PageTransitionEvent) {
      if (event.persisted) document.documentElement.classList.add('portal-paused')
    }
    function resume(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener('pagehide',pause)
    window.addEventListener('pageshow',resume)
    return () => {
      window.removeEventListener('pagehide',pause)
      window.removeEventListener('pageshow',resume)
    }
  },[])

  useEffect(() => {
    if (!signedIn) return
    function recheck() { setAttempt(value => value+1) }
    function changed(event: StorageEvent) {
      if (event.key !== pinEvent) return
      accessEpoch.current++
      setAccess(null)
      setProfile(false)
      setStatus('loading')
      recheck()
    }
    window.addEventListener('storage',changed)
    window.addEventListener('focus',recheck)
    return () => {
      window.removeEventListener('storage',changed)
      window.removeEventListener('focus',recheck)
    }
  },[signedIn])

  useEffect(() => {
    if (!supabase) return
    let current = true
    let generation = 0
    let lookup: ReturnType<typeof setTimeout>
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        clearTimeout(lookup)
        const version = ++generation
        const epoch = accessEpoch.current
        setSignedIn(Boolean(session))
        const nextSubject = session?.user.id
        if (subject.current !== nextSubject) {
          subject.current = nextSubject
          setAccess(null)
          setError('')
          setProfile(false)
          setPin(off)
          if (session) setStatus('loading')
        }
        if (!session) {
          setAccess(null)
          setStatus('ready')
          return
        }
        lookup = setTimeout(async () => {
          try {
            const pinState = await portalPin('status')
            if (!current || version !== generation || epoch !== accessEpoch.current) return
            setPin(pinState)
            if (pinState.locked) {
              setAccess(null)
              setProfile(false)
              setError('')
              setStatus('ready')
              return
            }
            const token = sessionStorage.getItem(inviteKey)
            let inviteError = ''
            if (token) {
              try {
                await rpc('erp_accept_invitation', { invite_token: token })
                sessionStorage.removeItem(inviteKey)
              } catch (err) { inviteError = errorMessage(err) }
            }
            const membership = await rpc<Access | null>('erp_session')
            if (current && version === generation && epoch === accessEpoch.current) {
              setAccess(membership)
              setError(membership ? '' : inviteError)
              setStatus('ready')
            }
          } catch (err) {
            if (current && version === generation && epoch === accessEpoch.current) {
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
      accessEpoch.current++
      clearPortalTabToken()
      setSignedIn(false)
      setAccess(null)
      setPin(off)
      setProfile(false)
    } catch (err) { setError(errorMessage(err)) }
    finally { setWorking(false) }
  }

  function updatePin(next: PinState) {
    setPin(next)
    if (next.locked) {
      accessEpoch.current++
      setProfile(false)
      setAccess(null)
    }
  }

  async function lock() {
    if (working) return
    accessEpoch.current++
    setWorking(true)
    setAccess(null)
    setProfile(false)
    setPin({ ...pin, locked:true })
    try {
      updatePin(await portalPin('lock'))
      announcePinChange()
    } catch (err) { setError(errorMessage(err)) }
    finally {
      clearPortalTabToken()
      setWorking(false)
      setAttempt(value => value+1)
    }
  }

  if (access) return <>
    <Workspace access={access} signOut={signOut} lock={pin.enabled ? lock : undefined}
      openProfile={() => setProfile(true)} busy={working} accountError={error}/>
    {profile && <PinSettings email={access.email} enabled={pin.enabled} onUpdate={updatePin} close={() => setProfile(false)}/>}
  </>

  if (status === 'loading') return <main className="portal-loading" role="status">
    <span aria-hidden="true" className="loading-ring"/><p>Loading your workspace…</p>
  </main>

  const invited = Boolean(sessionStorage.getItem(inviteKey))
  const callbackError = new URLSearchParams(window.location.search).get('error_description')
  const googleButton = <button className="primary google" onClick={signIn} disabled={working}>
    {working ? 'Opening Google…' : 'Continue with Google'}
  </button>
  if (!signedIn && !invited && supabase) return <main className="entry-main entry-with-art" aria-label="Sign in">
    <section className="entry-login" aria-labelledby="login-title">
      <header className="entry-login-header">
        <div className="entry-note">
          <p className="entry-privacy"><ShieldCheck size={16} aria-hidden="true"/> Private Workspace</p>
          <p>Build by Damcraft Studio</p>
        </div>
        <div className="entry-intro">
          <h1 id="login-title">SR Build Tech</h1>
          <p>Business Management</p>
        </div>
      </header>
      <div className="entry-artwork">
        <img className="entry-art" src={loginArtwork} srcSet={compactLoginArtwork+' 864w, '+loginArtwork+' 1800w'}
          sizes="(width < 700px) and (height < 640px) min(100vw, 47svh), (width < 700px) min(100vw, 56.8svh), min(calc(54vw - 1.2rem), 98svh)"
          alt="" fetchPriority="high"/>
      </div>
      <div className="entry-login-actions">
        <p>Continue with your approved Google account.</p>
        {(error || callbackError) && <div className="notice error" role="alert">{error || callbackError}</div>}
        {googleButton}
        <p className="entry-note">Need access? Ask your administrator for an invitation.</p>
      </div>
    </section>
  </main>

  return <main className="entry-main">
    <section className="entry-card">
      <span className="feature-icon"><LockKeyhole size={24}/></span>
      {signedIn && pin.locked && status === 'ready' ? <>
        {error && <div className="notice error" role="alert">{error}</div>}
        <PinUnlock state={pin} signOut={signOut} working={working} onUpdate={next => {
          updatePin(next)
          if (!next.locked && !next.message) {
            setStatus('loading')
            setAttempt(value => value+1)
          }
        }}/>
      </> : <>
        <h1>{signedIn ? 'Portal access' : invited ? 'Accept your invitation' : 'Sign in to your workspace'}</h1>
        <p>{signedIn ? 'An active membership is required to open the portal.' : invited ? 'Continue with the Google account that received the invitation.' : 'Continue with your approved Google account.'}</p>
        {(error || callbackError) && <div className="notice error" role="alert">{error || callbackError}</div>}
        {!supabase && <div className="notice">Connect this installation to Supabase to enable sign-in.</div>}
        {supabase && (signedIn ? <div className="entry-actions">
          {status === 'error' && <button className="primary" onClick={() => { setStatus('loading'); setAttempt(attempt + 1) }}>Retry</button>}
          <button className="secondary" disabled={working} onClick={signOut}><LogOut size={17}/> Sign out</button>
        </div> : googleButton)}
      </>}
    </section>
  </main>
}

createRoot(document.getElementById('root')!).render(<App/>)
