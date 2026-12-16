/**
 * Gera o data URI base64 REAL (bytes do arquivo) da logo oficial do Grupo EPA
 * `src/assets/logo-epa-69a19.png` e:
 *
 *   1. grava o módulo TS `src/lib/epaLogoDataUriOfficial.ts`
 *      (export const EPA_LOGO_OFFICIAL_DATA_URI = 'data:image/png;base64,...')
 *   2. injeta o MESMO base64 no slot EPB do hook do servidor
 *      `pocketbase/hooks/export_rdo_pdf.js` (logo do PDF sai do servidor já
 *      embutida — sem $os.readFile, sem URL relativa, sem host estático)
 *
 * Idempotente: re-executar não duplica (o slot do hook é reescrito; o módulo TS
 * é gerado por cima). Não toca nos módulos antigos epaLogoBase64.ts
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
const PNG_PATH = path.join(ROOT, 'src', 'assets', 'logo-epa-69a19.png')
const TS_PATH = path.join(ROOT, 'src', 'lib', 'epaLogoDataUriOfficial.ts')
const HOOK_PATH = path.join(ROOT, 'pocketbase', 'hooks', 'export_rdo_pdf.js')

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

// 1) módulo TS com o data URI (bytes reais, MIME correto)
const tsContent = `/**
 * Logo oficial do Grupo EPA — data URI com os BYTES REAIS do PNG
 * src/assets/logo-epa-69a19.png (mesmo asset usado pelo gerador local via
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
console.log(
  '[generateLogoDataUri] OK ' +
    TS_PATH +
    ' (' +
    bytes.length +
    ' bytes PNG -> ' +
    b64.length +
    ' caracteres base64)',
)

// 2) injeção idempotente do mesmo base64 no hook do servidor
if (!fs.existsSync(HOOK_PATH)) fail('Hook não encontrado: ' + HOOK_PATH)
const hook = fs.readFileSync(HOOK_PATH, 'utf8')
if (!HOOK_SLOT_RE.test(hook)) fail('Slot EPB do hook não encontrado (hook mudou?)')
const updated = hook.replace(HOOK_SLOT_RE, HOOK_SLOT.replace('%s', b64))
fs.writeFileSync(HOOK_PATH, updated)
console.log('[generateLogoDataUri] OK slot EPB injetado em ' + HOOK_PATH)
