/// <reference path="../pb_data/types.d.ts" />
// Exportação Excel (.xlsx verdadeiro) da Planilha de Campo — Grupo EPA
// REGRA JSVM (PocketBase): callbacks executam em pool separado — TODA lógica,
// constantes e helpers ficam INLINE no corpo do callback. Nada em top-level.

routerAdd('GET', '/backend/v1/epa/export/field/{id}', (e) => {
  try {
    const auth = e.auth
    if (!auth) return e.json(401, { error: 'Não autenticado' })
    if (auth.getString('role') !== 'admin') {
      return e.json(403, { error: 'Exportação permitida apenas para Administradores' })
    }

    const id = e.request.pathValue('id')
    let rec
    try {
      rec = $app.findRecordById('field_spreadsheets', id)
    } catch (_) {
      return e.json(404, { error: 'Planilha não encontrada' })
    }

    // ---------- helpers (inline, obrigatório na JSVM) ----------
    const utf8Bytes = (str) => {
      const out = []
      for (let i = 0; i < str.length; i++) {
        let code = str.charCodeAt(i)
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
          const c2 = str.charCodeAt(i + 1)
          if (c2 >= 0xdc00 && c2 <= 0xdfff) {
            code = 0x10000 + ((code - 0xd800) << 10) + (c2 - 0xdc00)
            i++
          }
        }
        if (code < 0x80) out.push(code)
        else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
        else if (code < 0x10000)
          out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
        else
          out.push(
            0xf0 | (code >> 18),
            0x80 | ((code >> 12) & 63),
            0x80 | ((code >> 6) & 63),
            0x80 | (code & 63),
          )
      }
      return new Uint8Array(out)
    }

    // Logo oficial do Grupo EPA — o MESMO PNG usado nas exportações locais e no
    // PDF, lido diretamente dos assets do projeto no servidor (padrão já usado
    // pelo hook export_rdo_pdf.js). Se o arquivo não existir, o .xlsx sai sem
    // a imagem, mas íntegro (hasLogo=false remove os XMLs de drawing).
    let logoBytes = null
    try {
      const logoFile = $os.readFile('src/assets/logo-epa-3e647.png')
      if (logoFile && logoFile.length > 0) logoBytes = new Uint8Array(logoFile)
    } catch (_) {
      logoBytes = null
    }

    const crcTable = []
    for (let n = 0; n < 256; n++) {
      let cc = n
      for (let k = 0; k < 8; k++) cc = cc & 1 ? 0xedb88320 ^ (cc >>> 1) : cc >>> 1
      crcTable[n] = cc >>> 0
    }
    const crc32 = (bytes) => {
      let crc = 0xffffffff
      for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
      return (crc ^ 0xffffffff) >>> 0
    }

    const concatBytes = (arrays) => {
      let total = 0
      for (let i = 0; i < arrays.length; i++) total += arrays[i].length
      const out = new Uint8Array(total)
      let off = 0
      for (let i = 0; i < arrays.length; i++) {
        out.set(arrays[i], off)
        off += arrays[i].length
      }
      return out
    }

    const zipStored = (files) => {
      const parts = []
      const central = []
      let offset = 0
      const now = new Date()
      const dosTime =
        ((now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1)) &
        0xffff
      const dosDate =
        (((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate()) &
        0xffff
      for (let f = 0; f < files.length; f++) {
        const nameBytes = utf8Bytes(files[f].name)
        const data = files[f].data
        const crc = crc32(data)
        const lh = new Uint8Array(30 + nameBytes.length)
        const dv = new DataView(lh.buffer)
        dv.setUint32(0, 0x04034b50, true)
        dv.setUint16(4, 20, true)
        dv.setUint16(6, 0x0800, true)
        dv.setUint16(8, 0, true)
        dv.setUint16(10, dosTime, true)
        dv.setUint16(12, dosDate, true)
        dv.setUint32(14, crc, true)
        dv.setUint32(18, data.length, true)
        dv.setUint32(22, data.length, true)
        dv.setUint16(26, nameBytes.length, true)
        dv.setUint16(28, 0, true)
        lh.set(nameBytes, 30)
        parts.push(lh, data)
        const ch = new Uint8Array(46 + nameBytes.length)
        const cv = new DataView(ch.buffer)
        cv.setUint32(0, 0x02014b50, true)
        cv.setUint16(4, 20, true)
        cv.setUint16(6, 20, true)
        cv.setUint16(8, 0x0800, true)
        cv.setUint16(10, 0, true)
        cv.setUint16(12, dosTime, true)
        cv.setUint16(14, dosDate, true)
        cv.setUint32(16, crc, true)
        cv.setUint32(20, data.length, true)
        cv.setUint32(24, data.length, true)
        cv.setUint16(28, nameBytes.length, true)
        cv.setUint32(38, 0, true)
        cv.setUint32(42, offset, true)
        ch.set(nameBytes, 46)
        central.push(ch)
        offset += lh.length + data.length
      }
      let cdSize = 0
      for (let i = 0; i < central.length; i++) cdSize += central[i].length
      const eocd = new Uint8Array(22)
      const ev = new DataView(eocd.buffer)
      ev.setUint32(0, 0x06054b50, true)
      ev.setUint16(8, files.length, true)
      ev.setUint16(10, files.length, true)
      ev.setUint32(12, cdSize, true)
      ev.setUint32(16, offset, true)
      const all = parts.concat(central)
      all.push(eocd)
      return concatBytes(all)
    }

    const escXml = (s) =>
      String(s === null || s === undefined ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')

    const colRef = (idx, row) => {
      let n = idx + 1
      let s = ''
      while (n > 0) {
        const m = (n - 1) % 26
        s = String.fromCharCode(65 + m) + s
        n = Math.floor((n - 1) / 26)
      }
      return s + row
    }

    const parseJson = (raw) => {
      if (raw === null || raw === undefined || raw === '') return null
      try {
        let cur = raw
        if (typeof cur === 'object') return JSON.parse(JSON.stringify(cur))
        let attempts = 0
        while (typeof cur === 'string' && attempts < 3) {
          const t = cur.trim()
          if (!t || t === '""' || t === '{}' || t === 'null' || t === 'undefined') return null
          cur = JSON.parse(t)
          attempts++
        }
        return cur && typeof cur === 'object' ? JSON.parse(JSON.stringify(cur)) : null
      } catch (_) {
        return null
      }
    }

    const strOf = (v) => {
      if (v === null || v === undefined) return ''
      if (typeof v === 'boolean') return v ? 'Sim' : 'Não'
      if (typeof v === 'object') {
        try {
          return JSON.stringify(v)
        } catch (_) {
          return ''
        }
      }
      return String(v).trim()
    }

    const fmtDate = (iso) => {
      const s = String(iso || '')
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
      return m ? `${m[3]}/${m[2]}/${m[1]}` : s
    }

    const labelize = (k) => {
      const known = {
        well: 'Poço',
        pump: 'Altura da Bomba (m)',
        depth: 'Profundidade (m)',
        diameter: 'Diâmetro (pol.)',
        start_time: 'Início',
        end_time: 'Término',
        initial_reading: 'Leitura Inicial',
        final_reading: 'Leitura Final',
        extracted_volume: 'Volume Extraído (m³)',
        hydrometer: 'Hidrômetro',
        notes: 'Observações',
        observation: 'Observações',
      }
      if (known[k]) return known[k]
      const s = String(k).replace(/_/g, ' ')
      return s.charAt(0).toUpperCase() + s.slice(1)
    }

    // ---------- dados do registro ----------
    const snap = parseJson(rec.get('admin_snapshot')) || {}
    let projectName = ''
    try {
      projectName = $app.findRecordById('projects', rec.getString('project')).getString('name')
    } catch (_) {}
    let operatorName = String(snap.technician_name || '')
    if (!operatorName) {
      try {
        operatorName = $app.findRecordById('users', rec.getString('operator')).getString('name')
      } catch (_) {}
    }
    const statusLabels = {
      draft: 'Rascunho',
      submitted: 'Enviada',
      approved: 'Aprovada',
      returned: 'Devolvida',
    }
    const status = String(rec.getString('status') || '')
    const sheetsDate = fmtDate(rec.getString('date'))

    const extraction = parseJson(rec.get('extraction_data'))
    const infiltration = parseJson(rec.get('infiltration_data'))
    const compressor = parseJson(rec.get('compressor_data'))
    const oilRemoval = parseJson(rec.get('oil_removal_data'))

    // ---------- montagem da planilha ----------
    const rowsXmlParts = []
    let r = 0
    const addRow = (cells) => {
      r++
      let x = `<row r="${r}">`
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i]
        if (!cell || cell.v === null || cell.v === undefined) continue
        const val = String(cell.v)
        if (val === '') continue
        const sAttr = cell.s ? ` s="${cell.s}"` : ''
        x += `<c r="${colRef(i, r)}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${escXml(
          val,
        )}</t></is></c>`
      }
      x += '</row>'
      rowsXmlParts.push(x)
    }

    // Cabeçalho institucional (tons neutros; a logo oficial vai como imagem âncora)
    addRow([{ v: 'GRUPO EPA — A Engenharia Protegendo o Ambiente', s: 1 }])
    addRow([{ v: 'CONTROLE OPERACIONAL DIÁRIO DE REMEDIAÇÃO', s: 2 }])
    addRow([{ v: `Planilha de Campo — registro ${id}`, s: 6 }])

    // Identificação / campos simples
    addRow([{ v: 'IDENTIFICAÇÃO', s: 5 }])
    addRow([
      { v: 'Planilha Nº', s: 3 },
      { v: strOf(rec.get('number')), s: 4 },
      { v: 'Data', s: 3 },
      { v: sheetsDate, s: 4 },
      { v: 'Status', s: 3 },
      { v: statusLabels[status] || status, s: 4 },
    ])
    addRow([
      { v: 'Projeto', s: 3 },
      { v: projectName, s: 4 },
      { v: 'Técnico / Responsável', s: 3 },
      { v: operatorName, s: 4 },
    ])
    addRow([
      { v: 'Clima', s: 3 },
      { v: rec.getString('weather'), s: 4 },
      { v: 'Pluviômetro (mm)', s: 3 },
      { v: rec.getString('pluviometer'), s: 4 },
    ])
    addRow([
      { v: 'Horário (Manhã)', s: 3 },
      { v: rec.getString('morning_time'), s: 4 },
      { v: 'Horário (Tarde)', s: 3 },
      { v: rec.getString('afternoon_time'), s: 4 },
    ])
    addRow([
      { v: 'Infiltração — Horário Manhã', s: 3 },
      { v: rec.getString('infiltration_morning_time'), s: 4 },
      { v: 'Infiltração — Horário Tarde', s: 3 },
      { v: rec.getString('infiltration_afternoon_time'), s: 4 },
    ])

    // Insumos e resíduos
    addRow([{ v: 'INSUMOS E RESÍDUOS', s: 5 }])
    addRow([
      { v: 'Nutrientes Aplicados', s: 3 },
      { v: strOf(rec.get('nutrient_done')), s: 4 },
      { v: 'MAP (kg)', s: 3 },
      { v: rec.getString('nutrient_map_kg'), s: 4 },
      { v: 'Ureia (kg)', s: 3 },
      { v: rec.getString('nutrient_ureia_kg'), s: 4 },
    ])
    addRow([
      { v: 'Resíduo Líquido', s: 3 },
      { v: rec.getString('waste_liquid_qty'), s: 4 },
      { v: 'Resíduo Sólido', s: 3 },
      { v: rec.getString('waste_solid_qty'), s: 4 },
    ])
    addRow([
      { v: 'Checklist 5S', s: 3 },
      { v: strOf(rec.get('env_5s_check')), s: 4 },
      { v: 'Checklist Mensal', s: 3 },
      { v: strOf(rec.get('env_checklist_monthly')), s: 4 },
    ])

    // Poços / extração
    if (extraction && Array.isArray(extraction) && extraction.length > 0) {
      addRow([{ v: 'POÇOS / EXTRAÇÃO', s: 5 }])
      const headers = Object.keys(extraction[0])
      addRow(headers.map((h) => ({ v: labelize(h), s: 3 })))
      for (let i = 0; i < extraction.length; i++) {
        addRow(headers.map((h) => ({ v: strOf(extraction[i][h]), s: 4 })))
      }
    }

    // Seções JSON estruturais (infiltração, compressor, remoção de óleo)
    const objSections = [
      ['INFILTRAÇÃO', infiltration],
      ['COMPRESSOR', compressor],
      ['REMOÇÃO DE ÓLEO', oilRemoval],
    ]
    for (let i = 0; i < objSections.length; i++) {
      const data = objSections[i][1]
      if (!data) continue
      addRow([{ v: objSections[i][0], s: 5 }])
      if (Array.isArray(data)) {
        if (data.length > 0) {
          const headers = Object.keys(data[0])
          addRow(headers.map((h) => ({ v: labelize(h), s: 3 })))
          for (let j = 0; j < data.length; j++) {
            addRow(headers.map((h) => ({ v: strOf(data[j][h]), s: 4 })))
          }
        }
      } else {
        const keys = Object.keys(data)
        for (let j = 0; j < keys.length; j++) {
          const v = strOf(data[keys[j]])
          if (v === '') continue
          addRow([
            { v: labelize(keys[j]), s: 3 },
            { v: v, s: 4 },
          ])
        }
      }
    }

    // Observações
    const observations = rec.getString('observations')
    if (observations) {
      addRow([{ v: 'OBSERVAÇÕES', s: 5 }])
      addRow([{ v: observations, s: 4 }])
    }

    // Rodapé institucional
    addRow([])
    addRow([
      {
        v: `Grupo EPA — A Engenharia Protegendo o Ambiente · Gerado automaticamente pelo Sistema EPA de Gestão em ${new Date().toLocaleString(
          'pt-BR',
        )}`,
        s: 6,
      },
    ])

    // ---------- XMLs do pacote ----------
    const hasLogo = logoBytes !== null && logoBytes.length > 0

    const sheetXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
      (hasLogo
        ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
        : '') +
      '>' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="10" width="20" customWidth="1"/></cols>' +
      '<sheetData>' +
      rowsXmlParts.join('') +
      '</sheetData>' +
      (hasLogo ? '<drawing r:id="rId1"/>' : '') +
      '</worksheet>'

    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="6">' +
      '<font><sz val="10"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="14"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF404040"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="10"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
      '<font><i/><sz val="8"/><color rgb="FF808080"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="4">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E2E2"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2">' +
      '<border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="7">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
      '<xf numFmtId="0" fontId="4" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"/>' +
      '<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0"/>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'

    const workbookXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Planilha de Campo" sheetId="1" r:id="rId1"/></sheets></workbook>'

    const workbookRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>'

    const rootRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'

    // drawing (mesma técnica do gerador local src/lib/xlsxWriter.ts)
    const drawingXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<xdr:oneCellAnchor>' +
      '<xdr:from><xdr:col>0</xdr:col><xdr:colOff>38100</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from>' +
      '<xdr:ext cx="1905000" cy="546100"/>' +
      '<xdr:pic>' +
      '<xdr:nvPicPr><xdr:cNvPr id="2" name="Logo Grupo EPA" descr="Grupo EPA"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>' +
      '<xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>' +
      '<xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>' +
      '</xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>'

    const sheetRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>' +
      '</Relationships>'

    const drawingRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>' +
      '</Relationships>'

    const contentTypes =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      (hasLogo ? '<Default Extension="png" ContentType="image/png"/>' : '') +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      (hasLogo
        ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>'
        : '') +
      '</Types>'

    const entries = [
      { name: '[Content_Types].xml', data: utf8Bytes(contentTypes) },
      { name: '_rels/.rels', data: utf8Bytes(rootRels) },
      { name: 'xl/workbook.xml', data: utf8Bytes(workbookXml) },
      { name: 'xl/_rels/workbook.xml.rels', data: utf8Bytes(workbookRels) },
      { name: 'xl/styles.xml', data: utf8Bytes(stylesXml) },
      { name: 'xl/worksheets/sheet1.xml', data: utf8Bytes(sheetXml) },
    ]
    if (hasLogo) {
      entries.push(
        { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: utf8Bytes(sheetRels) },
        { name: 'xl/drawings/drawing1.xml', data: utf8Bytes(drawingXml) },
        { name: 'xl/drawings/_rels/drawing1.xml.rels', data: utf8Bytes(drawingRels) },
        { name: 'xl/media/image1.png', data: logoBytes },
      )
    }

    const xlsxBytes = zipStored(entries)

    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let b64 = ''
    for (let i = 0; i < xlsxBytes.length; i += 3) {
      const b0 = xlsxBytes[i]
      const b1 = i + 1 < xlsxBytes.length ? xlsxBytes[i + 1] : 0
      const b2 = i + 2 < xlsxBytes.length ? xlsxBytes[i + 2] : 0
      b64 += B64[b0 >> 2]
      b64 += B64[((b0 & 3) << 4) | (b1 >> 4)]
      b64 += i + 1 < xlsxBytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '='
      b64 += i + 2 < xlsxBytes.length ? B64[b2 & 63] : '='
    }

    const filename = `Planilha-Campo-EPA-${sheetsDate || id}.xlsx`
    return e.json(200, { filename: filename, data: b64 })
  } catch (err) {
    console.warn('[export_field_excel] erro:', err)
    return e.json(500, { error: 'Falha ao gerar o Excel da planilha' })
  }
})
