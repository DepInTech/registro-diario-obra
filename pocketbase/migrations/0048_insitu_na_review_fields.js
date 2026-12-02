/// <reference path="../pb_data/types.d.ts" />
// Migration 0048 — campos de ciclo de aprovação para in_situ_sheets e na_sheets.
// IDEMPOTENTE: usa a lista de campos atuais da coleção antes de adicionar cada coluna.
// Não toca em registros históricos (apenas adiciona colunas vazias/null).

migrate(
  (app) => {
    const targetFields = [
      { name: 'returned_fields', type: 'json' },
      { name: 'review_notes', type: 'text' },
      { name: 'submitted_at', type: 'text' },
      { name: 'approved_at', type: 'text' },
      { name: 'returned_at', type: 'text' },
      { name: 'returned_by', type: 'text' },
      { name: 'returned_by_name', type: 'text' },
    ]

    const collections = ['in_situ_sheets', 'na_sheets']

    collections.forEach((colName) => {
      let col
      try {
        col = app.findCollectionByNameOrId(colName)
      } catch (err) {
        console.warn('migration 0048: coleção não encontrada, pulando:', colName)
        return
      }

      const existing = col.fields ? col.fields.map((f) => f.name) : []
      let changed = false

      targetFields.forEach((tf) => {
        if (existing.indexOf(tf.name) !== -1) return
        const field = new Field({
          type: tf.type,
          name: tf.name,
          required: false,
          // json/text sem required, sem max — compatível com o padrão da coleção
        })
        col.fields.add(field)
        changed = true
      })

      if (changed) {
        app.save(col)
        console.log('migration 0048: campos adicionados em', colName)
      }
    })
  },
  (app) => {
    // Rollback: remove os campos adicionados (best-effort, idempotente)
    const targetFields = [
      'returned_fields',
      'review_notes',
      'submitted_at',
      'approved_at',
      'returned_at',
      'returned_by',
      'returned_by_name',
    ]
    ;['in_situ_sheets', 'na_sheets'].forEach((colName) => {
      let col
      try {
        col = app.findCollectionByNameOrId(colName)
      } catch (err) {
        return
      }
      let changed = false
      targetFields.forEach((fieldName) => {
        try {
          col.fields.removeByName(fieldName)
          changed = true
        } catch (_) {
          /* campo já ausente */
        }
      })
      if (changed) app.save(col)
    })
  },
)
