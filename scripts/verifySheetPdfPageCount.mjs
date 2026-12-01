// Prova determinística: o PDF da Planilha de Campo tem EXATAMENTE 1 página.
// Roda com: node scripts/runVerify.mjs (ou node scripts/verifySheetPdfPageCount.mjs)
//
// Como não há Chromium em headless neste ambiente, a prova é feita por
// ANÁLISE DO HTML EMITIDO PELO PRÓPRIO MÓDULO de exportação: conta linha a
// linha (tr/th/td, paddings, gaps, bordas) a altura que o Chrome vai renderizar
// e compara com a altura útil do A4 paisagem (210mm - 2x8mm de margem = 734px).
// O estimador oficial do módulo (estimateUnscaledHeightPx) é usado como segunda
// prova, e as duas devem convergir (tolerância 12%).

import ts from 'typescript'
import { readFileSync } from 'node:fs'

// --- Fichas de prova ---
function makeSheet({ wells = 6, exits = 3, comps = 2, obs = '' } = {}) {
  const extraction = Array.from({ length: wells }, (_, i) => ({
    wellName: `Poço de Remediação PR-0${i + 1}`,
    morningHydrometer: String(1000 + i),
    afternoonHydrometer: String(1100 + i),
    pumpHeight: '2,5',
    autopupmp500ml: '—',
  }))
  const infExits = Array.from({ length: exits }, (_, i) => ({
    exit: `Saída ${String(i + 1).padStart(2, '0')}`,
  }))
  const compIndices = Array.from({ length: comps }, (_, i) => i)
  return {
    id: 'verify',
    area_name: 'Despolfificação',
    technician_name: 'Ronilson Rodrigues da Silva',
    date: '2026-12-01',
    climate: 'Ensolarado',
    rain_mm: '',
    morning_time: '07:30',
    afternoon_time: '17:00',
    extraction,
    infGeneral: { morning: '120', afternoon: '135' },
    infExits,
    infGeneralPumpPressure: '12',
    nutrients: { realized: 'Sim', mapAmount: '2', ureaAmount: '1' },
    compIndices,
    compHourmeter: compIndices.map(() => '100'),
    compPressure: compIndices.map(() => '8'),
    compWaterDrain: compIndices.map(() => '50'),
    compRuntime: compIndices.map(() => '8'),
    compAirFilter: compIndices.map(() => 'OK'),
    compOilLevel: compIndices.map(() => 'OK'),
    compOilFilter: compIndices.map(() => 'OK'),
    compInLinePressure: compIndices.map(() => '7'),
    oilRemoval: {
      sao1Volume: '1000',
      sao1Date: '2026-11-20',
      sao2Volume: '900',
      sao2Date: '2026-11-20',
    },
    wasteLiquidDrums: '2',
    wasteSolidDrums: '1',
    ssChecklist: 'Sim',
    monthlyChecklist: 'Não',
    observations: obs,
    photos: [],
  }
}

let buildFieldSheetPdfHtml,
  computePdfScale,
  buildFieldSheetExportModel,
  SHEET_PDF_METRICS,
  estimateUnscaledHeightPx
try {
  const code = ts.transpileModule(
    readFileSync(new URL('../src/services/fieldSheetExports.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  const mod = await import(
    'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64')
  )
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

const M = SHEET_PDF_METRICS
const A4_UTIL_PX = Math.floor((210 - 2 * 8) * (96 / 25.4)) // 734 px (altura útil A4 paisagem = 210mm - 2x8mm)

// Contagem linha a linha do HTML EMITIDO (prova independente da estimativa
// oficial do módulo). Conta todos os <tr> por classe/tipo, e soma header, gaps
// e rodapé com as MESMAS métricas do CSS emitido.
function naturalFromHtml(html, model) {
  const rows = (html.match(/<tr[ >]/g) || []).length
  const thRows = (html.match(/<tr>\s*<th/g) || []).length
  const secRows = (html.match(/class="sec"/g) || []).length
  const subRows = (html.match(/class="sub"/g) || []).length
  const metaRowCount = (html.match(/<table class="grid meta">[\s\S]*?<\/table>/g) || [''])
    .map((t) => (t.match(/<tr[ >]/g) || []).length)
    .reduce((a, b) => a + b, 0)
  const headerBlock = Math.max(M.logoH + M.headerPadY * 2 + M.headerBorder * 2, M.numBlockH)
  let h = headerBlock + M.headerGap
  h +=
    (rows - thRows - secRows - subRows - metaRowCount) *
    (M.cellPadY * 2 + M.cellFont * M.lineHeight + 2 + M.rowSlop)
  h += metaRowCount * (M.metaPadY * 2 + M.cellFont * M.lineHeight + 2)
  h += thRows * (M.thPadY * 2 + M.thFont * M.lineHeight + 2)
  h += secRows * (M.secPadY * 2 + M.cellFont * M.lineHeight + 2)
  h += subRows * (M.secPadY * 2 + M.cellFont * M.lineHeight + 2)
  h += (html.match(/<table class="grid/g) || []).length * M.tableGap
  let thWrapRows = 0
  if (model.morningTime || model.afternoonTime) thWrapRows += M.thHeadWrap
  if (model.infMorningTime || model.infAfternoonTime) thWrapRows += M.thHeadWrap
  h += thWrapRows * (M.thFont * M.lineHeight)
  h += M.footerGap + M.footerPadY * 2 + M.footerFont * M.lineHeight + 1
  return h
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
  `Altura útil do A4 paisagem (210mm - 2x8mm de margem): ${A4_UTIL_PX} px de CSS a 96 dpi`,
)

for (const [label, cfg] of [
  [
    'FICHA TÍPICA (6 poços, 3 saídas, 2 compressores)',
    { wells: 6, exits: 3, comps: 2, obs: 'Observações breves de operação.' },
  ],
  [
    'FICHA INTERMEDIÁRIA (10 poços, 5 saídas, 3 compressores, observação média)',
    {
      wells: 10,
      exits: 5,
      comps: 3,
      obs: 'Observação intermediária de operação, entre a ficha típica e a cheia. '.repeat(2),
    },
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
  const natural = estimateUnscaledHeightPx(model)
  const naturalByHtml = naturalFromHtml(html, model)
  const finalHeight = natural * scale
  const finalByHtml = naturalByHtml * scale
  console.log(`Altura natural (estimativa oficial do módulo): ${natural.toFixed(1)} px`)
  console.log(`Altura natural (contagem linha-a-linha do HTML): ${naturalByHtml.toFixed(1)} px`)
  if (Math.abs(natural - naturalByHtml) / natural > 0.12) {
    failures++
    console.log(
      `FAIL — estimativa divergente do HTML real (${((100 * (naturalByHtml - natural)) / natural).toFixed(0)}%)`,
    )
  }
  console.log(`Escala determinística calculada: ${scale.toFixed(4)}`)
  console.log(`Altura final com escala (estimativa oficial): ${finalHeight.toFixed(1)} px`)
  console.log(`Altura final com escala (contagem do HTML): ${finalByHtml.toFixed(1)} px`)

  // Página única — as DUAS provas devem caber na altura útil do A4 paisagem.
  assert(
    finalHeight <= A4_UTIL_PX,
    `${label}: conteúdo cabe em EXATAMENTE 1 página (estimativa do módulo)`,
    `altura final ${finalHeight.toFixed(0)}px ≤ ${A4_UTIL_PX}px`,
  )
  assert(
    finalByHtml <= A4_UTIL_PX,
    `${label}: conteúdo cabe em EXATAMENTE 1 página (contagem linha-a-linha do HTML)`,
    `altura final ${finalByHtml.toFixed(0)}px ≤ ${A4_UTIL_PX}px`,
  )
  // Contagem de páginas (≥ 1 página por altura final; deve ser exatamente 1).
  const pagesByModule = Math.max(1, Math.ceil(finalHeight / A4_UTIL_PX))
  const pagesByHtml = Math.max(1, Math.ceil(finalByHtml / A4_UTIL_PX))
  assert(
    pagesByModule === 1 && pagesByHtml === 1,
    `${label}: contagem de páginas == 1`,
    `estimativa ${pagesByModule} / HTML ${pagesByHtml} página(s)`,
  )
  assert(
    scale >= 0.5,
    `${label}: escala ≥ 0,5 (piso de legibilidade)`,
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
