import { useState } from 'react'
import { Download, FileSpreadsheet } from 'lucide-react'
import { errorMessage } from './access'
import { SearchableSelect, Table } from './controls'
import { compareLookup, lookupFields, lookupStatuses, lookupText, type LookupGrid, type LookupMode, type LookupStatus, type LookupValue } from './workbook-lookup'
import { writeWorkbook } from './workbook'

type Workbook = { name: string; id?: string; sheets: { sheet: string; data: LookupGrid }[] }
type Selection = { sheet: number; key?: number; value?: number }
type Result = ReturnType<typeof compareLookup>
const initial: Selection = { sheet:0 }
const pageSize = 30
const statuses = Object.keys(lookupStatuses) as LookupStatus[]
const numbers = new Intl.NumberFormat('en-IN',{maximumFractionDigits:8})
const display = (value: LookupValue) => typeof value==='number' ? numbers.format(value) : lookupText(value) || '—'

async function readWorkbook(file: File): Promise<Workbook> {
  if (!file.name.toLowerCase().endsWith('.xlsx') || file.size>5_000_000) throw new Error('Choose an .xlsx file up to 5 MB.')
  const { default: read } = await import('read-excel-file/browser')
  const sheets = await read(file)
  if (sheets.reduce((total,sheet)=>total+sheet.data.reduce((cells,row)=>cells+row.length,0),0)>250_000)
    throw new Error('This workbook exceeds 250,000 cells. Split it into smaller files.')
  const metadata = sheets.find(sheet=>sheet.sheet==='Export details')
  const id = metadata?.data.find(row=>row[0]==='Workbook ID')?.[1]
  const available = sheets.filter(sheet=>sheet!==metadata && sheet.data.some(row=>row.some(cell=>cell!==null)))
  if (!available.length) throw new Error('This workbook has no data sheets.')
  return { name:file.name,id:typeof id==='string'?id:undefined,sheets:available }
}

export function ExcelLookup({ canExport }: { canExport: boolean }) {
  const [mode,setMode] = useState<LookupMode>('vertical')
  const [workbookA,setWorkbookA] = useState<Workbook>()
  const [workbookB,setWorkbookB] = useState<Workbook>()
  const [choiceA,setChoiceA] = useState<Selection>(initial)
  const [choiceB,setChoiceB] = useState<Selection>(initial)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [result,setResult] = useState<Result>()

  const sideA = source(workbookA,choiceA,mode)
  const sideB = source(workbookB ?? workbookA,choiceB,mode)
  const formula = mode==='vertical' ? 'VLOOKUP' : 'HLOOKUP'

  function updateSelection(side: 'A'|'B',choice: Selection) {
    if (side==='A') setChoiceA(choice)
    else setChoiceB(choice)
    setResult(undefined)
  }

  function clearFile(side: 'A'|'B') {
    if (side==='A') {
      setWorkbookA(undefined)
      if (!workbookB) setChoiceB(initial)
    } else setWorkbookB(undefined)
    updateSelection(side,initial)
    setError('')
  }

  async function upload(side: 'A'|'B',file: File) {
    setBusy(true);setError('')
    try {
      const workbook = await readWorkbook(file)
      if (side==='A') {
        setWorkbookA(workbook)
        if (!workbookB) setChoiceB({sheet:workbook.sheets.length>1?1:0})
      } else setWorkbookB(workbook)
      updateSelection(side,initial)
    } catch(err) { setError(errorMessage(err)) }
    finally { setBusy(false) }
  }

  return <>
    <section className="panel">
      <div className="panel-head"><div><h2>Compare worksheets</h2><p>Match records by a shared code, such as Record code, SKU, or invoice number.</p></div></div>
      <div className="exchange-form">
        <label>Lookup method<SearchableSelect aria-label="Lookup method" value={mode} onChange={event=>{
          setMode(event.target.value as LookupMode);setChoiceA({sheet:choiceA.sheet});setChoiceB({sheet:choiceB.sheet});setResult(undefined)
        }}>
          <option value="vertical">VLOOKUP (keys down a column)</option>
          <option value="horizontal">HLOOKUP (keys across a row)</option>
        </SearchableSelect></label>
        <p className="hint">Use {mode==='vertical'?'row 1 for field names':'column A for row labels'}. Each record code should appear once per sheet. Files are compared in this browser.</p>
        <div className="field-grid lookup-sources">
          {(['A','B'] as const).map(side=>{
            const a = side==='A'
            const uploaded = a ? workbookA : workbookB
            const book = a ? workbookA : workbookB ?? workbookA
            const chosen = a ? sideA : sideB
            return <fieldset key={side} className="permission-set">
              <legend>Workbook {side}{!a&&!uploaded?' (optional)':''}</legend>
              <label>Choose workbook {side}<input aria-label={'Choose workbook '+side} type="file" accept=".xlsx" disabled={busy}
                onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void upload(side,file)}}/></label>
              {uploaded && <div className="lookup-file"><FileSpreadsheet size={16}/><span>{uploaded.name}</span>
                <button type="button" className="quiet" disabled={busy} onClick={()=>clearFile(side)}>Remove</button></div>}
              {book?.id && <p className="hint lookup-code">Workbook ID {book.id}</p>}
              {!a && !uploaded && <p className="hint">Leave blank to compare two sheets from workbook A.</p>}
              {book && chosen && <div className="lookup-fields">
                <label>Sheet<SearchableSelect aria-label={'Sheet '+side} value={chosen.sheet} onChange={event=>updateSelection(side,{sheet:Number(event.target.value)})}>
                  {book.sheets.map((sheet,index)=><option key={index} value={index}>{sheet.sheet}</option>)}
                </SearchableSelect></label>
                {chosen.fields.length>=2 ? <>
                  <label>Match by<SearchableSelect aria-label={'Match by '+side} value={chosen.key} onChange={event=>updateSelection(side,{sheet:chosen.sheet,key:Number(event.target.value),value:chosen.value})}>
                    {chosen.fields.map(field=><option key={field.index} value={field.index}>{field.label}</option>)}
                  </SearchableSelect></label>
                  <label>Compare value<SearchableSelect aria-label={'Compare value '+side} value={chosen.value} onChange={event=>updateSelection(side,{sheet:chosen.sheet,key:chosen.key,value:Number(event.target.value)})}>
                    {chosen.fields.filter(field=>field.index!==chosen.key).map(field=><option key={field.index} value={field.index}>{field.label}</option>)}
                  </SearchableSelect></label>
                </> : <p className="hint">{chosen.tooManyFields ? 'Choose a sheet with no more than 250 fields in this orientation.' :
                  'Choose a sheet with at least two '+(mode==='vertical'?'columns.':'rows.')}</p>}
              </div>}
            </fieldset>
          })}
        </div>
        {error && <p className="notice error" role="alert">{error}</p>}
        <div className="exchange-actions"><button type="button" className="primary" disabled={busy || !sideA?.ready || !sideB?.ready} onClick={()=>{
          if (sideA && sideB) setResult(compareLookup(sideA,sideB,mode))
        }}>{busy?'Reading workbook…':'Run '+formula}</button></div>
      </div>
    </section>
    {result && <LookupResults key={JSON.stringify([mode,choiceA,choiceB])} result={result} formula={formula}
      labels={[sideA?.fields[sideA.value]?.name || 'A',sideB?.fields[sideB.value]?.name || 'B']} canExport={canExport}/>}
  </>
}

function source(workbook: Workbook | undefined,choice: Selection,mode: LookupMode) {
  const data = workbook?.sheets[choice.sheet]?.data
  if (!data) return undefined
  const tooManyFields = mode==='vertical' ? data.some(row=>row.length>250) : data.length>250
  const fields = tooManyFields ? [] : lookupFields(data,mode)
  const recordCode = fields.find(field=>/^(record code|sku|employee code|invoice number)$/i.test(field.name))
  const key = choice.key ?? recordCode?.index ?? 0
  const value = choice.value!==undefined && choice.value!==key ? choice.value : fields.find(field=>field.index!==key)?.index ?? 0
  return {data,fields,key,value,sheet:choice.sheet,ready:fields.length>=2,tooManyFields}
}

function LookupResults({result,formula,labels,canExport}: {result: Result; formula: string; labels: [string,string]; canExport: boolean}) {
  const [status,setStatus] = useState<LookupStatus>()
  const [filter,setFilter] = useState('')
  const [page,setPage] = useState(0)
  const [downloading,setDownloading] = useState(false)
  const [error,setError] = useState('')
  const rows = result.rows.filter(row=>(!status || row.status===status) && row.key.includes(filter.trim().toLowerCase()))
  const pageCount = Math.max(1,Math.ceil(rows.length/pageSize))
  const changes = rows.filter(row=>row.delta!==null && row.delta!==0).sort((a,b)=>Math.abs(b.delta!)-Math.abs(a.delta!)).slice(0,8)
  const range = Math.max(0,...changes.map(row=>Math.abs(row.delta!)))

  async function download() {
    setDownloading(true);setError('')
    try {
      await writeWorkbook('sr-build-tech-lookup-comparison',[
        {key:'code',label:'Record code'}, {key:'a',label:'A · '+labels[0]}, {key:'b',label:'B · '+labels[1]},
        {key:'status',label:'Result'}, {key:'delta',label:'Difference (B − A)'},
        {key:'countA',label:'Occurrences in A'},{key:'countB',label:'Occurrences in B'},
      ],rows.map(row=>({...row,code:row.label,status:lookupStatuses[row.status],
        a:row.a instanceof Date ? lookupText(row.a) : row.a,b:row.b instanceof Date ? lookupText(row.b) : row.b})),formula+' comparison')
    } catch(err) { setError(errorMessage(err)) }
    finally { setDownloading(false) }
  }

  return <section className="panel">
    <div className="panel-head"><div><h2>{formula} results</h2><p role="status">{result.rows.length} keys compared. A uses {labels[0]}. B uses {labels[1]}.</p></div>
      {canExport && <button className="secondary" type="button" disabled={downloading||!rows.length} onClick={download}><Download size={17}/> Download results</button>}</div>
    <div className="exchange-form">
      {Boolean(result.blankA || result.blankB) && <p className="notice">Skipped values without a key. A had {result.blankA}, and B had {result.blankB}.</p>}
      <ul className="lookup-chart" aria-label="Results by match status">
        {statuses.map(key=><li key={key}><button type="button" aria-pressed={status===key} onClick={()=>{setStatus(status===key?undefined:key);setPage(0)}}>
          <span>{lookupStatuses[key]}</span><span className="trend-track" aria-hidden="true"><span style={{width:result.rows.length?100*result.counts[key]/result.rows.length+'%':'0'}}/></span>
          <strong>{result.counts[key]}</strong></button></li>)}
      </ul>
      {changes.length>0 && <div><h2>Largest numeric changes</h2><p className="hint">Difference is B minus A.</p>
        <ul className="lookup-chart lookup-deltas" aria-label="Largest numeric differences">{changes.map(row=><li key={row.key}>
          <span>{row.label}</span><span className="trend-track" aria-hidden="true">
            <span className={row.delta!<0?'negative':undefined} style={{width:Math.abs(row.delta!/range)*50+'%',left:Math.min(50,50+row.delta!/range*50)+'%'}}/></span>
          <strong>{numbers.format(row.delta!)}</strong>
        </li>)}</ul></div>}
      <label>Find a record<input type="search" value={filter} onChange={event=>{setFilter(event.target.value);setPage(0)}}/></label>
      {error && <p className="notice error" role="alert">{error}</p>}
    </div>
    <Table headers={['Record code','Value in A','Value in B','Result','Difference (B − A)']} empty={!rows.length && 'No matching results.'}>
      {rows.slice(page*pageSize,(page+1)*pageSize).map(row=><tr key={row.key}>
        <td className="wrap-notes">{row.label}</td><td className="wrap-notes">{row.countA>1?row.countA+' occurrences':display(row.a)}</td>
        <td className="wrap-notes">{row.countB>1?row.countB+' occurrences':display(row.b)}</td><td>{lookupStatuses[row.status]}</td>
        <td>{row.delta===null?'—':numbers.format(row.delta)}</td></tr>)}
    </Table>
    {pageCount>1 && <div className="pager"><span>Page {page+1} of {pageCount}</span>
      <button className="secondary" disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
      <button className="secondary" disabled={page+1===pageCount} onClick={()=>setPage(page+1)}>Next</button></div>}
  </section>
}
