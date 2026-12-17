// 0054 — Revisão por área (nº + data) na Planilha Diária de Campo.
//
// PARTE 1 — Campos de coleção revision_number / revision_date (text) em
// area_configs, com backfill a partir de preset_fields.header (quando existir)
// — nunca sobrescrevendo valores já gravados nos campos de coleção.
//
// PARTE 2 — Upsert por área das estruturas dos templates (Oficina Central,
// Desgaseificação, KM-244), preservando ids, poços, saídas e manômetros já
// preenchidos pelo Admin: só cria estrutura que falta (poços/saídas/manômetros
// padrão quando a área não tem), jamais zera ou recria dados. A área KM-244 é
// criada se não existir (estrutura: 3 compressores, Saídas 01–05, manômetros
// filtroCarvao/transferenciaBioFiltro/bombaInfiltracao/bombaGeral).
//
// A estrutura espelha src/lib/areaSheetTemplates.ts (AREA_SHEET_STRUCTURES),
// fonte única compartilhada com o frontend. Os valores TEXTUAIS (hidrômetros,
// horímetros, leituras) não são inventados: o Admin preenche na tela; a
// migração define só a ESTRUTURA e a revisão.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('area_configs')

    // ---- PARTE 1: campos de coleção da revisão (idempotente) ----
    if (!col.fields.getByName('revision_number')) {
      col.fields.add(new TextField({ name: 'revision_number', max: 20 }))
    }
    if (!col.fields.getByName('revision_date')) {
      col.fields.add(new TextField({ name: 'revision_date', max: 20 }))
    }
    app.save(col)

    // ---- PARTE 2: upsert das estruturas ----
    const templates = [
      {
        area_name: 'Oficina Central',
        rev_label: 'REV',
        description: 'Planilha de campo da Oficina Central (REV + data no topo).',
        default_wells: ['P-01', 'P-02'],
        exits: 3,
        compressors: 2,
        pressure_keys: ['bombaInfiltracao', 'bombaGeral'],
      },
      {
        area_name: 'Desgaseificação',
        rev_label: 'Versão',
        description: 'Planilha de campo da Desgaseificação (Versão + data no topo).',
        default_wells: ['P-01', 'P-02'],
        exits: 2,
        compressors: 2,
        pressure_keys: ['bombaInfiltracao', 'bombaGeral'],
      },
      {
        area_name: 'KM-244',
        rev_label: 'REV',
        description: 'Planilha de campo da KM-244 (REV + data no topo).',
        default_wells: ['P-01', 'P-02', 'P-03'],
        exits: 5,
        compressors: 3,
        pressure_keys: ['filtroCarvao', 'transferenciaBioFiltro', 'bombaInfiltracao', 'bombaGeral'],
      },
    ]

    for (const t of templates) {
      let rec = null
      try {
        rec = app.findFirstRecordByFilter(
          'area_configs',
          "area_name = '" + t.area_name.replace(/'/g, "\\'") + "'",
        )
      } catch (_) {
        rec = null
      }

      const preset =
        rec && rec.get('preset_fields') ? JSON.parse(rec.get('preset_fields') || '{}') : {}

      // Poços: preserva os existentes; se a área não tem nenhum, cria os
      // padrão (editáveis pelo Admin na configuração).
      const wells =
        Array.isArray(preset.wells) && preset.wells.length > 0
          ? preset.wells
          : t.default_wells.map((w) => ({ well: w, pump: '', autopump: '' }))

      // Saídas: preserva as existentes (e seus hidrômetros); cria as que faltam
      const exits = []
      const existing = Array.isArray(preset.infiltration_exits) ? preset.infiltration_exits : []
      for (let i = 1; i <= t.exits; i++) {
        const found = existing.find((e) => Number(e && e.exit) === i)
        exits.push(found || { exit: i, morning: '', afternoon: '' })
      }

      // Manômetros por área (somente as chaves da área; nunca cruzadas) —
      // preserva valor já preenchido; chaves fora do template são descartadas.
      const infil = (preset && typeof preset.infiltration === 'object' && preset.infiltration) || {}
      const pressure = {}
      for (const k of t.pressure_keys) {
        pressure[k] = typeof infil[k] === 'string' ? infil[k] : ''
      }

      // Revisão: backfill preset_fields.header -> campos de coleção; o valor
      // dos campos de coleção (se já houver) vence — nunca sobrescreve.
      const headerObj = preset.header && typeof preset.header === 'object' ? preset.header : {}
      let revNumber = typeof headerObj.rev_number === 'string' ? headerObj.rev_number.trim() : ''
      let revDate = typeof headerObj.rev_date === 'string' ? headerObj.rev_date.trim() : ''
      if (rec) {
        const colRevNumber = String(rec.get('revision_number') || '').trim()
        const colRevDate = String(rec.get('revision_date') || '').trim()
        revNumber = colRevNumber || revNumber
        revDate = colRevDate || revDate
        rec.set('revision_number', revNumber)
        rec.set('revision_date', revDate)
      }

      preset.wells = wells
      preset.infiltration_exits = exits
      preset.compressor_count = t.compressors
      preset.infiltration = pressure
      preset.header = Object.assign({}, headerObj, {
        rev_number: revNumber,
        rev_date: revDate,
        rev_label: t.rev_label,
      })
      preset.area_structure_version = 3

      if (rec) {
        rec.set('preset_fields', JSON.stringify(preset))
        // active preservado (só cria ativo quando o registro é novo)
        rec.set('config_version', Number(rec.get('config_version') || 0) + 1)
        if (!rec.get('description') || String(rec.get('description')).trim() === '') {
          rec.set('description', t.description)
        }
        app.save(rec)
      } else {
        const nr = new Record(col)
        nr.set('area_name', t.area_name)
        nr.set('contract_number', '')
        nr.set('description', t.description)
        nr.set('preset_fields', JSON.stringify(preset))
        nr.set('revision_number', revNumber)
        nr.set('revision_date', revDate)
        nr.set('active', true)
        nr.set('config_version', 1)
        app.save(nr)
      }
    }
  },
  (app) => {
    // Rollback: NÃO destrutivo — remove apenas os campos de coleção de revisão
    try {
      const col = app.findCollectionByNameOrId('area_configs')
      const f1 = col.fields.getByName('revision_number')
      if (f1) col.fields.removeByName('revision_number')
      const f2 = col.fields.getByName('revision_date')
      if (f2) col.fields.removeByName('revision_date')
      app.save(col)
    } catch (_) {}
  },
)
