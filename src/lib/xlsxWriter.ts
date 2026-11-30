/**
 * Gerador mínimo de XLSX (Open XML SpreadsheetML) sem dependências externas.
 * Produz um arquivo .xlsx verdadeiro (ZIP + XML) com estilos, mesclagens,
 * configuração de impressão e imagem opcional (logo institucional).
 */

export interface XlsxCell {
  v: string | number
  s?: number
}

export interface XlsxRow {
  cells: (XlsxCell | null)[]
  /** Altura da linha em pontos. */
  h?: number
}

export interface XlsxSheetSpec {
  name: string
  colWidths: number[]
  rows: XlsxRow[]
  merges: string[]
  /** Quantidade de linhas iniciais repetidas em cada página impressa. */
  printTitleRows?: number
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(b: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const TEXT_ENCODER: TextEncoder | null =
  typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

export function utf8Bytes(str: string): Uint8Array {
  if (TEXT_ENCODER) return TEXT_ENCODER.encode(str)
  const out: number[] = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const lo = str.charCodeAt(i + 1)
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00)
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

/** ZIP sem compressão (método "stored") — suficiente para planilhas e evita dependências. */
export function zipStored(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const nameB = utf8Bytes(e.name)
    const crc = crc32(e.data)
    const local = new Uint8Array(30 + nameB.length)
    const dv = new DataView(local.buffer)
    dv.setUint32(0, 0x04034b50, true)
    dv.setUint16(4, 20, true)
    dv.setUint16(6, 0x0800, true) // nomes UTF-8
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
  const total = offset + cdSize + 22
  const out = new Uint8Array(total)
  let pos = 0
  for (const p of [...parts, ...central, eocd]) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

export function escXml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function colLetter(i: number): string {
  let s = ''
  let n = i
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  }
  return s
}

function sheetXml(spec: XlsxSheetSpec, hasLogo: boolean): string {
  const colXml = spec.colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')
  const rowsXml = spec.rows
    .map((row, ri) => {
      const r = ri + 1
      const ht = row.h ? ` ht="${row.h}" customHeight="1"` : ''
      const cells = row.cells
        .map((cell, ci) => {
          if (!cell) return ''
          const ref = `${colLetter(ci)}${r}`
          if (typeof cell.v === 'number' && isFinite(cell.v)) {
            return `<c r="${ref}"${cell.s != null ? ` s="${cell.s}"` : ''}><v>${cell.v}</v></c>`
          }
          return `<c r="${ref}"${cell.s != null ? ` s="${cell.s}"` : ''} t="inlineStr"><is><t xml:space="preserve">${escXml(cell.v)}</t></is></c>`
        })
        .join('')
      return `<row r="${r}"${ht}>${cells}</row>`
    })
    .join('')
  const mergesXml = spec.merges.length
    ? `<mergeCells count="${spec.merges.length}">${spec.merges
        .map((m) => `<mergeCell ref="${m}"/>`)
        .join('')}</mergeCells>`
    : ''
  let maxCol = spec.colWidths.length
  let maxRow = spec.rows.length
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<dimension ref="A1:${colLetter(maxCol - 1)}${maxRow}"/>` +
    `<sheetViews><sheetView workbookViewId="0" showGridLines="false"/></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${colXml}</cols>` +
    `<sheetData>${rowsXml}</sheetData>` +
    mergesXml +
    `<pageMargins left="0.39" right="0.39" top="0.55" bottom="0.55" header="0.3" footer="0.3"/>` +
    `<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>` +
    (hasLogo ? `<drawing r:id="rId1"/>` : '') +
    `</worksheet>`
  )
}

function drawingXml(): string {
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

/**
 * Monta o pacote .xlsx completo. `stylesXml` deve conter um <styleSheet> válido;
 * `logoPng` (bytes de um PNG) é embutido sem alteração de aparência.
 */
export function buildXlsx(spec: XlsxSheetSpec, stylesXml: string, logoPng?: Uint8Array): Blob {
  const safeName = spec.name.replace(/[\\/*?:[\]]/g, ' ')
  const hasLogo = !!logoPng && logoPng.length > 0
  const titles =
    spec.printTitleRows && spec.printTitleRows > 0
      ? `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${escXml(
          safeName,
        )}'!$1:$${spec.printTitleRows}</definedName></definedNames>`
      : ''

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

  const workbook =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${escXml(safeName)}" sheetId="1" r:id="rId1"/></sheets>` +
    titles +
    `</workbook>`

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`

  const entries: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: utf8Bytes(contentTypes) },
    { name: '_rels/.rels', data: utf8Bytes(rootRels) },
    { name: 'xl/workbook.xml', data: utf8Bytes(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', data: utf8Bytes(workbookRels) },
    { name: 'xl/styles.xml', data: utf8Bytes(stylesXml) },
    { name: 'xl/worksheets/sheet1.xml', data: utf8Bytes(sheetXml(spec, hasLogo)) },
  ]
  if (hasLogo) {
    const sheetRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>` +
      `</Relationships>`
    const drawingRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>` +
      `</Relationships>`
    entries.push(
      { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: utf8Bytes(sheetRels) },
      { name: 'xl/drawings/drawing1.xml', data: utf8Bytes(drawingXml()) },
      { name: 'xl/drawings/_rels/drawing1.xml.rels', data: utf8Bytes(drawingRels) },
      { name: 'xl/media/image1.png', data: logoPng },
    )
  }
  return new Blob([zipStored(entries) as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}
