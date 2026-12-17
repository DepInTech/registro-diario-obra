/// <reference path="../pb_data/types.d.ts" />

// Migração 0052 — remove o limite de tamanho (max=5000) do campo `value` da
// coleção system_settings. É nele que o hook export_rdo_pdf grava o base64 da
// logo oficial do Grupo EPA (key = "epa_logo_png_base64"), que tem ~200.000
// caracteres — acima do limite antigo, toda exportação refazia o fetch da rede
// ("logo obtida da rede mas FALHOU ao gravar no banco ... Must be no more than
// 5000 character(s)") e a cadeia de fallback da logo ficava a um passo de falhar.
//
// Idempotente: em banco vazio (coleção ausente) é no-op; não cria, apaga ou
// altera REGISTRO algum — apenas o schema do campo, preservando o valor atual.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('system_settings')
    } catch (_) {
      console.log('[0052] system_settings indisponível — nada a fazer')
      return
    }

    let field
    try {
      field = col.fields.getByName('value')
    } catch (_) {
      console.log('[0052] campo value inexistente em system_settings — nada a fazer')
      return
    }

    if (field.type !== 'text') {
      console.log('[0052] campo value não é text — nada a fazer')
      return
    }

    if (field.max === 0) {
      console.log('[0052] campo value já está sem limite (max=0) — nada a fazer')
      return
    }

    field.max = 0
    app.save(col)
    console.log('[0052] system_settings.value agora aceita base64 completo (max removido)')
  },
  (app) => {
    // Down: restaura o limite antigo (max=5000), sem tocar em registros.
    try {
      const col = app.findCollectionByNameOrId('system_settings')
      const field = col.fields.getByName('value')
      if (field.type === 'text') {
        field.max = 5000
        app.save(col)
      }
    } catch (_) {}
  },
)
