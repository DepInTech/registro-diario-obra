/// <reference path="../pb_data/types.d.ts" />

// Migração 0051 — garante o SLOT permanente da logo oficial do Grupo EPA em
// system_settings (key = "epa_logo_png_base64"), usado pelo hook export_rdo_pdf:
//
//   1ª exportação → hook baixa o PNG oficial da URL pública estável do Supabase,
//     valida os magic bytes do PNG, converte para base64 e GRAVA AQUI;
//   exportações seguintes → leem os bytes deste registro (zero rede, zero script).
//
// A 0050 (no-op, nunca gravou bytes) fica intacta e imutável; este migration
// apenas cria o registro vazio caso ainda não exista. Idempotente e inofensivo
// em banco vazio (coleção ausente → return silencioso).
migrate(
  (app) => {
    let settingsCol
    try {
      settingsCol = app.findCollectionByNameOrId('system_settings')
    } catch (_) {
      console.log('[0051] system_settings indisponível — nada a fazer')
      return
    }

    let settingRec
    try {
      settingRec = app.findFirstRecordByData('system_settings', 'key', 'epa_logo_png_base64')
    } catch (_) {
      settingRec = null
    }

    if (settingRec) {
      const existing = settingRec.getString('value')
      if (existing && existing.indexOf('iVBORw0KGgo') === 0) {
        console.log(
          '[0051] epa_logo_png_base64 já contém bytes de PNG (' +
            existing.length +
            ' caracteres) — preservado',
        )
        return
      }
      console.log('[0051] registro epa_logo_png_base64 já existe sem bytes — reutilizado')
      return
    }

    settingRec = new Record(settingsCol)
    settingRec.set('key', 'epa_logo_png_base64')
    settingRec.set(
      'description',
      'Bytes base64 do PNG oficial da logo do Grupo EPA (bootstrap automático do hook export_rdo_pdf na 1ª exportação)',
    )
    settingRec.set('value', '')
    app.save(settingRec)
    console.log(
      '[0051] registro epa_logo_png_base64 criado (vazio — hook faz o bootstrap na 1ª exportação)',
    )
  },
  (app) => {
    try {
      const rec = app.findFirstRecordByData('system_settings', 'key', 'epa_logo_png_base64')
      if (rec && rec.getString('value').indexOf('iVBORw0KGgo') !== 0) {
        app.delete(rec)
      }
    } catch (_) {}
  },
)
