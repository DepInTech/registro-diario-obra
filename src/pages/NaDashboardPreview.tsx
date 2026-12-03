/**
 * PRÉVIA VISUAL (protótipo) do Dashboard de Monitoramento NA/NO.
 * Seção ISOLADA para avaliação dos administradores — não substitui nem
 * altera o Dashboard definitivo. Renderiza SOMENTE dados demo do módulo
 * `naDashboardPreviewData`; nenhuma leitura de banco, nenhuma gravação.
 */
import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, FlaskConical, Minus, Waves } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
  DEMO_AREA_NAME,
  DEMO_CONTRACT,
  DEMO_CURRENT_INDEX,
  DEMO_PREVIOUS_INDEX,
  DEMO_CAMPAIGNS,
  PREVIEW_DEMO_LABEL,
  demoCurrentPoints,
  demoHistory,
  demoStatusLabel,
  fmtDemo,
  type DemoWellPoint,
  type DemoWellStatus,
} from '@/lib/naDashboardPreviewData'
import {
  DEMO_STATUS_COLORS,
  PreviewCompareChart,
  PreviewHistoryChart,
  PreviewProfileChart,
  PreviewStatusChart,
} from '@/lib/naDashboardPreviewCharts'

const STATUS_BADGE_CLASS: Record<DemoWellStatus, string> = {
  normal: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  free_phase: 'bg-amber-50 text-amber-800 border-amber-200',
  interditado: 'bg-rose-50 text-rose-800 border-rose-200',
  seco: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  pendente: 'bg-slate-100 text-slate-700 border-slate-200',
}

function DeltaChip({ value, suffix = ' m' }: { value: number | null; suffix?: string }) {
  if (value === null) return <span className="text-slate-400">—</span>
  if (Math.abs(value) < 0.005)
    return (
      <span className="inline-flex items-center gap-1 text-slate-600">
        <Minus className="h-3.5 w-3.5" aria-hidden /> estável
      </span>
    )
  const up = value > 0
  const Icon = up ? ArrowUp : ArrowDown
  const cls = up
    ? 'text-cyan-700 bg-cyan-50 border-cyan-200'
    : 'text-amber-700 bg-amber-50 border-amber-200'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs font-medium ${cls}`}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {up ? '+' : ''}
      {value.toFixed(2)}
      {suffix}
    </span>
  )
}

function SummaryCard({
  title,
  value,
  hint,
  icon,
  tone,
}: {
  title: string
  value: number | string
  hint: string
  icon: React.ReactNode
  tone: string
}) {
  return (
    <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
      <CardContent className="flex items-center gap-3 p-4">
        <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${tone}`}>
          {icon}
        </div>
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-slate-500">{title}</p>
          <p className="text-2xl font-semibold leading-tight text-slate-900">{value}</p>
          <p className="truncate text-[11px] text-slate-400">{hint}</p>
        </div>
      </CardContent>
    </Card>
  )
}

export function NaDashboardPreview() {
  const points = useMemo(demoCurrentPoints, [])
  const history = useMemo(demoHistory, [])
  const current = DEMO_CAMPAIGNS[DEMO_CURRENT_INDEX]
  const previous = DEMO_CAMPAIGNS[DEMO_PREVIOUS_INDEX]

  const [selectedWell, setSelectedWell] = useState('PM-02')

  const total = points.length
  const monitored = points.filter((p) => p.na !== null).length
  const freePhase = points.filter((p) => p.status === 'free_phase').length
  const pending = points.filter((p) => p.status === 'pendente' || p.status === 'interditado').length

  const statusCounts = useMemo(() => {
    const order: DemoWellStatus[] = ['normal', 'free_phase', 'interditado', 'seco', 'pendente']
    return order
      .map((s) => ({
        status: s,
        label: demoStatusLabel(s),
        value: points.filter((p) => p.status === s).length,
      }))
      .filter((d) => d.value > 0)
  }, [points])

  const profileData = points.map((p) => ({ well: p.code, na: p.na, no: p.no }))
  const naCompareData = points.map((p) => ({ well: p.code, atual: p.na, anterior: p.naPrev }))
  const fpCompareData = points.map((p) => ({
    well: p.code,
    atual: p.freePhase,
    anterior: p.freePhasePrev,
  }))

  const wellOptions = points.map((p) => p.code)
  const historyRows = history[selectedWell] ?? []

  const attention = points.filter(
    (p) => p.inverted || p.status === 'interditado' || p.status === 'seco',
  )

  return (
    <div className="min-h-dvh bg-slate-50 p-4 md:p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        {/* Banner DEMO */}
        <div
          role="status"
          className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 md:flex-row md:items-center md:justify-between"
        >
          <div className="flex items-start gap-3">
            <FlaskConical className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <div>
              <p className="text-sm font-semibold">{PREVIEW_DEMO_LABEL}</p>
              <p className="text-xs text-amber-800">
                Protótipo para avaliação visual dos administradores. Nenhum dado real é exibido,
                lido ou gravado. {DEMO_AREA_NAME} · {DEMO_CONTRACT}.
              </p>
            </div>
          </div>
          <Badge variant="outline" className="w-fit border-amber-400 bg-white text-amber-800">
            Campanha atual: {current.date}
          </Badge>
        </div>

        {/* 1. Cards resumo */}
        <section aria-label="Resumo da campanha (dados demonstrativos)">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <SummaryCard
              title="Total de poços"
              value={total}
              hint={`${DEMO_AREA_NAME}`}
              icon={<Waves className="h-5 w-5 text-cyan-700" />}
              tone="bg-cyan-50"
            />
            <SummaryCard
              title="Poços monitorados"
              value={`${monitored}/${total}`}
              hint={`Campanha ${current.date}`}
              icon={<Waves className="h-5 w-5 text-emerald-700" />}
              tone="bg-emerald-50"
            />
            <SummaryCard
              title="Poços com fase livre"
              value={freePhase}
              hint="NO abaixo do NA"
              icon={<AlertTriangle className="h-5 w-5 text-amber-700" />}
              tone="bg-amber-50"
            />
            <SummaryCard
              title="Poços pendentes"
              value={pending}
              hint="Sem medição ou interditados"
              icon={<AlertTriangle className="h-5 w-5 text-rose-700" />}
              tone="bg-rose-50"
            />
          </div>
        </section>

        {/* 2 e 3. Perfil NA/NO + distribuição de status */}
        <section aria-label="Perfil NA/NO e distribuição de status (dados demonstrativos)">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card className="rounded-xl border-slate-200 bg-white shadow-sm lg:col-span-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold text-slate-900">
                  Perfil NA/NO por poço
                </CardTitle>
                <CardDescription>
                  Barras crescem de baixo para cima, a partir da base — campanha {current.date}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <PreviewProfileChart data={profileData} />
              </CardContent>
            </Card>
            <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold text-slate-900">
                  Status dos poços
                </CardTitle>
                <CardDescription>Distribuição na campanha atual</CardDescription>
              </CardHeader>
              <CardContent>
                <PreviewStatusChart data={statusCounts} total={total} />
              </CardContent>
            </Card>
          </div>
        </section>

        {/* 4 e 6. Comparação entre campanhas (NA e fase livre) */}
        <section aria-label="Comparação entre campanhas (dados demonstrativos)">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold text-slate-900">
                  NA — campanha anterior × atual
                </CardTitle>
                <CardDescription>
                  {previous.date} × {current.date} · barras crescem de baixo para cima
                </CardDescription>
              </CardHeader>
              <CardContent>
                <PreviewCompareChart data={naCompareData} metric="na" />
              </CardContent>
            </Card>
            <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold text-slate-900">
                  Espessura de fase livre — anterior × atual
                </CardTitle>
                <CardDescription>
                  {previous.date} × {current.date} · NA − NO (quando ambos medidos)
                </CardDescription>
              </CardHeader>
              <CardContent>
                <PreviewCompareChart data={fpCompareData} metric="freePhase" />
              </CardContent>
            </Card>
          </div>
        </section>

        {/* 5. Evolução histórica por poço */}
        <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
          <CardHeader className="flex flex-col gap-3 pb-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-slate-900">
                Evolução histórica por poço
              </CardTitle>
              <CardDescription>NA e espessura de fase livre ao longo das campanhas</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <label
                htmlFor="preview-well-select"
                className="whitespace-nowrap text-sm font-medium text-slate-700"
              >
                Poço:
              </label>
              <Select value={selectedWell} onValueChange={setSelectedWell}>
                <SelectTrigger id="preview-well-select" className="w-36">
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  {wellOptions.map((w) => (
                    <SelectItem key={w} value={w}>
                      {w}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardHeader>
          <CardContent>
            <PreviewHistoryChart data={historyRows} />
          </CardContent>
        </Card>

        {/* 7. Tabela comparativa */}
        <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold text-slate-900">
              Valores atuais, anteriores e variações
            </CardTitle>
            <CardDescription>
              Campanha {previous.date} × {current.date} · ΔNA e fase livre (NA − NO) ·{' '}
              {attention.length} poço(s) merecem atenção
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Poço</TableHead>
                  <TableHead className="text-right">NA anterior (m)</TableHead>
                  <TableHead className="text-right">NA atual (m)</TableHead>
                  <TableHead className="text-center">ΔNA</TableHead>
                  <TableHead className="text-right">NO atual (m)</TableHead>
                  <TableHead className="text-right">Fase livre (m)</TableHead>
                  <TableHead className="text-center">Δ fase livre</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Observação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {points.map((p: DemoWellPoint) => (
                  <TableRow key={p.code}>
                    <TableCell className="font-medium text-slate-900">{p.code}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtDemo(p.naPrev)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtDemo(p.na)}</TableCell>
                    <TableCell className="text-center">
                      <DeltaChip value={p.deltaNa} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{fmtDemo(p.no)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtDemo(p.freePhase)}
                    </TableCell>
                    <TableCell className="text-center">
                      <DeltaChip value={p.freePhaseDelta} />
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={STATUS_BADGE_CLASS[p.status]}>
                        {demoStatusLabel(p.status)}
                      </Badge>
                      {p.freePhaseChange === 'appeared' && (
                        <span className="ml-1 text-[11px] font-medium text-amber-700">
                          apareceu
                        </span>
                      )}
                      {p.freePhaseChange === 'grew' && (
                        <span className="ml-1 text-[11px] font-medium text-amber-700">
                          aumentou
                        </span>
                      )}
                      {p.freePhaseChange === 'shrank' && (
                        <span className="ml-1 text-[11px] font-medium text-emerald-700">
                          reduziu
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[220px] text-xs text-slate-600">
                      {p.inverted ? (
                        <span className="inline-flex items-center gap-1 font-medium text-rose-700">
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Verificar inversão
                          NA/NO
                        </span>
                      ) : (
                        p.observation || '—'
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <p className="pb-4 text-center text-xs text-slate-400">
          Prévia visual do Dashboard de Monitoramento NA/NO — modelo sujeito a ajustes após
          avaliação dos administradores.
        </p>
      </div>
    </div>
  )
}
