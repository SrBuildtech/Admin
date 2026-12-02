import { useEffect, useRef, type ReactNode } from 'react'
import { Activity, X } from 'lucide-react'

export function Table({ headers, children, empty }: { headers: string[]; children: ReactNode; empty: string | false }) {
  return empty ? <div className="empty"><Activity size={23}/><p>{empty}</p></div> : <div className="table-scroll"><table><thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
}

export function Modal({ title, close, busy = false, wide = false, children }: { title: string; close: () => void; busy?: boolean; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog className={wide ? 'wide' : undefined} ref={ref} aria-labelledby="modal-title" onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="modal-head"><h2 id="modal-title">{title}</h2><button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={close}><X size={20}/></button></div>{children}
  </dialog>
}
