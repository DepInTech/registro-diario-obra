/**
 * Dados 100% demonstrativos da PRÉVIA VISUAL do Dashboard NA/NO.
 * Constantes em memória: NENHUMA leitura de banco, NENHUMA gravação.
 * Este arquivo é a ÚNICA fonte dos valores exibidos na prévia.
 */

export const PREVIEW_DEMO_LABEL = 'Prévia de demonstração — dados fictícios'

export interface DemoWell {
  code: string
  na: number | null
  no: number | null
  /** NA da campanha anterior (para ΔNA e comparação) */
  naPrev: number | null
  /** Observação da campanha atual (influencia status Seco/Interditado) */
  observation: string
}

export interface DemoCampaign {
  date: string // dd/mm/aaaa
  weather: string
  readings: DemoWell[]
}

/** Campanhas fictícias (a mais recente primeiro). */
export const DEMO_CAMPAIGNS: DemoCampaign[] = [
  {
    date: '05/12/2025',
    weather: 'Ensolarado',
    readings: [
      { code: 'PM-01', na: 2.1, no: null, naPrev: 1.9, observation: 'Poço seco nesta campanha' },
      { code: 'PM-02', na: 3.42, no: 4.05, naPrev: 3.55, observation: 'Verificar inversão NA/NO' },
      { code: 'PM-03', na: 1.85, no: 2.6, naPrev: 1.7, observation: 'Leve brilho de produto' },
      { code: 'PM-04', na: 4.3, no: null, naPrev: 4.1, observation: '' },
      { code: 'PM-05', na: 2.95, no: 3.1, naPrev: 2.8, observation: 'Fase livre estável' },
      { code: 'PM-06', na: null, no: null, naPrev: null, observation: 'Interditado para medição' },
    ],
  },
  {
    date: '15/11/2025',
    weather: 'Chuvoso',
    readings: [
      { code: 'PM-01', na: 1.9, no: null, naPrev: 1.75, observation: 'Poço seco' },
      { code: 'PM-02', na: 3.55, no: 4.1, naPrev: 3.6, observation: '' },
      { code: 'PM-03', na: 1.7, no: 2.45, naPrev: 1.5, observation: '' },
      { code: 'PM-04', na: 4.1, no: null, naPrev: 3.95, observation: '' },
      { code: 'PM-05', na: 2.8, no: 2.95, naPrev: 2.7, observation: '' },
      { code: 'PM-06', na: null, no: null, naPrev: null, observation: 'Interditado' },
    ],
  },
  {
    date: '10/10/2025',
    weather: 'Ensolarado',
    readings: [
      { code: 'PM-01', na: 1.75, no: null, naPrev: null, observation: '' },
      { code: 'PM-02', na: 3.6, no: 4.3, naPrev: null, observation: '' },
      { code: 'PM-03', na: 1.5, no: 2.3, naPrev: null, observation: '' },
      { code: 'PM-04', na: 3.95, no: null, naPrev: null, observation: '' },
      { code: 'PM-05', na: 2.7, no: 2.85, naPrev: null, observation: '' },
      { code: 'PM-06', na: null, no: null, naPrev: null, observation: 'Interditado' },
    ],
  },
]

export const DEMO_AREA_NAME = 'Unidade Demonstração (DEMO)'
export const DEMO_CONTRACT = 'CT-DEMO-0001'
export const DEMO_CURRENT_INDEX = 0
export const DEMO_PREVIOUS_INDEX = 1

export type DemoWellStatus = 'normal' | 'free_phase' | 'interditado' | 'seco' | 'pendente'

export interface DemoWellPoint {
  code: string
  na: number | null
  no: number | null
  freePhase: number | null
  naPrev: number | null
  deltaNa: number | null
  inverted: boolean
  status: DemoWellStatus
  observation: string
  freePhasePrev: number | null
  freePhaseDelta: number | null
  freePhaseChange: 'appeared' | 'grew' | 'shrank' | 'stable' | 'none'
}

const SECO_RE = /\bsec\w*\b/i
const INTERD_RE = /interdit|inativ|indispon/i

function classify(observation: string, na: number | null, no: number | null): DemoWellStatus {
  const obs = observation || ''
  if (INTERD_RE.test(obs)) return 'interditado'
  if (SECO_RE.test(obs)) return 'seco'
  if (na === null) return 'pendente'
  if (no !== null && no < na) return 'free_phase'
  return 'normal'
}

function toPoint(
  r: DemoWell,
  prevNaMap: Record<string, number | null>,
  prevFpMap: Record<string, number | null>,
): DemoWellPoint {
  const na = r.na
  const no = r.no
  const freePhase = na !== null && no !== null ? na - no : null
  const naPrev = prevNaMap[r.code] ?? null
  const freePhasePrev = prevFpMap[r.code] ?? null
  const freePhaseDelta =
    freePhase !== null && freePhasePrev !== null ? freePhase - freePhasePrev : null
  let freePhaseChange: DemoWellPoint['freePhaseChange'] = 'none'
  if (freePhase !== null && freePhasePrev === null) freePhaseChange = 'appeared'
  else if (freePhase !== null && freePhasePrev !== null && freePhase > freePhasePrev)
    freePhaseChange = 'grew'
  else if (freePhase !== null && freePhasePrev !== null && freePhase < freePhasePrev)
    freePhaseChange = 'shrank'
  else if (freePhase !== null && freePhasePrev !== null && freePhase === freePhasePrev)
    freePhaseChange = 'stable'
  return {
    code: r.code,
    na,
    no,
    freePhase,
    naPrev,
    deltaNa: na !== null && naPrev !== null ? na - naPrev : null,
    inverted: na !== null && no !== null && no > na,
    status: classify(r.observation, na, no),
    observation: r.observation,
    freePhasePrev,
    freePhaseDelta,
    freePhaseChange,
  }
}

/** Pontos da campanha atual com comparação da anterior (ΔNA e fase livre). */
export function demoCurrentPoints(): DemoWellPoint[] {
  const current = DEMO_CAMPAIGNS[DEMO_CURRENT_INDEX]
  const previous = DEMO_CAMPAIGNS[DEMO_PREVIOUS_INDEX]
  const prevNaMap: Record<string, number | null> = {}
  const prevFpMap: Record<string, number | null> = {}
  for (const r of previous.readings) {
    prevNaMap[r.code] = r.na
    prevFpMap[r.code] = r.na !== null && r.no !== null ? r.na - r.no : null
  }
  return current.readings.map((r) => toPoint(r, prevNaMap, prevFpMap))
}

/** Evolução histórica por poço (cronológica, asc). */
export function demoHistory() {
  const byWell: Record<string, { date: string; na: number | null; freePhase: number | null }[]> = {}
  const ordered = [...DEMO_CAMPAIGNS].reverse()
  for (const c of ordered) {
    for (const r of c.readings) {
      if (!byWell[r.code]) byWell[r.code] = []
      byWell[r.code].push({
        date: c.date,
        na: r.na,
        freePhase: r.na !== null && r.no !== null ? r.na - r.no : null,
      })
    }
  }
  return byWell
}

export function demoStatusLabel(s: DemoWellStatus): string {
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

export function fmtDemo(v: number | null): string {
  return v === null ? '—' : v.toFixed(2)
}
