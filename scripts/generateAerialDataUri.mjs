/**
 * Injeta os bytes base64 REAIS das imagens aéreas FIXAS do RDO
 * (src/assets/sao-luis-15679.png e src/assets/km-244-754ef.png) na migração
 * 0056 (pocketbase/migrations/0056_epa_aerial_official_bytes.js), que grava
 * system_settings.epa_aerial_sao_luis_png_base64 /
 * epa_aerial_alto_alegre_png_base64 — a fonte oficial do hook export_rdo_pdf
 * para a Figura 01 (Mapa de localização da área de interesse).
 *
 * Mesmo padrão do generateLogoDataUri.mjs (migração 0050 da logo): o agente
 * de build NÃO tem shell — este script roda FORA do agente (nós já o
 * executamos e commitamos os módulos gerados junto com a migração).
 *
 * Uso ( fora do agente de build — precisa de shell ):
 *   node scripts/generateAerialDataUri.mjs
 *
 * Idempotente: re-executar reescreve os mesmos slots.
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const MIGRATION_PATH = path.join(
  ROOT,
  'pocketbase',
  'migrations',
  '0056_epa_aerial_official_bytes.js',
)

const ASSETS = [
  {
    varName: '__SAO_LUIS_MODULE',
    png: path.join(ROOT, 'src', 'assets', 'sao-luis-15679.png'),
    modulePath: path.join(ROOT, 'src', 'lib', 'aerialSaoLuisBytes.mjs'),
    label: 'São Luís',
  },
  {
    varName: '__KM244_MODULE',
    png: path.join(ROOT, 'src', 'assets', 'km-244-754ef.png'),
    modulePath: path.join(ROOT, 'src', 'lib', 'aerialKm244Bytes.mjs'),
    label: 'Alto Alegre do Pindaré',
  },
]

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function fail(msg) {
  console.error('[generateAerialDataUri] ' + msg)
  process.exit(1)
}

let mig = fs.readFileSync(MIGRATION_PATH, 'utf8')
let injected = 0

for (const a of ASSETS) {
  if (!fs.existsSync(a.png)) fail('PNG oficial não encontrado: ' + a.png)
  const bytes = fs.readFileSync(a.png)
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) fail('Assinatura PNG inválida em ' + a.png)
  if (bytes.length < 1024) fail('PNG suspeito de corrupto (<1 KB): ' + a.png)

  const b64 = bytes.toString('base64')

  // 1) módulo JS com o base64 PURO (prefixo iVBORw0KGgo incluído) — consumido
  //    pela migração 0056 (system_settings.epa_aerial_*)
  const jsContent = `/**
 * BYTES REAIS (base64) da imagem aérea FIXA do RDO — localidade ${a.label}.
 * Asset: ${path.relative(ROOT, a.png)} — gerado por scripts/generateAerialDataUri.mjs.
 * Consumido pela migração 0056 (system_settings.epa_aerial_*), fonte oficial
 * do hook export_rdo_pdf para a Figura 01. NÃO editar à mão — regenerar com:
 *   node scripts/generateAerialDataUri.mjs
 */
export const aerialPngBase64 = '${b64}'

export default aerialPngBase64
`
  fs.writeFileSync(a.modulePath, jsContent)
  console.log(
    '[generateAerialDataUri] OK ' +
      a.modulePath +
      ' (' +
      bytes.length +
      ' bytes PNG -> ' +
      b64.length +
      ' caracteres base64)',
  )

  // 2) injeção idempotente na migração 0056
  const slotRe = new RegExp('var ' + a.varName + ' = null( \\/\\* __EPB_MODULE_SLOT__ \\*\\/)?')
  if (!slotRe.test(mig)) {
    console.warn(
      '[generateAerialDataUri] aviso: slot ' +
        a.varName +
        ' não encontrado em ' +
        MIGRATION_PATH +
        ' (migração mudou?)',
    )
    continue
  }
  mig = mig.replace(
    slotRe,
    'var ' + a.varName + " = { aerialPngBase64: '" + b64 + "' } /* __EPB_MODULE_SLOT__ */",
  )
  injected++
}

if (injected > 0) {
  fs.writeFileSync(MIGRATION_PATH, mig)
  console.log('[generateAerialDataUri] OK ' + injected + ' slot(s) injetado(s) na migração 0056')
}
