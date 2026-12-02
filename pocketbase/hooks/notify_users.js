/// <reference path="../pb_data/types.d.ts" />
// FUNCIONALIDADE — Coleção notifications: uma notificação POR destinatário, criada no
// servidor (sem IDs fixos). Regra do projeto: declarações top-level NÃO são acessíveis
// dentro de callbacks (Hook scoping error) — TODA a lógica vive INLINE em cada callback.
//
// Eventos notificados (apenas mudança de status, com destinatários ativos):
//   field_spreadsheets / reports_rdo / in_situ_sheets / na_sheets:
//     CREATE com status submitted;
//     UPDATE para status submitted (envio/reenvio do técnico → notifica admins);
//     UPDATE para status returned (devolução do admin → notifica técnicos).

// ---- field_spreadsheets: CREATE ----
onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const status = rec.getString('status')
    if (status === 'submitted') {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        let num = 0
        try {
          num = rec.getInt('number')
        } catch (_) {}
        const dt = rec.getString('date') ? rec.getString('date').slice(0, 10) : ''
        const area = rec.getString('area') || ''
        const label = `Planilha Nº ${num > 0 ? num : rec.id} · ${dt} (${area})`
        const title = 'Planilha enviada para aprovação'
        const body = `${label} · Aguardando sua aprovação.`
        let admins = []
        try {
          admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
        } catch (err) {
          console.warn('notify_users: falha ao buscar admins:', err)
        }
        for (let i = 0; i < admins.length; i++) {
          try {
            const n = new Record(logCollection)
            n.set('recipient', admins[i].id)
            n.set('title', title)
            n.set('body', body)
            n.set('type', 'submitted')
            n.set('entity', 'field_spreadsheets')
            n.set('entity_record', rec.id)
            n.set('read', false)
            n.set('created_by', actorId)
            $app.save(n)
          } catch (err) {
            console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
          }
        }
        console.log(
          `[notify_users] field_spreadsheets ${rec.id} submitted → notificações criadas para ${admins.length} admin(s)`,
        )
      }
    }
  } catch (err) {
    console.warn('notify_users (create sheet):', err)
  }
  e.next()
}, 'field_spreadsheets')

// ---- field_spreadsheets: UPDATE ----
onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const prevStatus = rec.original().getString('status')
    const nextStatus = rec.getString('status')
    if (prevStatus !== nextStatus && (nextStatus === 'submitted' || nextStatus === 'returned')) {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        let num = 0
        try {
          num = rec.getInt('number')
        } catch (_) {}
        const dt = rec.getString('date') ? rec.getString('date').slice(0, 10) : ''
        const area = rec.getString('area') || ''
        const label = `Planilha Nº ${num > 0 ? num : rec.id} · ${dt} (${area})`
        const title =
          nextStatus === 'submitted'
            ? 'Planilha enviada para aprovação'
            : 'Planilha devolvida para correção'
        const body =
          nextStatus === 'returned'
            ? `${label} · Devolvida para correção. Verifique a justificativa do Administrador.`
            : `${label} · Aguardando sua aprovação.`
        if (nextStatus === 'submitted') {
          // Técnico enviou/reenviou → notificar TODOS os admins ativos
          let admins = []
          try {
            admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
          } catch (err) {
            console.warn('notify_users: falha ao buscar admins:', err)
          }
          for (let i = 0; i < admins.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', admins[i].id)
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'submitted')
              n.set('entity', 'field_spreadsheets')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
            }
          }
          console.log(
            `[notify_users] field_spreadsheets ${rec.id} submitted → ${admins.length} admin(s)`,
          )
        } else {
          // Admin devolveu → notificar técnicos atribuídos (um registro por técnico)
          let techs = []
          try {
            const op = rec.getString('operator')
            if (op) techs.push(op)
          } catch (_) {}
          try {
            const assigned = rec.get('assigned_technicians')
            if (Array.isArray(assigned)) {
              assigned.forEach((t) => {
                if (t && techs.indexOf(String(t)) === -1) techs.push(String(t))
              })
            }
          } catch (_) {}
          for (let i = 0; i < techs.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', techs[i])
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'returned')
              n.set('entity', 'field_spreadsheets')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', techs[i], err)
            }
          }
          console.log(
            `[notify_users] field_spreadsheets ${rec.id} returned → ${techs.length} técnico(s)`,
          )
        }
      }
    }
  } catch (err) {
    console.warn('notify_users (update sheet):', err)
  }
  e.next()
}, 'field_spreadsheets')

// ---- reports_rdo: CREATE ----
onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const status = rec.getString('status')
    if (status === 'submitted') {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        let num = 0
        try {
          num = rec.getInt('number')
        } catch (_) {}
        const act = rec.getString('activity_title') || 'Sem título'
        const label = `RDO Nº ${num > 0 ? num : rec.id} · ${act}`
        const title = 'RDO enviado para aprovação'
        const body = `${label} · Aguardando sua aprovação.`
        let admins = []
        try {
          admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
        } catch (err) {
          console.warn('notify_users: falha ao buscar admins:', err)
        }
        for (let i = 0; i < admins.length; i++) {
          try {
            const n = new Record(logCollection)
            n.set('recipient', admins[i].id)
            n.set('title', title)
            n.set('body', body)
            n.set('type', 'submitted')
            n.set('entity', 'reports_rdo')
            n.set('entity_record', rec.id)
            n.set('read', false)
            n.set('created_by', actorId)
            $app.save(n)
          } catch (err) {
            console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
          }
        }
        console.log(
          `[notify_users] reports_rdo ${rec.id} submitted → notificações criadas para ${admins.length} admin(s)`,
        )
      }
    }
  } catch (err) {
    console.warn('notify_users (create rdo):', err)
  }
  e.next()
}, 'reports_rdo')

// ---- reports_rdo: UPDATE ----
onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const prevStatus = rec.original().getString('status')
    const nextStatus = rec.getString('status')
    if (prevStatus !== nextStatus && (nextStatus === 'submitted' || nextStatus === 'returned')) {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        let num = 0
        try {
          num = rec.getInt('number')
        } catch (_) {}
        const act = rec.getString('activity_title') || 'Sem título'
        const label = `RDO Nº ${num > 0 ? num : rec.id} · ${act}`
        const title =
          nextStatus === 'submitted' ? 'RDO enviado para aprovação' : 'RDO devolvido para correção'
        const body =
          nextStatus === 'returned'
            ? `${label} · Devolvido para correção. Verifique a justificativa do Administrador.`
            : `${label} · Aguardando sua aprovação.`
        if (nextStatus === 'submitted') {
          let admins = []
          try {
            admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
          } catch (err) {
            console.warn('notify_users: falha ao buscar admins:', err)
          }
          for (let i = 0; i < admins.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', admins[i].id)
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'submitted')
              n.set('entity', 'reports_rdo')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
            }
          }
          console.log(`[notify_users] reports_rdo ${rec.id} submitted → ${admins.length} admin(s)`)
        } else {
          let techs = []
          try {
            const op = rec.getString('operator')
            if (op) techs.push(op)
          } catch (_) {}
          try {
            const assigned = rec.get('assigned_technicians')
            if (Array.isArray(assigned)) {
              assigned.forEach((t) => {
                if (t && techs.indexOf(String(t)) === -1) techs.push(String(t))
              })
            }
          } catch (_) {}
          for (let i = 0; i < techs.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', techs[i])
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'returned')
              n.set('entity', 'reports_rdo')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', techs[i], err)
            }
          }
          console.log(`[notify_users] reports_rdo ${rec.id} returned → ${techs.length} técnico(s)`)
        }
      }
    }
  } catch (err) {
    console.warn('notify_users (update rdo):', err)
  }
  e.next()
}, 'reports_rdo')

// ---- in_situ_sheets: CREATE ----
onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const status = rec.getString('status')
    if (status === 'submitted') {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        const proj = rec.getString('project_name') || ''
        const sys = rec.getString('system_name') || ''
        const label = `In-Situ · ${proj}${sys ? ` · ${sys}` : ''}`
        const title = 'Planilha In-Situ enviada para aprovação'
        const body = `${label} · Aguardando sua aprovação.`
        let admins = []
        try {
          admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
        } catch (err) {
          console.warn('notify_users: falha ao buscar admins:', err)
        }
        for (let i = 0; i < admins.length; i++) {
          try {
            const n = new Record(logCollection)
            n.set('recipient', admins[i].id)
            n.set('title', title)
            n.set('body', body)
            n.set('type', 'submitted')
            n.set('entity', 'in_situ_sheets')
            n.set('entity_record', rec.id)
            n.set('read', false)
            n.set('created_by', actorId)
            $app.save(n)
          } catch (err) {
            console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
          }
        }
        console.log(`[notify_users] in_situ_sheets ${rec.id} submitted → ${admins.length} admin(s)`)
      }
    }
  } catch (err) {
    console.warn('notify_users (create in-situ):', err)
  }
  e.next()
}, 'in_situ_sheets')

// ---- in_situ_sheets: UPDATE ----
onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const prevStatus = rec.original().getString('status')
    const nextStatus = rec.getString('status')
    if (prevStatus !== nextStatus && (nextStatus === 'submitted' || nextStatus === 'returned')) {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        const proj = rec.getString('project_name') || ''
        const sys = rec.getString('system_name') || ''
        const label = `In-Situ · ${proj}${sys ? ` · ${sys}` : ''}`
        const title =
          nextStatus === 'submitted'
            ? 'Planilha In-Situ enviada para aprovação'
            : 'Planilha In-Situ devolvida para correção'
        const body =
          nextStatus === 'returned'
            ? `${label} · Devolvida para correção. Verifique a justificativa do Administrador.`
            : `${label} · Aguardando sua aprovação.`
        if (nextStatus === 'submitted') {
          let admins = []
          try {
            admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
          } catch (err) {
            console.warn('notify_users: falha ao buscar admins:', err)
          }
          for (let i = 0; i < admins.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', admins[i].id)
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'submitted')
              n.set('entity', 'in_situ_sheets')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
            }
          }
          console.log(
            `[notify_users] in_situ_sheets ${rec.id} submitted → ${admins.length} admin(s)`,
          )
        } else {
          // Admin devolveu → notificar o técnico responsável pela planilha (created_by)
          let techs = []
          try {
            const owner = rec.getString('created_by')
            if (owner) techs.push(owner)
          } catch (_) {}
          for (let i = 0; i < techs.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', techs[i])
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'returned')
              n.set('entity', 'in_situ_sheets')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', techs[i], err)
            }
          }
          console.log(
            `[notify_users] in_situ_sheets ${rec.id} returned → ${techs.length} técnico(s)`,
          )
        }
      }
    }
  } catch (err) {
    console.warn('notify_users (update in-situ):', err)
  }
  e.next()
}, 'in_situ_sheets')

// ---- na_sheets: CREATE ----
onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const status = rec.getString('status')
    if (status === 'submitted') {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        const proj = rec.getString('project_name') || ''
        const area = rec.getString('area_name') || ''
        const label = `Parâmetro (NA) · ${proj}${area ? ` · ${area}` : ''}`
        const title = 'Planilha NA enviada para aprovação'
        const body = `${label} · Aguardando sua aprovação.`
        let admins = []
        try {
          admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
        } catch (err) {
          console.warn('notify_users: falha ao buscar admins:', err)
        }
        for (let i = 0; i < admins.length; i++) {
          try {
            const n = new Record(logCollection)
            n.set('recipient', admins[i].id)
            n.set('title', title)
            n.set('body', body)
            n.set('type', 'submitted')
            n.set('entity', 'na_sheets')
            n.set('entity_record', rec.id)
            n.set('read', false)
            n.set('created_by', actorId)
            $app.save(n)
          } catch (err) {
            console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
          }
        }
        console.log(`[notify_users] na_sheets ${rec.id} submitted → ${admins.length} admin(s)`)
      }
    }
  } catch (err) {
    console.warn('notify_users (create na):', err)
  }
  e.next()
}, 'na_sheets')

// ---- na_sheets: UPDATE ----
onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const prevStatus = rec.original().getString('status')
    const nextStatus = rec.getString('status')
    if (prevStatus !== nextStatus && (nextStatus === 'submitted' || nextStatus === 'returned')) {
      const actorId = e.auth && e.auth.id ? e.auth.id : ''
      const logCollection = $app.findCollectionByNameOrId('notifications')
      if (logCollection) {
        const proj = rec.getString('project_name') || ''
        const area = rec.getString('area_name') || ''
        const label = `Parâmetro (NA) · ${proj}${area ? ` · ${area}` : ''}`
        const title =
          nextStatus === 'submitted'
            ? 'Planilha NA enviada para aprovação'
            : 'Planilha NA devolvida para correção'
        const body =
          nextStatus === 'returned'
            ? `${label} · Devolvida para correção. Verifique a justificativa do Administrador.`
            : `${label} · Aguardando sua aprovação.`
        if (nextStatus === 'submitted') {
          let admins = []
          try {
            admins = $app.findRecordsByFilter('users', 'role = "admin" && active = true', '', 0, 0)
          } catch (err) {
            console.warn('notify_users: falha ao buscar admins:', err)
          }
          for (let i = 0; i < admins.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', admins[i].id)
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'submitted')
              n.set('entity', 'na_sheets')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', admins[i].id, err)
            }
          }
          console.log(`[notify_users] na_sheets ${rec.id} submitted → ${admins.length} admin(s)`)
        } else {
          // Admin devolveu → notificar o técnico responsável pela planilha (created_by)
          let techs = []
          try {
            const owner = rec.getString('created_by')
            if (owner) techs.push(owner)
          } catch (_) {}
          for (let i = 0; i < techs.length; i++) {
            try {
              const n = new Record(logCollection)
              n.set('recipient', techs[i])
              n.set('title', title)
              n.set('body', body)
              n.set('type', 'returned')
              n.set('entity', 'na_sheets')
              n.set('entity_record', rec.id)
              n.set('read', false)
              n.set('created_by', actorId)
              $app.save(n)
            } catch (err) {
              console.warn('notify_users: falha ao gravar notificação para', techs[i], err)
            }
          }
          console.log(`[notify_users] na_sheets ${rec.id} returned → ${techs.length} técnico(s)`)
        }
      }
    }
  } catch (err) {
    console.warn('notify_users (update na):', err)
  }
  e.next()
}, 'na_sheets')
