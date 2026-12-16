// Prova de build: a logo do Grupo EPA está embutida no bundle como data URI
// (Vite ?inline) — exigência da correção do PDF local dos RDOs antigos.
// Sem Chromium aqui, a prova é a leitura do bundle de produção:
// (1) o chunk do Rdos.tsx contém "data:image/png;base64,"
// (2) a função generateLocalPdfPrint não faz mais fetch/FileReader da logo.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DIST = new URL('../dist', import.meta.url).pathname

const files = []
;(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full)
    else files.push(full)
  }
})(DIST)

let foundDataUri = false
let foundLogoFetch = false
let bundleFile = ''
for (const f of files) {
  if (!/\.(js|mjs)$/.test(f)) continue
  const code = readFileSync(f, 'utf8')
  if (code.includes('data:image/png;base64,')) {
    foundDataUri = true
    bundleFile = f
  }
  // Fetch/FileReader da logo só era usado no generateLocalPdfPrint.
  if (code.includes('fetch(') && code.includes('logoAssetUrl')) foundLogoFetch = true
  if (code.includes('readAsDataURL')) foundLogoFetch = true
}

if (!foundDataUri) {
  console.error('FALHOU: nenhuma ocorrência de "data:image/png;base64," no bundle de dist/.')
  process.exit(1)
}
if (foundLogoFetch) {
  console.error('FALHOU: restou fetch/FileReader da logo no bundle.')
  process.exit(1)
}
console.log('OK: logo embutida como data URI em', bundleFile)
console.log('OK: nenhum fetch/FileReader de logo restante no bundle.')
