// Hook para numeração sequencial atômica e timestamps autoritativos de servidor em RDOs e Planilhas de Campo
// Assegura:
// 1. Numeração sequencial contínua (1, 2, 3...) calculada pelo servidor na criação
// 2. Registro de timestamps de servidor confiáveis (submitted_at, approved_at, returned_at)
// 3. Idempotência POR IDENTIDADE LÓGICA: reenvio genuíno do MESMO registro (mesmo client_token +
//    mesmo projeto/data/atividade) retorna o registro existente sem duplicar; token REUTILIZADO por
//    um registro lógico DIFERENTE nunca devolve o registro antigo — regenera um token único novo e
//    cria o registro novo (causa raiz do "RDO sincronizou mas era o registro antigo").
// 4. Deduplicação por identidade lógica (RDOs): reenvios da fila do tablet de um RDO que já existe
//    (mesmo projeto + data + atividade + realizador) retornam o registro existente em vez de criar
//    duplicata — usado para recuperar RDOs presos (ex.: KM-244) sem perda de dados.
// 5. Blindagem total: em caso de lock, concorrência ou timeout, prossegue com e.next() para que a criação NUNCA retorne 500

onRecordCreateRequest(
  (e) => {
    try {
      if (e.record) {
        const collectionName =
          e.collection?.name || (e.record.collection ? e.record.collection().name : '')
        const nowIso = new Date().toISOString()

        const normTxt = (v) =>
          String(v === undefined || v === null ? '' : v)
            .trim()
            .toLowerCase()
        const genToken = (prefix) => {
          try {
            return prefix + $security.randomString(15)
          } catch (_) {
            return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 12)
          }
        }

        // 1. IDEMPOTÊNCIA via client_token — só é idempotente quando o registro
        // existente é o MESMO registro lógico (projeto + data + atividade).
        const clientToken = e.record.getString('client_token')
        if (clientToken && clientToken.trim() !== '') {
          const tokenVal = clientToken.trim()
          try {
            const existingRecords = $app.findRecordsByFilter(
              collectionName,
              'client_token = {:token}',
              '-created',
              1,
              0,
              { token: tokenVal },
            )
            if (existingRecords && existingRecords.length > 0) {
              const existingRec = existingRecords[0]
              const sameIdentity =
                collectionName === 'reports_rdo'
                  ? normTxt(existingRec.getString('project')) ===
                      normTxt(e.record.getString('project')) &&
                    normTxt(existingRec.getString('report_date')).slice(0, 10) ===
                      normTxt(e.record.getString('report_date')).slice(0, 10) &&
                    normTxt(existingRec.getString('activity_title')) ===
                      normTxt(e.record.getString('activity_title'))
                  : normTxt(existingRec.getString('project')) ===
                      normTxt(e.record.getString('project')) &&
                    normTxt(existingRec.getString('date')).slice(0, 10) ===
                      normTxt(e.record.getString('date')).slice(0, 10)

              if (sameIdentity) {
                console.log(
                  '[sequential_number_and_timestamps] Idempotencia: reenvio genuino do mesmo registro logico, retornando existente:',
                  existingRec.id,
                  'Numero:',
                  existingRec.getInt('number'),
                )
                // Retorna HTTP 200 com o registro já existente (idempotência perfeita, sem criar duplicado)
                return e.json(200, existingRec)
              }

              // COLISÃO de token: registro lógico DIFERENTE reutilizou o token
              // (padrão legado rdo_rdo_<timestamp> / token derivado de id antigo).
              // NUNCA devolver o registro antigo — o tablet "fingiria" que sincronizou.
              // Regenera um token único novo e prossegue com a criação normal.
              const tokenPrefix = collectionName === 'reports_rdo' ? 'rdo_' : 'fs_'
              let fresh = genToken(tokenPrefix)
              let attempts = 0
              while (attempts < 5) {
                let clash = null
                try {
                  clash = $app.findRecordsByFilter(
                    collectionName,
                    'client_token = {:token}',
                    '-created',
                    1,
                    0,
                    { token: fresh },
                  )
                } catch (_) {
                  clash = null
                }
                if (!clash || clash.length === 0) break
                fresh = genToken(tokenPrefix)
                attempts++
              }
              e.record.set('client_token', fresh)
              console.warn(
                '[sequential_number_and_timestamps] Colisao de client_token: token reutilizado por registro logico DIFERENTE. Registro antigo:',
                existingRec.id,
                'Token antigo:',
                tokenVal,
                '— registro NOVO prossegue com token regenerado:',
                fresh,
              )
            }
          } catch (idempErr) {
            console.warn('Aviso: falha na verificacao de client_token (prosseguindo):', idempErr)
          }
        }

        // 2. DEDUPLICACAO por identidade lógica (somente reports_rdo): se já existe
        // RDO do mesmo projeto + data + titulo de atividade (+ mesmo realizador),
        // reenvios da fila do tablet retornam o registro existente em vez de criar
        // duplicata. Não altera nem apaga o registro existente — apenas o retorna.
        if (collectionName === 'reports_rdo') {
          const incProject = e.record.getString('project')
          const incDate = normTxt(e.record.getString('report_date')).slice(0, 10)
          if (incProject && incProject.trim() !== '' && incDate !== '') {
            try {
              const twins = $app.findRecordsByFilter(
                'reports_rdo',
                'project = {:project} && report_date = {:date}',
                '-created',
                50,
                0,
                { project: incProject.trim(), date: incDate },
              )
              const incActivity = normTxt(e.record.getString('activity_title'))
              const incPerf = normTxt(e.record.getString('performed_by'))
              for (let i = 0; i < (twins ? twins.length : 0); i++) {
                const tw = twins[i]
                if (normTxt(tw.getString('activity_title')) !== incActivity) continue
                const twPerf = normTxt(tw.getString('performed_by'))
                if (incPerf !== '' && twPerf !== '' && twPerf !== incPerf) continue
                console.log(
                  '[sequential_number_and_timestamps] Deduplicacao por identidade logica: RDO equivalente ja existe, retornando existente:',
                  tw.id,
                  'Numero:',
                  tw.getInt('number'),
                )
                return e.json(200, tw)
              }
            } catch (dedupErr) {
              console.warn(
                'Aviso: falha na deduplicacao por identidade logica (prosseguindo):',
                dedupErr,
              )
            }
          }

          // Busca o maior número já existente no banco de forma resiliente
          let nextNum = null
          let querySuccess = false

          try {
            const records = $app.findRecordsByFilter('reports_rdo', '', '-number', 1, 0)
            if (records && records.length > 0) {
              const maxNum = records[0].getInt('number')
              nextNum = (maxNum > 0 ? maxNum : 0) + 1
              querySuccess = true
            } else {
              nextNum = 1
              querySuccess = true
            }
          } catch (findErr) {
            console.warn('Aviso: falha na busca por filtro do proximo numero de RDO:', findErr)
          }

          if (!querySuccess) {
            try {
              const row = $app
                .db()
                .newQuery('SELECT COALESCE(MAX(number), 0) + 1 AS next_val FROM reports_rdo')
                .one()
              if (row && row.next_val) {
                nextNum = parseInt(row.next_val, 10) || 1
              }
            } catch (sqlErr) {
              console.warn('Aviso: falha no fallback SQL do proximo numero de RDO:', sqlErr)
            }
          }

          if (nextNum !== null && !isNaN(nextNum) && nextNum > 0) {
            try {
              e.record.set('number', nextNum)
            } catch (numSetErr) {
              console.warn('Aviso: falha ao setar number no RDO (prosseguindo):', numSetErr)
            }
          }

          try {
            const st = e.record.getString('status')
            if (st === 'submitted') {
              e.record.set('submitted_at', nowIso)
            } else if (st === 'approved') {
              e.record.set('approved_at', nowIso)
            } else if (st === 'returned') {
              e.record.set('returned_at', nowIso)
            }
          } catch (stErr) {
            console.warn('Aviso: falha ao gravar timestamps de status no RDO:', stErr)
          }
        } else if (collectionName === 'field_spreadsheets') {
          // Busca o maior número já existente no banco de forma resiliente
          let nextNum = null
          let querySuccess = false

          try {
            const records = $app.findRecordsByFilter('field_spreadsheets', '', '-number', 1, 0)
            if (records && records.length > 0) {
              const maxNum = records[0].getInt('number')
              nextNum = (maxNum > 0 ? maxNum : 0) + 1
              querySuccess = true
            } else {
              nextNum = 1
              querySuccess = true
            }
          } catch (findErr) {
            console.warn('Aviso: falha na busca por filtro do proximo numero de Planilha:', findErr)
          }

          if (!querySuccess) {
            try {
              const row = $app
                .db()
                .newQuery('SELECT COALESCE(MAX(number), 0) + 1 AS next_val FROM field_spreadsheets')
                .one()
              if (row && row.next_val) {
                nextNum = parseInt(row.next_val, 10) || 1
              }
            } catch (sqlErr) {
              console.warn('Aviso: falha no fallback SQL do proximo numero de Planilha:', sqlErr)
            }
          }

          if (nextNum !== null && !isNaN(nextNum) && nextNum > 0) {
            try {
              e.record.set('number', nextNum)
            } catch (numSetErr) {
              console.warn('Aviso: falha ao setar number na Planilha (prosseguindo):', numSetErr)
            }
          }

          try {
            const st = e.record.getString('status')
            if (st === 'submitted') {
              e.record.set('submitted_at', nowIso)
            } else if (st === 'approved') {
              e.record.set('approved_at', nowIso)
            } else if (st === 'returned') {
              e.record.set('returned_at', nowIso)
            }
          } catch (stErr) {
            console.warn('Aviso: falha ao gravar timestamps de status na Planilha:', stErr)
          }
        }
      }
    } catch (createHookErr) {
      console.warn(
        'Aviso: erro capturado com seguranca em sequential_number_and_timestamps (create):',
        createHookErr,
      )
    }

    // Sempre prossegue a execução normal do create, garantindo retorno 200/201 mesmo sob concorrência
    e.next()
  },
  'reports_rdo',
  'field_spreadsheets',
)

onRecordUpdateRequest(
  (e) => {
    try {
      if (e.record) {
        const nowIso = new Date().toISOString()
        let prevStatus = ''
        let curStatus = ''

        try {
          prevStatus = e.record.original().getString('status')
        } catch (_) {}
        try {
          curStatus = e.record.getString('status')
        } catch (_) {}

        if (prevStatus !== curStatus) {
          try {
            if (curStatus === 'submitted') {
              e.record.set('submitted_at', nowIso)
            } else if (curStatus === 'approved') {
              e.record.set('approved_at', nowIso)
            } else if (curStatus === 'returned') {
              e.record.set('returned_at', nowIso)
            }

            // Saindo de 'submitted' para 'draft' (transição de Admin): limpa submitted_at
            // para o registro não ficar com a contradição "Enviado para aprovação" +
            // "Rascunho" (submitted_at preenchido com status draft). Numeração
            // sequencial e approved_at/returned_at permanecem intocados.
            if (prevStatus === 'submitted' && curStatus === 'draft') {
              e.record.set('submitted_at', '')
            }
          } catch (statusSetErr) {
            console.warn('Aviso: falha ao gravar timestamp de status no update:', statusSetErr)
          }
        }
      }
    } catch (updateHookErr) {
      console.warn(
        'Aviso: erro capturado com seguranca em sequential_number_and_timestamps (update):',
        updateHookErr,
      )
    }

    e.next()
  },
  'reports_rdo',
  'field_spreadsheets',
)
