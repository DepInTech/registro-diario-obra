///
// Guard de aprovação para in_situ_sheets e na_sheets.
// Espelha o guard de field_spreadsheets (returned_fields_guard.js):
//  - técnico NÃO edita registro com status 'submitted' ou 'approved';
//  - status 'returned': técnico edita SOMENTE os campos da lista returned_fields
//    (FAIL-CLOSED: lista vazia/ausente = nenhum campo de dados editável — só reenvio);
//  - returned_fields reenviado pelo técnico é DESCARTADO (e.record.set mantém o do Admin);
//  - status do técnico só transiciona para 'submitted' (a partir de draft ou returned);
//    'approved' e 'returned' são transições exclusivas do Admin;
//  - violações gravadas em audit_logs com action 'rejected'.
// JSVM PocketBase: toda a lógica é INLINE nos callbacks (declaração top-level em
// callback causa 'Hook scoping error'); usa e.auth (nunca c.get('authRecord')) e
// e.request.pathValue não é necessário aqui (o id vem de e.record.id).
///

onRecordUpdateRequest((e) => {
  const colName = e.collection.name
  if (colName !== 'in_situ_sheets' && colName !== 'na_sheets') {
    return e.next()
  }

  const auth = e.auth
  if (!auth) {
    // Sem autenticação: deixa o fluxo padrão (regras de API do PocketBase negarão)
    return e.next()
  }

  const isAdmin =
    auth.collection().name === '_superusers' || String(auth.get('role') || '') === 'admin'
  if (isAdmin) {
    return e.next()
  }

  let original
  try {
    original = $app.findRecordById(e.record.id)
  } catch (err) {
    // Registro não existe: deixa o fluxo padrão responder (404)
    return e.next()
  }

  const origStatus = String(original.get('status') || 'draft')
  const newStatus = String(e.record.get('status') || origStatus)

  // Campos de sistema controlados pelo Admin: técnico nunca altera
  const adminOnlyFields = [
    'returned_fields',
    'review_notes',
    'approved_at',
    'returned_at',
    'returned_by',
    'returned_by_name',
  ]

  const auditRejection = (reason) => {
    try {
      const audits = $app.findCollectionByNameOrId('audit_logs')
      const log = new Record(audits)
      log.set('action', 'rejected')
      log.set('actor', auth.id)
      log.set('entity', colName)
      log.set('entity_record', e.record.id)
      log.set('details', { reason: colName + ': ' + reason })
      $app.save(log)
    } catch (err) {
      // Auditoria não deve bloquear a resposta do guard
    }
  }

  const block = (reason) => {
    auditRejection(reason)
    throw new BadRequestError(
      'Este registro está ' +
        (origStatus === 'submitted'
          ? 'aguardando aprovação do Admin'
          : origStatus === 'approved'
            ? 'aprovado'
            : 'bloqueado') +
        ' e não pode ser editado.',
    )
  }

  // 1) Técnico não edita com status submitted/approved
  if (origStatus === 'submitted' || origStatus === 'approved') {
    return block('edicao com status ' + origStatus)
  }

  // 2) Status só transiciona de draft/returned para submitted (ou permanece)
  if (newStatus !== origStatus && newStatus !== 'submitted') {
    return block('transicao de status invalida: ' + origStatus + ' -> ' + newStatus)
  }

  // 3) Devolve ao original tudo que é controlado pelo Admin
  for (let i = 0; i < adminOnlyFields.length; i++) {
    const f = adminOnlyFields[i]
    if (e.record.get(f) !== undefined) {
      e.record.set(f, original.get(f))
    }
  }

  // 4) Em 'returned', restringe os campos de dados aos autorizados pelo Admin
  // FAIL-CLOSED: com returned_fields vazio/ausente o conjunto permitido é vazio —
  // nenhum campo de dados do técnico é aplicado (só o reenvio returned -> submitted).
  if (origStatus === 'returned') {
    let allowed = []
    try {
      const rf = original.get('returned_fields')
      if (rf !== undefined && rf !== null && rf !== '') {
        allowed = JSON.parse(rf)
      }
    } catch (err) {
      allowed = []
    }
    if (!Array.isArray(allowed)) {
      // JSON.parse pode devolver null/objeto — normaliza para lista vazia (fail-closed)
      allowed = []
    }
    {
      const dataFields = [
        'project_name',
        'system_name',
        'active_number',
        'measurement_point',
        'date',
        'rev',
        'rev_date',
        'records',
        'nutrient_rows',
        'responsible_name',
        'notes',
        'client_token',
        'archived',
        'contract_number',
        'area_name',
        'weather',
        'readings',
      ]
      for (let j = 0; j < dataFields.length; j++) {
        const df = dataFields[j]
        if (allowed.indexOf(df) === -1) {
          const origVal = original.get(df)
          const newVal = e.record.get(df)
          if (JSON.stringify(origVal) !== JSON.stringify(newVal)) {
            e.record.set(df, origVal)
          }
        }
      }
    }
  }

  // 5) Reenvio: registra submitted_at apenas quando o técnico envia
  if (newStatus === 'submitted' && origStatus !== 'submitted') {
    e.record.set('submitted_at', new Date().toISOString().replace('T', ' ').replace('Z', ''))
  }

  return e.next()
}, 'in_situ_na_approval_guard')
