/// <reference path="../pb_data/types.d.ts" />
/**
 * Exportação Excel da Planilha de Campo — .xlsx VERDADEIRO (Open XML: ZIP + XML),
 * gerado na JSVM sem bibliotecas externas.
 *
 * Regras do usuário: cores neutras (preto/cinzas/branco), logo institucional e
 * todas as 8 seções da planilha. As rotas existentes e o audit_export.js
 * permanecem inalterados.
 */

// ---------- utilitários ZIP (método "stored", CRC-32) ----------
// Toda a lógica vive DENTRO do callback da rota: a JSVM do PocketBase executa
// callbacks em pool separado e não enxerga declarações de topo.

routerAdd('GET', '/backend/v1/epa/export/field/{id}', (c) => {
  // ---- utilitários ----
  const CRC_TABLE = (() => {
    const t = new Array(256)
    for (let n = 0; n < 256; n++) {
      let cc = n
      for (let k = 0; k < 8; k++) cc = cc & 1 ? 0xedb88320 ^ (cc >>> 1) : cc >>> 1
      t[n] = cc >>> 0
    }
    return t
  })()
  const crc32 = (bytes) => {
    let crc = 0xffffffff
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
    return (crc ^ 0xffffffff) >>> 0
  }
  const utf8Bytes = (str) => $security.strToBytes(String(str))
  const concatBytes = (parts) => {
    let total = 0
    for (const p of parts) total += p.length
    const out = new Uint8Array(total)
    let pos = 0
    for (const p of parts) {
      out.set(p, pos)
      pos += p.length
    }
    return out
  }
  const zipStored = (entries) => {
    const parts = []
    const central = []
    let offset = 0
    for (const e of entries) {
      const nameB = utf8Bytes(e.name)
      const crc = crc32(e.data)
      const local = new Uint8Array(30 + nameB.length)
      const dv = new DataView(local.buffer)
      dv.setUint32(0, 0x04034b50, true)
      dv.setUint16(4, 20, true)
      dv.setUint16(6, 0x0800, true) // UTF-8
      dv.setUint16(8, 0, true) // stored
      dv.setUint32(14, crc, true)
      dv.setUint32(18, e.data.length, true)
      dv.setUint32(22, e.data.length, true)
      dv.setUint16(26, nameB.length, true)
      local.set(nameB, 30)
      parts.push(local, e.data)

      const cen = new Uint8Array(46 + nameB.length)
      const cdv = new DataView(cen.buffer)
      cdv.setUint32(0, 0x02014b50, true)
      cdv.setUint16(4, 20, true)
      cdv.setUint16(6, 20, true)
      cdv.setUint16(8, 0x0800, true)
      cdv.setUint32(16, crc, true)
      cdv.setUint32(20, e.data.length, true)
      cdv.setUint32(24, e.data.length, true)
      cdv.setUint16(28, nameB.length, true)
      cdv.setUint32(42, offset, true)
      cen.set(nameB, 46)
      central.push(cen)
      offset += local.length + e.data.length
    }
    const cdSize = central.reduce((acc, cc) => acc + cc.length, 0)
    const eocd = new Uint8Array(22)
    const edv = new DataView(eocd.buffer)
    edv.setUint32(0, 0x06054b50, true)
    edv.setUint16(8, entries.length, true)
    edv.setUint16(10, entries.length, true)
    edv.setUint32(12, cdSize, true)
    edv.setUint32(16, offset, true)
    return concatBytes([...parts, ...central, eocd])
  }
  const colRef = (i) => {
    let s = ''
    let n = i
    while (n >= 0) {
      s = String.fromCharCode(65 + (n % 26)) + s
      n = Math.floor(n / 26) - 1
    }
    return s
  }
  const escXml = (v) =>
    String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  const base64ToBytes = (b64) => {
    const bin = $security.base64Decode(String(b64 || ''))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  const parseJsonField = (v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
    if (typeof v === 'string' && v.trim() !== '') {
      try {
        const parsed = JSON.parse(v)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      } catch (_) {}
    }
    return {}
  }

  // ---- estilos (cellXfs) — paleta neutra ----
  // 0 normal | 1 título | 2 label | 3 valor-texto | 4 cabeçalho | 5 centro |
  // 6 direita | 7 seção (invertido) | 8 obs itálico | 9 centro bold
  const XLSX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="8">
  <font><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="16"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF3F3F3F"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  <font><sz val="9"/><color rgb="FF595959"/></font>
  <font><i/><sz val="9"/><color rgb="FF595959"/></font>
</fonts>
<fills count="4">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFAFAFA"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border>
    <left style="thin"><color rgb="FF595959"/></left>
    <right style="thin"><color rgb="FF595959"/></right>
    <top style="thin"><color rgb="FF595959"/></top>
    <bottom style="thin"><color rgb="FF595959"/></bottom>
    <diagonal/>
  </border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  <xf numFmtId="0" fontId="5" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
</styleSheet>`

  const drawingXml = () =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ` +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<xdr:oneCellAnchor>` +
    `<xdr:from><xdr:col>0</xdr:col><xdr:colOff>38100</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from>` +
    `<xdr:ext cx="1905000" cy="546100"/>` +
    `<xdr:pic>` +
    `<xdr:nvPicPr><xdr:cNvPr id="2" name="Logo Grupo EPA" descr="Grupo EPA"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
    `</xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`

  // ---- construção do modelo a partir do registro ----
  const buildModel = (sheet, operatorName) => {
    const extData = sheet.get('extraction_data') || []
    let fallbackMorning = ''
    let fallbackAfternoon = ''
    if (Array.isArray(extData)) {
      for (let i = 0; i < extData.length; i++) {
        if (!fallbackMorning && extData[i].morning_time) fallbackMorning = extData[i].morning_time
        if (!fallbackAfternoon && extData[i].afternoon_time)
          fallbackAfternoon = extData[i].afternoon_time
      }
    }

    const infData = parseJsonField(sheet.get('infiltration_data'))
    const compData = parseJsonField(sheet.get('compressor_data'))
    const oilData = parseJsonField(sheet.get('oil_removal_data'))

    const compSet = new Set([1, 2])
    Object.keys(compData).forEach((key) => {
      const mm = key.match(/\d+$/)
      if (mm) {
        const num = parseInt(mm[0], 10)
        if (!isNaN(num) && num >= 1 && num <= 100) compSet.add(num)
      }
    })

    const infSet = new Set([1, 2, 3])
    Object.keys(infData).forEach((key) => {
      const mm = key.match(/^out(\d+)(Morning|Afternoon)?$/)
      if (mm) {
        const num = parseInt(mm[1], 10)
        if (!isNaN(num) && num >= 1 && num <= 100) infSet.add(num)
      }
    })

    const extraction = []
    if (Array.isArray(extData)) {
      extData.forEach((r) => {
        let autopump = r.autopump || ''
        if (!autopump && r.autopump_condition) {
          autopump =
            r.autopump_condition === 'Outros' && r.autopump_condition_other
              ? 'Outros — ' + r.autopump_condition_other
              : r.autopump_condition
        }
        extraction.push({
          well: String(r.well || '—'),
          morning: String(r.morning === undefined || r.morning === null ? '' : r.morning),
          afternoon: String(r.afternoon === undefined || r.afternoon === null ? '' : r.afternoon),
          pump: String(r.pump === undefined || r.pump === null ? '' : r.pump),
          autopump: String(autopump === undefined || autopump === null ? '' : autopump),
        })
      })
    }

    const num = sheet.getInt('number')
    return {
      operatorName: String(operatorName || ''),
      date: sheet.getString('date') ? sheet.getString('date').slice(0, 10) : '',
      area: sheet.getString('area'),
      weather: sheet.getString('weather') || 'Ensolarado',
      pluviometer: String(sheet.getFloat('pluviometer') || 0),
      morningTime: sheet.getString('morning_time') || fallbackMorning || '',
      afternoonTime: sheet.getString('afternoon_time') || fallbackAfternoon || '',
      infMorningTime: sheet.getString('infiltration_morning_time') || '',
      infAfternoonTime: sheet.getString('infiltration_afternoon_time') || '',
      extraction: extraction,
      infData: infData,
      infExits: Array.from(infSet).sort((a, b) => a - b),
      compData: compData,
      compIndices: Array.from(compSet).sort((a, b) => a - b),
      nutrientDone: sheet.getBool('nutrient_done'),
      nutrientMapKg: String(sheet.getFloat('nutrient_map_kg') || 0),
      nutrientUreiaKg: String(sheet.getFloat('nutrient_ureia_kg') || 0),
      oilData: oilData,
      wasteLiquid: sheet.getString('waste_liquid_qty') || '—',
      wasteSolid: sheet.getString('waste_solid_qty') || '—',
      env5s: sheet.getBool('env_5s_check'),
      envChecklist: sheet.getBool('env_checklist_monthly'),
      observations: sheet.getString('observations') || '—',
      sheetNumber: num > 0 ? String(num).padStart(2, '0') : '—',
    }
  }

  // ---- geração das linhas da planilha ----
  const EXPORT_TITLE = 'Controle Operacional Diário de Remediação'

  // estilos: 0 normal, 1 título, 2 label, 3 valor, 4 head, 5 centro, 6 direita, 7 seção, 8 obs, 9 centro bold
  const buildRowsXml = (m, width) => {
    const rows = []
    const merges = []
    let r = 0

    const txt = (v, s) => ({ v: String(v === undefined || v === null ? '' : v), s: s })
    const push = (cells, h) => {
      r++
      rows.push({ cells: cells, h: h })
    }
    const span = (start, count, row) => {
      if (count > 1) merges.push(colRef(start) + row + ':' + colRef(start + count - 1) + row)
    }
    const section = (label) => {
      push([txt(label, 7)], 20)
      span(0, width, r)
    }

    // título (logo flutua sobre esta área via drawing)
    push([txt(EXPORT_TITLE, 1)], 30)
    span(0, width, r)
    push([txt('Grupo EPA — Engenharia de Proteção Ambiental', 8)], 16)
    span(0, width, r)
    push([txt('Planilha Nº ' + m.sheetNumber, 2), txt(m.date, 3)])
    push([txt('Técnico / Responsável', 2), txt(m.operatorName, 3)])
    span(1, Math.max(1, width - 1), r)
    push([txt('Área', 2), txt(m.area, 3)])
    span(1, Math.max(1, width - 1), r)
    push([txt('Data', 2), txt(m.date, 3)])
    span(1, Math.max(1, width - 1), r)
    push([txt('Clima', 2), txt(m.weather, 3)])
    span(1, Math.max(1, width - 1), r)
    push([txt('Pluviômetro (mm)', 2), txt(m.pluviometer, 5)])
    span(1, Math.max(1, width - 1), r)

    // 1. Extração
    section('1. EXTRAÇÃO / VOLUME BOMBEADO')
    push([
      txt('Poço de Remediação', 4),
      txt('Hidrômetro (Manhã)' + (m.morningTime ? ' — ' + m.morningTime : ''), 4),
      txt('Hidrômetro (Tarde)' + (m.afternoonTime ? ' — ' + m.afternoonTime : ''), 4),
      txt('Altura da bomba (m)', 4),
      txt('Saída Autopump (500mL)*', 4),
    ])
    if (m.extraction.length > 0) {
      for (let i = 0; i < m.extraction.length; i++) {
        const row = m.extraction[i]
        push([
          txt(row.well, 9),
          txt(row.morning, 6),
          txt(row.afternoon, 6),
          txt(row.pump, 5),
          txt(row.autopump, 5),
        ])
      }
    } else {
      push([txt('Nenhum poço registrado', 8)], 18)
      span(0, width, r)
    }

    // 2. Infiltração
    section('2. INFILTRAÇÃO / VOLUME INFILTRADO')
    push([
      txt('Hidrômetro', 4),
      txt('Manhã' + (m.infMorningTime ? ' — ' + m.infMorningTime : ''), 4),
      txt('Tarde' + (m.infAfternoonTime ? ' — ' + m.infAfternoonTime : ''), 4),
    ])
    span(1, 2, r)
    push([
      txt('Geral', 2),
      txt(m.infData.geralMorning || '', 6),
      txt(m.infData.geralAfternoon || '', 6),
    ])
    for (let i = 0; i < m.infExits.length; i++) {
      const n = m.infExits[i]
      push([
        txt('Saída ' + String(n).padStart(2, '0'), 2),
        txt(m.infData['out' + n + 'Morning'] || '', 6),
        txt(m.infData['out' + n + 'Afternoon'] || '', 6),
      ])
    }
    push([
      txt('Pressão da Bomba (Infiltração)', 2),
      txt(m.infData.bombaInfiltracao || '', 5),
      txt('Pressão da Bomba — Geral', 2),
      txt(m.infData.bombaGeral || '', 5),
    ])

    // 3. Nutrientes
    section('3. DOSAGEM DE NUTRIENTES')
    push([
      txt('Realizada (S/N)', 4),
      txt('Quantidade MAP (Kg)', 4),
      txt('Quantidade Ureia (Kg)', 4),
    ])
    push([
      txt(m.nutrientDone ? 'Sim' : 'Não', 9),
      txt(m.nutrientMapKg, 9),
      txt(m.nutrientUreiaKg, 9),
    ])

    // 4. Compressores
    section('4. COMPRESSORES')
    push([
      txt('PARÂMETROS', 4),
      ...m.compIndices.map((cc) => txt('COMPRESSOR ' + String(cc).padStart(2, '0'), 4)),
    ])
    const compParamSpecs = [
      { label: 'Horímetro (hr)', prefix: 'horimetro', fallbackPrefix: '' },
      { label: 'Pressão (bar)', prefix: 'pressao', fallbackPrefix: 'pressure' },
      { label: 'Drenagem de água (mL)', prefix: 'drenagem', fallbackPrefix: '' },
      { label: 'Tempo Desligado', prefix: 'tempoDesligado', fallbackPrefix: '' },
      { label: 'Troca do filtro de ar', prefix: 'filtroAr', fallbackPrefix: '' },
      { label: 'Nível de óleo', prefix: 'nivelOleo', fallbackPrefix: '' },
      { label: 'Troca de óleo e filtro (a cada 1000hrs)', prefix: 'trocaOleo', fallbackPrefix: '' },
    ]
    for (let s = 0; s < compParamSpecs.length; s++) {
      const spec = compParamSpecs[s]
      push([
        txt(spec.label, 2),
        ...m.compIndices.map((cc) =>
          txt(
            m.compData[spec.prefix + cc] ||
              (spec.fallbackPrefix ? m.compData[spec.fallbackPrefix + cc] : '') ||
              '',
            5,
          ),
        ),
      ])
    }
    push([
      txt('Pressão da Linha de Ar', 2),
      ...m.compIndices.map((cc) => txt(m.compData['linhaAr' + cc] || '', 9)),
    ])

    // 5. Remoção de óleo
    section('5. REMOÇÃO DE ÓLEO')
    const oilTags = ['01', '02']
    for (let t = 0; t < oilTags.length; t++) {
      const tag = oilTags[t]
      const idx = tag === '01' ? 1 : 2
      push([txt('Caixa Separadora (SAO ' + tag + ')', 2)], 18)
      span(0, width, r)
      push([
        txt('Volume de óleo removido (mL)', 2),
        txt(m.oilData['sao' + idx + 'Volume'] || '', 5),
        txt('Data da última limpeza', 2),
        txt(m.oilData['sao' + idx + 'DataLimpeza'] || m.oilData['sao' + idx + 'Date'] || '', 9),
      ])
    }

    // 6. Resíduos
    section('6. RESÍDUOS SÓLIDOS E LÍQUIDOS')
    push([
      txt('TAMBORES PARA RETIRADA (QNTD) — Líquido', 4),
      txt('TAMBORES PARA RETIRADA (QNTD) — Sólido', 4),
    ])
    span(0, 2, r)
    if (width > 2) span(2, width - 2, r)
    push([txt(m.wasteLiquid, 9), txt(m.wasteSolid, 9)])

    // 7. Controles ambientais
    section('7. CONTROLES AMBIENTAIS E 5S')
    push([
      txt('5S (S/N)', 2),
      txt(m.env5s ? 'Sim' : 'Não', 9),
      txt('CHECKLIST MENSAL (S/N)', 2),
      txt(m.envChecklist ? 'Sim' : 'Não', 9),
    ])

    // 8. Observações
    section('8. OBSERVAÇÕES E MANUTENÇÕES')
    push([txt(m.observations, 3)], 34)
    span(0, width, r)

    push([txt('Grupo EPA — Controle Operacional Diário de Remediação', 8)], 16)
    span(0, width, r)

    // serializa
    let out = ''
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const rn = i + 1
      const ht = row.h ? ' ht="' + row.h + '" customHeight="1"' : ''
      let cells = ''
      for (let ci = 0; ci < row.cells.length; ci++) {
        const cell = row.cells[ci]
        if (!cell) continue
        const ref = colRef(ci) + rn
        const sAttr = cell.s != null ? ' s="' + cell.s + '"' : ''
        if (typeof cell.v === 'number' && isFinite(cell.v)) {
          cells += '<c r="' + ref + '"' + sAttr + '><v>' + cell.v + '</v></c>'
        } else {
          cells +=
            '<c r="' +
            ref +
            '"' +
            sAttr +
            ' t="inlineStr"><is><t xml:space="preserve">' +
            escXml(cell.v) +
            '</t></is></c>'
        }
      }
      out += '<row r="' + rn + '"' + ht + '>' + cells + '</row>'
    }
    return { rowsXml: out, merges: merges }
  }

  // ---- rota (corpo) ----
  const auth = c.auth
  const t = new Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function utf8Bytes(str) {
  // $security.strToBytes codifica UTF-8 sem depender de TextEncoder
  return $security.strToBytes(String(str))
}

function concatBytes(parts) {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

/** monta um ZIP (armazenado, sem compressão) com as entradas informadas */
function zipStored(entries) {
  const parts = []
  const central = []
  let offset = 0
  for (const e of entries) {
    const nameB = utf8Bytes(e.name)
    const crc = crc32(e.data)
    const local = new Uint8Array(30 + nameB.length)
    const dv = new DataView(local.buffer)
    dv.setUint32(0, 0x04034b50, true)
    dv.setUint16(4, 20, true)
    dv.setUint16(6, 0x0800, true) // UTF-8
    dv.setUint16(8, 0, true) // stored
    dv.setUint32(14, crc, true)
    dv.setUint32(18, e.data.length, true)
    dv.setUint32(22, e.data.length, true)
    dv.setUint16(26, nameB.length, true)
    local.set(nameB, 30)
    parts.push(local, e.data)

    const cen = new Uint8Array(46 + nameB.length)
    const cdv = new DataView(cen.buffer)
    cdv.setUint32(0, 0x02014b50, true)
    cdv.setUint16(4, 20, true)
    cdv.setUint16(6, 20, true)
    cdv.setUint16(8, 0x0800, true)
    cdv.setUint32(16, crc, true)
    cdv.setUint32(20, e.data.length, true)
    cdv.setUint32(24, e.data.length, true)
    cdv.setUint16(28, nameB.length, true)
    cdv.setUint32(42, offset, true)
    cen.set(nameB, 46)
    central.push(cen)
    offset += local.length + e.data.length
  }
  const cdSize = central.reduce((acc, c) => acc + c.length, 0)
  const eocd = new Uint8Array(22)
  const edv = new DataView(eocd.buffer)
  edv.setUint32(0, 0x06054b50, true)
  edv.setUint16(8, entries.length, true)
  edv.setUint16(10, entries.length, true)
  edv.setUint32(12, cdSize, true)
  edv.setUint32(16, offset, true)
  return concatBytes([...parts, ...central, eocd])
}

function colRef(i) {
  let s = ''
  let n = i
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  }
  return s
}

function escXml(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// ---------- leitura da logo (PNG em base64) ----------

function base64ToBytes(b64) {
  const bin = $security.base64Decode(String(b64 || ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ---------- estilos (cellXfs) — paleta neutra ----------

// 0 normal | 1 título | 2 label | 3 valor-texto | 4 cabeçalho | 5 centro |
// 6 direita | 7 seção (invertido) | 8 obs itálico | 9 centro bold
const XLSX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="8">
  <font><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="16"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF000000"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FF3F3F3F"/><name val="Calibri"/></font>
  <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  <font><sz val="9"/><color rgb="FF595959"/></font>
  <font><i/><sz val="9"/><color rgb="FF595959"/></font>
</fonts>
<fills count="4">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFAFAFA"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border>
    <left style="thin"><color rgb="FF595959"/></left>
    <right style="thin"><color rgb="FF595959"/></right>
    <top style="thin"><color rgb="FF595959"/></top>
    <bottom style="thin"><color rgb="FF595959"/></bottom>
    <diagonal/>
  </border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  <xf numFmtId="0" fontId="5" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
</styleSheet>`

function drawingXml() {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ` +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<xdr:oneCellAnchor>` +
    `<xdr:from><xdr:col>0</xdr:col><xdr:colOff>38100</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from>` +
    `<xdr:ext cx="1905000" cy="546100"/>` +
    `<xdr:pic>` +
    `<xdr:nvPicPr><xdr:cNvPr id="2" name="Logo Grupo EPA" descr="Grupo EPA"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
    `</xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`
  )
}

// ---------- construção do modelo a partir do registro ----------

function parseJsonField(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v
  if (typeof v === 'string' && v.trim() !== '') {
    try {
      const parsed = JSON.parse(v)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch (_) {}
  }
  return {}
}

function buildModel(sheet, operatorName) {
  const extData = sheet.get('extraction_data') || []
  let fallbackMorning = ''
  let fallbackAfternoon = ''
  if (Array.isArray(extData)) {
    for (let i = 0; i < extData.length; i++) {
      if (!fallbackMorning && extData[i].morning_time) fallbackMorning = extData[i].morning_time
      if (!fallbackAfternoon && extData[i].afternoon_time)
        fallbackAfternoon = extData[i].afternoon_time
    }
  }

  const infData = parseJsonField(sheet.get('infiltration_data'))
  const compData = parseJsonField(sheet.get('compressor_data'))
  const oilData = parseJsonField(sheet.get('oil_removal_data'))

  const compSet = new Set([1, 2])
  Object.keys(compData).forEach((key) => {
    const m = key.match(/\d+$/)
    if (m) {
      const num = parseInt(m[0], 10)
      if (!isNaN(num) && num >= 1 && num <= 100) compSet.add(num)
    }
  })

  const infSet = new Set([1, 2, 3])
  Object.keys(infData).forEach((key) => {
    const m = key.match(/^out(\d+)(Morning|Afternoon)?$/)
    if (m) {
      const num = parseInt(m[1], 10)
      if (!isNaN(num) && num >= 1 && num <= 100) infSet.add(num)
    }
  })

  const extraction = []
  if (Array.isArray(extData)) {
    extData.forEach((r) => {
      let autopump = r.autopump || ''
      if (!autopump && r.autopump_condition) {
        autopump =
          r.autopump_condition === 'Outros' && r.autopump_condition_other
            ? 'Outros — ' + r.autopump_condition_other
            : r.autopump_condition
      }
      extraction.push({
        well: String(r.well || '—'),
        morning: String(r.morning === undefined || r.morning === null ? '' : r.morning),
        afternoon: String(r.afternoon === undefined || r.afternoon === null ? '' : r.afternoon),
        pump: String(r.pump === undefined || r.pump === null ? '' : r.pump),
        autopump: String(autopump === undefined || autopump === null ? '' : autopump),
      })
    })
  }

  const num = sheet.getInt('number')
  return {
    operatorName: String(operatorName || ''),
    date: sheet.getString('date') ? sheet.getString('date').slice(0, 10) : '',
    area: sheet.getString('area'),
    weather: sheet.getString('weather') || 'Ensolarado',
    pluviometer: String(sheet.getFloat('pluviometer') || 0),
    morningTime: sheet.getString('morning_time') || fallbackMorning || '',
    afternoonTime: sheet.getString('afternoon_time') || fallbackAfternoon || '',
    infMorningTime: sheet.getString('infiltration_morning_time') || '',
    infAfternoonTime: sheet.getString('infiltration_afternoon_time') || '',
    extraction: extraction,
    infData: infData,
    infExits: Array.from(infSet).sort((a, b) => a - b),
    compData: compData,
    compIndices: Array.from(compSet).sort((a, b) => a - b),
    nutrientDone: sheet.getBool('nutrient_done'),
    nutrientMapKg: String(sheet.getFloat('nutrient_map_kg') || 0),
    nutrientUreiaKg: String(sheet.getFloat('nutrient_ureia_kg') || 0),
    oilData: oilData,
    wasteLiquid: sheet.getString('waste_liquid_qty') || '—',
    wasteSolid: sheet.getString('waste_solid_qty') || '—',
    env5s: sheet.getBool('env_5s_check'),
    envChecklist: sheet.getBool('env_checklist_monthly'),
    observations: sheet.getString('observations') || '—',
    sheetNumber: num > 0 ? String(num).padStart(2, '0') : '—',
  }
}

// ---------- geração das linhas da planilha ----------

const EXPORT_TITLE = 'Controle Operacional Diário de Remediação'

// estilos: 0 normal, 1 título, 2 label, 3 valor, 4 head, 5 centro, 6 direita, 7 seção, 8 obs, 9 centro bold
function buildRowsXml(m, width) {
  const rows = []
  const merges = []
  let r = 0

  const txt = (v, s) => ({ v: String(v === undefined || v === null ? '' : v), s: s })
  const push = (cells, h) => {
    r++
    rows.push({ cells: cells, h: h })
  }
  const span = (start, count, row) => {
    if (count > 1) merges.push(colRef(start) + row + ':' + colRef(start + count - 1) + row)
  }
  const section = (label) => {
    push([txt(label, 7)], 20)
    span(0, width, r)
  }

  // título (logo flutua sobre esta área via drawing)
  push([txt(EXPORT_TITLE, 1)], 30)
  span(0, width, r)
  push([txt('Grupo EPA — Engenharia de Proteção Ambiental', 8)], 16)
  span(0, width, r)
  push([txt('Planilha Nº ' + m.sheetNumber, 2), txt(m.date, 3)])
  push([txt('Técnico / Responsável', 2), txt(m.operatorName, 3)])
  span(1, Math.max(1, width - 1), r)
  push([txt('Área', 2), txt(m.area, 3)])
  span(1, Math.max(1, width - 1), r)
  push([txt('Data', 2), txt(m.date, 3)])
  span(1, Math.max(1, width - 1), r)
  push([txt('Clima', 2), txt(m.weather, 3)])
  span(1, Math.max(1, width - 1), r)
  push([txt('Pluviômetro (mm)', 2), txt(m.pluviometer, 5)])
  span(1, Math.max(1, width - 1), r)

  // 1. Extração
  section('1. EXTRAÇÃO / VOLUME BOMBEADO')
  push([
    txt('Poço de Remediação', 4),
    txt('Hidrômetro (Manhã)' + (m.morningTime ? ' — ' + m.morningTime : ''), 4),
    txt('Hidrômetro (Tarde)' + (m.afternoonTime ? ' — ' + m.afternoonTime : ''), 4),
    txt('Altura da bomba (m)', 4),
    txt('Saída Autopump (500mL)*', 4),
  ])
  if (m.extraction.length > 0) {
    for (let i = 0; i < m.extraction.length; i++) {
      const row = m.extraction[i]
      push([
        txt(row.well, 9),
        txt(row.morning, 6),
        txt(row.afternoon, 6),
        txt(row.pump, 5),
        txt(row.autopump, 5),
      ])
    }
  } else {
    push([txt('Nenhum poço registrado', 8)], 18)
    span(0, width, r)
  }

  // 2. Infiltração
  section('2. INFILTRAÇÃO / VOLUME INFILTRADO')
  push([
    txt('Hidrômetro', 4),
    txt('Manhã' + (m.infMorningTime ? ' — ' + m.infMorningTime : ''), 4),
    txt('Tarde' + (m.infAfternoonTime ? ' — ' + m.infAfternoonTime : ''), 4),
  ])
  span(1, 2, r)
  push([
    txt('Geral', 2),
    txt(m.infData.geralMorning || '', 6),
    txt(m.infData.geralAfternoon || '', 6),
  ])
  for (let i = 0; i < m.infExits.length; i++) {
    const n = m.infExits[i]
    push([
      txt('Saída ' + String(n).padStart(2, '0'), 2),
      txt(m.infData['out' + n + 'Morning'] || '', 6),
      txt(m.infData['out' + n + 'Afternoon'] || '', 6),
    ])
  }
  push([
    txt('Pressão da Bomba (Infiltração)', 2),
    txt(m.infData.bombaInfiltracao || '', 5),
    txt('Pressão da Bomba — Geral', 2),
    txt(m.infData.bombaGeral || '', 5),
  ])

  // 3. Nutrientes
  section('3. DOSAGEM DE NUTRIENTES')
  push([txt('Realizada (S/N)', 4), txt('Quantidade MAP (Kg)', 4), txt('Quantidade Ureia (Kg)', 4)])
  push([txt(m.nutrientDone ? 'Sim' : 'Não', 9), txt(m.nutrientMapKg, 9), txt(m.nutrientUreiaKg, 9)])

  // 4. Compressores
  section('4. COMPRESSORES')
  push([
    txt('PARÂMETROS', 4),
    ...m.compIndices.map((c) => txt('COMPRESSOR ' + String(c).padStart(2, '0'), 4)),
  ])
  const compParamSpecs = [
    { label: 'Horímetro (hr)', prefix: 'horimetro', fallbackPrefix: '' },
    { label: 'Pressão (bar)', prefix: 'pressao', fallbackPrefix: 'pressure' },
    { label: 'Drenagem de água (mL)', prefix: 'drenagem', fallbackPrefix: '' },
    { label: 'Tempo Desligado', prefix: 'tempoDesligado', fallbackPrefix: '' },
    { label: 'Troca do filtro de ar', prefix: 'filtroAr', fallbackPrefix: '' },
    { label: 'Nível de óleo', prefix: 'nivelOleo', fallbackPrefix: '' },
    { label: 'Troca de óleo e filtro (a cada 1000hrs)', prefix: 'trocaOleo', fallbackPrefix: '' },
  ]
  for (let s = 0; s < compParamSpecs.length; s++) {
    const spec = compParamSpecs[s]
    push([
      txt(spec.label, 2),
      ...m.compIndices.map((c) =>
        txt(
          m.compData[spec.prefix + c] ||
            (spec.fallbackPrefix ? m.compData[spec.fallbackPrefix + c] : '') ||
            '',
          5,
        ),
      ),
    ])
  }
  push([
    txt('Pressão da Linha de Ar', 2),
    ...m.compIndices.map((c) => txt(m.compData['linhaAr' + c] || '', 9)),
  ])

  // 5. Remoção de óleo
  section('5. REMOÇÃO DE ÓLEO')
  const oilTags = ['01', '02']
  for (let t = 0; t < oilTags.length; t++) {
    const tag = oilTags[t]
    const idx = tag === '01' ? 1 : 2
    push([txt('Caixa Separadora (SAO ' + tag + ')', 2)], 18)
    span(0, width, r)
    push([
      txt('Volume de óleo removido (mL)', 2),
      txt(m.oilData['sao' + idx + 'Volume'] || '', 5),
      txt('Data da última limpeza', 2),
      txt(m.oilData['sao' + idx + 'DataLimpeza'] || m.oilData['sao' + idx + 'Date'] || '', 9),
    ])
  }

  // 6. Resíduos
  section('6. RESÍDUOS SÓLIDOS E LÍQUIDOS')
  push([
    txt('TAMBORES PARA RETIRADA (QNTD) — Líquido', 4),
    txt('TAMBORES PARA RETIRADA (QNTD) — Sólido', 4),
  ])
  span(0, 2, r)
  if (width > 2) span(2, width - 2, r)
  push([txt(m.wasteLiquid, 9), txt(m.wasteSolid, 9)])

  // 7. Controles ambientais
  section('7. CONTROLES AMBIENTAIS E 5S')
  push([
    txt('5S (S/N)', 2),
    txt(m.env5s ? 'Sim' : 'Não', 9),
    txt('CHECKLIST MENSAL (S/N)', 2),
    txt(m.envChecklist ? 'Sim' : 'Não', 9),
  ])

  // 8. Observações
  section('8. OBSERVAÇÕES E MANUTENÇÕES')
  push([txt(m.observations, 3)], 34)
  span(0, width, r)

  push([txt('Grupo EPA — Controle Operacional Diário de Remediação', 8)], 16)
  span(0, width, r)

  // serializa
  let out = ''
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const rn = i + 1
    const ht = row.h ? ' ht="' + row.h + '" customHeight="1"' : ''
    let cells = ''
    for (let ci = 0; ci < row.cells.length; ci++) {
      const cell = row.cells[ci]
      if (!cell) continue
      const ref = colRef(ci) + rn
      const sAttr = cell.s != null ? ' s="' + cell.s + '"' : ''
      if (typeof cell.v === 'number' && isFinite(cell.v)) {
        cells += '<c r="' + ref + '"' + sAttr + '><v>' + cell.v + '</v></c>'
      } else {
        cells +=
          '<c r="' +
          ref +
          '"' +
          sAttr +
          ' t="inlineStr"><is><t xml:space="preserve">' +
          escXml(cell.v) +
          '</t></is></c>'
      }
    }
    out += '<row r="' + rn + '"' + ht + '>' + cells + '</row>'
  }
  return { rowsXml: out, merges: merges }
}

// ---------- rota ----------

routerAdd('GET', '/backend/v1/epa/export/field/{id}', (c) => {
  const auth = c.auth
  if (!auth) {
    return c.json(401, { error: 'Não autenticado' })
  }
  const role = auth.getString('role')
  if (role !== 'admin') {
    return c.json(403, { error: 'Exportação de planilha permitida apenas para Administradores' })
  }

  const id = c.request.pathValue('id')
  const sheet = $app.findRecordById('field_spreadsheets', id)

  let operatorName = ''
  try {
    const operator = $app.findRecordById('users', sheet.getString('operator'))
    operatorName = operator.getString('name')
  } catch (_) {
    operatorName = ''
  }

  const m = buildModel(sheet, operatorName)
  const width = Math.max(5, 1 + m.compIndices.length)
  const colWidths = []
  for (let i = 0; i < width; i++) colWidths.push(i === 0 ? 30 : 17)
  const built = buildRowsXml(m, width)

  const mergesXml = built.merges.length
    ? '<mergeCells count="' +
      built.merges.length +
      '">' +
      built.merges.map((mv) => '<mergeCell ref="' + mv + '"/>').join('') +
      '</mergeCells>'
    : ''

  const maxRow = 400
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<dimension ref="A1:${colRef(width - 1)}${maxRow}"/>` +
    `<sheetViews><sheetView workbookViewId="0" showGridLines="false"/></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('')}</cols>` +
    `<sheetData>${built.rowsXml}</sheetData>` +
    mergesXml +
    `<pageMargins left="0.39" right="0.39" top="0.55" bottom="0.55" header="0.3" footer="0.3"/>` +
    `<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>` +
    `<drawing r:id="rId1"/>` +
    `</worksheet>`

  // logo institucional (PNG base64 embutido no pacote)
  let logoBytes = null
  try {
    logoBytes = base64ToBytes(EPA_LOGO_BASE64)
  } catch (_) {
    logoBytes = null
  }
  const hasLogo = !!logoBytes && logoBytes.length > 0

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    (hasLogo ? `<Default Extension="png" ContentType="image/png"/>` : '') +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    (hasLogo
      ? `<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`
      : '') +
    `</Types>`

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Planilha de Campo" sheetId="1" r:id="rId1"/></sheets>` +
    `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'Planilha de Campo'!$1:$1</definedName></definedNames>` +
    `</workbook>`

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`

  const entries = [
    { name: '[Content_Types].xml', data: utf8Bytes(contentTypes) },
    { name: '_rels/.rels', data: utf8Bytes(rootRels) },
    { name: 'xl/workbook.xml', data: utf8Bytes(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: utf8Bytes(workbookRels) },
    { name: 'xl/styles.xml', data: utf8Bytes(XLSX_STYLES_XML) },
    { name: 'xl/worksheets/sheet1.xml', data: utf8Bytes(sheetXml) },
  ]
  if (hasLogo) {
    entries.push(
      {
        name: 'xl/worksheets/_rels/sheet1.xml.rels',
        data: utf8Bytes(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>` +
            `</Relationships>`,
        ),
      },
      { name: 'xl/drawings/drawing1.xml', data: utf8Bytes(drawingXml()) },
      {
        name: 'xl/drawings/_rels/drawing1.xml.rels',
        data: utf8Bytes(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>` +
            `</Relationships>`,
        ),
      },
      { name: 'xl/media/image1.png', data: logoBytes },
    )
  }

  const zipBytes = zipStored(entries)
  let zipStr = ''
  for (let i = 0; i < zipBytes.length; i++) zipStr += String.fromCharCode(zipBytes[i])
  const b64 = $security.base64Encode(zipStr)

  const dateStr = m.date || 'sem-data'
  c.response()
    .header()
    .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  c.response()
    .header()
    .set('Content-Disposition', `attachment; filename="Planilha-Campo-EPA-${dateStr}.xlsx"`)
  return c.json(200, { data: b64 })
})
