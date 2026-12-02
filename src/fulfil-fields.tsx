import { useEffect, useState } from 'react'
import { errorMessage, rpc } from './access'

export type Location = { id: string; name: string; main: boolean }

export function useWarehouses(enabled: boolean, revision = 0) {
  const [locations,setLocations] = useState<Location[]>([])
  const [error,setError] = useState('')
  useEffect(() => {
    if (!enabled) return
    let current = true
    rpc<Location[]>('erp_fulfil_choices',{ choice:'warehouses' }).then(result => {
      if (current) setLocations(result)
    }).catch(err => { if (current) setError(errorMessage(err)) })
    return () => { current = false }
  },[enabled,revision])
  return { locations,error }
}

export function WarehouseSelect({ locations, name, label }: { locations: Location[]; name: string; label: string }) {
  return <label>{label}<select name={name} required defaultValue=""><option value="" disabled>Select a warehouse</option>
    {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
  </select></label>
}

export function WarehouseField({ label, value, select }: { label: string; value: string; select: (value: string) => void }) {
  const { locations } = useWarehouses(true)
  if (locations.length<2) return null
  return <label>{label}<select value={value} onChange={event => select(event.target.value)}>
    <option value="">{locations.find(location=>location.main)?.name ?? 'Main Shop'} (default)</option>
    {locations.filter(location=>!location.main).map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
  </select></label>
}
