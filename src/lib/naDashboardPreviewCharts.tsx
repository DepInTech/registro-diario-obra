/**
 * Gráficos do Dashboard NA/NO — modelo visual aprovado na prévia demo.
 * Usados pela PRÉVIA (dados demo) e pelo Dashboard OFICIAL (dados reais).
 * Cada gráfico fica isolado em um ChartErrorBoundary (um falhar não derruba a tela).
 */
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from 'recharts'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { ChartErrorBoundary } from '@/components/ChartErrorBoundary'
import { demoStatusLabel, type DemoWellStatus } from './naDashboardPreviewData'

export const PREVIEW_GREEN = '#1E6F50'
export const PREVIEW_GREEN_2 = '#2E7D5B'
export const PREVIEW_WATER_BLUE = '#0E7490'
export const PREVIEW_AMBER = '#D97706'

export const DEMO_STATUS_COLORS: Record<DemoWellStatus, string> = {
  normal: PREVIEW_GREEN,
  free_phase: PREVIEW_AMBER,
  interditado: '#DC2626',
  seco: PREVIEW_WATER_BLUE,
  pendente: '#94A3B8',
}

const PROFILE_CONFIG: ChartConfig = {
  na: { label: 'NA (m)', color: PREVIEW_WATER_BLUE },
  no: { label: 'NO (m)', color: PREVIEW_GREEN_2 },
}

const STATUS_CONFIG: ChartConfig = {
  normal: { label: 'Normal', color: PREVIEW_GREEN },
  free_phase: { label: 'Fase Livre', color: PREVIEW_AMBER },
  interditado: { label: 'Interditado', color: '#DC2626' },
  seco: { label: 'Seco', color: PREVIEW_WATER_BLUE },
  pendente: { label: 'Pendente', color: '#94A3B8' },
}

const HISTORY_CONFIG: ChartConfig = {
  na: { label: 'NA (m)', color: PREVIEW_WATER_BLUE },
  freePhase: { label: 'Espessura de fase livre (m)', color: PREVIEW_AMBER },
}

const NA_COMPARE_CONFIG: ChartConfig = {
  atual: { label: 'NA atual (m)', color: PREVIEW_WATER_BLUE },
  anterior: { label: 'NA campanha anterior (m)', color: '#7DD3FC' },
}

const FP_COMPARE_CONFIG: ChartConfig = {
  atual: { label: 'Fase livre atual (m)', color: PREVIEW_AMBER },
  anterior: { label: 'Fase livre campanha anterior (m)', color: '#FCD34D' },
}

interface ProfileDatum {
  well: string
  na: number | null
  no: number | null
}

/** Item 2 — perfil NA/NO por poço (barras crescem de baixo para cima, a partir da base). */
export function PreviewProfileChart({ data }: { data: ProfileDatum[] }) {
  return (
    <ChartErrorBoundary label="Perfil NA/NO por poço">
      <ChartContainer config={PROFILE_CONFIG} className="h-64 w-full">
        <BarChart data={data} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="well" tickLine={false} axisLine={false} tickMargin={8} />
          <YAxis
            domain={[0, (dataMax: number) => Math.max(1, Math.ceil(dataMax + 1))]}
            tickLine={false}
            axisLine={false}
            width={40}
          />
          <ChartTooltip content={<ChartTooltipContent />} />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar dataKey="na" fill="var(--color-na)" radius={3} maxBarSize={26} />
          <Bar dataKey="no" fill="var(--color-no)" radius={3} maxBarSize={26} />
        </BarChart>
      </ChartContainer>
    </ChartErrorBoundary>
  )
}

interface StatusDatum {
  status: DemoWellStatus
  label: string
  value: number
}

/** Item 3 — rosca de distribuição dos status dos poços. */
export function PreviewStatusChart({ data, total }: { data: StatusDatum[]; total: number }) {
  return (
    <ChartErrorBoundary label="Distribuição de status">
      <ChartContainer config={STATUS_CONFIG} className="mx-auto h-64 w-full">
        <PieChart>
          <ChartTooltip content={<ChartTooltipContent />} />
          <Pie
            data={data}
            dataKey="value"
            nameKey="label"
            innerRadius={60}
            outerRadius={95}
            paddingAngle={2}
            strokeWidth={0}
          >
            {data.map((d) => (
              <Cell key={d.status} fill={DEMO_STATUS_COLORS[d.status]} />
            ))}
          </Pie>
        </PieChart>
      </ChartContainer>
      <div className="mt-2 flex flex-wrap justify-center gap-2 text-[11px]">
        {data.map((d) => (
          <span
            key={d.status}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 dark:border-slate-700"
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ background: DEMO_STATUS_COLORS[d.status] }}
            />
            {d.label}: <b>{d.value}</b> ({total > 0 ? Math.round((d.value / total) * 100) : 0}%)
          </span>
        ))}
      </div>
    </ChartErrorBoundary>
  )
}

interface HistoryRow {
  date: string
  na: number | null
  freePhase: number | null
}

/** Item 5 — evolução histórica do poço selecionado (NA e espessura de fase livre). */
export function PreviewHistoryChart({ data }: { data: HistoryRow[] }) {
  return (
    <ChartErrorBoundary label="Evolução histórica">
      <ChartContainer config={HISTORY_CONFIG} className="h-64 w-full">
        <LineChart data={data} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} tickMargin={8} />
          <YAxis tickLine={false} axisLine={false} width={40} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <ChartLegend content={<ChartLegendContent />} />
          <Line
            type="monotone"
            dataKey="na"
            stroke="var(--color-na)"
            strokeWidth={2}
            dot={{ r: 3 }}
            connectNulls
          />
          <Line
            type="monotone"
            dataKey="freePhase"
            stroke="var(--color-freePhase)"
            strokeWidth={2}
            dot={{ r: 3 }}
            connectNulls
          />
        </LineChart>
      </ChartContainer>
    </ChartErrorBoundary>
  )
}

interface CompareDatum {
  well: string
  atual: number | null
  anterior: number | null
}

/** Itens 4 e 6 — barras campanha anterior × atual (NA ou fase livre), por poço. */
export function PreviewCompareChart({
  data,
  metric,
}: {
  data: CompareDatum[]
  metric: 'na' | 'freePhase'
}) {
  const config = metric === 'na' ? NA_COMPARE_CONFIG : FP_COMPARE_CONFIG
  return (
    <ChartErrorBoundary label="Comparação entre campanhas">
      <ChartContainer config={config} className="h-64 w-full">
        <BarChart data={data} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="well" tickLine={false} axisLine={false} tickMargin={8} />
          <YAxis tickLine={false} axisLine={false} width={40} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar dataKey="anterior" fill="var(--color-anterior)" radius={3} maxBarSize={26} />
          <Bar dataKey="atual" fill="var(--color-atual)" radius={3} maxBarSize={26} />
        </BarChart>
      </ChartContainer>
    </ChartErrorBoundary>
  )
}
