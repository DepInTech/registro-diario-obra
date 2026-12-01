/**
 * Prova da contagem de páginas do PDF da Planilha de Campo.
 *
 * Gera o HTML do PDF (buildFieldSheetPdfHtml) para DUAS fichas — uma TÍPICA
 * (6 poços, 3 saídas, 2 compressores) e uma CHEIA (14 poços, 8 saídas,
 * 3 compressores, observação longa) — e valida, por ESTIMATIVA DE LINHAS
 * conforme as MESMAS constantes do CSS emitido, que o conteúdo cabe em
 * EXATAMENTE 1 página A4 paisagem (297mm menos 2 x 8mm de margem ≈ 1052 px de
 * CSS a 96 dpi), que a escala final de ficha típica é ≥ 0,85 e que a estrutura
 * está íntegra (logo, 8 seções, sem assinatura, UM único rodapé).
 *
 * Executar: node scripts/verifySheetPdfPageCount.mjs
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// --- Constantes do layout (SHEET_PDF_METRICS vêm do módulo real, sem espelho) ---
let SHEET_PDF_METRICS
const A4_UTIL_PX = Math.floor((297 - 2 * 8) * (96 / 25.4)) // 1052 px (altura útil A4 paisagem)

// Altura natural estimada (escala 1) a partir do PRÓPRIO HTML emitido: conta
// todas as linhas <tr> (inclui linhas de seção, subseção, cabeçalho e dados) e
// soma header + gaps de tabela + rodapé. Usa as métricas REAIS do módulo.
function naturalFromHtml(html) {
  const M = SHEET_PDF_METRICS
  const rowText = M.cellFont * M.lineHeight
  const thText = M.thFont * M.lineHeight
  const dataRow = M.cellPadY * 2 + rowText + 2
  const thRow = M.thPadY * 2 + thText + 2
  const secRow = M.secPadY * 2 + rowText + 2
  const metaRow = M.metaPadY * 2 + rowText + 2
  const subRow = M.secPadY * 2 + rowText + 2
  const rows = (html.match(/<tr[ >]/g) || []).length
  const thRows = (html.match(/<tr>\s*<th/g) || []).length
  const secRows = (html.match(/class="sec"/g) || []).length
  const subRows = (html.match(/class="sub"/g) || []).length
  const metaRowCount = (html.match(/<table class="grid meta">[\s\S]*?<\/table>/g) || [''])
    .map((t) => (t.match(/<tr[ >]/g) || []).length)
    .reduce((a, b) => a + b, 0)
  let h = M.logoH + M.headerPadY * 2 + M.headerBorder * 2 + M.headerGap
  h += (rows - thRows - secRows - subRows - metaRowCount) * dataRow
  h += metaRowCount * metaRow + M.metaGap
  h += thRows * thRow
  h += secRows * secRow
  h += subRows * subRow
  h += (html.match(/<table class="grid/g) || []).length * M.tableGap
  h += M.footerGap + M.footerPadY * 2 + M.footerFont * M.lineHeight + 1
  return h
}

// --- Fichas de prova ---
function makeSheet({ wells = 6, exits = 3, comps = 2, obs = '' } = {}) {
  const wellNames = Array.from({ length: wells }, (_, i) => `PZ-${String(i + 1).padStart(2, '0')}`)
  const exitList = Array.from({ length: exits }, (_, i) => i + 1)
  const infData = {}
  for (const n of exitList) {
    infData[`out${n}Morning`] = `12${n}`
    infData[`out${n}Afternoon`] = `45${n}`
  }
  infData.geralMorning = '1000'
  infData.geralAfternoon = '4000'
  infData.bombaInfiltracao = '2,5'
  infData.bombaGeral = '2,8'
  const compData = {}
  for (let c = 1; c <= comps; c++) {
    compData[`horimetro${c}`] = `1234${c}`
    compData[`pressao${c}`] = '7,0'
    compData[`drenagem${c}`] = '150'
    compData[`tempoDesligado${c}`] = '2h'
    compData[`filtroAr${c}`] = '-'
    compData[`nivelOleo${c}`] = '0,2'
    compData[`trocaOleo${c}`] = '-'
    compData[`linhaAr${c}`] = '6,5'
  }
  return {
    id: 'test-sheet',
    operatorName: 'Técnico de Prova',
    date: '01/12/2026',
    area: 'Área de Prova Determinística',
    weather: 'Ensolarado',
    pluviometer: 12,
    morning_time: '07:30',
    afternoon_time: '17:00',
    infiltration_morning_time: '07:45',
    infiltration_afternoon_time: '16:45',
    extraction_data: wellNames.map((w, i) => ({
      well: w,
      morning: `120${i}`,
      afternoon: `356${i}`,
      pump: `${(i % 3) + 1},${i}`,
      autopump: i % 2 === 0 ? 'OK' : '-',
    })),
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
      wells: wellNames,
      infiltration_exits: exitList,
      compressor_count: comps,
    }),
    waste_liquid_qty: 2,
    waste_solid_qty: 1,
    env_5s_check: true,
    env_checklist_monthly: true,
    observations: obs,
    number: 99,
  }
}

// --- Carrega o módulo TS com esbuild + stubs de imports ---
// Resolve o esbuild que acompanha o vite (sem dependência extra no projeto).
import { existsSync } from 'node:fs'
const require2 = createRequire(import.meta.url)
let buildFieldSheetPdfHtml, computePdfScale, buildFieldSheetExportModel
try {
  const candidates = [
    process.env.ESBUILD_PATH,
    new URL('../node_modules/esbuild/lib/main.js', import.meta.url).href,
    new URL('../node_modules/vite/node_modules/esbuild/lib/main.js', import.meta.url).href,
  ].filter(Boolean)
  const esbuildPath = candidates.find((c) => {
    try {
      return existsSync(new URL(URL.canParse(c) ? c : `file://${c}`))
    } catch {
      return false
    }
  })
  if (!esbuildPath) throw new Error('esbuild não encontrado (instale as dependências do projeto)')
  const esbuild = require2(esbuildPath)
  const src = readFileSync(new URL('../src/services/fieldSheetExports.ts', import.meta.url), 'utf8')
  const js = esbuild.transformSync(src, { loader: 'ts', format: 'cjs' }).code
  const mod = { exports: {} }
  const Module = require2('module')
  const origResolve = Module._resolveFilename
  Module._resolveFilename = function (request, ...args) {
    if (request.startsWith('@/')) {
      if (request.includes('offlineStorage'))
        return new URL('./stubEmpty.mjs', import.meta.url).href
      if (request.includes('epaLogoBase64')) return new URL('./stubLogo.mjs', import.meta.url).href
      if (request.includes('xlsxWriter')) return new URL('./stubXlsx.mjs', import.meta.url).href
    }
    return origResolve.call(this, request, ...args)
  }
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require2)
  Module._resolveFilename = origResolve
  ;({
    buildFieldSheetPdfHtml,
    computePdfScale,
    buildFieldSheetExportModel,
    SHEET_PDF_METRICS,
    estimateUnscaledHeightPx,
  } = mod.exports)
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

console.log('=== Prova determinística: contagem de páginas do PDF da Planilha de Campo ===')
console.log(
  `Altura útil do A4 paisagem (297mm - 2x8mm de margem): ${A4_UTIL_PX} px de CSS a 96 dpi`,
)

for (const [label, cfg] of [
  [
    'FICHA TÍPICA (6 poços, 3 saídas, 2 compressores)',
    { wells: 6, exits: 3, comps: 2, obs: 'Observações breves de operação.' },
  ],
  [
    'FICHA CHEIA (14 poços, 8 saídas, 3 compressores, observação longa)',
    {
      wells: 14,
      exits: 8,
      comps: 3,
      obs: 'Observação de operação com comprimento representativo. '.repeat(4),
    },
  ],
]) {
  console.log(`\n--- ${label} ---`)
  const sheet = makeSheet(cfg)
  const html = buildFieldSheetPdfHtml(sheet)
  const model = buildFieldSheetExportModel(sheet)
  const scale = computePdfScale(model)
  // Usa a ESTIMATIVA OFICIAL do próprio módulo (mesmas constantes do CSS
  // emitido) e cruza com a contagem por linha do HTML — qualquer divergência
  // entre as duas provas é reportada.
  const natural = estimateUnscaledHeightPx(model)
  const naturalByHtml = naturalFromHtml(html)
  const finalHeight = natural * scale
  console.log(`Altura natural (estimativa oficial do módulo): ${natural.toFixed(1)} px`)
  console.log(`Altura natural (contagem por linha do HTML): ${naturalByHtml.toFixed(1)} px`)
  if (Math.abs(natural - naturalByHtml) / natural > 0.12) {
    failures++
    console.log(
      `FAIL — estimativa divergente do HTML real (${(
        (100 * (naturalByHtml - natural)) /
        natural
      ).toFixed(0)}%)`,
    )
  }
  console.log(`Escala determinística calculada: ${scale.toFixed(4)}`)
  console.log(`Altura final com escala: ${finalHeight.toFixed(1)} px`)

  // Página única e legibilidade.
  assert(
    finalHeight <= A4_UTIL_PX,
    `${label}: conteúdo cabe em EXATAMENTE 1 página`,
    `altura final ${finalHeight.toFixed(0)}px ≤ ${A4_UTIL_PX}px`,
  )
  assert(
    scale >= 0.85 || cfg.wells >= 14,
    `${label}: escala final ≥ 0,85 (ficha típica)`,
    `escala ${scale.toFixed(3)}`,
  )

  // Estrutura obrigatória.
  assert(html.includes('alt="Logo Grupo EPA"'), 'logo oficial presente no cabeçalho')
  for (const s of [1, 2, 3, 4, 5, 6, 7, 8]) {
    assert(new RegExp(`>${s}\\. `).test(html), `seção ${s} presente no HTML`)
  }
  assert(!/sign-row|assinar|assinatura/i.test(html), 'sem espaço de assinatura no PDF')
  const footerCount = (html.match(/Página 1 de 1/g) || []).length
  assert(footerCount === 1, 'exatamente UM rodapé discreto', `${footerCount} ocorrência(s)`)
  assert(model.extraction.length === cfg.wells, `${cfg.wells} linhas de poços na extração`)
  assert(model.infExits.length === cfg.exits, `${cfg.exits} saídas de infiltração`)
  assert(model.compIndices.length === cfg.comps, `${cfg.comps} compressores`)
}

if (failures > 0) {
  console.error(`\nPROVA FALHOU: ${failures} verificação(ões) não passaram.`)
  process.exit(1)
}
console.log('\nPROVA PASSOU: exatamente 1 página A4 paisagem, com escala e estrutura validadas.')
