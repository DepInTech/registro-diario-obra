/// <reference path="../pb_data/types.d.ts" />

// Migração 0050 — grava os BYTES REAIS (base64) da logo oficial do Grupo EPA
// (src/assets/logo-epa-e1bdb.png, o mesmo PNG ?inline do gerador local do PDF)
// em system_settings (key = "epa_logo_png_base64"), para o hook do PDF do RDO
// (export_rdo_pdf) montar o data URI do <img> do cabeçalho SEM $os.readFile
// (o caminho da árvore de código não existe no filesystem do servidor
// PocketBase deployado — era a causa raiz da logo ausente/"Grupo EPA").
//
// Idempotente: upsert por key; re-executar atualiza o valor.
// O base64 vem de um módulo gerado (scripts/generateLogoDataUri.mjs →
// src/lib/logoEpaOfficialBytes.mjs); enquanto ele não rodar, o módulo
// exporta string vazia e nada é gravado — o hook segue com as camadas de
// fallback (readFile → sem img).
var __LOGO_MODULE = null /* __EPB_MODULE_SLOT__ */
migrate(
  (app) => {
    const b64 = String((__LOGO_MODULE && __LOGO_MODULE.epaLogoPngBase64) || '')
    // O gerador scripts/generateLogoDataUri.mjs grava o módulo com o PREFIXO
    // 'iVBORw0KGgo' JÁ INCLUÍDO (primeiros 8 bytes do PNG). Quando ele ainda não
    // rodou, o módulo exportado é uma string vazia e NADA é gravado.

    let settingsCol
    try {
      settingsCol = app.findCollectionByNameOrId('system_settings')
    } catch (_) {
      return
    }
    if (!b64 || b64.indexOf('PLACEHOLDER') !== -1 || b64.indexOf('iVBORw0KGgo') !== 0) {
      console.log('[0050] base64 da logo ainda indisponível (placeholder/vazio) — nada gravado')
      return
    }

    let settingRec
    try {
      settingRec = app.findFirstRecordByData('system_settings', 'key', 'epa_logo_png_base64')
    } catch (_) {
      settingRec = new Record(settingsCol)
      settingRec.set('key', 'epa_logo_png_base64')
      settingRec.set(
        'description',
        'Bytes base64 do PNG oficial da logo do Grupo EPA (uso interno do hook export_rdo_pdf)',
      )
    }
    settingRec.set('value', b64)
    app.save(settingRec)
    console.log(
      '[0050] system_settings.epa_logo_png_base64 gravado (' + b64.length + ' caracteres)',
    )
  },
  (app) => {
    try {
      const rec = app.findFirstRecordByData('system_settings', 'key', 'epa_logo_png_base64')
      app.delete(rec)
    } catch (_) {}
  },
)
