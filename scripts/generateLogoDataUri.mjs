/**
 * Gera o data URI base64 REAL (bytes do arquivo) da logo oficial do Grupo EPA
 * `src/assets/logo-epa-e1bdb.png` e:
 *
 *   1. grava o módulo JS `src/lib/logoEpaOfficialBytes.mjs`
 *      (export const epaLogoPngBase64 = 'iVBORw0KGgo...')
 *   2. grava o módulo TS `src/lib/epaLogoDataUriOfficial.ts`
 *      (export const EPA_LOGO_OFFICIAL_DATA_URI = 'data:image/png;base64,...')
 *   3. injeta o MESMO base64 (1) no slot EPB do hook do servidor
 *      `pocketbase/hooks/export_rdo_pdf.js` E (2) na migração
 *      `pocketbase/migrations/0050_epa_logo_official_bytes.js`, que grava os
 *      bytes em system_settings.epa_logo_png_base64 (caminho alternativo para o
 *      hook ler via $app, caso o slot EPB tenha sido perdido em um build).
 *
 * Idempotente: re-executar não duplica (os slots são reescritos; os módulos
 * são gerados por cima). Não toca nos módulos antigos epaLogoBase64.ts
 * (src/assets/ e src/components/) — corrompidos, proibidos.
 *
 * Uso ( fora do agente de build — precisa de shell ):
 *   node scripts/generateLogoDataUri.mjs
 *
 * O módulo TS criado NÃO é usado pelo gerador local em src/pages/Rdos.tsx,
 * que já usa o data URI de build (Vite `?inline`, src/lib/epaLogoDataUri.ts) —
 * ele existe como módulo oficial de bytes e para verificação por greps.
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const PNG_PATH = path.join(ROOT, 'src', 'assets', 'logo-epa-e1bdb.png')
const JS_PATH = path.join(ROOT, 'src', 'lib', 'logoEpaOfficialBytes.mjs')
const TS_PATH = path.join(ROOT, 'src', 'lib', 'epaLogoDataUriOfficial.ts')
const HOOK_PATH = path.join(ROOT, 'pocketbase', 'hooks', 'export_rdo_pdf.js')
const MIGRATION_PATH = path.join(
  ROOT,
  'pocketbase',
  'migrations',
  '0050_epa_logo_official_bytes.js',
)

const HOOK_SLOT = "  const EPB = [\n    '%s',\n  ].join('')"
const HOOK_SLOT_RE = /  const EPB = \[\n    '[^']*',\n  \]\.join\(''\)/

function fail(msg) {
  console.error('[generateLogoDataUri] ' + msg)
  process.exit(1)
}

if (!fs.existsSync(PNG_PATH)) fail('PNG oficial não encontrado: ' + PNG_PATH)

const bytes = fs.readFileSync(PNG_PATH)
// Assinatura PNG (8 bytes) — aborta se o asset mudar/corromper.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) fail('Assinatura PNG inválida em ' + PNG_PATH)
if (bytes.length < 1024) fail('PNG suspeito de corrupto (<1 KB): ' + bytes.length + ' bytes')

const b64 = bytes.toString('base64')

// 1) módulo JS com o base64 PURO (prefixo iVBORw0KGgo incluído) — consumido
//    pela migração 0050 (system_settings.epa_logo_png_base64)
const jsContent = `/**
 * BYTES REAIS (base64) da logo oficial do Grupo EPA
 * src/assets/logo-epa-e1bdb.png — gerado por scripts/generateLogoDataUri.mjs.
 *
 * NÃO reutilizar os antigos epaLogoBase64.ts (src/assets/ e src/components/)
 * — corrompidos. Regenerar com: node scripts/generateLogoDataUri.mjs
 */
export const epaLogoPngBase64 = '${b64}'

export default epaLogoPngBase64
`
fs.writeFileSync(JS_PATH, jsContent)
console.log(
  '[generateLogoDataUri] OK ' +
    JS_PATH +
    ' (' +
    bytes.length +
    ' bytes PNG -> ' +
    b64.length +
    ' caracteres base64)',
)

// 2) módulo TS com o data URI (bytes reais, MIME correto) — módulo oficial de
//    bytes para o frontend (não usado pelo gerador local, que usa ?inline)
const tsContent = `/**
 * Logo oficial do Grupo EPA — data URI com os BYTES REAIS do PNG
 * src/assets/logo-epa-e1bdb.png (mesmo asset usado pelo gerador local via
 * Vite ?inline e pelo hook do servidor via slot EPB), gerado por
 * scripts/generateLogoDataUri.mjs.
 *
 * NÃO reutilizar os antigos epaLogoBase64.ts (src/assets/ e src/components/)
 * — corrompidos. Regenerar com: node scripts/generateLogoDataUri.mjs
 */
export const EPA_LOGO_OFFICIAL_DATA_URI = 'data:image/png;base64,${b64}'

export default EPA_LOGO_OFFICIAL_DATA_URI
`
fs.writeFileSync(TS_PATH, tsContent)
console.log('[generateLogoDataUri] OK ' + TS_PATH)

// 3) injeção idempotente do mesmo base64 no hook do servidor (slot EPB)
if (!fs.existsSync(HOOK_PATH)) fail('Hook não encontrado: ' + HOOK_PATH)
const hook = fs.readFileSync(HOOK_PATH, 'utf8')
if (!HOOK_SLOT_RE.test(hook)) fail('Slot EPB do hook não encontrado (hook mudou?)')
const updated = hook.replace(HOOK_SLOT_RE, HOOK_SLOT.replace('%s', b64))
fs.writeFileSync(HOOK_PATH, updated)
console.log('[generateLogoDataUri] OK slot EPB injetado em ' + HOOK_PATH)

// 4) injeção idempotente do mesmo base64 na migração 0050 (system_settings)
if (fs.existsSync(MIGRATION_PATH)) {
  const mig = fs.readFileSync(MIGRATION_PATH, 'utf8')
  const migRe = /var __LOGO_MODULE = null( \/\* __EPB_MODULE_SLOT__ \*\/)?/
  if (!migRe.test(mig)) {
    console.warn(
      '[generateLogoDataUri] aviso: slot __LOGO_MODULE não encontrado em ' +
        MIGRATION_PATH +
        ' (migração mudou?) — pulando injeção na migração',
    )
  } else {
    const migUpdated = mig.replace(
      migRe,
      "var __LOGO_MODULE = { epaLogoPngBase64: '" + b64 + "' } /* __EPB_MODULE_SLOT__ */",
    )
    fs.writeFileSync(MIGRATION_PATH, migUpdated)
    console.log('[generateLogoDataUri] OK base64 injetado na migração ' + MIGRATION_PATH)
  }
} else {
  console.warn(
    '[generateLogoDataUri] aviso: migração não encontrada em ' +
      MIGRATION_PATH +
      ' — pulando injeção na migração',
  )
}
