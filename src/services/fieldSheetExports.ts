/**
 * Exportações da Planilha de Campo (PDF profissional + Excel .xlsx verdadeiro).
 *
 * Regras do usuário: fundo branco, textos pretos e cinzas neutros — nenhuma
 * faixa verde, fundo colorido ou cor decorativa. Somente a logo original traz
 * cor ao documento. PDF em A4 paisagem, sempre em UMA página.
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
    ? areaCfg!.infiltration_exits.map((n) => Number(n)).filter((n) => !isNaN(n) && n >= 1)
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
    weather: String(sheet.weather || 'Ensolarado'),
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

// Ajuste de UMA página: o fator de escala é calculado de forma determinística
// (função pura do conteúdo) e emitido como variável CSS --s em <html>; TODOS os
// tamanhos do layout (fontes, paddings, bordas, margens, logo) usam
// calc(px * var(--s)) — o motor de impressão RECALCULA o layout real com o
// fator e pagina corretamente. NÃO se usa zoom (ignorado na paginação de
// impressão) nem transform: scale (o box de layout permanece no tamanho
// original e a fragmentação ocorre pelo box NÃO transformado — por isso as
// rodadas anteriores continuavam quebrando em mais de uma página).
const A4_LANDSCAPE_UTIL_PX = 725 // 210mm - 2 x 8mm de margem = 194mm ≈ 733px a 96dpi, com folga
const MIN_PDF_SCALE = 0.45 // piso de legibilidade
const BASE_PDF_SCALE = 1 // layout original intacto quando cabe

// Constantes ÚNICAS do layout do PDF: usadas tanto para EMITIR o CSS (tudo
// multiplicado pelo fator) quanto para ESTIMAR a altura natural — assim o
// estimador e o layout emitido nunca divergem.
export const SHEET_PDF_METRICS = {
  pageMarginXmm: 8,
  pageMarginYmm: 8,
  baseFont: 10.5,
  cellFont: 9.5,
  thFont: 9,
  titleFont: 13,
  subFont: 9,
  footerFont: 7.5,
  lineHeight: 1.2,
  cellPadY: 2.5,
  cellPadX: 4,
  thPadY: 3,
  thPadX: 4,
  secPadY: 3,
  headerPadY: 5,
  headerPadX: 8,
  logoH: 40,
  logoMaxW: 150,
  headerGap: 4,
  headerBorder: 1.5,
  tableGap: 5,
  footerGap: 6,
  footerPadY: 3,
} as const

// Altura NATURAL (escala 1) estimada da folha, em px de CSS, a partir das
// MESMAS constantes do CSS emitido. Conta linha por linha de cada seção e
// adiciona folga para quebras de texto (cabeçalhos com horário, observações).
function estimateUnscaledHeightPx(m: FieldSheetExportModel): number {
  const M = SHEET_PDF_METRICS
  const rowText = M.cellFont * M.lineHeight
  const thText = M.thFont * M.lineHeight
  const dataRow = M.cellPadY * 2 + rowText + 2 // +2: bordas superior/inferior
  const thRow = M.thPadY * 2 + thText + 2
  const secRow = M.secPadY * 2 + rowText + 2

  let h = 0
  // Cabeçalho com a logo oficial
  h += M.logoH + M.headerPadY * 2 + M.headerBorder * 2 + M.headerGap
  // Metadados (5 linhas)
  h += 5 * dataRow + M.tableGap
  // 1. Extração (seção + cabeçalho + N poços)
  h += secRow + thRow + m.extraction.length * dataRow + M.tableGap
  // 2. Infiltração (seção + cabeçalho + geral + saídas + bombas)
  h += secRow + thRow + (2 + m.infExits.length) * dataRow + M.tableGap
  // 3. Nutrientes
  h += secRow + thRow + dataRow + M.tableGap
  // 4. Compressores (seção + cabeçalho + 7 parâmetros + linha de ar)
  h += secRow + thRow + (COMP_PARAM_SPECS.length + 1) * dataRow + M.tableGap
  // 5. Remoção de óleo (seção + 2 x [subseção + dados])
  h += secRow + 2 * (secRow + dataRow) + M.tableGap
  // 6. Resíduos
  h += secRow + thRow + dataRow + M.tableGap
  // 7. Controles ambientais
  h += secRow + dataRow + M.tableGap
  // 8. Observações (1 linha + quebras: ~150 chars por linha na largura útil)
  const obsLines = Math.max(1, Math.ceil((m.observations || '').length / 150))
  h += secRow + obsLines * dataRow + M.tableGap
  // Cabeçalhos que carregam horário podem quebrar em 2 linhas (folga)
  if (m.morningTime || m.afternoonTime || m.infMorningTime || m.infAfternoonTime) {
    h += 2 * thText
  }
  // Rodapé
  h += M.footerGap + M.footerPadY * 2 + M.footerFont * M.lineHeight + 1
  return h
}

// Fator de escala determinístico: razão entre a altura útil do A4 paisagem e a
// altura natural estimada (com folga de 5% para arredondamentos do motor).
export function computePdfScale(m: FieldSheetExportModel): number {
  const natural = estimateUnscaledHeightPx(m) * 1.05
  if (natural <= A4_LANDSCAPE_UTIL_PX) return BASE_PDF_SCALE
  return Math.max(MIN_PDF_SCALE, A4_LANDSCAPE_UTIL_PX / natural)
}

export function buildFieldSheetPdfHtml(sheet: OfflineFieldSheetItem, pdfScaleArg?: number): string {
  const m = buildFieldSheetExportModel(sheet)
  const s = pdfScaleArg ?? computePdfScale(m)
  const M = SHEET_PDF_METRICS
  const colSpan = Math.max(5, 1 + m.compIndices.length)
  const title = `${EXPORT_TITLE} — Planilha ${m.sheetNumber}${m.date ? ` · ${m.date}` : ''}`

  // Todos os tamanhos do layout em função do fator de escala s.
  const f = (v: number) => String(Math.round(v * 1000) / 1000)
  const style = {
    page: `size: A4 landscape; margin: ${M.pageMarginYmm}mm ${M.pageMarginXmm}mm;`,
    body: `font-family: Calibri, 'Segoe UI', Arial, sans-serif; font-size: ${f(M.baseFont * s)}px; color: ${INK}; background: #ffffff; margin: 0;`,
    header: `display:flex; align-items:center; gap:8px; border:${f(M.headerBorder)}px solid ${INK}; padding:${f(M.headerPadY * s)}px ${f(M.headerPadX * s)}px; margin-bottom:${f(M.headerGap * s)}px;`,
    logo: `height:${f(M.logoH * s)}px; max-width:${f(M.logoMaxW * s)}px; object-fit:contain; display:block;`,
    titleT1: `font-size:${f(M.titleFont * s)}px; font-weight:bold; letter-spacing:0.2px;`,
    titleT2: `font-size:${f(M.subFont * s)}px; color:${GRAY_6}; margin-top:1px;`,
    table: `width:100%; border-collapse:collapse; margin-bottom:${f(M.tableGap * s)}px;`,
    th: `background:${GRAY_FILL}; color:${INK}; border:1px solid ${BORDER}; padding:${f(M.thPadY * s)}px ${f(M.thPadX * s)}px; font-weight:bold; text-align:center; font-size:${f(M.thFont * s)}px; line-height:${M.lineHeight};`,
    td: `border:1px solid ${BORDER}; padding:${f(M.cellPadY * s)}px ${f(M.cellPadX * s)}px; font-size:${f(M.cellFont * s)}px; color:${INK}; line-height:${M.lineHeight};`,
    sec: `background:${GRAY_9}; color:#ffffff; font-weight:bold; letter-spacing:0.4px; padding:${f(M.secPadY * s)}px 6px; font-size:${f(M.cellFont * s)}px; text-align:left;`,
    sub: `background:${GRAY_FILL_SOFT}; font-weight:bold;`,
    lb: `background:${GRAY_FILL}; font-weight:bold; white-space:nowrap;`,
    footerNote: `margin-top:${f(M.footerGap * s)}px; border-top:1px solid ${GRAY_3}; padding-top:${f(M.footerPadY * s)}px; font-size:${f(M.footerFont * s)}px; color:${GRAY_6}; display:flex; justify-content:space-between;`,
    pageFooter: `display:flex; justify-content:space-between; align-items:baseline; position:fixed; bottom:0; left:${M.pageMarginXmm}mm; right:${M.pageMarginXmm}mm; border-top:1px solid ${GRAY_3}; padding-top:2px; font-size:${f(M.footerFont * s)}px; color:${GRAY_6};`,
  }

  const metaRow = (label: string, value: string, span = 1) =>
    `<tr><td class="lb">${escHtml(label)}</td><td colspan="${span}" class="vl">${escHtml(value)}</td></tr>`

  const extractionRows =
    m.extraction.length > 0
      ? m.extraction
          .map(
            (r) => `<tr>
      <td class="c b">${escHtml(r.well)}</td>
      <td class="r">${escHtml(r.morning)}</td>
      <td class="r">${escHtml(r.afternoon)}</td>
      <td class="c">${escHtml(r.pump)}</td>
      <td class="c">${escHtml(r.autopump)}</td>
    </tr>`,
          )
          .join('')
      : `<tr><td colspan="5" class="c empty">Nenhum poço registrado</td></tr>`

  const infExitRows = m.infExits
    .map((n) => {
      const pad = String(n).padStart(2, '0')
      return `<tr><td class="lb">Saída ${pad}</td><td class="r" colspan="2">${escHtml(
        m.infData[`out${n}Morning`] ?? '',
      )}</td><td class="r" colspan="${colSpan - 3}">${escHtml(
        m.infData[`out${n}Afternoon`] ?? '',
      )}</td></tr>`
    })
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
table.grid { ${style.table} }
table.grid th { ${style.th} }
table.grid td { ${style.td} }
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
.page-footer { display:none; }
@media print {
 .page-footer { display:${'' ? 'none' : 'flex'}; ${style.pageFooter} }
}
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
        <div class="t2">Grupo EPA — Engenharia de Proteção Ambiental · Registro Nº ${escHtml(
          m.sheetNumber,
        )}${m.date ? ` · ${escHtml(m.date)}` : ''}${m.area ? ` · Área: ${escHtml(m.area)}` : ''}</div>
      </div>
    </div>
    <table class="grid">
      ${metaRow('TÉCNICO / RESPONSÁVEL', m.operatorName)}
      ${metaRow('ÁREA', m.area)}
      ${metaRow('DATA', m.date)}
      ${metaRow('CLIMA', m.weather)}
      ${metaRow('PLUVIÔMETRO', `${m.pluviometer} mm`)}
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">1. EXTRAÇÃO / VOLUME BOMBEADO</td></tr>
      <tr>
        <th style="width:20%;">Poço de Remediação</th>
        <th style="width:20%;">Hidrômetro (Manhã)${m.morningTime ? ` — ${escHtml(m.morningTime)}` : ''}</th>
        <th style="width:20%;">Hidrômetro (Tarde)${m.afternoonTime ? ` — ${escHtml(m.afternoonTime)}` : ''}</th>
        <th style="width:18%;">Altura da bomba (m)</th>
        <th colspan="${colSpan - 4}" style="width:22%;">Saída Autopump (500mL)*</th>
      </tr></thead>
      <tbody>${extractionRows}</tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">2. INFILTRAÇÃO / VOLUME INFILTRADO</td></tr>
      <tr>
        <th style="width:30%;">Hidrômetro</th>
        <th colspan="2" style="width:35%;">Manhã${m.infMorningTime ? ` — ${escHtml(m.infMorningTime)}` : ''}</th>
        <th colspan="${colSpan - 3}" style="width:35%;">Tarde${m.infAfternoonTime ? ` — ${escHtml(m.infAfternoonTime)}` : ''}</th>
      </tr></thead>
      <tbody>
        <tr><td class="lb">Geral</td><td colspan="2" class="r">${escHtml(m.infData.geralMorning ?? '')}</td><td colspan="${colSpan - 3}" class="r">${escHtml(m.infData.geralAfternoon ?? '')}</td></tr>
        ${infExitRows}
        <tr><td class="lb">Pressão da Bomba (Infiltração)</td><td colspan="2" class="c">${escHtml(m.infData.bombaInfiltracao ?? '')}</td><td class="lb">Pressão da Bomba — Geral</td><td colspan="${Math.max(1, colSpan - 4)}" class="c">${escHtml(m.infData.bombaGeral ?? '')}</td></tr>
      </tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">3. DOSAGEM DE NUTRIENTES</td></tr>
      <tr><th style="width:30%;">Realizada (S/N)</th><th colspan="2" style="width:35%;">Quantidade MAP (Kg)</th><th colspan="${colSpan - 3}" style="width:35%;">Quantidade Ureia (Kg)</th></tr></thead>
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
      <tr><th colspan="2">TAMBORES PARA RETIRADA (QNTD) — Líquido</th><th colspan="${colSpan - 2}">TAMBORES PARA RETIRADA (QNTD) — Sólido</th></tr></thead>
      <tbody><tr><td colspan="2" class="c b">${escHtml(m.wasteLiquid)}</td><td colspan="${colSpan - 2}" class="c b">${escHtml(m.wasteSolid)}</td></tr></tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">7. CONTROLES AMBIENTAIS E 5S</td></tr></thead>
      <tbody>
        <tr><td class="lb">5S (S/N)</td><td class="c b">${m.env5s ? 'Sim' : 'Não'}</td><td class="lb">CHECKLIST MENSAL (S/N)</td><td colspan="${Math.max(1, colSpan - 3)}" class="c b">${m.envChecklist ? 'Sim' : 'Não'}</td></tr>
      </tbody>
    </table>

    <table class="grid">
      <thead><tr><td class="sec" colspan="${colSpan}">8. OBSERVAÇÕES E MANUTENÇÕES</td></tr></thead>
      <tbody><tr><td colspan="${colSpan}" style="white-space:pre-wrap;">${escHtml(m.observations)}</td></tr></tbody>
    </table>

    <div class="footer-note">
      <span>Grupo EPA — Controle Operacional Diário de Remediação</span>
      <span>Planilha Nº ${escHtml(m.sheetNumber)}${m.date ? ` · ${escHtml(m.date)}` : ''}</span>
    </div>
  </div>
  <div class="page-footer" aria-hidden="true">
    <span>Grupo EPA — A Engenharia Protegendo o Ambiente · Sistema EPA de Gestão</span>
    <span>Página 1 de 1</span>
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
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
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
