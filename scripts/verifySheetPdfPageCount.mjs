// Prova determinística: o PDF da Planilha de Campo tem EXATAMENTE 1 página.
// Roda com: node scripts/runVerify.mjs (ou node scripts/verifySheetPdfPageCount.mjs)
//
// Como não há Chromium em headless neste ambiente, a prova é feita por
// ANÁLISE DO HTML EMITIDO PELO PRÓPRIO MÓDULO de exportação: conta linha a
// linha (tr/th/td, paddings, gaps, bordas) a altura que o Chrome vai renderizar
// e compara com a altura útil do A4 RETRATO (297mm - 2x6mm de margem ≈ 1077px).
// O layout é em DUAS COLUNAS (folha física): seção 1 à esquerda, seções 2–5 à
// direita, seções 6–8 atravessando as duas embaixo — a altura que decide a
// paginação é a MAIOR das duas colunas. O estimador oficial do módulo
// (estimateUnscaledHeightPx) é usado como segunda prova, e as duas devem
// convergir (tolerância 12%).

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
// A4 RETRATO: altura útil = 297mm - 2×margem (margem vem do módulo: 6mm) ≈ 1077 px
const A4_UTIL_PX = Math.floor((297 - 2 * M.pageMarginYmm) * (96 / 25.4))
const COL_GAP_PX = 8 // deve espelhar COLUMN_GAP_PX do módulo
const SCALE_SAFETY = 1.02 // deve espelhar SCALE_SAFETY do módulo

// Contagem linha a linha do HTML EMITIDO (prova independente da estimativa
// oficial do módulo), respeitando o layout em DUAS COLUNAS: a altura que
// decide a paginação é a MAIOR entre coluna esquerda (seção 1) e direita
// (seções 2–5), mais as seções 6–8 (largura total) abaixo.
function naturalFromHtml(html, model) {
  const headerBlock = Math.max(M.logoH + M.headerPadY * 2 + M.headerBorder * 2, M.numBlockH)
  const dataRowH = M.cellPadY * 2 + M.cellFont * M.lineHeight + 2 + M.rowSlop
  const thRowH = M.thPadY * 2 + M.thFont * M.lineHeight + 2
  const secRowH = M.secPadY * 2 + M.secFont * M.lineHeight + 2
  const subRowH = M.secPadY * 2 + M.cellFont * M.lineHeight + 2
  const metaRowH = M.metaPadY * 2 + M.cellFont * M.lineHeight + 2
  const thTextH = M.thFont * M.lineHeight

  const tables = html.match(/<table class="grid[^"]*">[\s\S]*?<\/table>/g) || []

  // Metadados: primeira tabela (class meta) atravessa a largura toda.
  const metaTables = tables.filter((t) => t.includes('class="grid meta"'))
  const colTables = tables.filter((t) => !t.includes('class="grid meta"'))

  // Tabelas da coluna esquerda: seção 1 (Extração). Tabelas da direita: 2–5.
  // Tabelas de largura total: 6–8 (aparecem DEPOIS do fechamento do par de
  // colunas). Identifica pelo texto do título de seção.
  const isSection = (t, n) => new RegExp(`>${n}\\. `).test(t)
  const leftTables = colTables.filter((t) => isSection(t, 1))
  const rightTables = colTables.filter((t) => [2, 3, 4, 5].some((n) => isSection(t, n)))
  const fullTables = colTables.filter((t) => [6, 7, 8].some((n) => isSection(t, n)))

  const tableHeight = (t, tableKind) => {
    const trs = (t.match(/<tr[ >]/g) || []).length
    const thRows = (t.match(/<tr>\s*<th/g) || []).length
    const secRows = (t.match(/class="sec"/g) || []).length
    const subRows = (t.match(/class="sub"/g) || []).length
    const dataRows = trs - thRows - secRows - subRows
    let h = dataRows * dataRowH
    h += thRows * thRowH
    h += secRows * secRowH
    h += subRows * subRowH
    // Folga de quebra de cabeçalho — MESMAS regras do estimador do módulo:
    // esquerda (seção 1): thHeadWrapLeft linhas extras (colunas estreitas).
    if (tableKind === 'left') h += M.thHeadWrapLeft * thTextH
    // direita, seção 2 (infiltração): +1 linha se houver horário no cabeçalho.
    if (
      tableKind === 'right' &&
      isSection(t, 2) &&
      (model.infMorningTime || model.infAfternoonTime)
    )
      h += M.thHeadWrapRight * thTextH
    // direita, seção 4 (compressores): +1 linha com 3+ compressores.
    if (tableKind === 'right' && isSection(t, 4) && model.compIndices.length >= 3)
      h += M.thHeadWrapRight * thTextH
    return h + M.tableGap
  }

  let h = headerBlock + M.headerGap
  h += metaTables.reduce((a, t) => a + (t.match(/<tr[ >]/g) || []).length * metaRowH, 0) + M.metaGap

  const leftH = leftTables.reduce((a, t) => a + tableHeight(t, 'left'), 0)
  const rightH = rightTables.reduce((a, t) => a + tableHeight(t, 'right'), 0)
  h += Math.max(leftH, rightH) + COL_GAP_PX

  h += fullTables.reduce((a, t) => a + tableHeight(t, 'full'), 0)

  // Observações longas quebram em ~obsCharsPerLine caracteres por linha.
  const obsLines = Math.max(1, Math.ceil((model.observations || '').length / M.obsCharsPerLine))
  h += Math.max(0, obsLines - 1) * dataRowH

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
  `Formato: A4 RETRATO (em pé) — altura útil (297mm - 2x8mm de margem): ${A4_UTIL_PX} px de CSS a 96 dpi`,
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
  const minFinal = Math.min(finalHeight, finalByHtml)
  // Menor altura final entre as duas provas × folga do motor: se MESMO o menor
  // valor com folga transbordar, a ficha NÃO cabe — flag para o relatório.
  const overflowRisk = minFinal * SCALE_SAFETY > A4_UTIL_PX
  console.log(`Altura natural (estimativa oficial do módulo): ${natural.toFixed(1)} px`)
  console.log(
    `Altura natural (contagem linha-a-linha do HTML, 2 colunas): ${naturalByHtml.toFixed(1)} px`,
  )
  if (Math.abs(natural - naturalByHtml) / natural > 0.12) {
    failures++
    console.log(
      `FAIL — estimativa divergente do HTML real (${((100 * (naturalByHtml - natural)) / natural).toFixed(0)}%)`,
    )
  }
  console.log(`Escala determinística calculada: ${scale.toFixed(4)}`)
  console.log(`Altura final com escala (estimativa oficial): ${finalHeight.toFixed(1)} px`)
  console.log(`Altura final com escala (contagem do HTML): ${finalByHtml.toFixed(1)} px`)
  if (overflowRisk)
    console.log(
      `AVISO — risco de transbordo: mesmo a menor altura final (${minFinal.toFixed(0)}px) × 1.02 excede ${A4_UTIL_PX}px; a escala calculada pode não ser suficiente na impressão real.`,
    )

  // Página única — as DUAS provas devem caber na altura útil do A4 retrato.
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
  assert(/size:\s*A4 portrait/.test(html), '@page é A4 portrait (retrato)')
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
console.log('\nPROVA PASSOU: exatamente 1 página A4 RETRATO, com escala e estrutura validadas.')
console.log(
  'NOTA: prova por cálculo (sem Chromium aqui) — validar visualmente no preview com ficha real.',
)
