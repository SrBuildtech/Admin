import { Children, isValidElement, useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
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

export function SearchableSelect({ children, value, defaultValue, onChange, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const [query,setQuery] = useState('')
  const [chosen,setChosen] = useState(defaultValue)
  const options = Children.toArray(children)
  const optionName = (option: ReactNode): string =>
    isValidElement<{ label?: string; children?: ReactNode }>(option) ? option.props.label ??
      Children.toArray(option.props.children).map(child => typeof child==='string' || typeof child==='number' ? String(child) : '').join('') : ''
  const optionsWithValues = options.filter(option=>isValidElement<{ value?: string }>(option) && option.type==='option' &&
    option.props.value!=='')
  const searchable = !props.multiple && optionsWithValues.length>12
  const term = query.trim().toLocaleLowerCase()
  const list = searchable && term ? options.filter(option => {
    if (!isValidElement<{ value?: string }>(option) || option.type!=='option') return true
    const optionValue = option.props.value ?? optionName(option)
    return optionValue==='' || String(optionValue)===String(value ?? chosen) ||
      optionName(option).toLocaleLowerCase().includes(term)
  }) : options
  const select = <select {...props} value={value} defaultValue={defaultValue} onChange={event=>{
    setChosen(event.currentTarget.value)
    setQuery('')
    onChange?.(event)
  }}>{list}</select>
  return searchable ? <span className="select-search">{select}
    <input type="search" aria-label={'Search '+(props['aria-label'] ?? 'options')} placeholder="Search options…"
      value={query} disabled={props.disabled} onChange={event=>setQuery(event.target.value)}
      onKeyDown={event=>{if(event.key==='Enter')event.preventDefault()}}/>
  </span> : select
}

export function RemovableFile({ label, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>,'type'|'onChange'> & { label: string }) {
  const ref = useRef<HTMLInputElement>(null)
  const [selected,setSelected] = useState(false)
  useEffect(()=>{
    const form=ref.current?.form
    const reset=()=>setSelected(false)
    form?.addEventListener('reset',reset)
    return()=>form?.removeEventListener('reset',reset)
  },[])
  return <div className="file-picker">
    <label>{label}<input {...props} ref={ref} type="file" onChange={event=>setSelected(Boolean(event.target.files?.length))}/></label>
    {selected && <button type="button" className="secondary" disabled={props.disabled} onClick={()=>{
      if (ref.current) ref.current.value=''
      setSelected(false)
    }}><X size={16}/> Remove file</button>}
  </div>
}
