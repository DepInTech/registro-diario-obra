/**
 * Dashboard de Monitoramento NA/NO — EXCLUSIVO DO ADMINISTRADOR.
 * Página somente leitura: lê na_sheets + na_area_configs e apresenta indicadores,
 * gráficos e tabela analítica. NÃO grava nada; NÃO altera a sincronização.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpDown,
  BarChart3,
  CalendarDays,
  ClipboardCheck,
  Droplets,
  Download,
  Gauge,
  History,
  Loader2,
  ShieldAlert,
  Waves,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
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
import { useAuth } from '@/context/AuthContext'
import { useToast } from '@/hooks/use-toast'
import { useCollectionRealtime } from '@/hooks/use-sheet-realtime'
import { REALTIME_RECORD_UPDATE, useSync } from '@/context/SyncContext'
import { ChartErrorBoundary } from '@/components/ChartErrorBoundary'
import type { NaAreaConfig, NaSheet } from '@/types/inSituAndNa'
import { naConfigService, naSheetService } from '@/services/inSituAndNaService'
import {
  NA_DASHBOARD_TABLE_HEADERS,
  buildAreaSeries,
  buildCampaigns,
  buildCsv,
  buildDemoSheets,
  brToIsoDate,
  DEMO_AREA,
  statusLabel,
  toExportRow,
  type NaCampaign,
  type NaWellPoint,
  type NaWellStatus,
} from '@/lib/naDashboardData'
import {
  PreviewCompareChart,
  PreviewProfileChart,
  PreviewStatusChart,
} from '@/lib/naDashboardPreviewCharts'
import { buildXlsx, type XlsxCell, type XlsxRow } from '@/lib/xlsxWriter'
import { cn } from '@/lib/utils'

const GREEN = '#1E6F50'
const GREEN_2 = '#2E7D5B'
const WATER_BLUE = '#0E7490' // azul-petróleo (indicadores de água)
const AMBER = '#D97706' // fase livre / alertas
const RED = '#DC2626' // inconsistências

const STATUS_COLORS: Record<NaWellStatus, string> = {
  normal: GREEN,
  free_phase: AMBER,
  interditado: RED,
  seco: WATER_BLUE,
  pendente: '#94A3B8',
}

const STATUS_CHART_CONFIG: ChartConfig = {
  normal: { label: 'Normal', color: GREEN },
  free_phase: { label: 'Fase Livre', color: AMBER },
  interditado: { label: 'Interditado', color: RED },
  seco: { label: 'Seco', color: WATER_BLUE },
  pendente: { label: 'Pendente', color: '#94A3B8' },
}

const HISTORY_CHART_CONFIG: ChartConfig = {
  na: { label: 'NA (m)', color: WATER_BLUE },
  freePhase: { label: 'Espessura de Fase Livre (m)', color: AMBER },
}

const PROFILE_CHART_CONFIG: ChartConfig = {
  na: { label: 'NA (m)', color: WATER_BLUE },
  no: { label: 'NO (m)', color: GREEN_2 },
}

const STATUS_BADGE_CLASS: Record<NaWellStatus, string> = {
  normal: 'bg-emerald-600 text-white',
  free_phase: 'bg-amber-500 text-white',
  interditado: 'bg-rose-600 text-white',
  seco: 'bg-cyan-700 text-white',
  pendente: 'bg-slate-400 text-white',
}

interface DashboardRow {
  point: NaWellPoint
  origIdx: number
}

export function NaMonitoringDashboard({ onOpenModule }: { onOpenModule?: () => void }) {
  const { user } = useAuth()
  const { toast } = useToast()
  const { isSyncing } = useSync()

  const isAdmin = user?.role === 'admin'

  const [sheets, setSheets] = useState<NaSheetX[]>([])
  const [configs, setConfigs] = useState<NaConfigX[]>([])
  const [isLoading, setIsLoading] = useState(true)

  // Filtros globais
  const [contractFilter, setContractFilter] = useState('all')
  const [areaFilter, setAreaFilter] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [weatherFilter, setWeatherFilter] = useState('all')
  const [comparePrevious, setComparePrevious] = useState(true)
  const [tableSort, setTableSort] = useState<{ key: string; dir: 1 | -1 } | null>(null)

  const loadAll = async () => {
    try {
      const [allSheets, allConfigs] = await Promise.all([
        naSheetService.listSheets(),
        naConfigService.listConfigs(),
      ])
      setSheets(Array.isArray(allSheets) ? allSheets : [])
      setConfigs(Array.isArray(allConfigs) ? allConfigs : [])
    } catch (err) {
      console.error('Erro ao carregar dados do Dashboard de NA:', err)
      toast({
        title: 'Erro ao carregar dados',
        description: 'Não foi possível carregar as planilhas/configurações de NA.',
        variant: 'destructive',
      })
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (isAdmin) loadAll()
    else setIsLoading(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin])

  // TEMPO REAL (leitura): replica o padrão do módulo de NA, sem mexer na sincronização
  const skipFirstSheetsRef = useRef(true)
  useCollectionRealtime<NaSheetX>('na_sheets', (event) => {
    if (skipFirstSheetsRef.current) {
      skipFirstSheetsRef.current = false
      return
    }
    const rec = event.record
    if (!rec?.id) return
    window.dispatchEvent(
      new CustomEvent(REALTIME_RECORD_UPDATE, {
        detail: { collection: 'na_sheets', id: rec.id, action: event.action, record: rec },
      }),
    )
    setSheets((prev) => {
      if (event.action === 'delete') return prev.filter((s) => s.id !== rec.id)
      const idx = prev.findIndex((s) => s.id === rec.id)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = rec
        return next
      }
      return [rec, ...prev]
    })
  })
  const skipFirstConfigsRef = useRef(true)
  useCollectionRealtime<NaConfigX>('na_area_configs', (event) => {
    if (skipFirstConfigsRef.current) {
      skipFirstConfigsRef.current = false
      return
    }
    const rec = event.record
    if (!rec?.id) return
    setConfigs((prev) => {
      if (event.action === 'delete') return prev.filter((c) => c.id !== rec.id)
      const idx = prev.findIndex((c) => c.id === rec.id)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = rec
        return next
      }
      return [...prev, rec]
    })
  })

  /* ---------------------------- Filtros ---------------------------- */

  const contracts = useMemo(
    () => Array.from(new Set(configs.map((c) => c.contract_number).filter(Boolean))).sort(),
    [configs],
  )

  const hasRealData = sheets.length > 0

  const areas = useMemo(() => {
    const set = new Set<string>()
    configs.forEach((c) => set.add(c.area_name))
    sheets.forEach((s) => s.area_name && set.add(s.area_name))
    if (!hasRealData) set.add(DEMO_AREA)
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  }, [configs, sheets, hasRealData])

  const weathers = useMemo(
    () => Array.from(new Set(sheets.map((s) => s.weather).filter(Boolean))).sort(),
    [sheets],
  )

  const filteredCampaigns = useMemo(() => {
    if (!isAdmin) return []
    let list = buildCampaigns(sheets, configs)
    // Conjunto de demonstração: só quando não há registros reais suficientes
    if (!hasRealData) {
      list = [...buildDemoSheets().map(toCampaign), ...list]
    }
    if (contractFilter !== 'all') list = list.filter((c) => c.contract === contractFilter)
    if (areaFilter !== 'all') list = list.filter((c) => c.area === areaFilter)
    if (weatherFilter !== 'all') list = list.filter((c) => c.weather === weatherFilter)
    if (dateFrom) list = list.filter((c) => c.dateIso >= dateFrom)
    if (dateTo) list = list.filter((c) => c.dateIso <= dateTo)
    return list
  }, [
    isAdmin,
    sheets,
    configs,
    hasRealData,
    contractFilter,
    areaFilter,
    weatherFilter,
    dateFrom,
    dateTo,
  ])

  const configuredWells = useMemo(() => {
    const cfg = configs.find((c) => c.area_name === areaFilter)
    if (!cfg) return []
    return cfg.wells.map((w) => w.code).filter(Boolean)
  }, [configs, areaFilter])

  const areaSeries = useMemo(
    () =>
      buildAreaSeries(filteredCampaigns, { compareWithPrevious: comparePrevious, configuredWells }),
    [filteredCampaigns, comparePrevious, configuredWells],
  )

  /* ---------------------------- Indicadores ---------------------------- */

  const totalWells = useMemo(() => {
    if (configuredWells.length > 0) return configuredWells.length
    return areaSeries.points.length
  }, [configuredWells, areaSeries])

  const measured = useMemo(() => areaSeries.points.filter((p) => p.na !== null), [areaSeries])
  const withOil = useMemo(
    () => areaSeries.points.filter((p) => p.status === 'free_phase'),
    [areaSeries],
  )
  const maxThickness = useMemo(
    () =>
      withOil.reduce<number | null>(
        (acc, p) =>
          p.freePhase !== null && (acc === null || p.freePhase > acc) ? p.freePhase : acc,
        null,
      ),
    [withOil],
  )
  const unavailable = useMemo(
    () =>
      areaSeries.points.filter(
        (p) => p.status === 'interditado' || p.status === 'seco' || p.status === 'pendente',
      ),
    [areaSeries],
  )
  const unavailableByStatus = useMemo(() => {
    const counts: Record<NaWellStatus, number> = {
      normal: 0,
      free_phase: 0,
      interditado: 0,
      seco: 0,
      pendente: 0,
    }
    unavailable.forEach((p) => (counts[p.status] += 1))
    return counts
  }, [unavailable])

  /* ---------------------------- Gráficos ---------------------------- */

  const profileData = useMemo(
    () =>
      areaSeries.points
        .filter((p) => p.na !== null || p.no !== null)
        .map((p) => ({ well: p.well, na: p.na, no: p.no })),
    [areaSeries],
  )

  const statusData = useMemo(() => {
    const counts: Record<NaWellStatus, number> = {
      normal: 0,
      free_phase: 0,
      interditado: 0,
      seco: 0,
      pendente: 0,
    }
    areaSeries.points.forEach((p) => (counts[p.status] += 1))
    return (Object.keys(counts) as NaWellStatus[])
      .map((k) => ({ status: k, label: statusLabel(k), value: counts[k] }))
      .filter((d) => d.value > 0)
  }, [areaSeries])

  // Comparação NA — campanha anterior × atual (por poço, dados reais de na_sheets)
  const naCompareData = useMemo(
    () =>
      areaSeries.points
        .filter((p) => p.na !== null || p.naPrev !== null)
        .map((p) => ({ well: p.well, atual: p.na, anterior: p.naPrev })),
    [areaSeries],
  )

  // Comparação espessura de fase livre — campanha anterior × atual (NA − NO, só com ambos)
  const fpCompareData = useMemo(
    () =>
      areaSeries.points
        .filter((p) => p.freePhase !== null || p.freePhasePrev !== null)
        .map((p) => ({ well: p.well, atual: p.freePhase, anterior: p.freePhasePrev })),
    [areaSeries],
  )

  const historyWells = useMemo(
    () =>
      Array.from(new Set(areaSeries.history.map((h) => h.well))).sort((a, b) =>
        a.localeCompare(b, 'pt-BR'),
      ),
    [areaSeries],
  )
  const [selectedHistoryWells, setSelectedHistoryWells] = useState<string[]>([])
  const visibleWells = selectedHistoryWells.length > 0 ? selectedHistoryWells : historyWells

  const historyData = useMemo(() => {
    type HistorySlot = {
      date: string
      weather: string
      na: number | null
      freePhase: number | null
    } & Record<string, string | number | null | undefined>
    const byDate: Record<string, HistorySlot> = {}
    for (const h of areaSeries.history) {
      if (!visibleWells.includes(h.well)) continue
      const key = h.dateIso
      if (!byDate[key])
        byDate[key] = { date: h.date, weather: h.weather, na: null, freePhase: null }
      const slot = byDate[key]
      if (h.na !== null)
        slot.na = slot.na === null || slot.na === undefined ? h.na : Math.min(slot.na, h.na)
      if (h.freePhase !== null) {
        const prev = slot.freePhase
        slot.freePhase =
          prev === null || prev === undefined ? h.freePhase : Math.max(prev, h.freePhase)
      }
      slot[h.well] = h.na
    }
    return Object.entries(byDate)
      .map(([dateIso, v]) => ({ ...v, dateIso }))
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso))
  }, [areaSeries, visibleWells])

  /* ---------------------------- Tabela ---------------------------- */

  const tableRows: DashboardRow[] = useMemo(
    () => areaSeries.points.map((point, origIdx) => ({ point, origIdx })),
    [areaSeries],
  )

  const sortedRows = useMemo(() => {
    const rows = [...tableRows]
    if (!tableSort) return rows
    const { key, dir } = tableSort
    const num = (v: number | null) => (v === null ? Number.NEGATIVE_INFINITY : v)
    rows.sort((a, b) => {
      const A = a.point as unknown as Record<string, unknown>
      const B = b.point as unknown as Record<string, unknown>
      const va = A[key]
      const vb = B[key]
      if (typeof va === 'number' || va === null) {
        return dir * (num(va as number | null) - num(vb as number | null))
      }
      return dir * String(va ?? '').localeCompare(String(vb ?? ''), 'pt-BR')
    })
    return rows
  }, [tableRows, tableSort])

  const toggleSort = (key: string) =>
    setTableSort((prev) =>
      prev?.key === key ? (prev.dir === 1 ? { key, dir: -1 } : null) : { key, dir: 1 },
    )

  /* ---------------------------- Exportações ---------------------------- */

  const exportFileName = (ext: 'csv' | 'xlsx') => {
    const area = areaFilter !== 'all' ? areaFilter : 'todas-areas'
    return `Dashboard-NA-${area.replace(/[^\w-]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.${ext}`
  }

  const handleExportCsv = () => {
    const csv = buildCsv(areaSeries.points)
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), exportFileName('csv'))
  }

  const handleExportXlsx = () => {
    const colWidths = [16, 14, 14, 22, 16, 16, 46]
    const rows: XlsxRow[] = []
    const txt = (v: unknown, s: number): XlsxCell => ({ v: String(v ?? ''), s })
    const num = (v: number | null, s = 6): XlsxCell | null => (v === null ? null : { v, s })
    const merges: string[] = []
    rows.push({ cells: [txt('Dashboard de Monitoramento NA/NO — Grupo EPA', 1)], h: 26 })
    merges.push('A1:G1')
    rows.push({
      cells: [
        txt(
          `Área: ${areaFilter !== 'all' ? areaFilter : 'Todas'} · Contrato: ${contractFilter !== 'all' ? contractFilter : 'Todos'} · Clima: ${weatherFilter !== 'all' ? weatherFilter : 'Todos'} · Período: ${dateFrom || 'início'} a ${dateTo || 'hoje'}${areaSeries.campaign ? ` · Campanha: ${areaSeries.campaign.date}` : ''}`,
          8,
        ),
      ],
      h: 16,
    })
    merges.push('A2:G2')
    rows.push({ cells: NA_DASHBOARD_TABLE_HEADERS.map((h) => txt(h, 4)) })
    for (const p of areaSeries.points) {
      const r = toExportRow(p)
      rows.push({
        cells: [
          txt(r[0], 3),
          num(p.na),
          num(p.no),
          num(p.freePhase),
          num(p.naPrev),
          num(p.deltaNa),
          txt(r[6], 3),
        ],
      })
    }
    const blob = buildXlsx({ name: 'Dashboard NA', colWidths, rows, merges }, DASH_XLSX_STYLES_XML)
    downloadBlob(blob, exportFileName('xlsx'))
  }

  function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }

  /* ---------------------------- Guard de acesso ---------------------------- */

  if (!isAdmin) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
        <ShieldAlert className="h-10 w-10 text-rose-500" />
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Acesso restrito</h2>
        <p className="max-w-sm text-sm text-slate-500">
          O Dashboard de Monitoramento NA/NO está disponível apenas para o perfil Administrador.
        </p>
      </div>
    )
  }

  /* ---------------------------- Render ---------------------------- */

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-2xl">
              Dashboard de Monitoramento NA/NO
            </h1>
            <Badge className="bg-[#1E6F50] text-white font-medium text-xs">Administrador</Badge>
            {!hasRealData && (
              <Badge className="bg-amber-500 text-white text-xs">Dados de demonstração</Badge>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Visão analítica do nível d'água (NA) e óleo (NO) — leitura direta dos registros do
            módulo de Monitoramento de NA.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isSyncing && (
            <Badge variant="outline" className="gap-1 text-[10px]">
              <Loader2 className="h-3 w-3 animate-spin" /> Sincronizando…
            </Badge>
          )}
          <Button
            variant="outline"
            onClick={() =>
              onOpenModule ? onOpenModule() : (window.location.hash = '#/na_monitoring')
            }
            className="border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 min-h-[42px] px-3"
            aria-label="Ir para o módulo de coleta de Monitoramento de NA"
          >
            <Waves className="mr-2 h-4 w-4" />
            Ir para a coleta
          </Button>
        </div>
      </div>

      {/* Filtros globais */}
      <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
            Filtros Globais
          </CardTitle>
          <CardDescription className="text-xs">
            Todos os filtros atualizam indicadores, gráficos e tabela simultaneamente.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <Label
              htmlFor="flt-contract"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Contrato
            </Label>
            <Select value={contractFilter} onValueChange={setContractFilter}>
              <SelectTrigger id="flt-contract" className="mt-1 h-9 text-xs">
                <SelectValue placeholder="Todos" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os contratos</SelectItem>
                {contracts.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label
              htmlFor="flt-area"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Localidade / Área
            </Label>
            <Select value={areaFilter} onValueChange={setAreaFilter}>
              <SelectTrigger id="flt-area" className="mt-1 h-9 text-xs">
                <SelectValue placeholder="Todas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas as áreas</SelectItem>
                {areas.map((a) => (
                  <SelectItem key={a} value={a}>
                    {a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label
              htmlFor="flt-from"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Data de
            </Label>
            <Input
              id="flt-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 h-9 text-xs"
            />
          </div>
          <div>
            <Label
              htmlFor="flt-to"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Data até
            </Label>
            <Input
              id="flt-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 h-9 text-xs"
            />
          </div>
          <div>
            <Label
              htmlFor="flt-weather"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Clima
            </Label>
            <Select value={weatherFilter} onValueChange={setWeatherFilter}>
              <SelectTrigger id="flt-weather" className="mt-1 h-9 text-xs">
                <SelectValue placeholder="Todos" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os climas</SelectItem>
                {weathers.map((w) => (
                  <SelectItem key={w} value={w}>
                    {w}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Indicadores */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {/* 1. Total de poços */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
              <Waves className="h-4 w-4" style={{ color: WATER_BLUE }} /> Total de Poços
            </CardDescription>
            <CardTitle className="text-3xl font-bold text-slate-900 dark:text-slate-100">
              {totalWells}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-500">
            {areaFilter !== 'all' ? `Área: ${areaFilter}` : 'Todas as áreas (com leituras)'} ·{' '}
            {areaSeries.campaign ? `Campanha ${areaSeries.campaign.date}` : 'Sem campanha'}
          </CardContent>
        </Card>
        {/* 2. Poços medidos */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
              <Gauge className="h-4 w-4" style={{ color: WATER_BLUE }} /> Poços Medidos
            </CardDescription>
            <CardTitle className="text-3xl font-bold" style={{ color: WATER_BLUE }}>
              {measured.length}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xs text-slate-500">
              {totalWells > 0
                ? `${Math.round((measured.length / totalWells) * 100)}% do total de poços`
                : '—'}
            </div>
            <div className="mt-2 h-1.5 w-full rounded bg-slate-100 dark:bg-slate-800">
              <div
                className="h-1.5 rounded"
                style={{
                  width: `${totalWells > 0 ? Math.min(100, (measured.length / totalWells) * 100) : 0}%`,
                  background: WATER_BLUE,
                }}
              />
            </div>
          </CardContent>
        </Card>
        {/* 3. Fase livre/NO */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
              <Droplets className="h-4 w-4" style={{ color: AMBER }} /> Presença de Fase Livre/NO
            </CardDescription>
            <CardTitle className="text-3xl font-bold" style={{ color: AMBER }}>
              {withOil.length}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-500">
            {maxThickness !== null ? (
              <span>
                Maior espessura: <b style={{ color: AMBER }}>{maxThickness.toFixed(2)} m</b>
              </span>
            ) : (
              'Sem fase livre detectada'
            )}
          </CardContent>
        </Card>
        {/* 4. Indisponíveis/Pendentes */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
              <ClipboardCheck className="h-4 w-4 text-slate-400" /> Indisponíveis / Pendentes
            </CardDescription>
            <CardTitle className="text-3xl font-bold text-slate-900 dark:text-slate-100">
              {unavailable.length}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span
                className="rounded px-1.5 py-0.5 font-semibold"
                style={{ background: `${RED}18`, color: RED }}
              >
                Interditados: {unavailableByStatus.interditado}
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-semibold"
                style={{ background: `${WATER_BLUE}18`, color: WATER_BLUE }}
              >
                Secos: {unavailableByStatus.seco}
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-semibold"
                style={{ background: '#94A3B818', color: '#64748B' }}
              >
                Pendentes: {unavailableByStatus.pendente}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Gráficos — modelo visual da prévia demo aprovada */}
      <div className="grid gap-4 xl:grid-cols-2">
        {/* 1. Perfil NA/NO por poço (barras crescem de baixo para cima) */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm xl:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
              <BarChart3 className="h-4 w-4" /> Perfil NA/NO por Poço
            </CardTitle>
            <CardDescription className="text-xs">
              Barras crescem de baixo para cima, a partir da base. NA em azul-petróleo, NO em verde.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {profileData.length === 0 ? <EmptyChart /> : <PreviewProfileChart data={profileData} />}
          </CardContent>
        </Card>

        {/* 2. Status operacional (rosca) */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
              <Droplets className="h-4 w-4" /> Status dos Poços
            </CardTitle>
            <CardDescription className="text-xs">Distribuição na campanha atual.</CardDescription>
          </CardHeader>
          <CardContent>
            {statusData.length === 0 ? (
              <EmptyChart />
            ) : (
              <PreviewStatusChart data={statusData} total={totalWells} />
            )}
          </CardContent>
        </Card>

        {/* 4 e 6. Comparação entre campanhas (NA e fase livre) */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
              <ArrowUpDown className="h-4 w-4" /> NA — Campanha Anterior × Atual
            </CardTitle>
            <CardDescription className="text-xs">
              {areaSeries.previousCampaign
                ? `${areaSeries.previousCampaign.date} × ${areaSeries.campaign?.date} · barras crescem de baixo para cima`
                : 'Sem campanha anterior para comparar.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {naCompareData.length === 0 ? (
              <EmptyChart />
            ) : (
              <PreviewCompareChart data={naCompareData} metric="na" />
            )}
          </CardContent>
        </Card>
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
              <Droplets className="h-4 w-4" /> Espessura de Fase Livre — Anterior × Atual
            </CardTitle>
            <CardDescription className="text-xs">
              {areaSeries.previousCampaign
                ? `${areaSeries.previousCampaign.date} × ${areaSeries.campaign?.date} · NA − NO (quando ambos medidos)`
                : 'Sem campanha anterior para comparar.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {fpCompareData.length === 0 ? (
              <EmptyChart />
            ) : (
              <PreviewCompareChart data={fpCompareData} metric="freePhase" />
            )}
          </CardContent>
        </Card>

        {/* 3. Evolução histórica */}
        <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
              <History className="h-4 w-4" /> Evolução Histórica
            </CardTitle>
            <CardDescription className="text-xs">
              NA e espessura de fase livre ao longo das campanhas — selecione um ou vários poços.
            </CardDescription>
            {historyWells.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {historyWells.map((w) => {
                  const checked = selectedHistoryWells.includes(w)
                  return (
                    <label
                      key={w}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition',
                        checked
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-400',
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() =>
                          setSelectedHistoryWells((prev) =>
                            prev.includes(w) ? prev.filter((x) => x !== w) : [...prev, w],
                          )
                        }
                      />
                      {w}
                    </label>
                  )
                })}
              </div>
            )}
          </CardHeader>
          <CardContent>
            {historyData.length === 0 ? (
              <EmptyChart />
            ) : (
              <ChartErrorBoundary label="Evolução Histórica">
                <ChartContainer config={HISTORY_CHART_CONFIG} className="h-64 w-full">
                  <LineChart data={historyData} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="date" tickLine={false} axisLine={false} tickMargin={8} />
                    <YAxis tickLine={false} axisLine={false} width={40} />
                    <ChartTooltip content={<HistoryTooltip />} />
                    <ChartLegend content={<ChartLegendContent />} />
                    <Line
                      type="monotone"
                      dataKey="na"
                      stroke="var(--color-na)"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="freePhase"
                      stroke="var(--color-freePhase)"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                  </LineChart>
                </ChartContainer>
              </ChartErrorBoundary>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Tabela analítica */}
      <Card className="border border-slate-200 dark:border-slate-800 shadow-sm">
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div>
            <CardTitle className="text-sm font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300">
              Tabela Analítica
            </CardTitle>
            <CardDescription className="text-xs">
              Espessura de fase livre = NA − NO (só com ambos preenchidos); ΔNA = NA atual − NA
              anterior. Ausente nunca é tratado como zero.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <div className="mr-1 flex items-center gap-1.5 text-[11px] text-slate-500">
              <CalendarDays className="h-3.5 w-3.5" />
              Comparação com campanha anterior
              <Switch
                checked={comparePrevious}
                onCheckedChange={setComparePrevious}
                aria-label="Comparar com campanha anterior"
              />
            </div>
            <Button size="sm" variant="outline" onClick={handleExportCsv} className="text-xs h-9">
              <Download className="mr-1.5 h-3.5 w-3.5" /> CSV
            </Button>
            <Button size="sm" variant="outline" onClick={handleExportXlsx} className="text-xs h-9">
              <Download className="mr-1.5 h-3.5 w-3.5" /> Excel
            </Button>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {sortedRows.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-400">
              Nenhum dado para os filtros selecionados. Ajuste o período, a área ou o clima.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    {NA_DASHBOARD_TABLE_HEADERS.map((h, i) => (
                      <TableHead
                        key={h}
                        className="text-[11px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap"
                      >
                        <button
                          type="button"
                          onClick={() => toggleSort(TABLE_KEYS[i])}
                          className="inline-flex items-center gap-1 hover:text-emerald-700"
                        >
                          {h}
                          <ArrowUpDown
                            className={cn(
                              'h-3 w-3',
                              tableSort?.key === TABLE_KEYS[i]
                                ? 'text-emerald-600'
                                : 'text-slate-300',
                            )}
                          />
                        </button>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedRows.map(({ point: p }) => (
                    <TableRow
                      key={p.well}
                      className={p.demo ? 'bg-amber-50/40 dark:bg-amber-950/20' : undefined}
                    >
                      <TableCell className="font-mono font-bold text-slate-800 dark:text-slate-200 text-xs whitespace-nowrap">
                        {p.well}
                        {p.demo ? ' · demo' : ''}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">{fmt(p.na)}</TableCell>
                      <TableCell className="text-xs tabular-nums">{fmt(p.no)}</TableCell>
                      <TableCell
                        className={cn(
                          'text-xs tabular-nums',
                          p.freePhase !== null &&
                            p.freePhase > 0 &&
                            'text-amber-700 font-semibold dark:text-amber-400',
                        )}
                      >
                        {fmt(p.freePhase)}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">{fmt(p.naPrev)}</TableCell>
                      <TableCell
                        className={cn(
                          'text-xs tabular-nums',
                          p.deltaNa !== null &&
                            (p.deltaNa < 0
                              ? 'text-cyan-700 dark:text-cyan-400'
                              : 'text-emerald-700 dark:text-emerald-400'),
                        )}
                      >
                        {p.deltaNa !== null
                          ? `${p.deltaNa > 0 ? '+' : ''}${p.deltaNa.toFixed(2)}`
                          : '—'}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            className={cn(
                              'text-[10px] font-bold uppercase',
                              STATUS_BADGE_CLASS[p.status],
                            )}
                          >
                            {statusLabel(p.status)}
                          </Badge>
                          {p.inverted && (
                            <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/40 dark:text-rose-400">
                              <AlertTriangle className="h-3 w-3" /> Verificar inversão NA/NO
                            </span>
                          )}
                          {p.observation && (
                            <span
                              className="text-[11px] text-slate-500 max-w-[220px] truncate"
                              title={p.observation}
                            >
                              {p.observation}
                            </span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/* ============================ Auxiliares ============================ */

const TABLE_KEYS = ['well', 'na', 'no', 'freePhase', 'naPrev', 'deltaNa', 'status']

function fmt(v: number | null): string {
  return v === null ? '—' : v.toFixed(2)
}

function EmptyChart() {
  return (
    <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-slate-200 text-sm text-slate-400 dark:border-slate-800">
      Sem dados para os filtros selecionados.
    </div>
  )
}

/** Tooltip do gráfico histórico: data, clima registrado e valores de NA / fase livre. */
function HistoryTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean
  payload?: { payload?: Record<string, unknown> }[]
  label?: string | number
}) {
  if (!active || !payload?.length) return null
  const row = payload[0]?.payload || {}
  const na = typeof row.na === 'number' ? `${row.na.toFixed(2)} m` : '—'
  const fp = typeof row.freePhase === 'number' ? `${row.freePhase.toFixed(2)} m` : '—'
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-md dark:border-slate-700 dark:bg-slate-900">
      <div className="font-bold text-slate-800 dark:text-slate-100">{label}</div>
      <div className="text-slate-500">Clima: {String(row.weather || '—')}</div>
      <div className="mt-1 flex items-center gap-1.5" style={{ color: WATER_BLUE }}>
        <span className="h-2 w-2 rounded-full" style={{ background: WATER_BLUE }} /> NA: {na}
      </div>
      <div className="flex items-center gap-1.5" style={{ color: AMBER }}>
        <span className="h-2 w-2 rounded-full" style={{ background: AMBER }} /> Fase livre: {fp}
      </div>
    </div>
  )
}

// Aliases para manter o corpo da página legível
type NaSheetX = NaSheet
type NaConfigX = NaAreaConfig

function toCampaign(s: NaSheetX): NaCampaign {
  const dateIso = brToIsoDate(s.date)
  return {
    key: `${s.area_name}|${dateIso}`,
    area: s.area_name || '',
    contract: s.contract_number || '',
    date: s.date,
    dateIso,
    weather: s.weather || '',
    notes: s.notes || '',
    readings: Array.isArray(s.readings) ? s.readings : [],
  }
}

const DASH_XLSX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="6">
  <font><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="14"/><color rgb="FF1E6F50"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  <font><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><i/><sz val="9"/><color rgb="FF595959"/><name val="Calibri"/></font>
</fonts>
<fills count="3">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFEAF3EF"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border><left style="thin"><color rgb="FFB8C4BE"/></left><right style="thin"><color rgb="FFB8C4BE"/></right><top style="thin"><color rgb="FFB8C4BE"/></top><bottom style="thin"><color rgb="FFB8C4BE"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="4" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
</styleSheet>`
