// Wrapper executável da prova: node scripts/runVerify.mjs → roda verifySheetPdfPageCount.mjs
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const dir = dirname(fileURLToPath(import.meta.url))
const r = spawnSync('node', [join(dir, 'verifySheetPdfPageCount.mjs')], { stdio: 'inherit' })
process.exit(r.status ?? 1)
