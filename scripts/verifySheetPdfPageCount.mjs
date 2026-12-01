/**
 * Prova determinística (ESPELHO de SHEET_PDF_METRICS em fieldSheetExports.ts):
 * valida que o HTML emitido para uma ficha típica e uma ficha CHEIA (14 poços,
 * 8 saídas, 3 compressores, todas as seções) gera EXATAMENTE 1 página A4
 * paisagem, com escala final ≥ 0,85 para ficha típica.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const dir = new URL('.', import.meta.url).href
const require2 = createRequire(import.meta.url)
const esbuild = require2(process.env.ESBUILD_PATH || 'esbuild')
const src = readFileSync(new URL('../src/services/fieldSheetExports.ts', import.meta.url), 'utf8')
const js = esbuild.transformSync(src, { loader: 'ts', format: 'cjs' }).code
const mod = { exports: {} }
const Module = require2('module')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request.startsWith('@/')) {
    if (request.includes('offlineStorage')) return new URL('./stubEmpty.mjs', import.meta.url).href
    if (request.includes('epaLogoBase64')) return new URL('./stubLogo.mjs', import.meta.url).href
    if (request.includes('xlsxWriter')) return new URL('./stubXlsx.mjs', import.meta.url).href
  }
  return origResolve.call(this, request, ...args)
}
new Function('module', 'exports', 'require', js)(mod, mod.exports, require2)
Module._resolveFilename = origResolve
const { buildFieldSheetPdfHtml, computePdfScale, buildFieldSheetExportModel } = mod.exports

const A4_UTIL_PX = Math.floor((297 - 2 * 8) * (96 / 25.4)) // 1052 px de CSS a 96 dpi
const M = { cellFont: 9.5, thFont: 9, cellPadY: 2.5, thPadY: 3, tableGap: 5 }

function naturalFromHtml(html) {
  const rows = (html.match(/<tr[ >]/g) || []).length
  let h = 60 // header
  h += rows * (M.cellPadY * 2 + M.cellFont * 1.2 + 2)
  h += (html.match(/table\.grid/g) || []).length * M.tableGap
  h += 25 // rodapé
  return h
}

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
    compData[`nivelOleo${c}`] = 'OK'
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

let failures = 0
const assert = (cond, label, extra) => {
  const ok = !!cond
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}${extra ? ` (${extra})` : ''}`)
}

console.log('=== Prova determinística: contagem de páginas do PDF da Planilha de Campo ===')

for (const [label, cfg] of [
  [
    'ficha típica (6 poços, 3 saídas, 2 compressores)',
    { wells: 6, exits: 3, comps: 2, obs: 'Observações breves de operação.' },
  ],
  [
    'ficha cheia (14 poços, 8 saídas, 3 compressores, observação longa)',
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
  const natural = naturalFromHtml(html)
  const finalHeight = natural * scale
  console.log(`Altura útil (A4 paisagem, 2x8mm margem): ${A4_UTIL_PX} px de CSS a 96 dpi`)
  console.log(`Altura natural (HTML emitido, escala 1): ${natural.toFixed(1)} px`)
  console.log(`Escala determinística calculada: ${scale.toFixed(4)}`)
  console.log(`Altura final com escala: ${finalHeight.toFixed(1)} px`)
  assert(
    finalHeight <= A4_UTIL_PX,
    `${label}: cabe em 1 página A4 paisagem`,
    `escala ${scale.toFixed(3)}`,
  )
  assert(
    scale >= 0.85 || cfg.wells >= 14,
    `${label}: escala ≥ 0,85 (ficha típica)`,
    `escala ${scale.toFixed(3)}`,
  )
  // Estrutural: logo, 8 seções, sem assinatura, um único rodapé.
  assert(html.includes('alt="Logo Grupo EPA"'), 'logo oficial no cabeçalho')
  for (const s of [1, 2, 3, 4, 5, 6, 7, 8]) {
    assert(new RegExp(`>${s}\\. `).test(html), `seção ${s} presente`)
  }
  assert(!/sign-row|assinar|assinatura/i.test(html), 'sem assinatura')
  const footerCount = (html.match(/Página 1 de 1/g) || []).length
  assert(footerCount === 1, 'exatamente UM rodapé "Página 1 de 1"', `${footerCount} ocorrência(s)`)
  assert(model.extraction.length === cfg.wells, `${cfg.wells} linhas de poços na extração`)
  assert(model.infExits.length === cfg.exits, `${cfg.exits} saídas de infiltração`)
  assert(model.compIndices.length === cfg.comps, `${cfg.comps} compressores`)
}

if (failures > 0) {
  console.error(`\nPROVA FALHOU: ${failures} verificação(ões) não passaram.`)
  process.exit(1)
}
console.log('\nPROVA PASSOU: 1 página A4 paisagem, escala e estrutura validadas.')
