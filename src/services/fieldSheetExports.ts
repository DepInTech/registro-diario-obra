/**
 * Exportações da Planilha de Campo (PDF profissional + Excel .xlsx verdadeiro).
 *
 * Regras do usuário: fundo branco, textos pretos e cinzas neutros — nenhuma
 * faixa verde, fundo colorido ou cor decorativa. Somente a logo original traz
 * cor ao documento. PDF em A4 paisagem, sempre em UMA página.
 *
 * Layout rework (apresentação): fontes maiores e legíveis, aproveitamento real
 * da folha (largura e altura), espaçamentos verticais mínimos entre seções,
 * colunas dimensionadas à largura da página, UM único rodapé discreto e sem
 * espaço de assinatura. O fator de escala --s permanece apenas como REDE DE
 * SEGURANÇA para fichas excepcionalmente longas (piso de legibilidade).
 */
import type { OfflineFieldSheetItem } from '@/services/offlineStorage'
import { EPA_LOGO_BASE64 } from '@/components/epaLogoBase64'
import { buildXlsx, escXml, type XlsxCell, type XlsxRow } from '@/lib/xlsxWriter'

function pngBytesFromDataUrl(dataUrl: string): Uint8Array | undefined {
  try {
    const b64 = dataUrl.split(',')[1] || ''
    if (!b64) return undefined
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch (_) {
    return undefined
  }
}

/** Escapa texto para uso seguro dentro do HTML das exportações. */
function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface FieldSheetExportModel {
  operatorName: string
  date: string
  area: string
  weather: string
  pluviometer: string
  morningTime: string
  afternoonTime: string
  infMorningTime: string
  infAfternoonTime: string
  extraction: Array<{
    well: string
    morning: string
    afternoon: string
    pump: string
    autopump: string
  }>
  infData: Record<string, any>
  infExits: number[]
  compData: Record<string, any>
  compIndices: number[]
  nutrientDone: boolean
  nutrientMapKg: string
  nutrientUreiaKg: string
  areaWells: string[]
  areaExits: number[]
  areaCompressorCount: number
  oilData: Record<string, any>
  wasteLiquid: string
  wasteSolid: string
  env5s: boolean
  envChecklist: boolean
  observations: string
  sheetNumber: string
}

const COMP_PARAM_SPECS = [
  { label: 'Horímetro (hr)', prefix: 'horimetro', fallbackPrefix: '' },
  { label: 'Pressão (bar)', prefix: 'pressao', fallbackPrefix: 'pressure' },
  { label: 'Drenagem de água (mL)', prefix: 'drenagem', fallbackPrefix: '' },
  { label: 'Tempo Desligado', prefix: 'tempoDesligado', fallbackPrefix: '' },
  { label: 'Troca do filtro de ar', prefix: 'filtroAr', fallbackPrefix: '' },
  { label: 'Nível de óleo', prefix: 'nivelOleo', fallbackPrefix: '' },
  { label: 'Troca de óleo e filtro (a cada 1000hrs)', prefix: 'trocaOleo', fallbackPrefix: '' },
]

/** Extrai lista ordenada de índices numéricos de compressores presentes nos dados. */
function getCompressorIndices(compData: Record<string, any> | null | undefined): number[] {
  const set = new Set<number>([])
  if (compData && typeof compData === 'object') {
    for (const key of Object.keys(compData)) {
      const match = key.match(/\d+$/)
      if (match) {
        const num = parseInt(match[0], 10)
        if (!isNaN(num) && num >= 1 && num <= 100) set.add(num)
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}

/** Extrai lista ordenada de saídas de infiltração presentes nos dados. */
function getInfiltrationExitNumbers(infData: Record<string, any> | null | undefined): number[] {
  const set = new Set<number>([])
  if (infData && typeof compDataSafe(infData) === 'object') {
    for (const key of Object.keys(infData)) {
      const match = key.match(/^out(\d+)(Morning|Afternoon)?$/)
      if (match) {
        const num = parseInt(match[1], 10)
        if (!isNaN(num) && num >= 1 && num <= 100) set.add(num)
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}

function compDataSafe(v: unknown): unknown {
  return v ?? {}
}

function parseJsonField(v: unknown): Record<string, any> {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, any>
  if (typeof v === 'string' && v.trim() !== '') {
    try {
      const parsed = JSON.parse(v)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      /* intentionally ignored */
    }
  }
  return {}
}

export interface AreaConfigForExport {
  wells: string[]
  infiltration_exits: number[]
  compressor_count: number
}

/** Lê a config da área da ficha (snapshot persistido) — sem valores fixos. */
function loadAreaConfigForSheet(sheet: OfflineFieldSheetItem): AreaConfigForExport | null {
  try {
    const raw = (sheet as any).area_config_snapshot
    const snapshot = parseJsonField(raw)
    if (!snapshot || Object.keys(snapshot).length === 0) return null
    const wells = Array.isArray(snapshot.wells)
      ? snapshot.wells
          .map((w: any) => String((w && (w.well ?? w.name)) || '').trim())
          .filter((w: string) => w !== '')
      : []
    const exits = Array.isArray(snapshot.infiltration_exits)
      ? snapshot.infiltration_exits.map((n: any) => Number(n))
      : []
    const cc =
      typeof snapshot.compressor_count === 'number' && snapshot.compressor_count > 0
        ? snapshot.compressor_count
        : 0
    return { wells, infiltration_exits: exits, compressor_count: cc }
  } catch {
    return null
  }
}

export function buildFieldSheetExportModel(sheet: OfflineFieldSheetItem): FieldSheetExportModel {
  const extData = Array.isArray(sheet.extraction_data) ? sheet.extraction_data : []
  let fallbackMorning = ''
  let fallbackAfternoon = ''
  for (const r of extData) {
    if (!fallbackMorning && r.morning_time) fallbackMorning = r.morning_time
    if (!fallbackAfternoon && r.afternoon_time) fallbackAfternoon = r.afternoon_time
  }

  const infData = parseJsonField(sheet.infiltration_data)
  const compData = parseJsonField(sheet.compressor_data)
  const oilData = parseJsonField(sheet.oil_removal_data)

  // Configuração da área (poços, saídas e quantidade de compressores) — NUNCA
  // valores fixos no código. Lida direto do snapshot persistido na ficha
  // (area_config_snapshot) e, se ausente, da config publicada da área (pb).
  const areaCfg = loadAreaConfigForSheet(sheet)
  const areaWells = Array.isArray(areaCfg?.wells) ? areaCfg!.wells : []
  const areaExits = Array.isArray(areaCfg?.infiltration_exits)
    ? areaCfg!.infiltration_exits.map((n) => Number(n))
    : []
  const areaCompressorCount =
    typeof areaCfg?.compressor_count === 'number' && areaCfg!.compressor_count > 0
      ? areaCfg!.compressor_count
      : 0

  const extraction = extData.map((r) => {
    let autopump = r.autopump || ''
    if (!autopump && r.autopump_condition) {
      autopump =
        r.autopump_condition === 'Outros' && r.autopump_condition_other
          ? `Outros — ${r.autopump_condition_other}`
          : r.autopump_condition
    }
    return {
      well: String(r.well || '—'),
      morning: String(r.morning ?? ''),
      afternoon: String(r.afternoon ?? ''),
      pump: String(r.pump ?? ''),
      autopump: String(autopump ?? ''),
    }
  })

  // Saídas de infiltração e compressores SEMPRE da configuração da área ativa —
  // sem bases fixas no código. Se a config não trouxer nada, usa apenas o que
  // realmente existe nos dados persistidos (nunca inventar saída/compressor).
  const configuredExits = areaExits.length > 0 ? areaExits : getInfiltrationExitNumbers(infData)
  const configuredCompIndices =
    areaCompressorCount > 0
      ? Array.from({ length: areaCompressorCount }, (_, i) => i + 1)
      : getCompressorIndices(compData)

  return {
    operatorName: String(sheet.operatorName || sheet.operator || ''),
    date: String(sheet.date || ''),
    area: String(sheet.area || ''),
    weather: String(sheet.weather || '—'),
    pluviometer: String(sheet.pluviometer ?? 0),
    morningTime: String(sheet.morning_time || fallbackMorning || ''),
    afternoonTime: String(sheet.afternoon_time || fallbackAfternoon || ''),
    infMorningTime: String(sheet.infiltration_morning_time || ''),
    infAfternoonTime: String(sheet.infiltration_afternoon_time || ''),
    extraction,
    infData,
    infExits: configuredExits,
    compData,
    compIndices: configuredCompIndices,
    areaWells,
    areaExits: configuredExits,
    areaCompressorCount: areaCompressorCount || configuredCompIndices.length,
    nutrientDone: !!sheet.nutrient_done,
    nutrientMapKg: String(sheet.nutrient_map_kg ?? 0),
    nutrientUreiaKg: String(sheet.nutrient_ureia_kg ?? 0),
    oilData,
    wasteLiquid: String(sheet.waste_liquid_qty || '—'),
    wasteSolid: String(sheet.waste_solid_qty || '—'),
    env5s: !!sheet.env_5s_check,
    envChecklist: !!sheet.env_checklist_monthly,
    observations: String(sheet.observations || '—'),
    sheetNumber:
      typeof sheet.number === 'number' && sheet.number > 0
        ? String(sheet.number).padStart(2, '0')
        : '—',
  }
}

const EXPORT_TITLE = 'Controle Operacional Diário de Remediação'

// Paleta neutra exclusiva (regra do usuário): branco, preto e cinzas.
const INK = '#000000'
const GRAY_9 = '#111111'
const GRAY_6 = '#595959'
const GRAY_3 = '#8c8c8c'
const GRAY_FILL = '#f2f2f2'
const GRAY_FILL_SOFT = '#fafafa'
const BORDER = '#595959'

/* ============================ PDF ============================ */

// Página única: o fator de escala é calculado de forma determinística (função
// pura do conteúdo) e emitido como variável CSS --s em <html>; TODOS os
// tamanhos do layout (fontes, paddings, bordas, margens, logo) usam
// calc(px * var(--s)) — o motor de impressão RECALCULA o layout real com o
// fator e pagina corretamente. NÃO se usa zoom (ignorado na paginação de
// impressão) nem transform: scale no bloco inteiro (o box de layout permanece
// no tamanho original e a fragmentação ocorre pelo box NÃO transformado).
//
// Rework de apresentação: o layout base (escala 1) foi reorganizado para que
// uma ficha NORMAL caiba em 1 página com fontes GRANDES — metadados em 3
// linhas largas (não 5 estreitas), espaçamentos verticais mínimos entre
// seções, alturas de linha compactas e colunas dimensionadas à largura real
// da página. A escala só entra como rede de segurança para fichas muito longas.
//
// CAUSA RAIZ DO BUG "2ª PÁGINA" (corrigido): a constante antiga usava 1052px
// como "altura útil", mas 1052px é a LARGURA do A4 paisagem (297mm). A ALTURA
// útil real (210mm menos 2x8mm de margem) é ≈ 734px — com 1052px o código
// acreditava que a folha cabia (e emitia escala 1, sem redução) quando o
// conteúdo transbordava para a 2ª página física.
const A4_LANDSCAPE_UTIL_PX = 734 // 210mm (altura do A4 paisagem) - 2 x 8mm de margem ≈ 734px de CSS a 96dpi
const MIN_PDF_SCALE = 0.75 // piso de legibilidade (rede de segurança)
const BASE_PDF_SCALE = 1 // layout base quando o conteúdo cabe
const SCALE_SAFETY = 1.02 // folga para arredondamentos do motor de impressão

// Constantes ÚNICAS do layout do PDF: usadas tanto para EMITIR o CSS (tudo
// multiplicado pelo fator) quanto para ESTIMAR a altura natural — assim o
// estimador e o layout emitido nunca divergem.
export const SHEET_PDF_METRICS = {
  pageMarginXmm: 8,
  pageMarginYmm: 8,
  baseFont: 11.5,
  cellFont: 11,
  thFont: 10,
  secFont: 11,
  titleFont: 17,
  subFont: 10,
  footerFont: 8,
  lineHeight: 1.25,
  cellPadY: 2,
  cellPadX: 5,
  thPadY: 2.5,
  thPadX: 5,
  secPadY: 2,
  metaPadY: 1.5,
  headerPadY: 6,
  headerPadX: 10,
  logoH: 48,
  logoMaxW: 190,
  headerGap: 4,
  headerBorder: 1,
  tableGap: 3,
  metaGap: 4,
  footerGap: 5,
  footerPadY: 3,
  // Folga por linha de dados (sub-pixel, bordas de collapse, arredondamento).
  rowSlop: 0.5,
  // Largura útil ≈ 1036px de CSS; Calibri 11px médio ≈ 5.2px/car → ~199
  // caracteres. 100 é conservador (texto pode ter maiúsculas/espaços largos).
  obsCharsPerLine: 100,
  // Cabeçalhos com horário ("Hidrômetro (Manhã) — 07:30") podem quebrar em 2
  // linhas: 1 linha extra por grupo (extração e infiltração), não por coluna.
  thHeadWrap: 1,
  // Bloco "PLANILHA Nº": n-label (7.5px*1.2) + n-value (18px*1.15) + n-date
  // (10px*1.2), sem padding/borda próprios — o pai .doc-num tem só
  // padding-left. Usado para estimar a altura REAL do cabeçalho (o bloco
  // direito pode dominar sobre a logo).
  numBlockH: Math.round(7.5 * 1.2 + 18 * 1.15 + 10 * 1.2),
} as const

// Altura NATURAL (escala 1) estimada da folha, em px de CSS, a partir das
// MESMAS constantes do CSS emitido. Conta linha por linha de cada seção e
// adiciona folga para quebras de texto (cabeçalhos com horário, observações).
export function estimateUnscaledHeightPx(m: FieldSheetExportModel): number {
  const M = SHEET_PDF_METRICS
  const rowText = M.cellFont * M.lineHeight
  const thText = M.thFont * M.lineHeight
  const dataRow = M.cellPadY * 2 + rowText + 2 // +2: bordas superior/inferior
  const thRow = M.thPadY * 2 + thText + 2
  const secRow = M.secPadY * 2 + rowText + 2
  const metaRow = M.metaPadY * 2 + rowText + 2

  let h = 0
  // Cabeçalho com a logo oficial: a logo (48px) domina, mas o bloco "PLANILHA
  // Nº" à direita pode ser mais alto que 48+12 de padding — usa o maior dos dois.
  const headerBlock = Math.max(M.logoH + M.headerPadY * 2 + M.headerBorder * 2, M.numBlockH)
  h += headerBlock + M.headerGap
  // Metadados (3 linhas largas: técnico/área, data/clima, pluviômetro/horário)
  h += 3 * metaRow + M.metaGap
  // 1. Extração (seção + cabeçalho + N poços)
  h += secRow + thRow + m.extraction.length * (dataRow + M.rowSlop) + M.tableGap
  // 2. Infiltração (seção + cabeçalho + geral + saídas + bombas)
  h += secRow + thRow + (2 + m.infExits.length) * (dataRow + M.rowSlop) + M.tableGap
  // 3. Nutrientes
  h += secRow + thRow + dataRow + M.tableGap
  // 4. Compressores (seção + cabeçalho + 7 parâmetros + linha de ar)
  h += secRow + thRow + (COMP_PARAM_SPECS.length + 1) * (dataRow + M.rowSlop) + M.tableGap
  // 5. Remoção de óleo (seção + 2 x [subseção + dados])
  h += secRow + 2 * (secRow + dataRow) + M.tableGap
  // 6. Resíduos
  h += secRow + thRow + dataRow + M.tableGap
  // 7. Controles ambientais
  h += secRow + dataRow + M.tableGap
  // 8. Observações (seção + 1 linha; quebras contadas abaixo)
  h += secRow + dataRow + M.tableGap
  // Observações longas quebram em ~100 caracteres por linha na largura útil
  const obsLines = Math.max(1, Math.ceil((m.observations || '').length / M.obsCharsPerLine))
  h += Math.max(0, obsLines - 1) * dataRow
  // Cabeçalhos que carregam horário podem quebrar em 2 linhas (folga por grupo)
  let thWrapRows = 0
  if (m.morningTime || m.afternoonTime) thWrapRows += M.thHeadWrap
  if (m.infMorningTime || m.infAfternoonTime) thWrapRows += M.thHeadWrap
  h += thWrapRows * thText
  // Rodapé ÚNICO
  h += M.footerGap + M.footerPadY * 2 + M.footerFont * M.lineHeight + 1
  return h
}

// Fator de escala determinístico: razão entre a altura útil do A4 paisagem e a
// altura natural estimada (com folga de 2% para arredondamentos do motor).
// A linha de segurança garante que, mesmo com micro-divergências (bordas de
// collapse, sub-pixel), a folha impressa nunca transbore para uma 2ª página.
// Apenas fichas excepcionalmente longas recebem escala < 1; ficha normal
// imprime no layout base, com fontes grandes.
export function computePdfScale(m: FieldSheetExportModel): number {
  const natural = estimateUnscaledHeightPx(m) * SCALE_SAFETY
  if (natural <= A4_LANDSCAPE_UTIL_PX) return BASE_PDF_SCALE
  return Math.max(MIN_PDF_SCALE, A4_LANDSCAPE_UTIL_PX / natural)
}

export function buildFieldSheetPdfHtml(sheet: OfflineFieldSheetItem, pdfScaleArg?: number): string {
  const m = buildFieldSheetExportModel(sheet)
  const s = pdfScaleArg ?? computePdfScale(m)
  const M = SHEET_PDF_METRICS
  // Grade compartilhada: 6 colunas na ficha comum (até 5 compressores) e
  // 1 + N compressores quando a área tiver mais. Sempre usa 100% da largura.
  const colSpan = Math.max(6, 1 + m.compIndices.length)
  const title = `${EXPORT_TITLE} — Planilha ${m.sheetNumber}${m.date ? ` · ${m.date}` : ''}`

  // Todos os tamanhos do layout em função do fator de escala s.
  const f = (v: number) => String(Math.round(v * 1000) / 1000)
  const style = {
    page: `size: A4 landscape; margin: ${M.pageMarginYmm}mm ${M.pageMarginXmm}mm;`,
    body: `font-family: Calibri, 'Segoe UI', Arial, sans-serif; font-size: ${f(M.baseFont * s)}px; color: ${INK}; background: #ffffff; margin: 0;`,
    header: `display:flex; align-items:center; gap:${f(10 * s)}px; border:${f(M.headerBorder)}px solid ${INK}; padding:${f(M.headerPadY * s)}px ${f(M.headerPadX * s)}px; margin-bottom:${f(M.headerGap * s)}px;`,
    logo: `height:${f(M.logoH * s)}px; max-width:${f(M.logoMaxW * s)}px; object-fit:contain; display:block;`,
    titleT1: `font-size:${f(M.titleFont * s)}px; font-weight:bold; letter-spacing:0.2px; line-height:${M.lineHeight};`,
    titleT2: `font-size:${f(M.subFont * s)}px; color:${GRAY_6}; margin-top:${f(1 * s)}px; line-height:${M.lineHeight};`,
    numBlock: `text-align:right; border-left:1px solid ${GRAY_3}; padding-left:${f(10 * s)}px; min-width:${f(96 * s)}px;`,
    numLabel: `font-size:${f(7.5 * s)}px; color:${GRAY_6}; letter-spacing:0.6px; line-height:1.2;`,
    numValue: `font-size:${f(18 * s)}px; font-weight:bold; line-height:1.15;`,
    numDate: `font-size:${f(M.subFont * s)}px; color:${GRAY_6}; line-height:1.2;`,
    table: `width:100%; border-collapse:collapse; margin-bottom:${f(M.tableGap * s)}px;`,
    th: `background:${GRAY_FILL}; color:${INK}; border:1px solid ${BORDER}; padding:${f(M.thPadY * s)}px ${f(M.thPadX * s)}px; font-weight:bold; text-align:center; font-size:${f(M.thFont * s)}px; line-height:${M.lineHeight};`,
    td: `border:1px solid ${BORDER}; padding:${f(M.cellPadY * s)}px ${f(M.cellPadX * s)}px; font-size:${f(M.cellFont * s)}px; color:${INK}; line-height:${M.lineHeight};`,
    metaTd: `border:1px solid ${BORDER}; padding:${f(M.metaPadY * s)}px ${f(M.cellPadX * s)}px; font-size:${f(M.cellFont * s)}px; color:${INK}; line-height:${M.lineHeight};`,
    sec: `background:${GRAY_9}; color:#ffffff; font-weight:bold; letter-spacing:0.4px; padding:${f(M.secPadY * s)}px 6px; font-size:${f(M.secFont * s)}px; text-align:left;`,
    sub: `background:${GRAY_FILL_SOFT}; font-weight:bold;`,
    lb: `background:${GRAY_FILL}; font-weight:bold; white-space:nowrap;`,
    footerNote: `margin-top:${f(M.footerGap * s)}px; border-top:1px solid ${GRAY_3}; padding-top:${f(M.footerPadY * s)}px; font-size:${f(M.footerFont * s)}px; color:${GRAY_6}; display:flex; justify-content:space-between;`,
  }

  // Linha de metadados: label | valor | label | valor — usa TODA a largura.
  const metaPair = (l1: string, v1: string, l2: string, v2: string) =>
    `<tr><td class="lb" style="width:20%;">${escHtml(l1)}</td><td class="vl" style="width:30%;">${escHtml(v1)}</td><td class="lb" style="width:20%;">${escHtml(l2)}</td><td class="vl" style="width:30%;">${escHtml(v2)}</td></tr>`

  const horarioText =
    m.morningTime || m.afternoonTime ? `${m.morningTime || '—'} — ${m.afternoonTime || '—'}` : '—'

  const extractionRows =
    m.extraction.length > 0
      ? m.extraction
          .map(
            (r) => `<tr>
      <td class="c b">${escHtml(r.well)}</td>
      <td class="r">${escHtml(r.morning)}</td>
      <td class="r">${escHtml(r.afternoon)}</td>
      <td class="c">${escHtml(r.pump)}</td>
      <td colspan="2" class="c">${escHtml(r.autopump)}</td>
    </tr>`,
          )
          .join('')
      : `<tr><td colspan="${colSpan}" class="c empty">Nenhum poço registrado</td></tr>`

  const infExitRows = m.infExits
    .map(
      (n) =>
        `<tr><td class="lb">Saída ${String(n).padStart(2, '0')}</td><td colspan="2" class="r">${escHtml(
          m.infData[`out${n}Morning`] ?? '',
        )}</td><td colspan="${colSpan - 3}" class="r">${escHtml(m.infData[`out${n}Afternoon`] ?? '')}</td></tr>`,
    )
    .join('')

  const compHeadCells = m.compIndices
    .map(
      (c) =>
        `<th style="width:${Math.floor(60 / m.compIndices.length)}%;">COMPRESSOR ${String(c).padStart(2, '0')}</th>`,
    )
    .join('')

  const compParamRows = COMP_PARAM_SPECS.map((spec) => {
    const cells = m.compIndices
      .map((c) => {
        const val =
          m.compData[`${spec.prefix}${c}`] ||
          (spec.fallbackPrefix ? m.compData[`${spec.fallbackPrefix}${c}`] : '') ||
          ''
        return `<td class="c">${escHtml(val)}</td>`
      })
      .join('')
    return `<tr><td class="lb">${escHtml(spec.label)}</td>${cells}</tr>`
  }).join('')

  const linhaArRow =
    `<tr><td class="lb">Pressão da Linha de Ar</td>` +
    m.compIndices
      .map((c) => `<td class="c b">${escHtml(m.compData[`linhaAr${c}`] ?? '')}</td>`)
      .join('') +
    `</tr>`

  const oilSection = (tag: '01' | '02') => `
  <tr><td colspan="${colSpan}" class="sub">Caixa Separadora (SAO ${tag})</td></tr>
  <tr>
    <td class="lb">Volume de óleo removido (mL)</td>
    <td colspan="2" class="c">${escHtml(m.oilData[`sao${tag === '01' ? 1 : 2}Volume`] ?? '')}</td>
    <td class="lb">Data da última limpeza</td>
    <td colspan="${Math.max(1, colSpan - 4)}" class="c b">${escHtml(
      m.oilData[`sao${tag === '01' ? 1 : 2}DataLimpeza`] ||
        m.oilData[`sao${tag === '01' ? 1 : 2}Date`] ||
        '',
    )}</td>
  </tr>`

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>${escHtml(title)}</title>
<style>
 @page { ${style.page} }
 * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
body { ${style.body} }
.doc-header { ${style.header} }
.doc-header img { ${style.logo} }
.doc-title { flex:1; text-align:center; }
.doc-title .t1 { ${style.titleT1} }
.doc-title .t2 { ${style.titleT2} }
.doc-num { ${style.numBlock} }
.doc-num .n-label { ${style.numLabel} }
.doc-num .n-value { ${style.numValue} }
.doc-num .n-date { ${style.numDate} }
table.grid { ${style.table} }
table.grid th { ${style.th} }
table.grid td { ${style.td} }
table.meta td { ${style.metaTd} }
 tr { page-break-inside: avoid; }
 thead { display: table-header-group; }
 td.lb { ${style.lb} }
 td.vl { font-weight:bold; }
 td.c { text-align:center; }
 td.r { text-align:right; }
 td.b { font-weight:bold; }
 td.empty { text-align:center; color:${GRAY_6}; font-style:italic; }
 tr.sec td { ${style.sec} }
 tr.sub td { ${style.sub} }
.footer-note { ${style.footerNote} }
.toolbar { background:#1f2937; color:#fff; padding:10px 16px; display:flex; align-items:center; justify-content:space-between; font-size:13px; }
.toolbar button { background:#374151; color:#fff; border:none; padding:8px 18px; font-weight:600; border-radius:6px; cursor:pointer; font-size:13px; }
.toolbar button:hover { background:#4b5563; }
@media print { .toolbar { display:none !important; } }
</style>
</head>
<body>
  <div class="toolbar">
    <div><strong>Grupo EPA — Planilha de Campo</strong></div>
    <div><button onclick="window.print()">Imprimir / Salvar PDF</button></div>
  </div>
  <div class="sheet">
    <div class="doc-header">
      <img src="${EPA_LOGO_BASE64}" alt="Logo Grupo EPA" />
      <div class="doc-title">
        <div class="t1">${EXPORT_TITLE}</div>
        <div class="t2">Grupo EPA — Engenharia de Proteção Ambiental${m.area ? ` · Área: ${escHtml(m.area)}` : ''}</div>
      </div>
      <div class="doc-num">
        <div class="n-label">PLANILHA Nº</div>
        <div class="n-value">${escHtml(m.sheetNumber)}</div>
        <div class="n-date">${escHtml(m.date)}</div>
      </div>
    </div>
    <table class="grid meta">
      ${metaPair('TÉCNICO / RESPONSÁVEL', m.operatorName, 'ÁREA', m.area)}
      ${metaPair('DATA', m.date, 'CLIMA', m.weather)}
      ${metaPair('PLUVIÔMETRO (MM)', `${m.pluviometer} mm`, 'HORÁRIO (MANHÃ — TARDE)', horarioText)}
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">1. EXTRAÇÃO / VOLUME BOMBEADO</td></tr>
      <tr>
        <th style="width:24%;">Poço de Remediação</th>
        <th style="width:19%;">Hidrômetro (Manhã)${m.morningTime ? ` — ${escHtml(m.morningTime)}` : ''}</th>
        <th style="width:19%;">Hidrômetro (Tarde)${m.afternoonTime ? ` — ${escHtml(m.afternoonTime)}` : ''}</th>
        <th style="width:14%;">Altura da bomba (m)</th>
        <th colspan="2" style="width:24%;">Saída Autopump (500mL)*</th>
      </tr></thead>
      <tbody>${extractionRows}</tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">2. INFILTRAÇÃO / VOLUME INFILTRADO</td></tr>
      <tr>
        <th style="width:28%;">Hidrômetro</th>
        <th colspan="2" style="width:36%;">Manhã${m.infMorningTime ? ` — ${escHtml(m.infMorningTime)}` : ''}</th>
        <th colspan="${colSpan - 3}" style="width:36%;">Tarde${m.infAfternoonTime ? ` — ${escHtml(m.infAfternoonTime)}` : ''}</th>
      </tr></thead>
      <tbody>
        <tr><td class="lb">Geral</td><td colspan="2" class="r">${escHtml(m.infData.geralMorning ?? '')}</td><td colspan="${colSpan - 3}" class="r">${escHtml(m.infData.geralAfternoon ?? '')}</td></tr>
        ${infExitRows}
        <tr><td class="lb">Pressão da Bomba (Infiltração)</td><td colspan="2" class="c">${escHtml(m.infData.bombaInfiltracao ?? '')}</td><td class="lb">Pressão da Bomba — Geral</td><td colspan="${Math.max(1, colSpan - 4)}" class="c">${escHtml(m.infData.bombaGeral ?? '')}</td></tr>
      </tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">3. DOSAGEM DE NUTRIENTES</td></tr>
      <tr><th style="width:28%;">Realizada (S/N)</th><th colspan="2" style="width:36%;">Quantidade MAP (Kg)</th><th colspan="${colSpan - 3}" style="width:36%;">Quantidade Ureia (Kg)</th></tr></thead>
      <tbody><tr><td class="c b">${m.nutrientDone ? 'Sim' : 'Não'}</td><td colspan="2" class="c b">${escHtml(m.nutrientMapKg)}</td><td colspan="${colSpan - 3}" class="c b">${escHtml(m.nutrientUreiaKg)}</td></tr></tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">4. COMPRESSORES</td></tr>
      <tr><th style="width:40%;">PARÂMETROS</th>${compHeadCells}</tr></thead>
      <tbody>
        ${compParamRows}
        ${linhaArRow}
      </tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">5. REMOÇÃO DE ÓLEO</td></tr></thead>
      <tbody>${oilSection('01')}${oilSection('02')}</tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">6. RESÍDUOS SÓLIDOS E LÍQUIDOS</td></tr>
      <tr><th colspan="2" style="width:50%;">TAMBORES PARA RETIRADA (QNTD) — Líquido</th><th colspan="${colSpan - 2}" style="width:50%;">TAMBORES PARA RETIRADA (QNTD) — Sólido</th></tr></thead>
      <tbody><tr><td colspan="2" class="c b">${escHtml(m.wasteLiquid)}</td><td colspan="${colSpan - 2}" class="c b">${escHtml(m.wasteSolid)}</td></tr></tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">7. CONTROLES AMBIENTAIS E 5S</td></tr></thead>
      <tbody>
        <tr><td class="lb" style="width:20%;">5S (S/N)</td><td class="c b" style="width:30%;">${m.env5s ? 'Sim' : 'Não'}</td><td class="lb" style="width:20%;">CHECKLIST MENSAL (S/N)</td><td colspan="${Math.max(1, colSpan - 3)}" class="c b">${m.envChecklist ? 'Sim' : 'Não'}</td></tr>
      </tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">8. OBSERVAÇÕES E MANUTENÇÕES</td></tr></thead>
      <tbody><tr><td colspan="${colSpan}" style="white-space:pre-wrap;">${escHtml(m.observations)}</td></tr></tbody>
    </table>

    <div class="footer-note">
      <span>Grupo EPA — A Engenharia Protegendo o Ambiente · Sistema EPA de Gestão</span>
      <span>Planilha Nº ${escHtml(m.sheetNumber)}${m.date ? ` · ${escHtml(m.date)}` : ''} · Página 1 de 1</span>
    </div>
  </div>
<script>
// Rede de segurança (só ativa se algo quebrar a estimativa — ex. texto muito
// longo nas observações): mede a folha APÓS fontes/imagens carregadas e, se
// ainda exceder a altura útil do A4 paisagem, aplica fator corretivo
// proporcional em TODO o conteúdo via variável CSS usada somente na impressão.
(function () {
  var UTIL = ${A4_LANDSCAPE_UTIL_PX};
  var FLOOR = ${MIN_PDF_SCALE};
  var el = document.querySelector('.sheet');
  if (!el) return;
  function fit() {
    try {
      var h = el.getBoundingClientRect().height;
      if (h > UTIL + 1) {
        var next = Math.max(FLOOR, UTIL / h);
        el.style.setProperty('--fit-scale', String(next));
        el.style.setProperty('--fit-width', (100 / next) + '%');
        el.classList.add('fit-applied');
      }
    } catch (e) { /* medição indisponível: mantém escala determinística */ }
  }
  function ready() {
    if (document.fonts && document.fonts.ready) { document.fonts.ready.then(fit); }
    if (window.requestAnimationFrame) { requestAnimationFrame(fit); } else { fit(); }
  }
  if (document.readyState === 'complete') ready();
  else window.addEventListener('load', ready);
  var btn = document.querySelector('.toolbar button');
  if (btn) btn.addEventListener('click', fit);
})();
</script>
<style>
@media print {
  .fit-applied { transform: scale(var(--fit-scale)); transform-origin: top left; width: var(--fit-width); }
}
</style>
</body>
</html>`
}

/* ============================ XLSX ============================ */

const XLSX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="8">
  <font><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="16"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF3F3F3F"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  <font><sz val="9"/><color rgb="FF595959"/><name val="Calibri"/></font>
  <font><i/><sz val="9"/><color rgb="FF595959"/><name val="Calibri"/></font>
</fonts>
<fills count="4">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFAFAFA"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border>
    <left style="thin"><color rgb="FF595959"/></left>
    <right style="thin"><color rgb="FF595959"/></right>
    <top style="thin"><color rgb="FF595959"/></top>
    <bottom style="thin"><color rgb="FF595959"/></bottom>
    <diagonal/>
  </border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  <xf numFmtId="0" fontId="5" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
</styleSheet>`

// Índices de estilo (cellXfs): 0 normal, 1 título, 2 label, 3 valor-texto, 4 cabeçalho,
// 5 valor-centro, 6 valor-direita, 7 seção (invertido), 8 obs itálico, 9 valor-centro bold.
const S = {
  NORMAL: 0,
  TITLE: 1,
  LABEL: 2,
  VALUE: 3,
  HEAD: 4,
  CENTER: 5,
  RIGHT: 6,
  SECTION: 7,
  OBS: 8,
  CENTER_BOLD: 9,
}

export function buildFieldSheetXlsxBlob(sheet: OfflineFieldSheetItem): Blob {
  const m = buildFieldSheetExportModel(sheet)
  const width = Math.max(5, 1 + m.compIndices.length)
  const colWidths = Array.from({ length: width }, (_, i) => (i === 0 ? 30 : 17))

  const rows: XlsxRow[] = []
  const push = (cells: (XlsxCell | null)[], h?: number) => rows.push({ cells, h })
  const txt = (v: unknown, s: number): XlsxCell => ({ v: String(v ?? ''), s })
  const merges: string[] = []
  const span = (start: number, count: number, row: number) => {
    if (count > 1) merges.push(`${colRef(start)}${row}:${colRef(start + count - 1)}${row}`)
  }

  let r = 0
  const section = (label: string) => {
    r++
    push([txt(label, S.SECTION)], 20)
    span(0, width, r)
  }

  r++
  push([txt(EXPORT_TITLE, S.TITLE)], 30)
  span(0, width, r)

  r++
  push([txt('Grupo EPA — Engenharia de Proteção Ambiental', S.OBS)], 16)
  span(0, width, r)

  r++
  push([txt(`Planilha Nº ${m.sheetNumber}`, S.LABEL), txt(m.date, S.VALUE)])
  r++
  push([txt('Técnico / Responsável', S.LABEL), txt(m.operatorName, S.VALUE)])
  span(1, Math.max(1, width - 1), r)
  r++
  push([txt('Área', S.LABEL), txt(m.area, S.VALUE)])
  span(1, Math.max(1, width - 1), r)
  r++
  push([txt('Data', S.LABEL), txt(m.date, S.VALUE)])
  span(1, Math.max(1, width - 1), r)
  r++
  push([txt('Clima', S.LABEL), txt(m.weather, S.VALUE)])
  span(1, Math.max(1, width - 1), r)
  r++
  push([txt('Pluviômetro (mm)', S.LABEL), txt(m.pluviometer, S.CENTER)])
  span(1, Math.max(1, width - 1), r)

  // 1. Extração
  section('1. EXTRAÇÃO / VOLUME BOMBEADO')
  r++
  push([
    txt('Poço de Remediação', S.HEAD),
    txt(`Hidrômetro (Manhã)${m.morningTime ? ` — ${m.morningTime}` : ''}`, S.HEAD),
    txt(`Hidrômetro (Tarde)${m.afternoonTime ? ` — ${m.afternoonTime}` : ''}`, S.HEAD),
    txt('Altura da bomba (m)', S.HEAD),
    txt('Saída Autopump (500mL)*', S.HEAD),
  ])
  if (m.extraction.length > 0) {
    for (const row of m.extraction) {
      r++
      push([
        txt(row.well, S.CENTER_BOLD),
        txt(row.morning, S.RIGHT),
        txt(row.afternoon, S.RIGHT),
        txt(row.pump, S.CENTER),
        txt(row.autopump, S.CENTER),
      ])
    }
  } else {
    r++
    push([txt('Nenhum poço registrado', S.OBS)], 18)
    span(0, width, r)
  }

  // 2. Infiltração
  section('2. INFILTRAÇÃO / VOLUME INFILTRADO')
  r++
  push([
    txt('Hidrômetro', S.HEAD),
    txt(`Manhã${m.infMorningTime ? ` — ${m.infMorningTime}` : ''}`, S.HEAD),
    txt(`Tarde${m.infAfternoonTime ? ` — ${m.infAfternoonTime}` : ''}`, S.HEAD),
  ])
  span(1, 2, r)
  r++
  push([
    txt('Geral', S.LABEL),
    txt(m.infData.geralMorning ?? '', S.RIGHT),
    txt(m.infData.geralAfternoon ?? '', S.RIGHT),
  ])
  for (const n of m.infExits) {
    r++
    push([
      txt(`Saída ${String(n).padStart(2, '0')}`, S.LABEL),
      txt(m.infData[`out${n}Morning`] ?? '', S.RIGHT),
      txt(m.infData[`out${n}Afternoon`] ?? '', S.RIGHT),
    ])
  }
  r++
  push([
    txt('Pressão da Bomba (Infiltração)', S.LABEL),
    txt(m.infData.bombaInfiltracao ?? '', S.CENTER),
    txt('Pressão da Bomba — Geral', S.LABEL),
    txt(m.infData.bombaGeral ?? '', S.CENTER),
  ])

  // 3. Nutrientes
  section('3. DOSAGEM DE NUTRIENTES')
  r++
  push([
    txt('Realizada (S/N)', S.HEAD),
    txt('Quantidade MAP (Kg)', S.HEAD),
    txt('Quantidade Ureia (Kg)', S.HEAD),
  ])
  r++
  push([
    txt(m.nutrientDone ? 'Sim' : 'Não', S.CENTER_BOLD),
    txt(m.nutrientMapKg, S.CENTER_BOLD),
    txt(m.nutrientUreiaKg, S.CENTER_BOLD),
  ])

  // 4. Compressores
  section('4. COMPRESSORES')
  r++
  push([
    txt('PARÂMETROS', S.HEAD),
    ...m.compIndices.map((c) => txt(`COMPRESSOR ${String(c).padStart(2, '0')}`, S.HEAD)),
  ])
  for (const spec of COMP_PARAM_SPECS) {
    r++
    push([
      txt(spec.label, S.LABEL),
      ...m.compIndices.map((c) =>
        txt(
          m.compData[`${spec.prefix}${c}`] ||
            (spec.fallbackPrefix ? m.compData[`${spec.fallbackPrefix}${c}`] : '') ||
            '',
          S.CENTER,
        ),
      ),
    ])
  }
  r++
  push([
    txt('Pressão da Linha de Ar', S.LABEL),
    ...m.compIndices.map((c) => txt(m.compData[`linhaAr${c}`] ?? '', S.CENTER_BOLD)),
  ])

  // 5. Remoção de óleo
  section('5. REMOÇÃO DE ÓLEO')
  for (const tag of ['01', '02'] as const) {
    const idx = tag === '01' ? 1 : 2
    r++
    push([txt(`Caixa Separadora (SAO ${tag})`, S.LABEL)], 18)
    span(0, width, r)
    r++
    push([
      txt('Volume de óleo removido (mL)', S.LABEL),
      txt(m.oilData[`sao${idx}Volume`] ?? '', S.CENTER),
      txt('Data da última limpeza', S.LABEL),
      txt(m.oilData[`sao${idx}DataLimpeza`] || m.oilData[`sao${idx}Date`] || '', S.CENTER_BOLD),
    ])
  }

  // 6. Resíduos
  section('6. RESÍDUOS SÓLIDOS E LÍQUIDOS')
  r++
  push([
    txt('TAMBORES PARA RETIRADA (QNTD) — Líquido', S.HEAD),
    txt('TAMBORES PARA RETIRADA (QNTD) — Sólido', S.HEAD),
  ])
  span(0, 2, r)
  if (width > 2) span(2, width - 2, r)
  r++
  push([txt(m.wasteLiquid, S.CENTER_BOLD), txt(m.wasteSolid, S.CENTER_BOLD)])

  // 7. Controles ambientais
  section('7. CONTROLES AMBIENTAIS E 5S')
  r++
  push([
    txt('5S (S/N)', S.LABEL),
    txt(m.env5s ? 'Sim' : 'Não', S.CENTER_BOLD),
    txt('CHECKLIST MENSAL (S/N)', S.LABEL),
    txt(m.envChecklist ? 'Sim' : 'Não', S.CENTER_BOLD),
  ])

  // 8. Observações
  section('8. OBSERVAÇÕES E MANUTENÇÕES')
  r++
  push([txt(m.observations, S.VALUE)], 34)
  span(0, width, r)

  r++
  push([txt('Grupo EPA — Controle Operacional Diário de Remediação', S.OBS)], 16)
  span(0, width, r)

  const logoBytes = pngBytesFromDataUrl(EPA_LOGO_BASE64)
  return buildXlsx(
    {
      name: 'Planilha de Campo',
      colWidths,
      rows,
      merges,
      printTitleRows: 1,
    },
    XLSX_STYLES_XML,
    logoBytes,
  )
}

function colRef(i: number): string {
  let s = ''
  let n = i
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  }
  return s
}

export function exportFieldSheetExcelLocal(sheet: OfflineFieldSheetItem) {
  const blob = buildFieldSheetXlsxBlob(sheet)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `Planilha-Campo-EPA-${sheet.date || 'sem-data'}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}

// Reexportado para o hook do servidor (escXml usado nos XMLs do XLSX).
export { escXml }
