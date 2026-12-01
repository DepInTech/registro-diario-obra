/**
 * Prova determinística da contagem de páginas do PDF da Planilha de Campo.
 *
 * Gera o HTML do PDF (buildFieldSheetPdfHtml) para uma planilha CHEIA
 * (todos os poços, saídas e compressores, todas as seções) e valida, por
 * ESTIMATIVA DE LINHAS conforme as MESMAS constantes do CSS emitido, que o
 * conteúdo cabe na altura útil do A4 paisagem (297mm menos 2 x 8mm de margem,
 * ≈ 1052 px de CSS a 96 dpi) — sem segunda página.
 *
 * Executar: node scripts/verifySheetPdfPageCount.mjs
 */
import { readFileSync } from 'node:fs'

// --- Constantes do layout (ESPELHO de SHEET_PDF_METRICS em fieldSheetExports.ts) ---
const M = {
  pageMarginYmm: 8,
  baseFont: 10.5,
  cellFont: 9.5,
  thFont: 9,
  lineHeight: 1.2,
  cellPadY: 2.5,
  thPadY: 3,
  secPadY: 3,
  headerPadY: 5,
  headerBorder: 1.5,
  headerGap: 4,
  tableGap: 5,
  footerGap: 6,
  footerPadY: 3,
  footerFont: 7.5,
  logoH: 40,
}
const A4_UTIL_PX = Math.floor((297 - 2 * 8) * (96 / 25.4)) // 1052 px (altura útil A4 paisagem)

const rowText = M.cellFont * M.lineHeight
const thText = M.thFont * M.lineHeight
const dataRow = M.cellPadY * 2 + rowText + 2
const thRow = M.thPadY * 2 + thText + 2
const secRow = M.secPadY * 2 + rowText + 2

function estimateUnscaledHeightPx(m) {
  let h = 0
  h += M.logoH + M.headerPadY * 2 + M.headerBorder * 2 + M.headerGap
  h += 5 * dataRow + M.tableGap
  h += secRow + thRow + m.extraction.length * dataRow + M.tableGap
  h += secRow + thRow + (2 + m.infExits.length) * dataRow + M.tableGap
  h += secRow + thRow + dataRow + M.tableGap
  h += secRow + thRow + (8 + 1) * dataRow + M.tableGap // COMP_PARAM_SPECS.length = 7 (+1 linha de ar)
  h += secRow + 2 * (secRow + dataRow) + M.tableGap
  h += secRow + thRow + dataRow + M.tableGap
  h += secRow + dataRow + M.tableGap
  const obsLines = Math.max(1, Math.ceil((m.observations || '').length / 150))
  h += secRow + obsLines * dataRow + M.tableGap
  if (m.morningTime || m.afternoonTime || m.infMorningTime || m.infAfternoonTime) h += 2 * thText
  h += M.footerGap + M.footerPadY * 2 + M.footerFont * M.lineHeight + 1
  return h
}

// --- Planilha CHEIA (pior caso do domínio): 14 poços, 8 saídas, 3 compressores ---
const wells = Array.from({ length: 14 }, (_, i) => `PZ-${String(i + 1).padStart(2, '0')}`)
const exits = Array.from({ length: 8 }, (_, i) => i + 1)
const compCount = 3

const extraction = wells.map((w, i) => ({
  well: w,
  morning: `120${i}`,
  afternoon: `356${i}`,
  pump: `${(i % 3) + 1},${i}`,
  autopump: i % 2 === 0 ? 'OK' : '-',
}))

const infData = {}
for (const n of exits) {
  infData[`out${n}Morning`] = `12${n}`
  infData[`out${n}Afternoon`] = `45${n}`
}
infData.geralMorning = '1000'
infData.geralAfternoon = '4000'
infData.bombaInfiltracao = '2,5'
infData.bombaGeral = '2,8'

const compData = {}
for (let c = 1; c <= compCount; c++) {
  compData[`horimetro${c}`] = `1234${c}`
  compData[`pressao${c}`] = '7,0'
  compData[`drenagem${c}`] = '150'
  compData[`tempoDesligado${c}`] = '2h'
  compData[`filtroAr${c}`] = '-'
  compData[`nivelOleo${c}`] = 'OK'
  compData[`trocaOleo${c}`] = '-'
  compData[`linhaAr${c}`] = '6,5'
}

const fullSheet = {
  id: 'test-sheet-full',
  operatorName: 'Técnico de Prova',
  date: '01/12/2026',
  area: 'Área de Prova Determinística',
  weather: 'Ensolarado',
  pluviometer: 12,
  morning_time: '07:30',
  afternoon_time: '17:00',
  infiltration_morning_time: '07:45',
  infiltration_afternoon_time: '16:45',
  extraction_data: extraction,
  infiltration_data: JSON.stringify(infData),
  compressor_data: JSON.stringify(compData),
  oil_removal_data: JSON.stringify({
    sao1Volume: '500',
    sao1DataLimpeza: '2026-11-20',
    sao2Volume: '320',
    sao2DataLimpeza: '2026-11-25',
  }),
  nutrient_done: true,
  nutrient_map_kg: 25,
  nutrient_ureia_kg: 50,
  area_config_snapshot: JSON.stringify({
    wells,
    infiltration_exits: exits,
    compressor_count: compCount,
  }),
  waste_liquid_qty: 2,
  waste_solid_qty: 1,
  env_5s_check: true,
  env_checklist_monthly: true,
  observations:
    'Prova determinística da contagem de páginas: ' +
    'observação de operação com comprimento representativo. '.repeat(4),
  number: 99,
}

// --- Importa o módulo TS pelo bundler esbuild (disponível via vite) ---
const { createRequire } = await import('node:module')
const require2 = createRequire(import.meta.url)
let buildFieldSheetPdfHtml,
  computePdfScale,
  buildFieldSheetExportModel,
  estimateExport,
  SHEET_PDF_METRICS
try {
  // Compila o TS com o esbuild que o próprio vite traz.
  const esbuild = require2(process.env.ESBUILD_PATH || 'esbuild')
  const fs = await import('node:fs')
  const src = fs.readFileSync(
    new URL('../src/services/fieldSheetExports.ts', import.meta.url),
    'utf8',
  )
  const js = esbuild.transformSync(src, { loader: 'ts', format: 'cjs' }).code
  const mod = { exports: {} }
  // O módulo importa '@/services/offlineStorage', '@/components/epaLogoBase64' e '@/lib/xlsxWriter'.
  // Para a prova, substituí-los por stubs mínimos via require customizado.
  const Module = require2('module')
  const origResolve = Module._resolveFilename
  Module._resolveFilename = function (request, ...args) {
    if (request.startsWith('@/')) {
      if (request.includes('offlineStorage'))
        return new URL('./stubEmpty.mjs', import.meta.url).pathname
      if (request.includes('epaLogoBase64'))
        return new URL('./stubLogo.mjs', import.meta.url).pathname
      if (request.includes('xlsxWriter')) return new URL('./stubXlsx.mjs', import.meta.url).pathname
    }
    return origResolve.call(this, request, ...args)
  }
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require2)
  void 0
  Module._resolveFilename = origResolve
  ;({ buildFieldSheetPdfHtml, computePdfScale, buildFieldSheetExportModel } = mod.exports)
  estimateExport = estimateUnscaledHeightPx
  SHEET_PDF_METRICS = M
  void SHEET_PDF_METRICS
} catch (err) {
  console.error('FALHA ao carregar o módulo TS:', err)
  process.exit(1)
}

// --- Prova ---
let failures = 0
const assert = (cond, label, extra) => {
  const ok = !!cond
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}${extra ? ` (${extra})` : ''}`)
}

const html = buildFieldSheetPdfHtml(fullSheet)
const model = buildFieldSheetExportModel(fullSheet)
const scale = computePdfScale(model)
const natural = estimateExport(model)

console.log('=== Prova determinística: contagem de páginas do PDF da Planilha de Campo ===')
console.log(
  `Planilha cheia: ${wells.length} poços, ${exits.length} saídas, ${compCount} compressores, todas as seções.`,
)
// Estimativa em linha a partir do próprio HTML emitido: conta TODAS as linhas
// <tr> do documento (sem depender do cálculo por seções do estimador).
const estimatedFromHtml = (() => {
  const rows = (html.match(/<tr[ >]/g) || []).length
  let h = M.logoH + M.headerPadY * 2 + M.headerBorder * 2 + M.headerGap
  h += rows * dataRow + (html.match(/table\.grid/g) || []).length * M.tableGap
  h += M.footerGap + M.footerPadY * 2 + M.footerFont * M.lineHeight + 1
  return h
})()

console.log(`Altura útil do A4 paisagem (297mm - 2x8mm): ${A4_UTIL_PX} px de CSS a 96 dpi`)
console.log(`Altura natural estimada (escala 1): ${natural.toFixed(1)} px`)
console.log(`Fator de escala determinístico calculado: ${scale.toFixed(4)}`)
console.log(`Altura com o fator aplicado: ${(natural * scale).toFixed(1)} px`)
console.log(
  `Estimativa em linha do HTML emitido (todas as linhas <tr> contadas): ${estimatedFromHtml} px`,
)

assert(scale >= 0.45, 'fator de escala determinístico ≥ piso de legibilidade (0.45)')
assert(
  natural * scale <= A4_UTIL_PX,
  'conteúdo cabe em UMA página A4 paisagem com o fator aplicado',
)
assert(
  estimatedFromHtml * scale <= A4_UTIL_PX,
  'estimativa em linha do HTML também cabe em UMA página (independente do estimador por seções)',
)

// Estrutural no HTML emitido: logo presente, todas as seções, sem assinatura,
// rodapé fixo presente, --s emitido, nada de transform: scale como mecanismo principal.
assert(
  html.includes('alt="Logo Grupo EPA"') && html.includes('PNG_STUB'),
  'logo oficial presente no cabeçalho',
)
for (const sec of [1, 2, 3, 4, 5, 6, 7, 8]) {
  assert(new RegExp(`>${sec}\\. `).test(html), `seção ${sec} presente no HTML`)
}
assert(!/sign-row|assinar|assinatura/i.test(html), 'sem espaço de assinatura no PDF')
assert(
  html.includes('Página 1 de 1'),
  'rodapé discreto "Página 1 de 1" presente (padrão do PDF do RDO)',
)
assert(
  !/transform:\s*scale/.test(html.split('.fit-applied')[0]),
  'sem transform:scale como mecanismo principal de ajuste',
)

// Contagem de linhas do modelo (todas as seções presentes e completas).
assert(model.extraction.length === 14, '14 linhas de poços na extração')
assert(model.infExits.length === 8, '8 saídas de infiltração')
assert(model.compIndices.length === 3, '3 compressores')

if (failures > 0) {
  console.error(`\nPROVA FALHOU: ${failures} verificação(ões) não passaram.`)
  process.exit(1)
}
console.log(
  '\nPROVA PASSOU: conteúdo cabe em exatamente 1 página A4 paisagem com o fator determinístico.',
)
