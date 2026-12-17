// 0055 — Garante que o técnico Julio Sousa esteja em assigned_users do projeto
// Remediação (epa_code 21-0229). Sem essa atribuição, as regras de API de
// field_spreadsheets (que dependem de project.assigned_users) recusavam com 403
// todo create/update do técnico — as planilhas dele nunca chegavam ao servidor.
//
// Idempotente por construção: só ACRESCENTA o usuário à lista se ainda não
// estiver presente; nunca remove ninguém, nunca recria registros. Em um banco
// vazio (replay de histórico), usuário e projeto não existem e o migration é
// um no-op silencioso.
migrate(
  (app) => {
    const JULIO_EMAIL = 'julio_sousa@grupoepa.com.br'
    const JULIO_ID_FALLBACK = 'fgdhuisjgkgkr4w'
    const PROJECT_ID = '8twb4w28x6nmj4v'

    // 1. Resolver o usuário pelo email, com fallback ao ID literal.
    let user = null
    try {
      user = app.findFirstRecordByData('users', 'email', JULIO_EMAIL)
    } catch (_) {
      try {
        user = app.findRecordById('users', JULIO_ID_FALLBACK)
      } catch (_) {
        console.log('0055: usuário Julio Sousa não encontrado — no-op')
        return
      }
    }

    // 2. Carregar o projeto alvo (protegido contra replay em banco vazio).
    let project = null
    try {
      project = app.findRecordById('projects', PROJECT_ID)
    } catch (_) {
      console.log('0055: projeto ' + PROJECT_ID + ' não encontrado — no-op')
      return
    }

    const current = project.getStringSlice('assigned_users') || []
    if (current.indexOf(user.id) !== -1) {
      console.log('0055: usuário ' + user.id + ' já está em assigned_users — no-op')
      return
    }

    // 3. Apenas acrescenta — preserva todos os técnicos já atribuídos.
    project.set('assigned_users', current.concat([user.id]))
    app.save(project)
    console.log('0055: usuário ' + user.id + ' (Julio Sousa) acrescentado ao projeto ' + PROJECT_ID)
  },
  (app) => {
    // Down: remove a atribuição acrescentada, se presente (nunca apaga registros).
    const PROJECT_ID = '8twb4w28x6nmj4v'
    try {
      const project = app.findRecordById('projects', PROJECT_ID)
      const current = project.getStringSlice('assigned_users') || []
      const without = current.filter((id) => id !== 'fgdhuisjgkgkr4w')
      if (without.length !== current.length) {
        project.set('assigned_users', without)
        app.save(project)
      }
    } catch (_) {
      // no-op em banco sem o projeto
    }
  },
)
