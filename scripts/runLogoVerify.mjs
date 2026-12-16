// Wrapper executável da prova: node scripts/runLogoVerify.mjs → roda verifyLogoDataUri.mjs
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const dir = dirname(fileURLToPath(import.meta.url))
const r = spawnSync('node', [join(dir, 'verifyLogoDataUri.mjs')], { stdio: 'inherit' })
process.exit(r.status ?? 1)
