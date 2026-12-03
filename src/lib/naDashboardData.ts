/**
 * Derivação dos dados do Dashboard de Monitoramento NA/NO.
 * Lê SOMENTE os registros reais de na_sheets + na_area_configs; nunca grava nada.
 * Dados de demonstração (OFICINA CENTRAL) vivem aqui, apenas em memória.
 */
import type { NaAreaConfig, NaSheet, NaWellReadingRow } from '@/types/inSituAndNa'

export type NaWellStatus = 'normal' | 'free_phase' | 'interditado' | 'seco' | 'pendente'

export interface NaWellPoint {
  well: string
  /** NA atual (m) — null quando não medido */
  na: number | null
  /** NO atual (m) — null quando não medido */
  no: number | null
  /** Espessura de fase livre = NA − NO (só com ambos preenchidos) */
  freePhase: number | null
  /** NA da campanha anterior do mesmo poço — null quando não comparável */
  naPrev: number | null
  /** ΔNA = NA atual − NA anterior (só com ambos preenchidos) */
  deltaNa: number | null
  /** Fase livre da campanha anterior (NA − NO, só com ambos preenchidos) */
  freePhasePrev: number | null
  /** Δ fase livre = fase livre atual − anterior (só com ambas calculáveis) */
  freePhaseDelta: number | null
  /** Mudança da fase livre em relação à campanha anterior */
  freePhaseChange: 'appeared' | 'grew' | 'shrank' | 'stable' | 'none'
  /** Data (dd/mm/aaaa) e clima da campanha atual do poço */
  date: string
  weather: string
  /** Obs. da linha de leitura + Obs. gerais da planilha (contexto) */
  observation: string
  /** Inconsistência: NO maior que NA */
  inverted: boolean
  status: NaWellStatus
  /** true quando o ponto vem do conjunto de demonstração */
  demo: boolean
  /** Data ISO (aaaa-mm-dd) da campanha, para ordenação */
  dateIso: string
  contract: string
}

export interface NaCampaign {
  key: string // `${area}|${dateIso}`
  area: string
  contract: string
  date: string // dd/mm/aaaa
  dateIso: string
  weather: string
  notes?: string
  readings: NaWellReadingRow[]
}

/* ============================ Leitura de NA/NO ============================ */

export function parseNum(v: string | number | undefined | null): number | null {
  if (v === undefined || v === null) return null
  const s = String(v).trim().replace(',', '.')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/** "dd/mm/aaaa" → "aaaa-mm-dd" (ou '' quando inválido). */
export function brToIsoDate(br: string): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec((br || '').trim())
  if (!m) return ''
  const d = m[1].padStart(2, '0')
  const mo = m[2].padStart(2, '0')
  const y = m[3].length === 2 ? `20${m[3]}` : m[3]
  return `${y}-${mo}-${d}`
}

/* ============================ Campanhas ============================ */

export function buildCampaigns(sheets: NaSheet[], configs: NaAreaConfig[]): NaCampaign[] {
  const campaigns: NaCampaign[] = []
  for (const sh of sheets) {
    if (sh.archived) continue
    const dateIso = brToIsoDate(sh.date)
    if (!dateIso) continue
    campaigns.push({
      key: `${sh.area_name}|${dateIso}`,
      area: sh.area_name || '',
      contract:
        sh.contract_number ||
        configs.find((c) => c.area_name === sh.area_name)?.contract_number ||
        '',
      date: sh.date,
      dateIso,
      weather: sh.weather || '',
      notes: sh.notes || '',
      readings: Array.isArray(sh.readings) ? sh.readings : [],
    })
  }
  // Campanhas mais recentes primeiro (desempate por área)
  campaigns.sort((a, b) =>
    a.dateIso === b.dateIso ? a.area.localeCompare(b.area) : a.dateIso < b.dateIso ? 1 : -1,
  )
  return campaigns
}

/** Últimas campanhas por área (uma por data, já ordenadas desc). */
export function latestCampaignByArea(campaigns: NaCampaign[]): Record<string, NaCampaign> {
  const map: Record<string, NaCampaign> = {}
  for (const c of campaigns) {
    if (!map[c.area]) map[c.area] = c
  }
  return map
}

/* ============================ Status por poço ============================ */

const SECO_RE = /\bsec\w*\b/i // seco, seca, secou, POÇO SECO...
const INTERD_RE = /interdit|inativ|indispon/i
const OLEO_RE = /\b(óleo|oleo|fase livre|flutua|sheen|produto)\b/i

/**
 * Status do poço na campanha:
 * - 'pendente': sem leitura de NA válida (não medido);
 * - 'interditado'/'seco': por palavra-chave na Obs. (da linha ou gerais);
 * - 'free_phase': NO medido menor que NA (fase livre detectada);
 * - 'normal': só NA (ou NO igual ao NA).
 */
export function classifyWellPoint(p: {
  na: number | null
  no: number | null
  observation: string
}): NaWellStatus {
  const obs = p.observation || ''
  if (INTERD_RE.test(obs)) return 'interditado'
  if (SECO_RE.test(obs)) return 'seco'
  if (p.na === null) return 'pendente'
  if (p.no !== null && p.no < p.na) return 'free_phase'
  return 'normal'
}

/* ============================ Série de poços (campanha atual x anterior) ============================ */

export interface AreaSeries {
  /** Um ponto por poço na campanha MAIS RECENTE da área filtrada */
  points: NaWellPoint[]
  campaign: NaCampaign | null
  /** Campanha imediatamente anterior usada como referência de comparação */
  previousCampaign: NaCampaign | null
  /** Histórico cronológico (asc) por poço para o gráfico de evolução */
  history: {
    well: string
    date: string
    dateIso: string
    weather: string
    na: number | null
    no: number | null
    freePhase: number | null
    demo: boolean
  }[]
}

export function buildAreaSeries(
  campaigns: NaCampaign[],
  opts: { compareWithPrevious: boolean; configuredWells?: string[] },
): AreaSeries {
  const history: AreaSeries['history'] = []
  const seenWells = new Set<string>()

  for (const c of campaigns) {
    if (!c || !Array.isArray(c.readings)) continue
    for (const r of c.readings) {
      if (!r || typeof r !== 'object') continue
      const well = String((r as NaWellReadingRow).well_code ?? '').trim()
      if (!well) continue
      seenWells.add(well)
      const na = parseNum(r.na_m)
      const no = parseNum(r.no_m)
      history.push({
        well,
        date: c.date,
        dateIso: c.dateIso,
        weather: c.weather,
        na,
        no,
        freePhase: na !== null && no !== null ? na - no : null,
        demo: false,
      })
    }
  }

  // Campanha atual = mais recente; anterior = a imediatamente anterior (para ΔNA)
  const current = campaigns[0] || null
  const previous = opts.compareWithPrevious ? campaigns[1] || null : null

  const prevNaByWell: Record<string, number> = {}
  const prevFpByWell: Record<string, number> = {}
  if (previous && Array.isArray(previous.readings)) {
    for (const r of previous.readings) {
      if (!r || typeof r !== 'object') continue
      const row = r as NaWellReadingRow
      const well = String(row.well_code ?? '').trim()
      if (!well) continue
      const na = parseNum(row.na_m)
      const no = parseNum(row.no_m)
      if (na !== null && !(well in prevNaByWell)) prevNaByWell[well] = na
      if (na !== null && no !== null && !(well in prevFpByWell)) prevFpByWell[well] = na - no
    }
  }

  const points: NaWellPoint[] = []
  if (current && Array.isArray(current.readings)) {
    for (const r of current.readings) {
      if (!r || typeof r !== 'object') continue
      const row = r as NaWellReadingRow
      const well = String(row.well_code ?? '').trim()
      if (!well) continue
      const na = parseNum(row.na_m)
      const no = parseNum(row.no_m)
      const freePhase = na !== null && no !== null ? na - no : null
      const naPrev = well in prevNaByWell ? prevNaByWell[well] : null
      const deltaNa = na !== null && naPrev !== null ? na - naPrev : null
      const freePhasePrev = well in prevFpByWell ? prevFpByWell[well] : null
      const freePhaseDelta =
        freePhase !== null && freePhasePrev !== null ? freePhase - freePhasePrev : null
      let freePhaseChange: NaWellPoint['freePhaseChange'] = 'none'
      if (freePhase !== null && freePhasePrev === null) freePhaseChange = 'appeared'
      else if (freePhase !== null && freePhasePrev !== null && freePhase > freePhasePrev)
        freePhaseChange = 'grew'
      else if (freePhase !== null && freePhasePrev !== null && freePhase < freePhasePrev)
        freePhaseChange = 'shrank'
      else if (freePhase !== null && freePhasePrev !== null) freePhaseChange = 'stable'
      const inverted = na !== null && no !== null && no > na
      const observation = [row.observation, current.notes].filter(Boolean).join(' — ')
      points.push({
        well,
        na,
        no,
        freePhase,
        naPrev,
        deltaNa,
        freePhasePrev,
        freePhaseDelta,
        freePhaseChange,
        date: current.date,
        dateIso: current.dateIso,
        weather: current.weather,
        observation,
        inverted,
        status: classifyWellPoint({ na, no, observation }),
        demo: false,
        contract: current.contract,
      })
    }
  }

  // Poços cadastrados na configuração da área sem leitura na campanha atual → 'pendente'
  for (const w of Array.isArray(opts.configuredWells) ? opts.configuredWells : []) {
    if (!points.some((p) => p.well === w)) {
      points.push({
        well: w,
        na: null,
        no: null,
        freePhase: null,
        naPrev: prevNaByWell[w] ?? null,
        deltaNa: null,
        freePhasePrev: prevFpByWell[w] ?? null,
        freePhaseDelta: null,
        freePhaseChange: 'none',
        date: current?.date || '',
        dateIso: current?.dateIso || '',
        weather: current?.weather || '',
        observation: 'Sem leitura nesta campanha',
        inverted: false,
        status: 'pendente',
        demo: false,
        contract: current?.contract || '',
      })
    }
  }

  points.sort((a, b) => a.well.localeCompare(b.well, 'pt-BR'))
  return { points, campaign: current, previousCampaign: previous, history }
}

/* ============================ Dados de demonstração (OFICINA CENTRAL) ============================ */

export const DEMO_AREA = 'OFICINA CENTRAL (DEMO)'
export const DEMO_CONTRACT = 'CT-DEMO-0001'

interface DemoCampaignDef {
  date: string
  weather: string
  readings: [string, string, string, string][] // well, na, no, obs
}

const DEMO_CAMPAIGNS: DemoCampaignDef[] = [
  {
    date: '05/12/2025',
    weather: 'Ensolarado',
    readings: [
      ['PM-01', '2,10', '', 'Poço seco nesta campanha'],
      ['PM-02', '3,42', '4,05', ''],
      ['PM-03', '1,85', '2,60', 'Leve brilho de produto'],
      ['PM-04', '4,30', '', ''],
      ['PM-05', '2,95', '3,10', ''],
      ['PM-06', '', '', 'Interditado para medição'],
    ],
  },
  {
    date: '15/11/2025',
    weather: 'Chuvoso',
    readings: [
      ['PM-01', '1,90', '', 'Poço seco'],
      ['PM-02', '3,55', '4,10', ''],
      ['PM-03', '1,70', '2,45', ''],
      ['PM-04', '4,10', '', ''],
      ['PM-05', '2,80', '2,95', ''],
      ['PM-06', '', '', 'Interditado'],
    ],
  },
  {
    date: '10/10/2025',
    weather: 'Ensolarado',
    readings: [
      ['PM-01', '1,75', '', ''],
      ['PM-02', '3,60', '4,30', ''],
      ['PM-03', '1,50', '2,30', ''],
      ['PM-04', '3,95', '', ''],
      ['PM-05', '2,70', '2,85', ''],
      ['PM-06', '', '', 'Interditado'],
    ],
  },
]

/** Planilhas "virtuais" de demonstração — só entram quando não há dados reais suficientes. */
export function buildDemoSheets(): NaSheet[] {
  return DEMO_CAMPAIGNS.map((c, i) => ({
    id: `demo_na_${i}`,
    contract_number: DEMO_CONTRACT,
    area_name: DEMO_AREA,
    date: c.date,
    weather: c.weather,
    responsible_name: 'Equipe de demonstração',
    readings: c.readings.map(([well, na, no, obs]) => ({
      id: `demo_${i}_${well}`,
      well_code: well,
      na_m: na,
      no_m: no,
      observation: obs,
    })),
    status: 'approved' as const,
    notes: 'Dados de demonstração — não representam monitoramento real.',
    client_token: `demo_${i}`,
    created: new Date(2025, 0, 1).toISOString(),
    updated: new Date(2025, 0, 1).toISOString(),
  }))
}

/** Config de área "virtual" da demonstração (nunca gravada no banco). */
export function buildDemoConfig(): NaAreaConfig {
  return {
    id: 'demo_naconfig',
    area_name: DEMO_AREA,
    contract_number: DEMO_CONTRACT,
    description: 'Conjunto de exemplo do Dashboard (não é uma área real)',
    wells: DEMO_CAMPAIGNS[0].readings.map(([well]) => ({ code: well })),
  }
}

/* ============================ Exportação ============================ */

export const NA_DASHBOARD_TABLE_HEADERS = [
  'Poço',
  'NA Anterior (m)',
  'NA Atual (m)',
  'ΔNA',
  'NO Atual (m)',
  'Fase Livre (m)',
  'Δ Fase Livre',
  'Status',
  'Observação',
]

/** Linhas de tabela/exportação — NUNCA trata ausente como zero (usa '—'). */
export function toExportRow(p: NaWellPoint): (string | number)[] {
  const f = (v: number | null) => (v === null ? '—' : v)
  const d = (v: number | null) =>
    v === null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')}`
  return [
    p.well,
    f(p.naPrev),
    f(p.na),
    d(p.deltaNa),
    f(p.no),
    f(p.freePhase),
    d(p.freePhaseDelta),
    statusLabel(p.status) + (p.inverted ? ' | Verificar inversão NA/NO' : ''),
    p.observation || '—',
  ]
}

export function statusLabel(s: NaWellStatus): string {
  switch (s) {
    case 'normal':
      return 'Normal'
    case 'free_phase':
      return 'Fase Livre'
    case 'interditado':
      return 'Interditado'
    case 'seco':
      return 'Seco'
    default:
      return 'Pendente'
  }
}

export function buildCsv(points: NaWellPoint[]): string {
  const esc = (v: string | number) => {
    const s = String(v)
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = [NA_DASHBOARD_TABLE_HEADERS.map(esc).join(';')]
  for (const p of points) lines.push(toExportRow(p).map(esc).join(';'))
  // BOM para o Excel reconhecer acentuação
  return '\uFEFF' + lines.join('\r\n')
}
