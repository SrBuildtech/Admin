import { RemovableFile } from './controls'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Download, Paperclip } from 'lucide-react'
import { errorMessage, rpc } from './access'

type Proof = { id: string; filename: string }
const types = new Set(['image/jpeg', 'image/png', 'application/pdf'])

export function DeliveryProofs({ delivery, editable }: { delivery: string; editable: boolean }) {
  const [proofs, setProofs] = useState<Proof[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const pending = useRef<{ file: File; key: string } | null>(null)

  useEffect(() => {
    let current = true
    rpc<Proof[]>('erp_delivery_proofs', { delivery_key: delivery }).then(rows => {
      if (current) setProofs(rows)
    }).catch(err => { if (current) setError(errorMessage(err)) })
    return () => { current = false }
  }, [delivery, revision])

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const file = new FormData(form).get('proof')
    if (!(file instanceof File) || !types.has(file.type) || file.size === 0 || file.size > 2097152) {
      setError('Choose a JPEG, PNG, or PDF file up to 2 MB.')
      return
    }
    const selection = form.querySelector<HTMLInputElement>('input[type=file]')?.files?.[0] ?? file
    if (pending.current?.file !== selection) pending.current = { file: selection, key: crypto.randomUUID() }
    setBusy(true)
    setError('')
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const chunks: string[] = []
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)))
      }
      await rpc('erp_delivery_proof_add', { delivery_key: delivery, proof_key: pending.current.key,
        filename: file.name, media_type: file.type, content_base64: btoa(chunks.join('')) })
      form.reset()
      refresh(value => value + 1)
    } catch (err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  async function download(proof: Proof) {
    setBusy(true)
    setError('')
    try {
      const result = await rpc<{ filename: string; content: string } | null>('erp_delivery_proofs', {
        delivery_key: delivery, proof_key: proof.id,
      })
      if (!result) throw new Error('Proof file is unavailable.')
      const bytes = Uint8Array.from(atob(result.content), char => char.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
      const link = document.createElement('a')
      link.href = url
      link.download = result.filename
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  return <section className="finance-fields">
    <h3>Proof attachments</h3>
    {proofs?.length ? <ul>{proofs.map(proof => <li key={proof.id}><button className="quiet" disabled={busy}
      onClick={() => download(proof)}><Download size={15}/> {proof.filename}</button></li>)}</ul>
      : <p>{proofs ? 'No proof files attached.' : error ? '' : 'Loading proof files…'}</p>}
    {editable && <form className="finance-fields" onSubmit={upload}>
      <RemovableFile label="JPEG, PNG, or PDF (up to 2 MB)" name="proof" accept="image/jpeg,image/png,application/pdf"
        required disabled={busy}/>
      <div><button className="secondary" disabled={busy}><Paperclip size={15}/> Attach proof</button></div>
    </form>}
    {error && <div className="notice error" role="alert">{error}</div>}
  </section>
}
