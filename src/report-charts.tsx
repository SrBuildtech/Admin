import { useId } from 'react'
import {
  Area, Bar, BarChart, CartesianGrid, ComposedChart, Pie, PieChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { money, quantities } from './trade-model'

type Point = { label: string; value: number; tick?: string; comparison?: number }
type Unit = 'money' | 'count'
const colors = { primary:'var(--chart-primary)', secondary:'var(--chart-secondary)', grid:'var(--line)' }
const compact = new Intl.NumberFormat('en-IN',{notation:'compact',maximumFractionDigits:1})
const domain: [(min: number) => number, (max: number) => number] = [min=>Math.min(0,min),max=>Math.max(1,max)]
const tooltipStyle = { background:'var(--paper)', border:'1px solid var(--line)', borderRadius:'.65rem', color:'var(--ink)' }
const display = (unit: Unit, value: number) => unit==='money' ? money.format(value) : quantities.format(value)
const axisValue = (unit: Unit, value: number) => (unit==='money'?'₹':'') + compact.format(value)

export function PeriodChart({ rows, title, series, comparison, unit = 'money', variant }: {
  rows: Point[]; title: string; series: string; comparison?: string; unit?: Unit; variant?: 'command'
}) {
  const gradient = useId()
  const command = variant==='command'
  return <div className={'metric-chart'+(command?' command-trend':'')} role="group" aria-label={title}>
    <div className="metric-chart-period">
      <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
        <ComposedChart data={rows} margin={{ top:12,right:17,bottom:4,left:4 }}>
          {command && <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={colors.primary} stopOpacity={0.15}/>
            <stop offset="95%" stopColor={colors.primary} stopOpacity={0}/>
          </linearGradient></defs>}
          <CartesianGrid stroke={colors.grid} strokeDasharray={command?'3 3':undefined} vertical={false}/>
          <XAxis dataKey="label" tickFormatter={label=>rows.find(row=>row.label===label)?.tick ?? label}
            minTickGap={28} tickLine={false} axisLine={false} tick={{fontSize:command?10:11,fill:'var(--muted)'}}/>
          <YAxis width={57} domain={domain} tickCount={5} allowDecimals={unit==='money'} tickLine={false} axisLine={false}
            tickFormatter={value=>axisValue(unit,value)} tick={{fontSize:command?10:11,fill:'var(--muted)'}}/>
          {!command && <ReferenceLine y={0} stroke="var(--input-line)"/>}
          <Tooltip contentStyle={tooltipStyle} formatter={value=>display(unit,Number(value))}/>
          <Area name={series} dataKey="value" type={command?"monotone":"linear"} stroke={colors.primary} fill={command?`url(#${gradient})`:colors.primary} fillOpacity={command?1:.13}
            strokeWidth={command?1.5:2.5} dot={!command && rows.length<13?{r:2.5}:false} isAnimationActive={false}/>
          {comparison && <Area name={comparison} dataKey="comparison" stroke={colors.secondary} strokeWidth={2.5} fill="none"
            dot={rows.length<13?{r:2.5}:false} isAnimationActive={false}/>}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    {comparison && <ChartKey entries={[{name:series,fill:colors.primary},{name:comparison,fill:colors.secondary}]}/>}
  </div>
}

export function MetricBars({ rows, title, series, comparison, unit = 'money', formatValue = value=>display(unit,value) }: {
  rows: Point[]; title: string; series: string; comparison?: string; unit?: Unit; formatValue?: (value: number) => string
}) {
  return <div className="metric-chart" role="group" aria-label={title}>
    <div style={{height:Math.max(170,rows.length*(comparison?50:39)+52)}}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
        <BarChart data={rows} layout="vertical" margin={{top:6,right:16,bottom:4,left:2}}>
          <CartesianGrid stroke={colors.grid} horizontal={false}/>
          <XAxis type="number" tickCount={5} domain={domain} tickFormatter={value=>axisValue(unit,value)} tickLine={false}
            axisLine={false} tick={{fontSize:11,fill:'var(--muted)'}}/>
          <YAxis type="category" dataKey="label" width="auto" tickLine={false} axisLine={false} tick={{fontSize:11,fill:'var(--muted)'}}
            tickFormatter={value=>value.length>21?value.slice(0,20)+'…':value}/>
          <ReferenceLine x={0} stroke="var(--input-line)"/>
          <Tooltip contentStyle={tooltipStyle} formatter={value=>formatValue(Number(value))}/>
          <Bar name={series} dataKey="value" fill={colors.primary} maxBarSize={24} isAnimationActive={false}/>
          {comparison && <Bar name={comparison} dataKey="comparison" fill={colors.secondary} maxBarSize={24} isAnimationActive={false}/>}
        </BarChart>
      </ResponsiveContainer>
    </div>
    {comparison && <ChartKey entries={[{name:series,fill:colors.primary},{name:comparison,fill:colors.secondary}]}/>}
  </div>
}

export function StockDonut({ total, low, out }: { total: number; low: number; out: number }) {
  const counts = [
    {name:'In stock',value:total-low-out,fill:colors.secondary},
    {name:'Low stock',value:low,fill:'var(--chart-warning)'},
    {name:'Out of stock',value:out,fill:colors.primary},
  ]
  return <div className="metric-chart stock-donut" role="group" aria-label="Products by stock status">
    <div className="stock-donut-plot">
      <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
        <PieChart>
          <Pie data={counts.filter(item=>item.value>0)} dataKey="value" nameKey="name" innerRadius="70%" outerRadius="93%"
            startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}/>
          <Tooltip contentStyle={tooltipStyle} formatter={value=>quantities.format(Number(value))}/>
        </PieChart>
      </ResponsiveContainer>
      <div className="stock-donut-total" aria-hidden="true"><strong>{quantities.format(total)}</strong><small>Products</small></div>
    </div>
    <ChartKey entries={counts.map(item=>({...item,name:item.name+' · '+quantities.format(item.value)}))}/>
  </div>
}

function ChartKey({ entries }: { entries: { name: string; fill: string }[] }) {
  return <ul className="metric-chart-key">{entries.map(({ name,fill })=>
    <li key={name}><span aria-hidden="true" style={{background:fill}}/>{name}</li>)}</ul>
}
