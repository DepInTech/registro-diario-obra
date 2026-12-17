// 0053 — Estrutura das três áreas da Planilha Diária de Campo (Oficina Central,
// Desgaseificação e KM-244), conforme os modelos físicos digitalizados.
//
// ATUALIZAÇÃO, NÃO RECRIAÇÃO: esta migração só preenche (upsert por area_name)
// as áreas que JÁ EXISTEM em area_configs, preservando ids e dados. Se uma área
// ainda não existe, é criada (o Admin pode ajustar tudo na tela de Configuração
// de Áreas). Nunca apaga registros.
//
// Estrutura por área (chaves = mesmo mapeamento de preset_fields):
//   wells[]                        — extra_data/extraction_data (poço, bomba, autopump)
//   infiltration_exits[]           — saídas 01..N (hidrômetros)
//   compressor_count               — nº de compressores
//   header.rev_number/rev_date     — identificação da revisão (REV) no topo
//
// Os valores TEXTUAIS (hidrômetros iniciais, horímetros, etc.) não são
// inventados: o Admin preenche na tela; a migração define só a ESTRUTURA
// (nomes de poços, saídas, nº de compressores) e a revisão impressa no topo,
// que é o que os PDFs mostram.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('area_configs')

    const templates = [
      {
        area_name: 'Oficina Central',
        id_label: 'REV',
        contract_number: '',
        description: 'Planilha de campo da Oficina Central (REV + data no topo).',
        wells: [],
        exits: 3,
        compressors: 2,
        pressure_keys: ['bombaInfiltracao', 'bombaGeral'],
      },
      {
        area_name: 'Desgaseificação',
        id_label: 'Versão',
        contract_number: '',
        description: 'Planilha de campo da Desgaseificação (Versão + data no topo).',
        wells: [],
        exits: 2,
        compressors: 2,
        pressure_keys: ['bombaInfiltracao', 'bombaGeral'],
      },
      {
        area_name: 'KM-244',
        id_label: 'REV',
        contract_number: '',
        description: 'Planilha de campo da KM-244 (REV + data no topo).',
        wells: [],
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

      // Estrutura: poços (se existem, preserva; senão, nomes padrão do PDF)
      const wells =
        Array.isArray(preset.wells) && preset.wells.length > 0
          ? preset.wells
          : t.wells.map((w) => ({ well: w, pump: '', autopump: '' }))

      // Saídas: preserva as existentes; cria as que faltam até o total do PDF
      const exits = []
      const existing = Array.isArray(preset.infiltration_exits) ? preset.infiltration_exits : []
      for (let i = 1; i <= t.exits; i++) {
        const found = existing.find((e) => Number(e && e.exit) === i)
        exits.push(found || { exit: i, morning: '', afternoon: '' })
      }

      // Manômetros por área (somente as chaves da área; nunca cruzadas)
      const infil = (preset && typeof preset.infiltration === 'object' && preset.infiltration) || {}
      const pressure = {}
      for (const k of t.pressure_keys) {
        pressure[k] = typeof infil[k] === 'string' ? infil[k] : ''
      }
      if (!('geralMorning' in pressure))
        pressure.geralMorning = typeof infil.geralMorning === 'string' ? infil.geralMorning : ''
      if (!('geralAfternoon' in pressure))
        pressure.geralAfternoon =
          typeof infil.geralAfternoon === 'string' ? infil.geralAfternoon : ''

      // Revisão (só grava se vazio — nunca sobrescreve revisão salva)
      const revNumber = (preset.header && preset.header.rev_number) || ''
      const revDate = (preset.header && preset.header.rev_date) || ''

      preset.wells = wells
      preset.infiltration_exits = exits
      preset.compressor_count = t.compressors
      preset.infiltration = pressure
      preset.header = Object.assign({}, preset.header, {
        rev_number: revNumber,
        rev_date: revDate,
        rev_label: t.id_label,
      })
      preset.area_structure_version = 2

      if (rec) {
        rec.set('preset_fields', JSON.stringify(preset))
        rec.set('active', rec.get('active') === false ? false : true)
        rec.set('config_version', Number(rec.get('config_version') || 0) + 1)
        if (!rec.get('description') || String(rec.get('description')).trim() === '') {
          rec.set('description', t.description)
        }
        app.save(rec)
      } else {
        const nr = new Record(col)
        nr.set('area_name', t.area_name)
        nr.set('contract_number', t.contract_number)
        nr.set('description', t.description)
        nr.set('preset_fields', JSON.stringify(preset))
        nr.set('active', true)
        nr.set('config_version', 1)
        app.save(nr)
      }
    }
  },
  (app) => {
    // Rollback: NÃO destrutivo — apenas incrementa config_version das áreas tocadas
    try {
      const col = app.findCollectionByNameOrId('area_configs')
      const recs = app.findRecordsByFilter(col, '', '-updated', 100, 0)
      for (const r of recs) {
        const p = r.get('preset_fields') ? JSON.parse(r.get('preset_fields') || '{}') : {}
        if (p && p.area_structure_version === 2) {
          p.area_structure_version = 1
          r.set('preset_fields', JSON.stringify(p))
          r.set('config_version', Math.max(0, Number(r.get('config_version') || 1) - 1))
          app.save(r)
        }
      }
    } catch (_) {}
  },
)
