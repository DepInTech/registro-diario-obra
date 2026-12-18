/// <reference path="../pb_data/types.d.ts" />

// PDF do RDO (modelo oficial EPA).
// IMPORTANTE (JSVM PocketBase): declarações top-level referenciadas dentro de
// callbacks causam "Hook scoping error" — toda lógica auxiliar vive INLINE
// dentro do corpo do callback da rota.
// IMPORTANTE (URLs): o HTML é aberto num popup (about:blank) — URLs RELATIVAS
// como "/api/files/..." NÃO resolvem lá. A URL base usada é a da requisição
// (origem do PocketBase, servida ao navegador) e o token é opcional: os arquivos
// de foto NÃO são "protected files". Se um dia passarem a ser, o token resolve.
routerAdd('GET', '/backend/v1/epa/export/rdo/{id}', (e) => {
  const auth = e.auth
  if (!auth) {
    return e.json(401, { error: 'Não autenticado' })
  }
  const role = auth.getString('role')
  if (role !== 'admin') {
    return e.json(403, { error: 'Exportação permitida apenas para Administradores' })
  }

  const id = e.request.pathValue('id')

  // Resolve a URL absoluta de um arquivo do PocketBase acessível pelo navegador.
  // INLINE de propósito (regra JSVM): nenhuma função top-level é referenciada aqui.
  const fileUrlFor = (collection, recordId, filename, fileToken) => {
    if (!collection || !recordId || !filename) return ''
    let base = ''
    try {
      base = ($os.getenv('PB_INSTANCE_URL') || '').replace(/\/+$/, '')
    } catch (_) {
      base = ''
    }
    if (!base) {
      // Sem PB_INSTANCE_URL: cai para a origem da requisição atual.
      try {
        base = e.request.url.origin()
      } catch (_) {
        base = ''
      }
    }
    if (!base) {
      return (
        '/api/files/' +
        encodeURIComponent(collection) +
        '/' +
        encodeURIComponent(recordId) +
        '/' +
        encodeURIComponent(filename)
      )
    }
    const url =
      base +
      '/api/files/' +
      encodeURIComponent(collection) +
      '/' +
      encodeURIComponent(recordId) +
      '/' +
      encodeURIComponent(filename)
    return fileToken ? url + '?token=' + encodeURIComponent(fileToken) : url
  }

  // Busca do RDO: 1º passo por id real; se não achar (404/no rows — caso dos
  // RDOs antigos nº 1, 2 e 3, criados com id provisório "rdo_rdo_<timestamp>"
  // que ficou igual ao client_token), 2º passo por client_token = id recebido
  // na rota. Nada é alterado nos registros: apenas a busca passa a reconhecer
  // o provisório. Se nenhum dos dois achar, responde 404 (sem PDF vazio).
  let rdo = null
  try {
    rdo = $app.findRecordById('reports_rdo', id)
  } catch (_) {
    try {
      rdo = $app.findFirstRecordByFilter('reports_rdo', `client_token = "${id}"`)
    } catch (_fallback) {
      return e.json(404, { error: 'RDO não encontrado' })
    }
  }
  // Id REAL do registro (diferente do provisório recebido na rota quando o
  // fallback acima atuou) — poços e fotos são vinculados por esse id.
  const rdoId = rdo.id
  const project = $app.findRecordById('projects', rdo.getString('project'))
  // Localidade: preferir a do próprio RDO (dropdown São Luís / Alto Alegre do Pindaré);
  // cai para a do projeto apenas se o RDO não tiver location preenchida.
  const loc = rdo.getString('location') || project.getString('location')
  const client = $app.findRecordById('clients', project.getString('client'))
  const contract = $app.findRecordById('contracts', project.getString('contract'))
  const company = $app.findRecordById('companies', project.getString('company'))
  const performer = $app.findRecordById('users', rdo.getString('performed_by'))
  let supervisorName = 'Marina Santos'
  if (rdo.getString('supervised_by')) {
    try {
      const sup = $app.findRecordById('users', rdo.getString('supervised_by'))
      supervisorName = sup.getString('name')
    } catch (_) {}
  }

  // Wells: apenas os poços cadastrados/associados ao RDO (pelo id REAL do
  // registro, não pelo identificador provisório recebido na rota).
  // Regra: se não houver poços, a tabela não deve ser renderizada no PDF.
  let wells = $app.findRecordsByFilter('report_wells', `report = "${rdoId}"`, 'created')
  let wellsList = []
  if (wells && wells.length > 0) {
    wellsList = wells.map((w) => ({
      well_id: w.getString('well_id') || '',
      depth: w.getFloat('depth') ? w.getFloat('depth') + ' m' : '',
      completion_date: w.getString('completion_date')
        ? w.getString('completion_date').slice(0, 10)
        : '',
      diameter: w.getString('diameter') || '',
    }))
  }

  const wellsPage1 = wellsList.slice(0, 25)
  const wellsPage2 = wellsList.slice(25)

  const renderWellsRows = (list) =>
    list
      .map(
        (w) => `<tr>
    <td style="text-align:center;font-weight:bold;">${w.well_id || ''}</td>
    <td style="text-align:center;">${w.depth || ''}</td>
    <td style="text-align:center;">${w.completion_date || ''}</td>
    <td style="text-align:center;">${w.diameter || ''}</td>
  </tr>`,
      )
      .join('')

  // Logo oficial EPA — CADEIA DE PRIORIDADE com validação de assinatura PNG
  // (bytes começam com iVBORw0KGgo) em cada camada. O objetivo é que o PDF do
  // servidor NUNCA dependa de shell nem de ação manual:
  //
  //   a) slot EPB (base64 injetado por scripts/generateLogoDataUri.mjs);
  //   b) bytes PERMANENTES no banco: system_settings key epa_logo_png_base64
  //      (o hook grava aqui no bootstrap da camada c — rede usada UMA vez);
  //   c) BOOTSTRAP AUTOMÁTICO: $http.send na URL pública estável do Supabase,
  //      valida magic bytes do PNG, converte para base64 e SALVA no registro
  //      da camada b;
  //   d) $os.readFile em múltiplos caminhos candidatos (barato; pode funcionar
  //      se o CWD do processo variar);
  //   e) somente se TODAS falharem: <span>Grupo EPA</span> (nunca <img src="">).
  let logoSrc = ''
  const EPB = [
    'iVBORw0KGgoAAAANSUhEUg==PLACEHOLDER_EP_LOGO_69A19_BASE64_INJECTED_BY_generateLogoDataUri.mjs',
  ].join('')
  if (EPB && EPB.indexOf('iVBORw0KGgo') === 0 && EPB.indexOf('PLACEHOLDER') === -1) {
    logoSrc = 'data:image/png;base64,' + EPB
    console.log('[export_rdo_pdf] logo do slot EPB (' + EPB.length + ' caracteres)')
  }

  // (b) bytes permanentes gravados no banco
  let settingRec = null
  if (!logoSrc) {
    try {
      const rec = $app.findFirstRecordByData('system_settings', 'key', 'epa_logo_png_base64')
      const stored = rec.getString('value')
      if (stored && stored.indexOf('iVBORw0KGgo') === 0) {
        logoSrc = 'data:image/png;base64,' + stored
        console.log(
          '[export_rdo_pdf] logo dos bytes do banco system_settings (' +
            stored.length +
            ' caracteres)',
        )
      }
      settingRec = rec
    } catch (_) {
      settingRec = null
    }
  }

  // (c) bootstrap automático: busca o PNG na URL pública estável, valida os
  // magic bytes e grava PERMANENTEMENTE no banco (rede usada uma única vez).
  if (!logoSrc) {
    const LOGO_URL =
      'https://dagtlwojkqyivnjgveda.supabase.co/storage/v1/object/public/message-attachments/9fd27c13-4b57-4495-a17d-d514629fc46c/logo-epa-d80db.png'
    try {
      const res = $http.send({ url: LOGO_URL, method: 'GET', timeout: 30 })
      if (res && res.statusCode === 200 && res.body && res.body.length > 8) {
        const raw = res.body
        const isPng =
          raw[0] === 0x89 &&
          raw[1] === 0x50 &&
          raw[2] === 0x4e &&
          raw[3] === 0x47 &&
          raw[4] === 0x0d &&
          raw[5] === 0x0a &&
          raw[6] === 0x1a &&
          raw[7] === 0x0a
        if (isPng) {
          const fetchedB64 = Buffer.from(raw).toString('base64')
          if (fetchedB64 && fetchedB64.indexOf('iVBORw0KGgo') === 0) {
            logoSrc = 'data:image/png;base64,' + fetchedB64
            try {
              if (settingRec) {
                settingRec.set('value', fetchedB64)
                $app.save(settingRec)
                console.log(
                  '[export_rdo_pdf] logo obtida da URL pública e gravada no banco (' +
                    fetchedB64.length +
                    ' caracteres)',
                )
              } else {
                let col
                try {
                  col = $app.findCollectionByNameOrId('system_settings')
                } catch (_noCol) {
                  col = null
                }
                if (col) {
                  const newRec = new Record(col)
                  newRec.set('key', 'epa_logo_png_base64')
                  newRec.set(
                    'description',
                    'Bytes base64 do PNG oficial da logo do Grupo EPA (bootstrap automático do hook export_rdo_pdf na 1ª exportação)',
                  )
                  newRec.set('value', fetchedB64)
                  $app.save(newRec)
                  settingRec = newRec
                  console.log(
                    '[export_rdo_pdf] logo obtida da URL pública e registro criado no banco (' +
                      fetchedB64.length +
                      ' caracteres)',
                  )
                }
              }
            } catch (saveErr) {
              console.warn(
                '[export_rdo_pdf] logo obtida da rede mas FALHOU ao gravar no banco (todas as exportações refarão o fetch): ' +
                  saveErr,
              )
            }
          } else {
            console.warn(
              '[export_rdo_pdf] bytes da URL pública não têm assinatura PNG em base64 — ignorados',
            )
          }
        } else {
          console.warn(
            '[export_rdo_pdf] resposta da URL pública não é PNG (magic bytes inválidos) — ignorada',
          )
        }
      } else {
        console.warn(
          '[export_rdo_pdf] fetch da logo na URL pública falhou (status ' +
            (res ? res.statusCode : 'n/d') +
            ')',
        )
      }
    } catch (fetchErr) {
      console.warn('[export_rdo_pdf] erro ao buscar logo na URL pública: ' + fetchErr)
    }
  }

  // (d) $os.readFile em múltiplos caminhos candidatos
  if (!logoSrc) {
    const logoCandidates = [
      'src/assets/logo-epa-69a19.png',
      'src/assets/logo-epa-e1bdb.png',
      'pocketbase/../src/assets/logo-epa-69a19.png',
      '../src/assets/logo-epa-69a19.png',
    ]
    for (let ci = 0; ci < logoCandidates.length && !logoSrc; ci++) {
      try {
        const logoFile = $os.readFile(logoCandidates[ci])
        if (logoFile && logoFile.length > 0) {
          const logoBytes = new Uint8Array(logoFile)
          const fileB64 = $security.base64Encode(logoBytes)
          if (fileB64 && fileB64.indexOf('iVBORw0KGgo') === 0) {
            logoSrc = 'data:image/png;base64,' + fileB64
            console.log('[export_rdo_pdf] logo lida do filesystem (' + logoCandidates[ci] + ')')
          }
        }
      } catch (_) {}
    }
  }

  if (!logoSrc) {
    console.warn(
      '[export_rdo_pdf] sem logo embutida nem asset no servidor — cabeçalho sai sem <img>',
    )
  }

  const dateStr = rdo.getString('report_date') ? rdo.getString('report_date').slice(0, 10) : '—'
  const rdoNumber = rdo.getInt('number')
  const rdoNumStr = `RDO ${String(rdoNumber).padStart(2, '0')} – ${loc || 'Açailândia - MA'}`
  const activityTitleVal =
    rdo.getString('activity_title')?.trim() || 'Tamponamento de poços – Açailândia - MA'

  // IMAGEM AÉREA FIXA POR LOCAL (modelo oficial EPA, mesma regra da tela):
  // São Luís → imagem aérea de São Luís; Alto Alegre do Pindaré → imagem do
  // KM 244. A fonte é SEMPRE um asset EMBUTIDO, nesta ordem:
  //   a) bytes base64 permanentes em system_settings (key epa_aerial_<slug>);
  //   b) $os.readFile dos PNGs oficiais de src/assets/ (barato; funciona
  //      quando o CWD inclui a árvore do projeto);
  //   c) sem fonte: bloco omitido (nunca <img> quebrado).
  // NUNCA fetch em rede e NUNCA caminho relativo no HTML — o PDF é aberto em
  // popup/about:blank e impresso offline. Fotos reais de campo (report_photos)
  // permanecem intocadas — este bloco é independente delas.
  let aerialSrc = ''
  let aerialCaption = ''
  const AERIAL_PNG_KEYS = {
    'São Luís': 'epa_aerial_sao_luis_png_base64',
    'Alto Alegre do Pindaré': 'epa_aerial_alto_alegre_png_base64',
  }
  const AERIAL_FILES = {
    'São Luís': [
      'src/assets/sao-luis-15679.png',
      '../src/assets/sao-luis-15679.png',
      './src/assets/sao-luis-15679.png',
    ],
    'Alto Alegre do Pindaré': [
      'src/assets/km-244-754ef.png',
      '../src/assets/km-244-754ef.png',
      './src/assets/km-244-754ef.png',
    ],
  }
  const aerialKeyOf = (rawLoc) => {
    const v = String(rawLoc || '')
    if (/s[ãa]o\s+lu[íi]s/i.test(v)) return 'São Luís'
    if (/alto\s+alegre/i.test(v)) return 'Alto Alegre do Pindaré'
    return ''
  }
  const aerialKey = aerialKeyOf(loc)
  if (aerialKey) {
    aerialCaption =
      aerialKey === 'São Luís'
        ? 'Figura 01 – Mapa de localização da área de interesse – São Luís.'
        : 'Figura 01 – Mapa de localização da área de interesse – KM 244, Alto Alegre do Pindaré.'

    // (a) bytes permanentes no banco
    const settingKey = AERIAL_PNG_KEYS[aerialKey]
    let aerialSettingRec = null
    try {
      const rec = $app.findFirstRecordByData('system_settings', 'key', settingKey)
      const stored = rec.getString('value')
      if (stored && stored.indexOf('iVBORw0KGgo') === 0) {
        aerialSrc = 'data:image/png;base64,' + stored
        console.log(
          '[export_rdo_pdf] imagem aérea (' +
            aerialKey +
            ') dos bytes do banco system_settings (' +
            stored.length +
            ' caracteres)',
        )
      }
      aerialSettingRec = rec
    } catch (_) {
      aerialSettingRec = null
    }

    // (b) $os.readFile dos PNGs oficiais — grava PERMANENTEMENTE no banco na
    // primeira leitura com sucesso (rede nunca usada para as imagens).
    if (!aerialSrc) {
      const candidates = AERIAL_FILES[aerialKey] || []
      for (let fi = 0; fi < candidates.length && !aerialSrc; fi++) {
        try {
          const file = $os.readFile(candidates[fi])
          if (file && file.length > 0) {
            const bytes = new Uint8Array(file)
            const isPng =
              bytes[0] === 0x89 &&
              bytes[1] === 0x50 &&
              bytes[2] === 0x4e &&
              bytes[3] === 0x47 &&
              bytes[4] === 0x0d &&
              bytes[5] === 0x0a &&
              bytes[6] === 0x1a &&
              bytes[7] === 0x0a
            if (isPng) {
              const fileB64 = $security.base64Encode(bytes)
              if (fileB64 && fileB64.indexOf('iVBORw0KGgo') === 0) {
                aerialSrc = 'data:image/png;base64,' + fileB64
                console.log(
                  '[export_rdo_pdf] imagem aérea (' +
                    aerialKey +
                    ') lida do filesystem (' +
                    candidates[fi] +
                    ')',
                )
                try {
                  if (aerialSettingRec) {
                    aerialSettingRec.set('value', fileB64)
                    $app.save(aerialSettingRec)
                    console.log(
                      '[export_rdo_pdf] imagem aérea (' + aerialKey + ') gravada no banco',
                    )
                  } else {
                    const settingsCol = $app.findCollectionByNameOrId('system_settings')
                    const newRec = new Record(settingsCol)
                    newRec.set('key', settingKey)
                    newRec.set(
                      'description',
                      'Bytes base64 da imagem aérea FIXA da localidade ' +
                        aerialKey +
                        ' (uso interno do hook export_rdo_pdf)',
                    )
                    newRec.set('value', fileB64)
                    $app.save(newRec)
                    console.log(
                      '[export_rdo_pdf] imagem aérea (' +
                        aerialKey +
                        ') criada no banco (' +
                        fileB64.length +
                        ' caracteres)',
                    )
                  }
                } catch (saveErr) {
                  console.warn(
                    '[export_rdo_pdf] imagem aérea lida mas FALHOU ao gravar no banco (todas as exportações refarão o readFile): ' +
                      saveErr,
                  )
                }
              }
            }
          }
        } catch (_) {}
      }
    }
    if (!aerialSrc) {
      console.warn(
        '[export_rdo_pdf] sem imagem aérea embutida nem asset no servidor para ' +
          aerialKey +
          ' — emitindo slot pendente para injeção pelo cliente',
      )
      // CAUSA RAIZ CORRIGIDA (v0.0.315): quando o servidor não tem os bytes
      // (slots system_settings epa_aerial_* vazios e $os.readFile sem a árvore
      // do projeto), o bloco NÃO é mais omitido — o PDF saía sem a figura.
      // O hook emite o src marcador __EPA_AERIAL_PENDING__ e o cliente
      // (Rdos.tsx handleExportPdf) o substitui, ANTES de abrir o popup de
      // impressão, pelo MESMO data URI embutido no bundle que a tela exibe
      // (mesma fonte, zero rede). A rota exige e.auth — só o app consome este
      // HTML, então a injeção acontece sempre que o marcador existe.
      aerialSrc = '__EPA_AERIAL_PENDING__'
    }
  }

  // AJUSTE VISUAL (regra da v0.0.313): a figura fixa deve aproveitar ao máximo
  // a área restante da Página 1. A moldura "abraça" a imagem (inline-block sem
  // altura fixa — sem faixa em branco interna) e a imagem usa max-width/max-
  // height com width/height auto: proporcional, sem distorção e sem corte.
  // Largura máx 175mm; altura máx 145mm SEM fotos de campo — COM fotos de
  // campo presentes mantém 78mm para não alterar a paginação do relatório.
  // Fotos do registro (lidas aqui — antes do sizing da figura fixa, que depende
  // da existência de fotos para escolher entre 78mm e 145mm).
  const photos = $app.findRecordsByFilter('report_photos', `report = "${rdoId}"`, 'order')
  const hasFieldPhotosForSizing = photos.length > 0
  const aerialMaxHeight = hasFieldPhotosForSizing ? '78mm' : '145mm'
  const aerialHtml = aerialSrc
    ? `
    <div style="margin-top:14px;text-align:center;break-inside:avoid;page-break-inside:avoid;">
      <p style="margin:0 0 8px 0;text-align:center;font-size:11px;font-weight:bold;color:#000;">${hasAerialPending ? aerialCaptionToken : aerialCaption}</p>
      <div style="display:inline-block;max-width:100%;text-align:center;border:1px solid #000;">
        <img src="${aerialSrc}" style="display:block;max-width:175mm;max-height:${aerialMaxHeight};width:auto;height:auto;margin:0 auto;" alt="${hasAerialPending ? aerialCaptionToken : aerialCaption}" />
      </div>
    </div>`
    : ''
  // Sinaliza ao cliente (Rdos.tsx) que a figura fixa precisa ser completada
  // com o data URI embutido no bundle (mesma imagem exibida na tela).
  const aerialCaptionToken = '__EPA_AERIAL_CAPTION__'

  // Cabeçalho Oficial Repetido no topo de cada página (Logo + Título + Metadados)
  const pageHeaderHtml = `
    <div class="rdo-page-header">
      <div class="logo-title-box">
        <div class="logo-cell">
          ${
            logoSrc
              ? `<img src="${logoSrc}" class="epa-logo-img" alt="Grupo EPA" />`
              : '<span class="epa-logo-fallback">Grupo EPA</span>'
          }
        </div>
        <div class="title-cell">
          Relatório Diário de Acompanhamento de Obras
        </div>
      </div>
      <table class="header-meta-table">
        <tr>
          <td style="width:50%;"><b>Cliente:</b> ${client.getString('name')}</td>
          <td style="width:50%;"><b>Local:</b> ${loc}</td>
        </tr>
        <tr>
          <td><b>Contrato:</b> ${contract.getString('code')}</td>
          <td><b>Projeto EPA:</b> ${project.getString('name')}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Empresa:</b> ${rdo.getString('empresa_executora') || company.getString('name') || 'EPA Engenharia de Proteção Ambiental'}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Realizado por:</b> ${performer.getString('name')}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Supervisionado por:</b> ${supervisorName}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Data:</b> ${dateStr}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Clima:</b> ${rdo.getString('weather') || 'Ensolarado'}</td>
        </tr>
      </table>
    </div>
  `

  const pageFooterHtml = `
    <div class="rdo-page-footer">
      <div class="footer-line"></div>
      <div class="footer-text">${rdoNumStr}</div>
    </div>
  `

  // POÇOS: função (não string pronta) — avalia pageHeaderHtml/pageFooterHtml
  // já declarados, evitando TDZ/ReferenceError.
  const wellsPagesHtmlOf = () => {
    if (wellsList.length === 0) return ''
    const wellsTablePage = (rowsHtml) => `
    <div class="rdo-page">
      ${pageHeaderHtml}
      <div class="rdo-page-content">
        <table class="wells-table">
          <thead>
            <tr>
              <th style="width:25%;">Identificação<br />do Poço</th>
              <th style="width:25%;">Profundidade</th>
              <th style="width:25%;">Data de<br />finalização</th>
              <th style="width:25%;">Diâmetro do<br />Poço (pol.)</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
      ${pageFooterHtml}
    </div>`
    return (
      wellsTablePage(renderWellsRows(wellsPage1)) +
      (wellsPage2.length > 0 ? wellsTablePage(renderWellsRows(wellsPage2)) : '')
    )
  }

  // Fotos dos serviços executados (já lidas acima, antes do sizing da figura
  // fixa). A foto de 'field_inspection' NÃO é mais renderizada (v0.0.314): a
  // figura de localização é exclusivamente a imagem aérea fixa por local
  // (aerialHtml). Nenhum registro é alterado.
  const generalPhotos = photos.filter((p) => p.getString('category') !== 'field_inspection')

  // Fotos em grade 2×2 — até 4 por página, ordem original, cada célula com
  // a imagem proporcional (object-fit: contain, sem corte/distorção) e legenda.
  // Fotos de rascunho ainda não sincronizadas (sem arquivo no servidor) NÃO
  // geram célula com ícone de imagem quebrada: são simplesmente omitidas.
  let photoPagesHtml = []
  if (generalPhotos.length > 0) {
    for (let pageStart = 0; pageStart < generalPhotos.length; pageStart += 4) {
      const pagePhotos = generalPhotos.slice(pageStart, pageStart + 4)
      const cells = pagePhotos
        .map((p, cellIdx) => {
          const photoNum = pageStart + cellIdx + 1
          const img = p.getString('image')
          const src = img ? fileUrlFor('report_photos', p.id, img) : ''
          const caption = `Foto ${String(photoNum).padStart(2, '0')} – ${p.getString('caption') || 'Registro fotográfico de campo'}`
          return `
              <div class="photo-cell">
                <div class="photo-cell-img">
                  ${src ? `<img src="${src}" alt="Foto ${photoNum}" />` : ''}
                </div>
                <div class="photo-cell-caption">${caption}</div>
              </div>`
        })
        .join('')
      const isFirst = pageStart === 0
      photoPagesHtml.push(`
        <div class="rdo-page">
          ${pageHeaderHtml}
          <div class="rdo-page-content">
            ${isFirst ? `<div style="font-size:11px;font-weight:normal;margin-bottom:8px;text-align:center;">As fotos 01 a ${String(generalPhotos.length).padStart(2, '0')} evidenciam os trabalhos executados.</div>` : ''}
            <div class="photo-grid">${cells}</div>
          </div>
          ${pageFooterHtml}
        </div>
      `)
    }
  }

  const html = `<!doctype html>
  <html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <title>${rdoNumStr}</title>
    <style>
      @page {
        size: A4 portrait;
        margin: 0;
      }
      * {
        box-sizing: border-box;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      html, body {
        margin: 0;
        padding: 0;
        background: #fff;
        color: #000000;
        font-family: Arial, "Helvetica Neue", Helvetica, sans-serif;
        font-size: 11px;
        line-height: 1.35;
      }

      /* Folha da página formatada em A4 com margens internas */
      .rdo-page {
        width: 210mm;
        min-height: 297mm;
        height: 297mm;
        padding: 14mm 15mm 14mm 15mm;
        margin: 0 auto;
        position: relative;
        background: #ffffff;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        page-break-after: always;
        break-after: page;
        box-sizing: border-box;
      }

      .rdo-page:last-child {
        page-break-after: auto;
        break-after: auto;
      }

      .rdo-page-header {
        width: 100%;
        margin-bottom: 8px;
      }

      /* Logo + Título no Topo */
      .logo-title-box {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        border: 1px solid #000000;
        padding: 6px 12px;
        margin-bottom: -1px;
        background: #ffffff;
      }
      .logo-cell {
        flex: 0 0 160px;
        display: flex;
        align-items: center;
        justify-content: flex-start;
      }
      .epa-logo-img {
        height: 44px;
        max-width: 155px;
        object-fit: contain;
        display: block;
      }
      .epa-logo-fallback {
        font-size: 13px;
        font-weight: bold;
        color: #000000;
      }
      .title-cell {
        flex: 1;
        text-align: center;
        font-size: 13px;
        font-weight: bold;
        color: #000000;
        padding-right: 20px;
        letter-spacing: 0.1px;
      }

      /* Tabela de Metadados / Cabeçalho */
      .header-meta-table {
        width: 100%;
        border-collapse: collapse;
        margin: 0;
      }
      .header-meta-table td {
        border: 1px solid #000000;
        padding: 4.5px 7px;
        font-size: 11px;
        color: #000000;
        vertical-align: middle;
      }
      .header-meta-table td b {
        font-weight: bold;
        color: #000000;
      }

      /* Conteúdo Principal da Página */
      .rdo-page-content {
        flex: 1;
        width: 100%;
        display: flex;
        flex-direction: column;
        justify-content: flex-start;
      }

      /* Faixas Oficiais EPA */
      .official-banner {
        border: 1px solid #000000;
        text-align: center;
        font-weight: bold;
        font-size: 11px;
        text-transform: uppercase;
        padding: 3.5px 6px;
        background: #ffffff;
        color: #000000;
        letter-spacing: 0.5px;
        margin-top: 10px;
      }
      .official-box {
        border: 1px solid #000000;
        border-top: none;
        padding: 6px 8px;
        min-height: 22px;
        font-size: 11px;
        color: #000000;
        background: #ffffff;
        line-height: 1.35;
      }

      /* Tabela de Poços */
      table.wells-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 6px;
      }
      table.wells-table th {
        background: #ffffff;
        color: #000000;
        border: 1px solid #000000;
        padding: 4.5px 6px;
        font-size: 10px;
        font-weight: bold;
        text-align: center;
        line-height: 1.2;
      }
      table.wells-table td {
        border: 1px solid #000000;
        padding: 3.5px 6px;
        font-size: 10px;
        color: #000000;
      }

      /* Fotos e Legendas — grade 2×2 (até 4 fotos por página).
         Altura FIXA por célula (mm): o motor de impressão não respeita
         flex/min-height para imagens, e é isso que fazia as fotos estourarem
         as margens da folha. O contêiner .photo-cell-img limita fisicamente
         a imagem; object-fit: contain mantém proporção, sem corte/distorção. */
      .photo-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
        width: 100%;
        margin-top: 10px;
      }
      .photo-cell {
        display: flex;
        flex-direction: column;
        border: 1px solid #000000;
        background: #ffffff;
        overflow: hidden;
        break-inside: avoid;
        page-break-inside: avoid;
      }
      .photo-cell-img {
        height: 72mm;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: #ffffff;
      }
      .photo-cell-img img {
        max-width: 100%;
        max-height: 100%;
        width: auto;
        height: auto;
        object-fit: contain;
        display: block;
        background: #ffffff;
      }
      .photo-cell-caption {
        border-top: 1px solid #000000;
        text-align: center;
        font-size: 10px;
        padding: 5px 8px;
        background: #ffffff;
        font-weight: bold;
        color: #000000;
      }

      /* Seções de Controle / Observações Técnicas */
      .control-section-item {
        margin-top: 8px;
      }
      .control-section-item:first-child {
        margin-top: 0;
      }

      /* Rodapé da Página */
      .rdo-page-footer {
        width: 100%;
        margin-top: auto;
        padding-top: 8px;
      }
      .footer-line {
        border-top: 1px solid #000000;
        width: 100%;
        margin-bottom: 5px;
      }
      .footer-text {
        font-size: 11px;
        font-weight: bold;
        color: #000000;
        text-align: left;
      }

      @media screen {
        body {
          background: #e2e8f0;
          padding: 20px 0;
        }
        .rdo-page {
          box-shadow: 0 4px 14px rgba(0,0,0,0.18);
          margin-bottom: 24px;
        }
      }
    </style>
  </head>
  <body>

    <!-- PÁGINA 1: ATIVIDADE E DESCRIÇÃO COM FIGURA -->
    <div class="rdo-page">
      ${pageHeaderHtml}
      <div class="rdo-page-content">
        <div class="official-banner" style="margin-top:0;">ATIVIDADE</div>
        <div class="official-box">${activityTitleVal}</div>

        <div class="official-banner">DESCRIÇÃO DA ATIVIDADE</div>
        <div class="official-box">
          <div style="white-space:pre-wrap;">${rdo.getString('activity_description') || 'No dia de hoje, a equipe da EPA Engenharia realizou atividades de tamponamento na área.'}</div>
          ${aerialHtml}
        </div>
      </div>
      ${pageFooterHtml}
    </div>

    <!-- TABELA DE POÇOS (DINÂMICA: OMITIDA SE NÃO HOUVER POÇOS) -->
    ${wellsPagesHtmlOf()}

    <!-- PÁGINAS FOTOGRÁFICAS -->
    ${photoPagesHtml.join('\n')}

    <!-- PÁGINA FINAL: CONTROLE OPERACIONAL / OBSERVAÇÕES -->
    <div class="rdo-page">
      ${pageHeaderHtml}
      <div class="rdo-page-content">
        <div class="control-section-item">
          <div class="official-banner" style="margin-top:0;">Tempo em deslocamento de máquinas e equipamentos</div>
          <div class="official-box">${rdo.getString('time_displacement') || 'N.A'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Tempo aguardando liberação (externa)</div>
          <div class="official-box">${rdo.getString('time_waiting') || 'N.A'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Interferências/Dificuldades</div>
          <div class="official-box">${rdo.getString('interferences') || 'Sem interferências ou dificuldades.'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Mudanças no Plano de Trabalho</div>
          <div class="official-box">${rdo.getString('plan_changes') || 'Sem mudanças no Plano de Trabalho.'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Acidentes/Incidentes</div>
          <div class="official-box">${rdo.getString('accidents') || 'Sem acidentes e/ou incidentes.'}</div>
        </div>

        <div style="display:flex;justify-content:space-between;margin-top:40px;gap:40px;">
          <div style="flex:1;text-align:center;border-top:1px solid #000;padding-top:6px;font-size:10px;">
            <b>${performer.getString('name')}</b><br />
            Realizado por
          </div>
          <div style="flex:1;text-align:center;border-top:1px solid #000;padding-top:6px;font-size:10px;">
            <b>${supervisorName}</b><br />
            Supervisionado por
          </div>
        </div>
      </div>
      ${pageFooterHtml}
    </div>

  </body>
  </html>`

  // CAUSA RAIZ CORRIGIDA (v0.0.315): quando o servidor não tem os bytes da
  // figura fixa (slots epa_aerial_* vazios e $os.readFile sem a árvore do
  // projeto), o HTML sai com o marcador __EPA_AERIAL_PENDING__ no src da
  // <img> — o cliente o substitui pelo MESMO data URI embutido no bundle que
  // a tela exibe, ANTES de abrir o popup de impressão. Sem este contrato, o
  // PDF era gerado silenciosamente sem a figura (v0.0.312–314 em produção).
  const hasPendingAerial = html.indexOf('__EPA_AERIAL_PENDING__') !== -1
  console.log(
    '[export_rdo_pdf] resposta: pending_aerial = ' +
      hasPendingAerial +
      ' — figura fixa ' +
      (hasPendingAerial ? 'pende injeção no cliente (bundle)' : 'embutida no servidor'),
  )
  return e.json(200, {
    html,
    pending_aerial: hasPendingAerial,
    aerial_caption: aerialCaption,
    aerial_caption_token: aerialCaptionToken,
  })
})
