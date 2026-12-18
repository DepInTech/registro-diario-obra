import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import pb, { forceRealtimeTeardown } from '@/lib/pocketbase/client'
import {
  offlineStorage,
  OfflineRdoItem,
  OfflineFieldSheetItem,
  OfflineProjectItem,
} from '@/services/offlineStorage'
import {
  validateHydrometerReadings,
  HYDROMETER_ERROR_MESSAGE,
  type SheetWithExtraction,
} from '@/lib/hydrometerValidator'
import { useToast } from '@/hooks/use-toast'
import { brDateToIso } from '@/lib/dateMask'
import { useCollectionRealtime } from '@/hooks/use-sheet-realtime'
import {
  sanitizeRdoPayload,
  sanitizeFieldSpreadsheetPayload,
  sanitizeWellCompletionDate,
  stripProtectedFieldsForUpdate,
  stripProtectedFieldsForRdoUpdate,
} from '@/lib/payloadSanitizer'

export const SYNC_BROADCAST_EVENT = 'epa_sync_complete'
export const REALTIME_RECORD_UPDATE = 'epa_realtime_record_update'

export interface RealtimeRecordUpdateDetail {
  collection: string
  id: string
  action: 'create' | 'update' | 'delete'
  record?: Record<string, unknown>
}

export interface ConflictItem {
  id: string
  type: 'rdo' | 'field' | 'project'
  localData: OfflineRdoItem | OfflineFieldSheetItem | OfflineProjectItem
  serverData: Record<string, unknown>
}

export interface FailedSyncItem {
  id: string
  type: 'rdo' | 'field' | 'project'
  title: string
  error: string
  attempts: number
  lastAttempt: number
}

interface SyncContextType {
  isOnline: boolean
  isSyncing: boolean
  pendingCount: number
  failedCount: number
  failedItems: FailedSyncItem[]
  lastSyncTime: Date | null
  syncError: string | null
  conflicts: ConflictItem[]
  syncNow: () => Promise<void>
  retryFailed: () => Promise<void>
  discardFailed: () => Promise<void>
  retrySyncItem?: (id: string, type: 'rdo' | 'field' | 'project') => Promise<void>
  resolveConflict: (
    conflict: ConflictItem,
    resolution: 'keep_local' | 'keep_server',
  ) => Promise<void>
}

// Mensagem amigável exibida no widget de sync quando há itens com falha
export const SYNC_FAILED_MESSAGE =
  'Não foi possível sincronizar os dados. Os dados preenchidos foram mantidos e serão sincronizados automaticamente quando a conexão for restabelecida.'

const SyncContext = createContext<SyncContextType>({
  isOnline: true,
  isSyncing: false,
  pendingCount: 0,
  failedCount: 0,
  failedItems: [],
  lastSyncTime: null,
  syncError: null,
  conflicts: [],
  syncNow: async () => {},
  retryFailed: async () => {},
  discardFailed: async () => {},
  retrySyncItem: async () => {},
  resolveConflict: async () => {},
})

// Helper to check whether an ID is provisional/offline-generated
function isProvisionalId(id?: string | null): boolean {
  if (!id) return false
  return (
    id.startsWith('rdo_') ||
    id.startsWith('field_') ||
    id.startsWith('proj_') ||
    id.startsWith('user_') ||
    id.startsWith('photo_') ||
    id.startsWith('temp_') ||
    id.startsWith('p_')
  )
}

// Friendly translation for PocketBase server errors to Portuguese
export function translateServerErrorMessage(
  err: unknown,
  entity: 'rdo' | 'field' | 'project',
): string {
  if (!err) return 'Erro desconhecido durante a sincronização.'
  const rawMsg = err instanceof Error ? err.message : String(err)
  const errObj = (err as any)?.data?.data || {}

  if (rawMsg.includes('Failed to create record') || rawMsg.includes('Failed to update record')) {
    if (errObj.project) {
      return 'Projeto obrigatório não selecionado ou inválido.'
    }
    if (errObj.performed_by) {
      return 'Responsável pela execução (performer) obrigatório não encontrado.'
    }
    if (errObj.operator) {
      return 'Técnico responsável pela planilha não encontrado.'
    }
    if (errObj.weather) {
      return 'Condição climática informada é inválida.'
    }
    if (errObj.number) {
      return 'Número de relatório inválido ou duplicado.'
    }
    if (errObj.date || errObj.report_date) {
      return 'Data do relatório/planilha inválida ou obrigatória.'
    }
    if (entity === 'rdo') {
      return 'Falha ao registrar RDO. Verifique se o projeto e os responsáveis estão preenchidos.'
    }
    if (entity === 'field') {
      return 'Falha ao registrar Planilha de Campo. Verifique os dados operacionais e o projeto.'
    }
    return 'Falha na validação dos campos obrigatórios no servidor.'
  }

  if (
    rawMsg.includes('Leitura inválida') ||
    rawMsg.includes('leitura anterior') ||
    rawMsg.includes('hidrômetro')
  ) {
    return '⚠️ Leitura inválida. O valor informado não pode ser menor que a leitura anterior deste hidrômetro.'
  }

  if (rawMsg.includes("The requested resource wasn't found") || rawMsg.includes('404')) {
    return 'Registro não encontrado no servidor.'
  }
  if (
    rawMsg.includes('bloqueado para edição') ||
    rawMsg.includes('bloqueada para edição') ||
    rawMsg.includes('Aguarde a liberação do Administrador')
  ) {
    return 'Documento enviado para aprovação ou já aprovado: edição bloqueada para técnico. Aguarde a liberação do Administrador.'
  }

  if (
    rawMsg.includes('Only admins can') ||
    rawMsg.includes('403') ||
    rawMsg.includes('Failed to authenticate') ||
    rawMsg.includes('Forbidden') ||
    rawMsg.includes('forbidden')
  ) {
    return 'Permissão insuficiente para alterar este registro: documento já enviado ou aprovado, bloqueado para edição.'
  }

  return rawMsg
}

// Helper to convert base64 dataUrl to File/Blob safely with timeout
async function dataUrlToFile(dataUrl: string, filename: string): Promise<File> {
  const res = await fetch(dataUrl)
  const blob = await res.blob()
  const mime = blob.type || 'image/jpeg'
  return new File([blob], filename, { type: mime })
}

// Renova a sessão (authRefresh) e devolve true/false — usado quando o servidor
// rejeita um token que o authStore local considera válido (404/401/403 num ID
// não-provisório: o registro EXISTE, a regra de acesso falhou por sessão).
async function refreshSessionOrFalse(): Promise<boolean> {
  try {
    await pb.collection('users').authRefresh()
    return true
  } catch (refreshErr) {
    const status = (refreshErr as any)?.status ?? (refreshErr as any)?.statusCode ?? 0
    if (status === 401 || status === 403 || status === 404) {
      // Token definitivamente inválido: descartar o authStore é o que interrompe a
      // rajada de auth-refresh 401 em loop e força o re-login elegante. Nenhum dado
      // local é afetado — apenas o token morto sai de circulação.
      console.warn(
        'authRefresh falhou com status',
        status,
        '— token morto descartado (authStore.clear), exigindo novo login.',
      )
      pb.authStore.clear()
    } else {
      console.warn('authRefresh falhou (sessão não recuperável):', refreshErr)
    }
    return false
  }
}

// CONFIRMAÇÃO POR RECONSULTA: relê o registro do servidor; 'synced' só pode ser
// exibido quando esta leitura confirma que o registro existe com os dados gravados.
async function confirmSheetSyncedOnServer(id: string): Promise<any | null> {
  try {
    return await pb.collection('field_spreadsheets').getOne(id)
  } catch (confirmErr: any) {
    const cStatus = confirmErr?.status ?? confirmErr?.statusCode ?? 0
    if (cStatus === 404 || cStatus === 401 || cStatus === 403) {
      // A leitura de confirmação também pode esbarrar em sessão rejeitada:
      // renova e tenta reler UMA vez antes de declarar não confirmado.
      if (await refreshSessionOrFalse()) {
        try {
          return await pb.collection('field_spreadsheets').getOne(id)
        } catch (retryErr) {
          console.warn('Confirmação por reconsulta falhou após renovação de sessão:', retryErr)
          return null
        }
      }
    }
    console.warn('Confirmação por reconsulta (getOne) falhou:', confirmErr)
    return null
  }
}

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine)
  const [isSyncing, setIsSyncing] = useState<boolean>(false)
  const [pendingCount, setPendingCount] = useState<number>(0)
  const [failedCount, setFailedCount] = useState<number>(0)
  const [failedItems, setFailedItems] = useState<FailedSyncItem[]>([])
  const [lastSyncTime, setLastSyncTime] = useState<Date | null>(() => {
    const saved = localStorage.getItem('epa_last_sync_time')
    return saved ? new Date(saved) : null
  })
  const [syncError, setSyncError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<ConflictItem[]>([])
  const { toast } = useToast()

  const syncInProgressRef = useRef(false)
  const pullInProgressRef = useRef(false)
  const backoffDelayRef = useRef(0)
  const lastPullTimestampRef = useRef<string>(localStorage.getItem('epa_last_pull_timestamp') || '')

  const checkPending = useCallback(async () => {
    try {
      // Limpeza preventiva de rascunhos inválidos ou travados
      await offlineStorage.purgeInvalidOrStuckDrafts()

      const [rdos, fields, projects] = await Promise.all([
        offlineStorage.getAllRdos(),
        offlineStorage.getAllFieldSheets(),
        offlineStorage.getAllProjects(),
      ])

      const pendingRdos = rdos.filter(
        (r) => r.syncStatus === 'pending_create' || r.syncStatus === 'pending_update',
      )
      const pendingFields = fields.filter(
        (f) => f.syncStatus === 'pending_create' || f.syncStatus === 'pending_update',
      )
      const pendingProjects = projects.filter(
        (p) => p.syncStatus === 'pending_create' || p.syncStatus === 'pending_update',
      )

      const failedRdos = rdos.filter((r) => r.syncStatus === 'failed')
      const failedFields = fields.filter((f) => f.syncStatus === 'failed')
      const failedProjects = projects.filter((p) => p.syncStatus === 'failed')

      setPendingCount(pendingRdos.length + pendingFields.length + pendingProjects.length)
      setFailedCount(failedRdos.length + failedFields.length + failedProjects.length)

      const fails: FailedSyncItem[] = [
        ...failedRdos.map((r) => ({
          id: r.id,
          type: 'rdo' as const,
          title: `${typeof r.number === 'number' && r.number > 0 ? `RDO Nº ${r.number}` : 'RDO Offline'} (${r.activityTitle || 'Sem título'})`,
          error: r.syncError || 'Erro desconhecido',
          attempts: r.syncAttempts || 1,
          lastAttempt: r.lastModified,
        })),
        ...failedFields.map((f) => ({
          id: f.id,
          type: 'field' as const,
          title: `Planilha ${f.date} (${f.area || 'Geral'})`,
          error: f.syncError || 'Erro desconhecido',
          attempts: f.syncAttempts || 1,
          lastAttempt: f.lastModified,
        })),
        ...failedProjects.map((p) => ({
          id: p.id,
          type: 'project' as const,
          title: `Projeto ${p.name || p.code}`,
          error: p.syncError || 'Erro desconhecido',
          attempts: p.syncAttempts || 1,
          lastAttempt: p.lastModified,
        })),
      ]
      setFailedItems(fails)
    } catch {
      // ignore
    }
  }, [])

  const syncNow = useCallback(async () => {
    // Prevent overlapping syncs across multiple triggers
    if (syncInProgressRef.current) return
    if (!navigator.onLine) return
    // CORREÇÃO 1: se a sessão expirou, tenta renová-la (authRefresh) ANTES de abortar.
    // Antes: gate silencioso em !pb.authStore.isValid fazia salvar/finalizar ficar
    // eternamente 'pending' no IndexedDB sem nunca avisar nem enviar ao servidor.
    if (!pb.authStore.isValid) {
      // Token já descartado (authStore.clear após 401): não adianta chamar auth-refresh
      // de novo — era a rajada de POST /api/collections/users/auth-refresh 401 em loop.
      // Aborta com mensagem clara exigindo novo login; os itens ficam preservados.
      if (!pb.authStore.token) {
        console.warn('syncNow abortado: sem token (sessão encerrada). Faça login novamente.')
        setSyncError(
          'Sessão encerrada. Faça login novamente para sincronizar — os registros locais estão preservados.',
        )
        return
      }
      try {
        await pb.collection('users').authRefresh()
      } catch (authErr) {
        const authStatus = (authErr as any)?.status ?? (authErr as any)?.statusCode ?? 0
        if (authStatus === 401 || authStatus === 403 || authStatus === 404) {
          // Token morto (401 "The request requires valid record authorization token"):
          // descarta o authStore para PARAR o loop de 401 e exigir re-login elegante.
          pb.authStore.clear()
        }
        console.warn('syncNow abortado: sessão inválida e renovação falhou:', authErr)
        setSyncError(
          'Sua sessão expirou. Faça login novamente para sincronizar — os registros locais estão preservados.',
        )
        return
      }
    }

    syncInProgressRef.current = true
    setIsSyncing(true)
    setSyncError(null)

    let totalSynced = 0
    let totalErrors = 0
    const errorsList: string[] = []

    try {
      // 0. VERIFICAÇÃO DE ZERAGEM OPERACIONAL NO SERVIDOR (Anti-ressincronização)
      // Se o servidor passou por um reset operacional (last_operation_wipe_at),
      // qualquer registro local anterior à data da zeragem ou sincronizado não mais existente
      // deve ser descartado do IndexedDB.
      try {
        let wipeTimestamp = new Date('2025-05-28T00:00:00Z').getTime()
        const wipeSetting = await pb
          .collection('system_settings')
          .getFirstListItem('key = "last_operation_wipe_at"')
          .catch(() => null)

        if (wipeSetting && wipeSetting.value) {
          wipeTimestamp = new Date(wipeSetting.value).getTime()
        }

        // FAIL-SAFE (correção da purga): consultar contagem no servidor para detectar
        // backend zerado. Qualquer falha (rede, timeout, resposta incompleta, erro de
        // autenticação) ABORTA a purga — nunca interpretar erro como contagem zero.
        let serverCheckOk = false
        let serverRdoCount = 0
        let serverSheetCount = 0
        try {
          const rdoRes = await pb.collection('reports_rdo').getList(1, 1, { fields: 'id' })
          if (rdoRes && typeof rdoRes.totalItems === 'number') {
            serverRdoCount = rdoRes.totalItems
          } else {
            throw new Error('Resposta incompleta na contagem de RDOs (sem totalItems)')
          }
          const sheetRes = await pb.collection('field_spreadsheets').getList(1, 1, { fields: 'id' })
          if (sheetRes && typeof sheetRes.totalItems === 'number') {
            serverSheetCount = sheetRes.totalItems
          } else {
            throw new Error('Resposta incompleta na contagem de Planilhas (sem totalItems)')
          }
          serverCheckOk = true
        } catch (cntErr) {
          console.warn(
            'Contagem de registros no servidor falhou — purga de zeragem CANCELADA (cache local preservado):',
            cntErr,
          )
        }

        // Fail-safe: só purga com contagem bem-sucedida. Erro ⇒ nada é descartado.
        const purgeResult = serverCheckOk
          ? await offlineStorage.purgePreWipeOperationalData(wipeTimestamp, {
              serverCheckOk: true,
              purgeAllSynced: serverRdoCount === 0 && serverSheetCount === 0,
            })
          : { purgedRdos: 0, purgedSheets: 0 }

        if (serverCheckOk) {
          localStorage.setItem('epa_last_processed_wipe', String(wipeTimestamp))
        }

        if (purgeResult.purgedRdos > 0 || purgeResult.purgedSheets > 0) {
          console.log(
            `Anti-ressincronização: descartados ${purgeResult.purgedRdos} RDOs e ${purgeResult.purgedSheets} Planilhas pré-zeragem.`,
          )
          toast({
            title: 'Operação zerada pelo sistema',
            description: `Cache local sincronizado com a zeragem operacional do servidor (${purgeResult.purgedRdos} RDOs e ${purgeResult.purgedSheets} Planilhas antigas descartados).`,
          })
          await checkPending()
        }
      } catch (wipeCheckErr) {
        console.warn('Erro ao verificar last_operation_wipe_at:', wipeCheckErr)
      }

      // Helper to resolve project ID with multi-level lookup:
      // 1. Match local project by name/code
      // 2. Technician assigned project
      // 3. Active project from PocketBase or local cache
      // 4. Any non-deleted project
      const resolveProjectForSync = async (
        candidateId?: string,
        candidateName?: string,
      ): Promise<{ id: string; name: string } | null> => {
        try {
          const currentUserId = pb.authStore.record?.id
          const localProjects = await offlineStorage.getAllProjects()

          // A. If candidateId is already a valid non-provisional server ID, verify it exists and is not deleted
          if (candidateId && !isProvisionalId(candidateId)) {
            const foundLocal = localProjects.find((p) => p.id === candidateId)
            // If found locally and deleted or archived, don't blindly bind to it; allow fallbacks below
            if (foundLocal && !foundLocal.deleted && !foundLocal.archived) {
              return {
                id: candidateId,
                name: foundLocal.name,
              }
            }
            if (!foundLocal) {
              // Check if project exists on server and is active
              try {
                const sProj = await pb.collection('projects').getOne(candidateId)
                if (sProj && !sProj.deleted && !sProj.archived) {
                  return { id: sProj.id, name: sProj.name }
                }
              } catch {
                /* intentionally ignored */
              }
            }
          }

          // B. Match by candidateName or provisional ID in local projects
          if (candidateName || candidateId) {
            const matched = localProjects.find(
              (p) =>
                (!p.deleted &&
                  !p.archived &&
                  candidateName &&
                  p.name.trim().toLowerCase() === candidateName.trim().toLowerCase()) ||
                (candidateId && p.id === candidateId && !isProvisionalId(p.id)),
            )
            if (matched && !isProvisionalId(matched.id)) {
              return { id: matched.id, name: matched.name }
            }
          }

          // C. If technician has assigned projects, prioritize the first active one
          if (currentUserId) {
            const assignedActive = localProjects.find(
              (p) =>
                !p.deleted &&
                !p.archived &&
                p.status === 'active' &&
                !isProvisionalId(p.id) &&
                (p.assignedUsersIds || []).includes(currentUserId),
            )
            if (assignedActive) {
              return { id: assignedActive.id, name: assignedActive.name }
            }
          }

          // D. First active project from local projects
          const activeLocal = localProjects.find(
            (p) => !p.deleted && !p.archived && p.status === 'active' && !isProvisionalId(p.id),
          )
          if (activeLocal) {
            return { id: activeLocal.id, name: activeLocal.name }
          }

          // E. Any non-deleted local project
          const anyLocal = localProjects.find((p) => !p.deleted && !isProvisionalId(p.id))
          if (anyLocal) {
            return { id: anyLocal.id, name: anyLocal.name }
          }

          // F. Query server for active project assigned to technician or general active
          if (currentUserId) {
            try {
              const assignedServer = await pb.collection('projects').getList(1, 1, {
                filter: `deleted = false && archived = false && status = "active" && assigned_users ~ "${currentUserId}"`,
                sort: '-created',
              })
              if (assignedServer.items.length > 0) {
                const p = assignedServer.items[0]
                return { id: p.id, name: p.name }
              }
            } catch {
              /* intentionally ignored */
            }
          }

          const serverProjects = await pb.collection('projects').getList(1, 1, {
            filter: 'deleted = false && archived = false && status = "active"',
            sort: '-created',
          })
          if (serverProjects.items.length > 0) {
            const p = serverProjects.items[0]
            return { id: p.id, name: p.name }
          }

          // G. Any non-deleted project from server
          const anyProj = await pb.collection('projects').getList(1, 1, {
            filter: 'deleted = false',
            sort: '-created',
          })
          if (anyProj.items.length > 0) {
            const p = anyProj.items[0]
            return { id: p.id, name: p.name }
          }
        } catch (e) {
          console.warn('Could not query active project for sync fallback:', e)
        }
        return null
      }

      // -------------------------------------------------------------
      // 1. Sync Offline Projects first (so RDOs/Fields can link to real ID)
      // -------------------------------------------------------------
      const projects = await offlineStorage.getAllProjects()
      for (const proj of projects) {
        if (proj.syncStatus === 'pending_create') {
          try {
            const payload: Record<string, unknown> = {
              name: proj.name,
              epa_code: proj.code,
              location: proj.location || 'Área Operacional',
              progress: proj.progress || 0,
              status: proj.status || 'active',
              assigned_users: proj.assignedUsersIds || [],
              archived: Boolean(proj.archived),
              deleted: Boolean(proj.deleted),
              deleted_reason: proj.deletedReason || '',
              deleted_by: proj.deletedBy || undefined,
              deleted_at: proj.deletedAt || undefined,
            }
            if (proj.rawClient) payload.client = proj.rawClient
            if (proj.rawContract) payload.contract = proj.rawContract
            if (proj.rawCompany) payload.company = proj.rawCompany
            if (proj.rawArea) payload.area = proj.rawArea

            const created = await pb.collection('projects').create(payload)

            const oldId = proj.id
            await offlineStorage.deleteProject(oldId)
            proj.id = created.id
            proj.syncStatus = 'synced'
            proj.serverUpdatedAt = created.updated
            delete proj.syncError
            proj.syncAttempts = 0
            await offlineStorage.saveProject(proj)
            totalSynced++
          } catch (err: any) {
            console.error('Project create sync failed for', proj.id, err)
            totalErrors++
            const friendly = translateServerErrorMessage(err, 'project')
            const errMsg = friendly || err?.message || 'Falha ao sincronizar criação de projeto'
            errorsList.push(errMsg)
            proj.syncStatus = 'failed'
            proj.syncError = errMsg
            proj.syncAttempts = (proj.syncAttempts || 0) + 1
            await offlineStorage.saveProject(proj)
          }
        } else if (proj.syncStatus === 'pending_update') {
          try {
            const payload: Record<string, unknown> = {
              name: proj.name,
              epa_code: proj.code,
              location: proj.location || 'Área Operacional',
              progress: proj.progress || 0,
              status: proj.status || 'active',
              assigned_users: proj.assignedUsersIds || [],
              archived: Boolean(proj.archived),
              deleted: Boolean(proj.deleted),
              deleted_reason: proj.deletedReason || '',
              deleted_by: proj.deletedBy || undefined,
              deleted_at: proj.deletedAt || undefined,
            }
            if (proj.rawClient) payload.client = proj.rawClient
            if (proj.rawContract) payload.contract = proj.rawContract
            if (proj.rawCompany) payload.company = proj.rawCompany
            if (proj.rawArea) payload.area = proj.rawArea
            if (proj.base_sheet_rdo !== undefined) payload.base_sheet_rdo = proj.base_sheet_rdo
            if (proj.base_sheet_field !== undefined)
              payload.base_sheet_field = proj.base_sheet_field
            if (proj.base_sheet_published !== undefined)
              payload.base_sheet_published = proj.base_sheet_published
            if (proj.base_sheet_updated_at !== undefined)
              payload.base_sheet_updated_at = proj.base_sheet_updated_at

            const updated = await pb.collection('projects').update(proj.id, payload)
            proj.syncStatus = 'synced'
            proj.serverUpdatedAt = updated.updated
            delete proj.syncError
            proj.syncAttempts = 0
            await offlineStorage.saveProject(proj)
            totalSynced++
          } catch (err: any) {
            console.error('Project update sync failed for', proj.id, err)
            if (err?.status === 404) {
              console.warn('Server project not found (404), discarding local item:', proj.id)
              await offlineStorage.deleteProject(proj.id)
              continue
            }
            totalErrors++
            const friendly = translateServerErrorMessage(err, 'project')
            const errMsg = friendly || err?.message || 'Falha ao sincronizar alteração de projeto'
            errorsList.push(errMsg)
            proj.syncStatus = 'failed'
            proj.syncError = errMsg
            proj.syncAttempts = (proj.syncAttempts || 0) + 1
            await offlineStorage.saveProject(proj)
          }
        }
      }

      // -------------------------------------------------------------
      // 1.1 Cache Active Wells for all available Projects
      // -------------------------------------------------------------
      try {
        const activeProjects = await pb.collection('projects').getFullList({
          filter: 'deleted = false',
          fields: 'id',
        })
        for (const pr of activeProjects) {
          try {
            const serverWells = await pb.collection('wells').getFullList({
              filter: `project = "${pr.id}" && active = true`,
              sort: 'identification',
            })
            if (serverWells && serverWells.length > 0) {
              await offlineStorage.saveProjectWells(pr.id, serverWells)
            }
          } catch (wellErr) {
            console.warn(`Could not cache wells for project ${pr.id}:`, wellErr)
          }
        }
      } catch (wellsSyncErr) {
        console.warn('Could not sync active wells during syncNow:', wellsSyncErr)
      }
      // -------------------------------------------------------------
      // 2. Sync RDOs
      // -------------------------------------------------------------
      const rdos = await offlineStorage.getAllRdos()
      for (const rdo of rdos) {
        // Defensive check: if item has a provisional ID but syncStatus is pending_update, treat as pending_create
        if (isProvisionalId(rdo.id)) {
          if (rdo.syncStatus === 'pending_update') {
            rdo.syncStatus = 'pending_create'
            await offlineStorage.saveRdo(rdo)
          }
        }

        // Limite de 3 tentativas para itens que falharam com erro 400 ou fatal
        if (rdo.syncStatus === 'failed' && (rdo.syncAttempts || 0) >= 3) {
          continue
        }

        if (rdo.syncStatus === 'pending_create') {
          try {
            // CORREÇÃO (sincronização RDO): atribui token de idempotência ÚNICO.
            // Nunca derivar o token de rdo.id nem herdar o token de outro
            // registro — token herdado/derivado de ID colide com o RDO antigo no
            // servidor (400 no CREATE ou adoção silenciosa do registro errado).
            const generateRdoClientToken = (): string => {
              const uuid =
                typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                  ? crypto.randomUUID().replace(/-/g, '')
                  : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}${Math.random()
                      .toString(36)
                      .slice(2, 8)}`
              return `rdo_${uuid}`
            }
            // Tokens legados no formato 'rdo_' + id de 15 chars eram derivados de
            // ID (provisório ou de outro registro) e colidem: regenera sempre.
            let clientToken = rdo.client_token || ''
            if (!clientToken || /^rdo_[a-z0-9]{15}$/.test(clientToken)) {
              clientToken = generateRdoClientToken()
              rdo.client_token = clientToken
            }

            // Idempotência: verificar se já existe no servidor com esse client_token
            let existingRecord: any = null
            try {
              existingRecord = await pb
                .collection('reports_rdo')
                .getFirstListItem(`client_token = "${clientToken}"`)
            } catch {
              // não encontrado no servidor, prossegue com criação
            }

            // Se já existe no servidor, vincula sem duplicar.
            // CORREÇÃO (sincronização RDO): só adotar o registro existente quando
            // ele é REALMENTE este RDO (mesmo projeto + data + título). Um token
            // herdado de outro RDO colidia aqui e o app marcava 'synced' sem
            // enviar nada — o "Enviar para aprovação" nunca chegava ao servidor.
            // Em caso de colisão: regenera o token e cria um registro NOVO, sem
            // sobrescrever o RDO antigo e sem descartar o conteúdo local.
            if (existingRecord) {
              const rawReportDate = String(rdo.reportDate || '')
              const localDateIso = rawReportDate.includes('-')
                ? rawReportDate.slice(0, 10)
                : String(brDateToIso(rawReportDate) || '').slice(0, 10)
              const sameLogicalRecord =
                String(existingRecord.project || '') === String(rdo.projectId || '') &&
                String(existingRecord.report_date || '').slice(0, 10) === localDateIso &&
                String(existingRecord.activity_title || '') === String(rdo.activityTitle || '')
              if (!sameLogicalRecord) {
                clientToken = generateRdoClientToken()
                rdo.client_token = clientToken
                existingRecord = null
              }
            }
            if (existingRecord) {
              const serverStatus = String(existingRecord.status || 'draft')
              const localNeedsPush =
                (rdo.status === 'submitted' || rdo.status === 'approved') &&
                (serverStatus === 'draft' || serverStatus === 'returned')
              await offlineStorage.deleteRdo(rdo.id)
              rdo.id = existingRecord.id
              rdo.number = existingRecord.number
              if (existingRecord.submitted_at) rdo.submittedAt = existingRecord.submitted_at
              if (existingRecord.approved_at) rdo.approvedAt = existingRecord.approved_at
              rdo.serverUpdatedAt = existingRecord.updated
              delete rdo.syncError
              rdo.syncAttempts = 0
              // Nunca marcar 'synced' se o servidor ainda não tem o envio para
              // aprovação: re-enfileira como pending_update para persistir
              // status/submitted_at no servidor com o conteúdo local (a fila não
              // confirma sem o servidor; nada é descartado).
              if (localNeedsPush) {
                rdo.syncStatus = 'pending_update'
                await offlineStorage.saveRdo(rdo)
                continue
              }
              rdo.syncStatus = 'synced'
              await offlineStorage.saveRdo(rdo)
              totalSynced++
              continue
            }

            // Resolve project ID com lookup inteligente
            const resolvedProject = await resolveProjectForSync(rdo.projectId, rdo.projectName)
            let targetProjectId = resolvedProject?.id || ''
            if (targetProjectId) {
              rdo.projectId = targetProjectId
              if (resolvedProject?.name) rdo.projectName = resolvedProject.name
            } else {
              // Se não há projeto vinculado, NÃO enviar payload inválido para o servidor.
              // Mantém localmente com pending_create e emite aviso explicativo no painel.
              rdo.syncStatus = 'pending_create'
              const warnMsg =
                'Registro salvo localmente. Aguardando vinculação de projeto ativo pelo Administrador para envio ao servidor.'
              rdo.syncError = warnMsg
              errorsList.push(warnMsg)
              await offlineStorage.saveRdo(rdo)
              continue
            }

            // Resolve performed_by and supervised_by with logged-in user fallback
            const currentUserId = pb.authStore.record?.id || ''
            const targetPerformedBy =
              rdo.performedBy && !isProvisionalId(rdo.performedBy) ? rdo.performedBy : currentUserId
            const targetSupervisedBy =
              rdo.supervisedBy && !isProvisionalId(rdo.supervisedBy)
                ? rdo.supervisedBy
                : currentUserId

            if (!targetPerformedBy) {
              throw new Error('Responsável pela execução (performed_by) é obrigatório.')
            }

            const sanitizedReportDate =
              brDateToIso(rdo.reportDate) || new Date().toISOString().slice(0, 10)
            const payload: Record<string, unknown> = {
              project: targetProjectId,
              empresa_executora: rdo.companyName || 'EPA Gestão Ambiental',
              report_date: sanitizedReportDate,
              weather: rdo.weather || 'Sol',
              location: rdo.location || '',
              performed_by: targetPerformedBy,
              supervised_by: targetSupervisedBy || undefined,
              activity_title: rdo.activityTitle || 'Sem título',
              activity_description: rdo.activityDescription || '',
              time_displacement: rdo.timeDisplacement || '',
              time_waiting: rdo.timeWaiting || '',
              interferences: rdo.interferences || '',
              plan_changes: rdo.planChanges || '',
              accidents: rdo.accidents || '',
              status: rdo.status || 'draft',
              review_notes: rdo.reviewNotes || '',
              returned_fields: rdo.returned_fields || [],
              change_history: rdo.change_history || [],
              archived: Boolean(rdo.archived),
              deleted: Boolean(rdo.deleted),
              deleted_reason: rdo.deletedReason || '',
              deleted_by: rdo.deletedBy || undefined,
              deleted_at: rdo.deletedAt || undefined,
              client_token: clientToken,
              ...(rdo.admin_snapshot ? { admin_snapshot: rdo.admin_snapshot } : {}),
            }
            // Deixar o backend calcular o número sequencial atômico (1, 2, 3...)
            if (rdo.number && rdo.number > 0 && !isProvisionalId(rdo.id)) {
              payload.number = rdo.number
            }
            // Submissão com adoção atômica do ID do servidor
            const oldRdoId = rdo.id
            const sanitizedCreatePayload = sanitizeRdoPayload(payload)
            // Garante que nenhum id provisório seja passado no create
            delete (sanitizedCreatePayload as any).id
            let record: any
            try {
              record = await pb.collection('reports_rdo').create(sanitizedCreatePayload)
            } catch (createErr: any) {
              // CORREÇÃO (sincronização RDO): colisão de client_token (índice
              // único / conflito) não pode descartar o registro — regenera o
              // token e tenta uma única vez; demais erros seguem o fluxo
              // normal (400/403 permanecem na fila, sem apagar dados).
              const isTokenCollision =
                createErr?.status === 400 &&
                (createErr?.response?.data?.client_token ||
                  /client_token|unique/i.test(String(createErr?.message || '')))
              if (!isTokenCollision) throw createErr
              const freshToken = generateRdoClientToken()
              rdo.client_token = freshToken
              ;(sanitizedCreatePayload as any).client_token = freshToken
              record = await pb.collection('reports_rdo').create(sanitizedCreatePayload)
            }

            // Imediatamente adota o ID oficial do servidor na ficha local, eliminando o ID provisório
            await offlineStorage.deleteRdo(oldRdoId)
            rdo.id = record.id
            rdo.number = record.number
            rdo.submittedAt =
              record.submitted_at || (record.status === 'submitted' ? record.updated : undefined)
            rdo.approvedAt =
              record.approved_at || (record.status === 'approved' ? record.updated : undefined)
            rdo.returnedAt =
              record.returned_at || (record.status === 'returned' ? record.updated : undefined)
            rdo.serverCreatedAt = record.created
            rdo.serverUpdatedAt = record.updated

            // create wells - sincronizados como parte da unidade lógica
            for (const well of rdo.wells || []) {
              const wellIdClean = String(well.well_id || '').trim()
              if (!wellIdClean) continue

              // Sanitização: completion_date vazio -> null ou ISO válido (YYYY-MM-DD), nunca undefined
              const sanitizedDate = sanitizeWellCompletionDate(well.completion_date)

              try {
                const createdWellRec = await pb.collection('report_wells').create({
                  report: record.id,
                  well_id: wellIdClean,
                  depth:
                    well.depth !== undefined &&
                    well.depth !== null &&
                    String(well.depth).trim() !== ''
                      ? Number(well.depth)
                      : undefined,
                  completion_date: sanitizedDate,
                  diameter: well.diameter ? String(well.diameter).trim() : undefined,
                })
                well.id = createdWellRec.id
              } catch (wellErr) {
                console.warn('Failed to sync well for RDO create:', wellErr)
              }
            }

            // Sync photos (field photo + general photos)
            const allPhotosToSync: Array<{
              id?: string
              image?: string
              caption?: string
              order: number
              dataUrl?: string
              category?: 'general' | 'field_inspection'
            }> = []

            if (rdo.fieldPhoto?.dataUrl || rdo.fieldPhoto?.image) {
              allPhotosToSync.push({
                ...rdo.fieldPhoto,
                order: 0,
                category: 'field_inspection',
              })
            }

            if (rdo.photos && rdo.photos.length > 0) {
              rdo.photos.forEach((p, idx) => {
                allPhotosToSync.push({
                  ...p,
                  order: idx + 1,
                  category: p.category || 'general',
                })
              })
            }

            let photoErrorsCount = 0
            for (const p of allPhotosToSync) {
              try {
                if (p.dataUrl && p.dataUrl.startsWith('data:image/')) {
                  const ext =
                    p.dataUrl.substring('data:image/'.length, p.dataUrl.indexOf(';')) || 'jpeg'
                  const file = await dataUrlToFile(p.dataUrl, `photo_${Date.now()}.${ext}`)
                  const photoFd = new FormData()
                  photoFd.append('report', record.id)
                  photoFd.append('image', file)
                  photoFd.append(
                    'caption',
                    p.caption ||
                      (p.category === 'field_inspection'
                        ? 'Fotografia do campo/inspeção'
                        : 'Foto do RDO'),
                  )
                  photoFd.append('order', String(p.order))
                  photoFd.append('category', p.category || 'general')
                  const createdPhoto = await pb.collection('report_photos').create(photoFd)

                  // Atualiza localmente a referência da foto com o arquivo persistido no servidor
                  if (p.category === 'field_inspection' && rdo.fieldPhoto) {
                    rdo.fieldPhoto.image = createdPhoto.image
                    delete rdo.fieldPhoto.dataUrl
                  } else if (rdo.photos) {
                    const matched = rdo.photos.find((ph) => ph.order === p.order)
                    if (matched) {
                      matched.image = createdPhoto.image
                      delete matched.dataUrl
                    }
                  }
                }
              } catch (photoErr: any) {
                photoErrorsCount++
                console.warn('Could not sync photo for RDO:', photoErr)
              }
            }

            if (photoErrorsCount > 0) {
              // Se o upload de fotos falhar, o RDO permanece pendente com aviso claro
              rdo.syncStatus = 'failed'
              rdo.serverUpdatedAt = record.updated
              const rdoDisplay =
                record.number || rdo.number
                  ? `RDO Nº ${record.number || rdo.number}`
                  : 'RDO Offline'
              const warnMsg = `${rdoDisplay} criado no servidor, porém ${photoErrorsCount} foto(s) falharam no upload. As fotos foram preservadas localmente e serão reenviadas na próxima sincronização.`
              rdo.syncError = warnMsg
              errorsList.push(warnMsg)
              totalErrors++
              await offlineStorage.saveRdo(rdo)
            } else {
              rdo.syncStatus = 'synced'
              rdo.serverUpdatedAt = record.updated
              delete rdo.syncError
              rdo.syncAttempts = 0
              await offlineStorage.saveRdo(rdo)
              totalSynced++
            }
          } catch (err: any) {
            console.error('Error syncing offline RDO create:', err)
            const errStatusCreate = err?.status ?? err?.statusCode ?? 0
            if (errStatusCreate === 401 && (await refreshSessionOrFalse())) {
              // Sessão renovada: recoloca na fila sem queimar tentativas (sem perda de dado)
              rdo.syncStatus = 'pending_create'
              delete rdo.syncError
              await offlineStorage.saveRdo(rdo)
              continue
            }
            totalErrors++
            const is400 = err?.status === 400 || err?.statusCode === 400
            const friendly = translateServerErrorMessage(err, 'rdo')
            const errMsg = friendly || err?.message || 'Falha ao sincronizar criação de RDO'
            errorsList.push(errMsg)
            rdo.syncStatus = 'failed'
            rdo.syncError = errMsg
            rdo.syncAttempts = (rdo.syncAttempts || 0) + 1
            // Se for erro 400 de validação fatal ou atingiu 3 tentativas, interrompe retentativas automáticas em loop
            if (is400 && rdo.syncAttempts >= 3) {
              rdo.syncError = `${errMsg} (Limite de tentativas atingido. Edite e salve o registro para corrigir).`
            }
            await offlineStorage.saveRdo(rdo)
          }
        } else if (rdo.syncStatus === 'pending_update') {
          // If the ID is provisional, it never existed on the server: route directly to pending_create
          if (isProvisionalId(rdo.id)) {
            rdo.syncStatus = 'pending_create'
            await offlineStorage.saveRdo(rdo)
            continue
          }

          try {
            // Check conflict
            let serverRecord: any = null
            try {
              serverRecord = await pb.collection('reports_rdo').getOne(rdo.id)
            } catch (fetchErr: any) {
              if (fetchErr?.status === 404) {
                // Registro foi excluído permanentemente no servidor: remove da fila e do armazenamento local
                console.warn('Server RDO not found (404), discarding local item:', rdo.id)
                await offlineStorage.deleteRdo(rdo.id)
                continue
              }
              throw fetchErr
            }

            // Se o registro no servidor já foi marcado com soft-delete (deleted = true)
            if (serverRecord?.deleted) {
              console.warn('Server RDO marked as deleted=true, discarding local item:', rdo.id)
              await offlineStorage.deleteRdo(rdo.id)
              continue
            }

            // Trava de integridade offline para Técnico: se no servidor o RDO já está 'submitted' ou 'approved',
            // ou se o Técnico está tentando alterar um RDO que localmente já estava enviado/aprovado
            const userRole = pb.authStore.record?.role
            if (userRole === 'technician') {
              const serverStatus = serverRecord?.status
              // Se o documento no servidor já está submitted ou approved, e localmente é apenas uma edição de dados
              // (não a transição inicial para submitted a partir de draft/returned)
              if (
                serverStatus === 'submitted' ||
                serverStatus === 'approved' ||
                rdo.status === 'approved'
              ) {
                // Aborta envio indevido e marca falha explicativa sem corromper o documento
                const lockMsg =
                  'RDO enviado para aprovação ou aprovado: edição bloqueada para técnico. Aguarde a liberação do Administrador.'
                rdo.syncStatus = 'failed'
                rdo.syncError = lockMsg
                await offlineStorage.saveRdo(rdo)
                totalErrors++
                errorsList.push(lockMsg)
                continue
              }
            }

            // Regra do merge seguro / integridade contra sobrescrita:
            // 1. Se o escritório já alterou no servidor (serverRecord.updated > lastModified ou diferente de serverUpdatedAt)
            // 2. Se o status no servidor foi avançado para 'approved' ou 'submitted' por outro usuário
            const serverUpdatedTime = new Date(serverRecord.updated).getTime()
            const hasServerChange =
              (rdo.serverUpdatedAt &&
                serverRecord.updated !== rdo.serverUpdatedAt &&
                serverUpdatedTime > rdo.lastModified) ||
              (serverRecord.status === 'approved' && rdo.status !== 'approved')

            if (hasServerChange) {
              rdo.syncStatus = 'conflict'
              await offlineStorage.saveRdo(rdo)
              setConflicts((prev) => [
                ...prev.filter((c) => c.id !== rdo.id),
                {
                  id: rdo.id,
                  type: 'rdo',
                  localData: rdo,
                  serverData: serverRecord as unknown as Record<string, unknown>,
                },
              ])
              const conflictRdoLabel =
                typeof rdo.number === 'number' && rdo.number > 0
                  ? `RDO Nº ${rdo.number}`
                  : 'RDO Offline'
              toast({
                title: 'Conflito detectado',
                description: `O ${conflictRdoLabel} foi alterado ou aprovado pelo escritório. A versão do servidor foi preservada para revisão.`,
                variant: 'destructive',
              })
              continue
            }

            const sanitizedUpdateReportDate =
              brDateToIso(rdo.reportDate) || new Date().toISOString().slice(0, 10)
            const payload: Record<string, unknown> = {
              number: rdo.number,
              report_date: sanitizedUpdateReportDate,
              weather: rdo.weather,
              location: rdo.location || '',
              performed_by: rdo.performedBy,
              supervised_by: rdo.supervisedBy || undefined,
              activity_title: rdo.activityTitle,
              activity_description: rdo.activityDescription,
              time_displacement: rdo.timeDisplacement || '',
              time_waiting: rdo.timeWaiting || '',
              interferences: rdo.interferences || '',
              plan_changes: rdo.planChanges || '',
              accidents: rdo.accidents || '',
              status: rdo.status,
              submitted_at: rdo.submittedAt || undefined,
              review_notes: rdo.reviewNotes || '',
              returned_fields: rdo.returned_fields || [],
              change_history: rdo.change_history || [],
              archived: Boolean(rdo.archived),
              deleted: Boolean(rdo.deleted),
              deleted_reason: rdo.deletedReason || '',
              deleted_by: rdo.deletedBy || undefined,
              deleted_at: rdo.deletedAt || undefined,
              ...(rdo.admin_snapshot ? { admin_snapshot: rdo.admin_snapshot } : {}),
            }
            if (rdo.companyName !== undefined && pb.authStore.record?.role !== 'technician') {
              payload.empresa_executora = rdo.companyName
            }
            if (rdo.projectId && rdo.projectId.trim()) {
              payload.project = rdo.projectId
            }

            // CORREÇÃO 400: a API rule de UPDATE de reports_rdo exige que o corpo
            // NÃO contenha number/project/archived/deleted* — strip antes de enviar
            // (espelha o strip já validado de field_spreadsheets).
            const sanitizedUpdatePayload = stripProtectedFieldsForRdoUpdate(
              sanitizeRdoPayload(payload),
            )
            const updated = await pb
              .collection('reports_rdo')
              .update(rdo.id, sanitizedUpdatePayload)
            if (updated.number) rdo.number = updated.number
            if (updated.submitted_at) rdo.submittedAt = updated.submitted_at
            if (updated.approved_at) rdo.approvedAt = updated.approved_at
            if (updated.returned_at) rdo.returnedAt = updated.returned_at
            if (updated.created) rdo.serverCreatedAt = updated.created

            // Sincronizar poços de report_wells no UPDATE:
            // Busca os poços atualmente existentes no servidor para este relatório
            try {
              const existingServerWells = await pb
                .collection('report_wells')
                .getFullList({ filter: `report = "${rdo.id}"` })

              const localWells = rdo.wells || []
              const activeServerWellIds = new Set<string>()

              for (const well of localWells) {
                const wellIdClean = String(well.well_id || '').trim()
                if (!wellIdClean) continue

                // Sanitização: completion_date vazio -> null ou ISO válido (YYYY-MM-DD), nunca undefined
                const sanitizedDate = sanitizeWellCompletionDate(well.completion_date)

                const wellPayload = {
                  report: rdo.id,
                  well_id: wellIdClean,
                  depth:
                    well.depth !== undefined &&
                    well.depth !== null &&
                    String(well.depth).trim() !== ''
                      ? Number(well.depth)
                      : undefined,
                  completion_date: sanitizedDate,
                  diameter: well.diameter ? String(well.diameter).trim() : undefined,
                }
                // Se possui id persistido no servidor que bate com a lista remota
                const matchedServerWell = well.id
                  ? existingServerWells.find((sw) => sw.id === well.id)
                  : existingServerWells.find((sw) => sw.well_id === well.well_id)

                if (matchedServerWell) {
                  try {
                    const updatedWell = await pb
                      .collection('report_wells')
                      .update(matchedServerWell.id, wellPayload)
                    well.id = updatedWell.id
                    activeServerWellIds.add(updatedWell.id)
                  } catch (updateErr) {
                    console.warn('Erro ao atualizar poço do RDO no servidor:', updateErr)
                  }
                } else {
                  try {
                    const createdWell = await pb.collection('report_wells').create(wellPayload)
                    well.id = createdWell.id
                    activeServerWellIds.add(createdWell.id)
                  } catch (createErr) {
                    console.warn('Erro ao criar poço do RDO no servidor:', createErr)
                  }
                }
              }

              // Excluir poços que foram removidos localmente pelo Admin
              for (const serverWell of existingServerWells) {
                if (!activeServerWellIds.has(serverWell.id)) {
                  try {
                    await pb.collection('report_wells').delete(serverWell.id)
                  } catch (delErr) {
                    console.warn('Erro ao remover poço excluído do RDO:', delErr)
                  }
                }
              }
            } catch (wellsSyncErr) {
              console.warn(
                'Falha ao sincronizar poços (report_wells) na atualização do RDO:',
                wellsSyncErr,
              )
            }

            // Sync photos with dataUrl
            const photosToSync: Array<{
              id?: string
              image?: string
              caption?: string
              order: number
              dataUrl?: string
              category?: 'general' | 'field_inspection'
            }> = []

            if (rdo.fieldPhoto?.dataUrl && rdo.fieldPhoto.dataUrl.startsWith('data:image/')) {
              photosToSync.push({
                ...rdo.fieldPhoto,
                order: 0,
                category: 'field_inspection',
              })
            }

            for (const p of rdo.photos || []) {
              if (p.dataUrl && p.dataUrl.startsWith('data:image/')) {
                photosToSync.push({
                  ...p,
                  order: p.order,
                  category: p.category || 'general',
                })
              }
            }

            let updatePhotoErrorsCount = 0
            for (const p of photosToSync) {
              try {
                if (p.dataUrl && p.dataUrl.startsWith('data:image/')) {
                  const ext =
                    p.dataUrl.substring('data:image/'.length, p.dataUrl.indexOf(';')) || 'jpeg'
                  const file = await dataUrlToFile(p.dataUrl, `photo_${Date.now()}.${ext}`)
                  const photoFd = new FormData()
                  photoFd.append('report', rdo.id)
                  photoFd.append('image', file)
                  photoFd.append(
                    'caption',
                    p.caption ||
                      (p.category === 'field_inspection'
                        ? 'Fotografia do campo/inspeção'
                        : 'Foto do RDO'),
                  )
                  photoFd.append('order', String(p.order))
                  photoFd.append('category', p.category || 'general')
                  const createdPhoto = await pb.collection('report_photos').create(photoFd)

                  // Atualiza localmente a referência da foto com o arquivo persistido no servidor
                  if (p.category === 'field_inspection' && rdo.fieldPhoto) {
                    rdo.fieldPhoto.image = createdPhoto.image
                    delete rdo.fieldPhoto.dataUrl
                  } else if (rdo.photos) {
                    const matched = rdo.photos.find((ph) => ph.order === p.order)
                    if (matched) {
                      matched.image = createdPhoto.image
                      delete matched.dataUrl
                    }
                  }
                }
              } catch (photoErr: any) {
                updatePhotoErrorsCount++
                console.warn('Could not sync photo for RDO update:', photoErr)
              }
            }

            if (updatePhotoErrorsCount > 0) {
              // Se o upload de fotos falhar na atualização, o item permanece pendente com aviso claro
              rdo.syncStatus = 'failed'
              rdo.serverUpdatedAt = updated.updated
              const rdoUpdateDisplay =
                updated.number || rdo.number
                  ? `RDO Nº ${updated.number || rdo.number}`
                  : 'RDO Offline'
              const warnMsg = `${rdoUpdateDisplay} atualizado, porém ${updatePhotoErrorsCount} foto(s) falharam no upload. As fotos continuam salvas no dispositivo para nova tentativa.`
              rdo.syncError = warnMsg
              errorsList.push(warnMsg)
              totalErrors++
              await offlineStorage.saveRdo(rdo)
            } else {
              rdo.syncStatus = 'synced'
              rdo.serverUpdatedAt = updated.updated
              delete rdo.syncError
              rdo.syncAttempts = 0
              await offlineStorage.saveRdo(rdo)
              totalSynced++
            }
          } catch (err: any) {
            console.error('Error syncing offline RDO update:', err)
            const errStatusRdoUpd = err?.status ?? err?.statusCode ?? 0
            if (errStatusRdoUpd === 404) {
              console.warn('Server RDO update 404, discarding local item:', rdo.id)
              await offlineStorage.deleteRdo(rdo.id)
              continue
            }
            if (errStatusRdoUpd === 401) {
              if (await refreshSessionOrFalse()) {
                rdo.syncStatus = 'pending_update'
                delete rdo.syncError
                await offlineStorage.saveRdo(rdo)
                continue
              }
              // Sessão irrecuperável (token já descartado): finaliza com mensagem clara,
              // sem descartar o dado local.
              totalErrors++
              const expiredMsg =
                'Sua sessão expirou. Faça login novamente e toque em Reenviar — os dados do RDO estão preservados.'
              errorsList.push(expiredMsg)
              rdo.syncStatus = 'failed'
              rdo.syncError = expiredMsg
              rdo.syncAttempts = Math.max((rdo.syncAttempts || 0) + 1, 3)
              await offlineStorage.saveRdo(rdo)
              continue
            }
            totalErrors++
            const is400 = err?.status === 400 || err?.statusCode === 400
            const friendly = translateServerErrorMessage(err, 'rdo')
            const errMsg = friendly || err?.message || 'Falha ao sincronizar atualização de RDO'
            errorsList.push(errMsg)
            rdo.syncStatus = 'failed'
            rdo.syncError = errMsg
            rdo.syncAttempts = (rdo.syncAttempts || 0) + 1
            if (is400 && rdo.syncAttempts >= 3) {
              rdo.syncError = `${errMsg} (Limite de tentativas atingido. Edite e salve o registro para corrigir).`
            }
            await offlineStorage.saveRdo(rdo)
          }
        }
      }

      // -------------------------------------------------------------
      // 3. Sync Field Sheets
      // -------------------------------------------------------------
      const fields = await offlineStorage.getAllFieldSheets()
      for (const sheet of fields) {
        // Defensive check: if item has a provisional ID but syncStatus is pending_update, treat as pending_create
        if (isProvisionalId(sheet.id)) {
          if (sheet.syncStatus === 'pending_update') {
            sheet.syncStatus = 'pending_create'
            await offlineStorage.saveFieldSheet(sheet)
          }
        }

        // Limite de 3 tentativas para itens que falharam com erro 400 ou fatal
        if (sheet.syncStatus === 'failed' && (sheet.syncAttempts || 0) >= 3) {
          continue
        }

        // Validação preventiva do hidrômetro antes de qualquer chamada ao servidor.
        // Inclui fichas locais + servidor (se online) ordenadas por cronologia.
        let syncCandidateSheets = [...fields]
        if (navigator.onLine && pb.authStore.isValid && sheet.projectId) {
          try {
            const serverSheets = await pb.collection('field_spreadsheets').getList(1, 50, {
              filter: `deleted = false && id != "${sheet.id}"`,
              sort: '-date,-created',
            })
            const mappedServer: SheetWithExtraction[] = serverSheets.items.map((r: any) => ({
              id: r.id,
              date: r.date,
              created: r.created,
              extraction_data: r.extraction_data,
              deleted: r.deleted,
            }))
            // Une locais e servidor evitando duplicidade por ID
            const seen = new Set(syncCandidateSheets.map((s) => s.id))
            for (const s of mappedServer) {
              if (!seen.has(s.id)) {
                syncCandidateSheets.push(s as any)
                seen.add(s.id)
              }
            }
          } catch {
            // mantém syncCandidateSheets locais se falhar
          }
        }

        const hydrometerCheck = validateHydrometerReadings(
          sheet.extraction_data,
          syncCandidateSheets,
          sheet.id,
        )
        if (!hydrometerCheck.valid) {
          sheet.syncStatus = 'failed'
          sheet.syncError = HYDROMETER_ERROR_MESSAGE
          sheet.syncAttempts = (sheet.syncAttempts || 0) + 1
          await offlineStorage.saveFieldSheet(sheet)
          totalErrors++
          errorsList.push(HYDROMETER_ERROR_MESSAGE)
          continue
        }

        if (sheet.syncStatus === 'pending_create') {
          try {
            // Atribui token de idempotência estável para a Planilha offline
            const clientToken = sheet.client_token || `sheet_${sheet.id}`
            sheet.client_token = clientToken

            // Idempotência: verificar se já existe no servidor com esse client_token
            let existingRecord: any = null
            try {
              existingRecord = await pb
                .collection('field_spreadsheets')
                .getFirstListItem(`client_token = "${clientToken}"`)
            } catch {
              // não encontrado no servidor, prossegue com criação
            }

            if (existingRecord) {
              await offlineStorage.deleteFieldSheet(sheet.id)
              sheet.id = existingRecord.id
              sheet.number = existingRecord.number
              sheet.syncStatus = 'synced'
              sheet.serverUpdatedAt = existingRecord.updated
              delete sheet.syncError
              sheet.syncAttempts = 0
              await offlineStorage.saveFieldSheet(sheet)
              totalSynced++
              continue
            }

            // Resolve project ID com lookup inteligente
            const resolvedProject = await resolveProjectForSync(sheet.projectId, sheet.projectName)
            let targetProjectId = resolvedProject?.id || ''
            if (targetProjectId) {
              sheet.projectId = targetProjectId
              if (resolvedProject?.name) sheet.projectName = resolvedProject.name
            } else {
              // Se não há projeto vinculado, NÃO enviar payload inválido para o servidor.
              // Mantém localmente com pending_create e emite aviso explicativo no painel.
              sheet.syncStatus = 'pending_create'
              const warnMsg =
                'Registro salvo localmente. Aguardando vinculação de projeto ativo pelo Administrador para envio ao servidor.'
              sheet.syncError = warnMsg
              errorsList.push(warnMsg)
              await offlineStorage.saveFieldSheet(sheet)
              continue
            }

            const currentUserId = pb.authStore.record?.id || ''
            const targetOperator =
              sheet.operator && !isProvisionalId(sheet.operator) ? sheet.operator : currentUserId

            const sanitizedSheetDate =
              brDateToIso(sheet.date) || new Date().toISOString().slice(0, 10)
            const payload: Record<string, unknown> = {
              project: targetProjectId,
              operator: targetOperator,
              date: sanitizedSheetDate,
              area: sheet.area || 'Geral',
              weather: sheet.weather || 'Sol',
              pluviometer:
                sheet.pluviometer === null || sheet.pluviometer === undefined
                  ? ''
                  : String(sheet.pluviometer),
              morning_time: sheet.morning_time || '',
              afternoon_time: sheet.afternoon_time || '',
              infiltration_morning_time: sheet.infiltration_morning_time || '',
              infiltration_afternoon_time: sheet.infiltration_afternoon_time || '',
              extraction_data: sheet.extraction_data || [],
              infiltration_data: sheet.infiltration_data || {},
              nutrient_done: Boolean(sheet.nutrient_done),
              nutrient_map_kg:
                sheet.nutrient_map_kg === null || sheet.nutrient_map_kg === undefined
                  ? ''
                  : String(sheet.nutrient_map_kg),
              nutrient_ureia_kg:
                sheet.nutrient_ureia_kg === null || sheet.nutrient_ureia_kg === undefined
                  ? ''
                  : String(sheet.nutrient_ureia_kg),
              compressor_data: sheet.compressor_data || {},
              oil_removal_data: sheet.oil_removal_data || {},
              waste_liquid_qty:
                sheet.waste_liquid_qty === null || sheet.waste_liquid_qty === undefined
                  ? ''
                  : String(sheet.waste_liquid_qty),
              waste_solid_qty:
                sheet.waste_solid_qty === null || sheet.waste_solid_qty === undefined
                  ? ''
                  : String(sheet.waste_solid_qty),
              env_5s_check: Boolean(sheet.env_5s_check),
              env_checklist_monthly: Boolean(sheet.env_checklist_monthly),
              observations: sheet.observations || '',
              status: sheet.status || 'draft',
              review_notes: sheet.reviewNotes || '',
              returned_fields: sheet.returned_fields || [],
              change_history: sheet.change_history || [],
              archived: Boolean(sheet.archived),
              deleted: Boolean(sheet.deleted),
              deleted_reason: sheet.deletedReason || '',
              deleted_by: sheet.deletedBy || undefined,
              deleted_at: sheet.deletedAt || undefined,
              client_token: clientToken,
              ...(sheet.admin_snapshot ? { admin_snapshot: sheet.admin_snapshot } : {}),
              // Snapshot da Configuração de Áreas: sobrevive a salvar/filar/sincronizar
              ...(sheet.area_config_snapshot
                ? { area_config_snapshot: sheet.area_config_snapshot }
                : {}),
            }

            // Submissão com adoção atômica do ID do servidor
            const oldSheetId = sheet.id
            const sanitizedCreateSheetPayload = sanitizeFieldSpreadsheetPayload(payload)
            // Garante que nenhum id provisório seja passado no create
            delete (sanitizedCreateSheetPayload as any).id
            let created: any
            try {
              created = await pb
                .collection('field_spreadsheets')
                .create(sanitizedCreateSheetPayload)
            } catch (crErr: any) {
              const crStatus = crErr?.status ?? crErr?.statusCode ?? 0
              // 401/403 no create também podem ser sessão rejeitada: renova e repete UMA vez.
              if (crStatus === 401 || crStatus === 403) {
                console.warn('POST 401/403 na fila de create — renovando sessão:', crErr)
                const refreshed = await refreshSessionOrFalse()
                if (!refreshed) throw crErr
                created = await pb
                  .collection('field_spreadsheets')
                  .create(sanitizedCreateSheetPayload)
              } else {
                throw crErr
              }
            }

            // CONFIRMAÇÃO POR RECONSULTA: 'synced' só após reler o registro do
            // servidor e confirmar que ele existe com os dados gravados.
            const confirmCreate = await confirmSheetSyncedOnServer(created.id)
            if (!confirmCreate) {
              throw Object.assign(
                new Error('Falha ao confirmar gravação da planilha no servidor'),
                { status: 0 },
              )
            }

            // Imediatamente adota o ID oficial do servidor na ficha local, eliminando o ID provisório
            await offlineStorage.deleteFieldSheet(oldSheetId)
            sheet.id = confirmCreate.id
            sheet.number = confirmCreate.number
            sheet.submittedAt =
              confirmCreate.submitted_at ||
              (confirmCreate.status === 'submitted' ? confirmCreate.updated : undefined)
            sheet.approvedAt =
              confirmCreate.approved_at ||
              (confirmCreate.status === 'approved' ? confirmCreate.updated : undefined)
            sheet.returnedAt =
              confirmCreate.returned_at ||
              (confirmCreate.status === 'returned' ? confirmCreate.updated : undefined)
            sheet.serverCreatedAt = confirmCreate.created
            sheet.serverUpdatedAt = confirmCreate.updated
            sheet.syncStatus = 'synced'
            delete sheet.syncError
            sheet.syncAttempts = 0
            await offlineStorage.saveFieldSheet(sheet)
            totalSynced++
          } catch (err: any) {
            console.error('Error syncing offline FieldSheet create:', err)
            const errStatusCreateSheet = err?.status ?? err?.statusCode ?? 0
            if (errStatusCreateSheet === 401 && (await refreshSessionOrFalse())) {
              // Sessão renovada: recoloca na fila sem queimar tentativas (sem perda de dado)
              sheet.syncStatus = 'pending_create'
              delete sheet.syncError
              await offlineStorage.saveFieldSheet(sheet)
              continue
            }
            totalErrors++
            const is400 = err?.status === 400 || err?.statusCode === 400
            const friendly = translateServerErrorMessage(err, 'field')
            const errMsg = friendly || err?.message || 'Falha ao sincronizar planilha de campo'
            errorsList.push(errMsg)
            sheet.syncStatus = 'failed'
            sheet.syncError = errMsg
            sheet.syncAttempts = (sheet.syncAttempts || 0) + 1
            if (is400 && sheet.syncAttempts >= 3) {
              sheet.syncError = `${errMsg} (Limite de tentativas atingido. Edite e salve o registro para corrigir).`
            }
            await offlineStorage.saveFieldSheet(sheet)
          }
        } else if (sheet.syncStatus === 'pending_update') {
          // If the ID is provisional, it never existed on the server: route directly to pending_create
          if (isProvisionalId(sheet.id)) {
            sheet.syncStatus = 'pending_create'
            await offlineStorage.saveFieldSheet(sheet)
            continue
          }

          // Validação preventiva do hidrômetro para updates
          const hydrometerCheckUpdate = validateHydrometerReadings(
            sheet.extraction_data,
            syncCandidateSheets,
            sheet.id,
          )
          if (!hydrometerCheckUpdate.valid) {
            sheet.syncStatus = 'failed'
            sheet.syncError = HYDROMETER_ERROR_MESSAGE
            sheet.syncAttempts = (sheet.syncAttempts || 0) + 1
            await offlineStorage.saveFieldSheet(sheet)
            totalErrors++
            errorsList.push(HYDROMETER_ERROR_MESSAGE)
            continue
          }

          try {
            let serverRecord: any = null
            try {
              serverRecord = await pb.collection('field_spreadsheets').getOne(sheet.id)
            } catch (fetchErr: any) {
              const fetchStatus = fetchErr?.status ?? fetchErr?.statusCode ?? 0
              // 404/401/403 num ID não-provisório NÃO significam registro inexistente:
              // podem ser sessão rejeitada pelo servidor. Renova a sessão e relê UMA vez.
              // A ficha NUNCA é descartada da fila por esses erros.
              if (fetchStatus === 404 || fetchStatus === 401 || fetchStatus === 403) {
                const refreshed = await refreshSessionOrFalse()
                if (refreshed) {
                  try {
                    serverRecord = await pb.collection('field_spreadsheets').getOne(sheet.id)
                  } catch (reErr: any) {
                    if ((reErr?.status ?? reErr?.statusCode ?? 0) === 404) {
                      console.warn(
                        'Planilha realmente inexistente no servidor (404 pós-renovação), mantendo na fila com falha:',
                        sheet.id,
                      )
                      sheet.syncStatus = 'failed'
                      sheet.syncError =
                        'Registro não localizado no servidor. A ficha continua salva no dispositivo e na fila — não será descartada.'
                      sheet.syncAttempts = (sheet.syncAttempts || 0) + 1
                      await offlineStorage.saveFieldSheet(sheet)
                      totalErrors++
                      continue
                    }
                    throw reErr
                  }
                } else {
                  // Sessão irrecuperável: mantém na fila (nunca descartar por 404/401/403)
                  sheet.syncStatus = 'failed'
                  sheet.syncError =
                    'Não foi possível confirmar no servidor (falha de sessão). Faça login novamente se persistir — a ficha segue na fila e será reenviada.'
                  sheet.syncAttempts = (sheet.syncAttempts || 0) + 1
                  await offlineStorage.saveFieldSheet(sheet)
                  totalErrors++
                  continue
                }
              } else {
                throw fetchErr
              }
            }

            // Se a planilha no servidor já foi marcada com soft-delete (deleted = true)
            if (serverRecord?.deleted) {
              console.warn('Server sheet marked as deleted=true, discarding local item:', sheet.id)
              await offlineStorage.deleteFieldSheet(sheet.id)
              continue
            }

            // Trava de integridade offline para Técnico: se no servidor a Planilha já está 'submitted' ou 'approved',
            // ou se o Técnico está tentando alterar uma Planilha que localmente já estava enviada/aprovada
            const userRoleSheet = pb.authStore.record?.role
            if (userRoleSheet === 'technician') {
              const serverStatus = serverRecord?.status
              if (
                serverStatus === 'submitted' ||
                serverStatus === 'approved' ||
                sheet.status === 'approved'
              ) {
                // Aborta envio indevido e marca falha explicativa sem corromper a planilha
                const lockMsg =
                  'Planilha enviada para aprovação ou aprovada: edição bloqueada para técnico. Aguarde a liberação do Administrador.'
                sheet.syncStatus = 'failed'
                sheet.syncError = lockMsg
                await offlineStorage.saveFieldSheet(sheet)
                totalErrors++
                errorsList.push(lockMsg)
                continue
              }
            }

            // Regra do merge seguro / integridade contra sobrescrita:
            const sheetServerUpdatedTime = new Date(serverRecord.updated).getTime()
            const hasSheetServerChange =
              (sheet.serverUpdatedAt &&
                serverRecord.updated !== sheet.serverUpdatedAt &&
                sheetServerUpdatedTime > sheet.lastModified) ||
              (serverRecord.status === 'approved' && sheet.status !== 'approved')

            if (hasSheetServerChange) {
              sheet.syncStatus = 'conflict'
              await offlineStorage.saveFieldSheet(sheet)
              setConflicts((prev) => [
                ...prev.filter((c) => c.id !== sheet.id),
                {
                  id: sheet.id,
                  type: 'field',
                  localData: sheet,
                  serverData: serverRecord as unknown as Record<string, unknown>,
                },
              ])
              toast({
                title: 'Conflito detectado',
                description: `A Planilha de Campo (${sheet.date}) foi alterada ou aprovada pelo escritório. A versão do servidor foi preservada para revisão.`,
                variant: 'destructive',
              })
              continue
            }

            const sanitizedUpdateSheetDate =
              brDateToIso(sheet.date) || new Date().toISOString().slice(0, 10)
            const payload: Record<string, unknown> = {
              operator: sheet.operator,
              date: sanitizedUpdateSheetDate,
              area: sheet.area || 'Geral',
              weather: sheet.weather || 'Sol',
              pluviometer:
                sheet.pluviometer === null || sheet.pluviometer === undefined
                  ? ''
                  : String(sheet.pluviometer),
              morning_time: sheet.morning_time || '',
              afternoon_time: sheet.afternoon_time || '',
              infiltration_morning_time: sheet.infiltration_morning_time || '',
              infiltration_afternoon_time: sheet.infiltration_afternoon_time || '',
              extraction_data: sheet.extraction_data || [],
              infiltration_data: sheet.infiltration_data || {},
              nutrient_done: Boolean(sheet.nutrient_done),
              nutrient_map_kg:
                sheet.nutrient_map_kg === null || sheet.nutrient_map_kg === undefined
                  ? ''
                  : String(sheet.nutrient_map_kg),
              nutrient_ureia_kg:
                sheet.nutrient_ureia_kg === null || sheet.nutrient_ureia_kg === undefined
                  ? ''
                  : String(sheet.nutrient_ureia_kg),
              compressor_data: sheet.compressor_data || {},
              oil_removal_data: sheet.oil_removal_data || {},
              waste_liquid_qty:
                sheet.waste_liquid_qty === null || sheet.waste_liquid_qty === undefined
                  ? ''
                  : String(sheet.waste_liquid_qty),
              waste_solid_qty:
                sheet.waste_solid_qty === null || sheet.waste_solid_qty === undefined
                  ? ''
                  : String(sheet.waste_solid_qty),
              env_5s_check: Boolean(sheet.env_5s_check),
              env_checklist_monthly: Boolean(sheet.env_checklist_monthly),
              observations: sheet.observations || '',
              status: sheet.status,
              submitted_at: sheet.submittedAt || undefined,
              review_notes: sheet.reviewNotes || '',
              returned_fields: sheet.returned_fields || [],
              change_history: sheet.change_history || [],
              archived: Boolean(sheet.archived),
              deleted: Boolean(sheet.deleted),
              deleted_reason: sheet.deletedReason || '',
              deleted_by: sheet.deletedBy || undefined,
              deleted_at: sheet.deletedAt || undefined,
              ...(sheet.admin_snapshot ? { admin_snapshot: sheet.admin_snapshot } : {}),
              // Snapshot da Configuração de Áreas: sobrevive a salvar/filar/sincronizar
              ...(sheet.area_config_snapshot
                ? { area_config_snapshot: sheet.area_config_snapshot }
                : {}),
            }
            if (sheet.projectId && sheet.projectId.trim()) {
              payload.project = sheet.projectId
            }

            // CORREÇÃO RAIZ 404: a API rule de UPDATE exige que o corpo NÃO contenha
            // project/deleted*/archived — strip antes de enviar (tentativa inicial E retry).
            const sanitizedUpdateSheetPayload = stripProtectedFieldsForUpdate(
              sanitizeFieldSpreadsheetPayload(payload),
            )
            let updated: any
            try {
              updated = await pb
                .collection('field_spreadsheets')
                .update(sheet.id, sanitizedUpdateSheetPayload)
            } catch (upErr: any) {
              const upStatus = upErr?.status ?? upErr?.statusCode ?? 0
              // 404/401/403 num ID não-provisório = sessão rejeitada pelo servidor
              // (o registro EXISTE no banco; o token local "parece" válido mas é
              // recusado). Renova a sessão e repete o update UMA vez.
              if (upStatus === 404 || upStatus === 401 || upStatus === 403) {
                console.warn(
                  `PATCH ${upStatus} na fila de update — renovando sessão e repetindo UMA vez:`,
                  upErr,
                )
                const refreshed = await refreshSessionOrFalse()
                if (!refreshed) throw upErr
                updated = await pb
                  .collection('field_spreadsheets')
                  .update(sheet.id, sanitizedUpdateSheetPayload)
              } else {
                throw upErr
              }
            }

            // CONFIRMAÇÃO POR RECONSULTA: 'synced' só após reler o registro do
            // servidor e confirmar que ele existe com os dados gravados.
            const confirmed = await confirmSheetSyncedOnServer(sheet.id)
            if (!confirmed) {
              throw Object.assign(
                new Error('Falha ao confirmar gravação da planilha no servidor'),
                { status: 0 },
              )
            }

            if (confirmed.number) sheet.number = confirmed.number
            if (confirmed.submitted_at) sheet.submittedAt = confirmed.submitted_at
            if (confirmed.approved_at) sheet.approvedAt = confirmed.approved_at
            if (confirmed.returned_at) sheet.returnedAt = confirmed.returned_at
            if (confirmed.created) sheet.serverCreatedAt = confirmed.created
            sheet.syncStatus = 'synced'
            sheet.serverUpdatedAt = confirmed.updated
            delete sheet.syncError
            sheet.syncAttempts = 0
            await offlineStorage.saveFieldSheet(sheet)
            totalSynced++
          } catch (err: any) {
            console.error('Error syncing offline FieldSheet update:', err)
            const errStatusUpd = err?.status ?? err?.statusCode ?? 0
            // 404/401/403 num ID não-provisório NÃO descartam a ficha da fila:
            // são falha de sessão/autorização — a ficha segue na fila para novo envio.
            if (
              errStatusUpd === 404 ||
              errStatusUpd === 401 ||
              errStatusUpd === 403 ||
              errStatusUpd === 0
            ) {
              if (errStatusUpd === 401) {
                // Sessão rejeitada pelo servidor: tenta renovar UMA vez. Se renovar,
                // a ficha volta para a fila sem queimar tentativas. Se a renovação
                // falhar, o token morto já foi descartado (authStore.clear dentro de
                // refreshSessionOrFalse) e a ficha é finalizada com mensagem explicativa
                // — sem loop infinito de 401. Dados locais permanecem intactos.
                if (await refreshSessionOrFalse()) {
                  sheet.syncStatus = 'pending_update'
                  delete sheet.syncError
                  await offlineStorage.saveFieldSheet(sheet)
                  continue
                }
              }
              // 404/403 no PATCH = a regra de update recusou (ex.: registro já virou 'submitted'
              // no servidor). Não é reenviável automaticamente: para de retentar (limite 3)
              // e explica ao usuário. Dados locais permanecem intactos.
              const stateMsg =
                'Registro já enviado para aprovação (ou sem permissão de edição no servidor): suas edições locais foram preservadas. Converse com o administrador.'
              const sessionMsg =
                errStatusUpd === 404 || errStatusUpd === 403
                  ? stateMsg
                  : 'Sua sessão expirou. Faça login novamente e toque em Reenviar — os dados da ficha estão preservados.'
              sheet.syncStatus = 'failed'
              sheet.syncError = sessionMsg
              sheet.syncAttempts =
                errStatusUpd === 404 || errStatusUpd === 403 || errStatusUpd === 401
                  ? Math.max((sheet.syncAttempts || 0) + 1, 3)
                  : (sheet.syncAttempts || 0) + 1
              errorsList.push(sessionMsg)
              await offlineStorage.saveFieldSheet(sheet)
              continue
            }
            totalErrors++
            const is400 = err?.status === 400 || err?.statusCode === 400
            const friendly = translateServerErrorMessage(err, 'field')
            const errMsg =
              friendly || err?.message || 'Falha ao sincronizar atualização de planilha'
            errorsList.push(errMsg)
            sheet.syncStatus = 'failed'
            sheet.syncError = errMsg
            sheet.syncAttempts = (sheet.syncAttempts || 0) + 1
            if (is400 && sheet.syncAttempts >= 3) {
              sheet.syncError = `${errMsg} (Limite de tentativas atingido. Edite e salve o registro para corrigir).`
            }
            await offlineStorage.saveFieldSheet(sheet)
          }
        }
      }

      await checkPending()

      // Broadcast ao fim do ciclo também quando há só falhas: sem isso a listagem
      // não recarrega e o badge fica congelado no estado antigo.
      if (totalSynced > 0 || totalErrors > 0) {
        const now = new Date()
        setLastSyncTime(now)
        localStorage.setItem('epa_last_sync_time', now.toISOString())
        // Backoff zera somente com sucesso — com falhas, o bloco de erro abaixo
        // controla o backoff exponencial.
        if (totalSynced > 0) {
          backoffDelayRef.current = 0
        }

        // Broadcast to all active pages (Dashboard, Rdos, FieldSpreadsheets, Projects) to revalidate server data
        window.dispatchEvent(
          new CustomEvent(SYNC_BROADCAST_EVENT, {
            detail: { syncedCount: totalSynced, errorCount: totalErrors, timestamp: now.getTime() },
          }),
        )
      }

      // Toast honesto de fim de ciclo: conta SUCESSOS e FALHAS da mesma rodada.
      // totalErrors inclui somente operações que FORAM ao servidor e foram recusadas
      // (400/500) ou itens finalizados com erro — nunca itens apenas enfileirados.
      if (totalSynced > 0 || totalErrors > 0) {
        if (totalErrors > 0) {
          setSyncError(`${totalErrors} item(ns) falharam ao sincronizar.`)
          // Exponential backoff (5s -> 10s -> 30s -> máx 60s)
          const currentBackoff = backoffDelayRef.current || 0
          let nextBackoff = 5000
          if (currentBackoff === 0) nextBackoff = 5000
          else if (currentBackoff < 10000) nextBackoff = 10000
          else if (currentBackoff < 30000) nextBackoff = 30000
          else nextBackoff = 60000
          backoffDelayRef.current = nextBackoff

          toast({
            variant: 'destructive',
            title:
              totalSynced > 0 ? 'Sincronização concluída com falhas' : 'Falha na sincronização',
            description:
              totalSynced > 0
                ? `${totalSynced} registro(s) sincronizado(s), ${totalErrors} falharam.`
                : `${totalErrors} item(ns) falharam ao sincronizar. Toque em Tentar novamente para reenviar.`,
          })
        } else {
          // Sucesso pleno: TODAS as operações da rodada foram gravadas no servidor
          // (resposta 200 do PocketBase — totalSynced só incrementa após create/update OK).
          toast({
            title: 'Sincronização concluída',
            description: `${totalSynced} registro(s) sincronizado(s) com o servidor com sucesso.`,
          })
        }
      }
    } catch (err: any) {
      console.error('Sync error:', err)
      setSyncError(err?.message || 'Erro durante a sincronização.')
    } finally {
      syncInProgressRef.current = false
      setIsSyncing(false)
    }
  }, [checkPending, toast])

  // Explicit retry for a single item
  const retrySyncItem = useCallback(
    async (id: string, type: 'rdo' | 'field' | 'project') => {
      try {
        if (type === 'rdo') {
          const rdo = await offlineStorage.getRdo(id)
          if (rdo) {
            rdo.syncStatus = isProvisionalId(rdo.id) ? 'pending_create' : 'pending_update'
            delete rdo.syncError
            await offlineStorage.saveRdo(rdo)
          }
        } else if (type === 'field') {
          const sheet = await offlineStorage.getFieldSheet(id)
          if (sheet) {
            sheet.syncStatus = isProvisionalId(sheet.id) ? 'pending_create' : 'pending_update'
            delete sheet.syncError
            await offlineStorage.saveFieldSheet(sheet)
          }
        } else if (type === 'project') {
          const proj = await offlineStorage.getProject(id)
          if (proj) {
            proj.syncStatus = isProvisionalId(proj.id) ? 'pending_create' : 'pending_update'
            delete proj.syncError
            await offlineStorage.saveProject(proj)
          }
        }
        await checkPending()
        await syncNow()
      } catch (err) {
        console.error('Error retrying sync for item', id, err)
      }
    },
    [checkPending, syncNow],
  )

  // Explicit retry for all failed items
  const retryFailed = useCallback(async () => {
    try {
      const [rdos, fields, projects] = await Promise.all([
        offlineStorage.getAllRdos(),
        offlineStorage.getAllFieldSheets(),
        offlineStorage.getAllProjects(),
      ])

      for (const r of rdos.filter((i) => i.syncStatus === 'failed')) {
        // If the ID has a provisional prefix, requeue as 'pending_create'; only real PocketBase 15-char IDs may be 'pending_update'.
        r.syncStatus = isProvisionalId(r.id) ? 'pending_create' : 'pending_update'
        delete r.syncError
        // Sanitização de admin_snapshot se for array
        if (Array.isArray(r.admin_snapshot)) {
          r.admin_snapshot = undefined
        }
        await offlineStorage.saveRdo(r)
      }
      for (const f of fields.filter((i) => i.syncStatus === 'failed')) {
        f.syncStatus = isProvisionalId(f.id) ? 'pending_create' : 'pending_update'
        delete f.syncError
        // Sanitização de admin_snapshot se for array
        if (Array.isArray(f.admin_snapshot)) {
          f.admin_snapshot = undefined
        }
        await offlineStorage.saveFieldSheet(f)
      }
      for (const p of projects.filter((i) => i.syncStatus === 'failed')) {
        p.syncStatus = isProvisionalId(p.id) ? 'pending_create' : 'pending_update'
        delete p.syncError
        await offlineStorage.saveProject(p)
      }

      await checkPending()
      await syncNow()
    } catch (err) {
      console.error('Error retrying failed items:', err)
    }
  }, [checkPending, syncNow])

  // Descartar todas as falhas com segurança
  const discardFailed = useCallback(async () => {
    try {
      const res = await offlineStorage.discardAllFailedItems()
      const totalDiscarded = res.discardedRdos + res.discardedSheets + res.discardedProjects
      setSyncError(null)
      await checkPending()
      toast({
        title: 'Falhas descartadas',
        description: `${totalDiscarded} item(ns) com falha foram removidos com segurança do dispositivo.`,
      })
    } catch (err) {
      console.error('Erro ao descartar falhas:', err)
      toast({
        title: 'Erro ao descartar',
        description: 'Não foi possível limpar os itens com falha.',
        variant: 'destructive',
      })
    }
  }, [checkPending, toast])

  const resolveConflict = async (
    conflict: ConflictItem,
    resolution: 'keep_local' | 'keep_server',
  ) => {
    if (conflict.type === 'rdo') {
      const rdo = conflict.localData as OfflineRdoItem
      if (resolution === 'keep_local') {
        rdo.syncStatus = 'pending_update'
        rdo.lastModified = Date.now()
        await offlineStorage.saveRdo(rdo)
        setConflicts((prev) => prev.filter((c) => c.id !== conflict.id))
        await syncNow()
      } else {
        const s = conflict.serverData
        rdo.status = (s.status as 'draft' | 'submitted' | 'approved' | 'returned') || 'draft'
        rdo.activityTitle = String(s.activity_title || '')
        rdo.activityDescription = String(s.activity_description || '')
        rdo.returned_fields = (s.returned_fields as string[]) || rdo.returned_fields
        rdo.change_history = (s.change_history as any[]) || rdo.change_history
        rdo.syncStatus = 'synced'
        rdo.serverUpdatedAt = String(s.updated || '')
        await offlineStorage.saveRdo(rdo)
        setConflicts((prev) => prev.filter((c) => c.id !== conflict.id))
      }
    } else if (conflict.type === 'field') {
      const sheet = conflict.localData as OfflineFieldSheetItem
      if (resolution === 'keep_local') {
        sheet.syncStatus = 'pending_update'
        sheet.lastModified = Date.now()
        await offlineStorage.saveFieldSheet(sheet)
        setConflicts((prev) => prev.filter((c) => c.id !== conflict.id))
        await syncNow()
      } else {
        const s = conflict.serverData
        sheet.status = (s.status as 'draft' | 'submitted' | 'approved' | 'returned') || 'draft'
        sheet.returned_fields = (s.returned_fields as string[]) || sheet.returned_fields
        sheet.change_history = (s.change_history as any[]) || sheet.change_history
        sheet.syncStatus = 'synced'
        sheet.serverUpdatedAt = String(s.updated || '')
        await offlineStorage.saveFieldSheet(sheet)
        setConflicts((prev) => prev.filter((c) => c.id !== conflict.id))
      }
    } else {
      const proj = conflict.localData as OfflineProjectItem
      if (resolution === 'keep_local') {
        proj.syncStatus = 'pending_update'
        proj.lastModified = Date.now()
        await offlineStorage.saveProject(proj)
        setConflicts((prev) => prev.filter((c) => c.id !== conflict.id))
        await syncNow()
      } else {
        const s = conflict.serverData
        proj.name = String(s.name || proj.name)
        proj.syncStatus = 'synced'
        proj.serverUpdatedAt = String(s.updated || '')
        await offlineStorage.saveProject(proj)
        setConflicts((prev) => prev.filter((c) => c.id !== conflict.id))
      }
    }
    toast({
      title: 'Conflito resolvido',
      description: 'A versão selecionada foi preservada com sucesso.',
    })
  }

  // Formata data ISO para o padrão PocketBase / SQLite: "YYYY-MM-DD HH:MM:SS.mmmZ"
  const formatPbDateFilter = (dateObj: Date): string => {
    return dateObj.toISOString().replace('T', ' ')
  }

  // Polling de segurança incremental a cada ~30s ou chamada direta com janela de segurança e fallback
  const pullIncrementalServerData = useCallback(async () => {
    if (pullInProgressRef.current) return
    if (!navigator.onLine || !pb.authStore.isValid) return

    pullInProgressRef.current = true
    try {
      const authUser = pb.authStore.record
      const isAdmin = authUser?.role === 'admin'
      const userId = authUser?.id || ''

      // Janela de segurança de ~2 minutos com formato PocketBase (substituindo T por espaço)
      const safetyWindowDate = new Date(Date.now() - 120000)
      const pbFormattedDate = formatPbDateFilter(safetyWindowDate)
      const dateFilter = `updated >= "${pbFormattedDate}"`

      let projectFilter = isAdmin ? dateFilter : `assigned_users ~ "${userId}" && ${dateFilter}`

      let anyChangeDetected = false
      let appliedChangesCount = 0

      // 1. Pull Projects
      try {
        let serverProjects: any[] = []
        try {
          serverProjects = await pb.collection('projects').getFullList({
            filter: projectFilter || undefined,
            sort: '-updated',
          })
        } catch (filterErr) {
          console.warn(
            'Filtro de projetos falhou no polling, acionando fallback getFullList:',
            filterErr,
          )
          const fallbackFilter = !isAdmin && userId ? `assigned_users ~ "${userId}"` : undefined
          serverProjects = await pb.collection('projects').getFullList({
            filter: fallbackFilter,
            sort: '-updated',
          })
        }

        // Fallback defensivo: se retorno vazio com filtro, buscar os mais recentes ordenados por -updated
        if (serverProjects.length === 0) {
          try {
            const fallbackFilter = !isAdmin && userId ? `assigned_users ~ "${userId}"` : undefined
            serverProjects = await pb.collection('projects').getFullList({
              filter: fallbackFilter,
              sort: '-updated',
            })
          } catch {
            // ignore
          }
        }

        let hasProjectChanges = false
        for (const record of serverProjects) {
          const local = await offlineStorage.getProject(record.id)
          // Preservação de rascunhos offline
          if (
            local &&
            (local.syncStatus === 'pending_create' ||
              local.syncStatus === 'pending_update' ||
              local.syncStatus === 'conflict')
          ) {
            continue
          }

          const assignedIds: string[] = Array.isArray(record.assigned_users)
            ? record.assigned_users
            : record.assigned_users
              ? [record.assigned_users]
              : []

          const updatedProject: OfflineProjectItem = {
            id: record.id,
            name: record.name,
            client: local?.client || 'Cliente EPA',
            code: record.epa_code || local?.code || 'EPA-001',
            location: record.location || local?.location || 'Área Operacional',
            status: record.status || local?.status || 'active',
            progress: record.progress ?? local?.progress ?? 0,
            contract: local?.contract || 'CT-2025',
            team: local?.team || [],
            rawClient: record.client,
            rawContract: record.contract,
            rawCompany: record.company,
            rawArea: record.area,
            assignedUsersIds: assignedIds,
            archived: Boolean(record.archived),
            deleted: Boolean(record.deleted),
            deletedReason: record.deleted_reason || undefined,
            deletedBy: record.deleted_by || undefined,
            deletedAt: record.deleted_at || undefined,
            base_sheet_rdo: record.base_sheet_rdo || local?.base_sheet_rdo || undefined,
            base_sheet_field: record.base_sheet_field || local?.base_sheet_field || undefined,
            base_sheet_published:
              record.base_sheet_published !== undefined
                ? Boolean(record.base_sheet_published)
                : local?.base_sheet_published,
            base_sheet_updated_at: record.base_sheet_updated_at || local?.base_sheet_updated_at,
            syncStatus: 'synced',
            lastModified: new Date(record.updated || Date.now()).getTime(),
            serverUpdatedAt: record.updated,
          }
          await offlineStorage.saveProject(updatedProject)
          hasProjectChanges = true
          appliedChangesCount++
        }

        if (hasProjectChanges) {
          anyChangeDetected = true
          window.dispatchEvent(
            new CustomEvent<RealtimeRecordUpdateDetail>(REALTIME_RECORD_UPDATE, {
              detail: { collection: 'projects', id: '', action: 'update', record: null },
            }),
          )
        }
      } catch (projErr: any) {
        console.warn('Error pulling projects in polling:', projErr)
      }

      // Discover authorized project IDs for technician
      let allowedProjectIds: string[] = []
      if (!isAdmin && userId) {
        try {
          const cachedProjs = await offlineStorage.getAllProjects()
          allowedProjectIds = cachedProjs
            .filter((p) => !p.deleted && (p.assignedUsersIds || []).includes(userId))
            .map((p) => p.id)
        } catch {
          // ignore
        }
      }

      // 2. Pull RDOs
      try {
        let rdoFilter = dateFilter || ''
        if (!isAdmin && allowedProjectIds.length > 0) {
          const projClause = allowedProjectIds.map((pid) => `project = "${pid}"`).join(' || ')
          rdoFilter = rdoFilter ? `(${projClause}) && ${rdoFilter}` : `(${projClause})`
        } else if (!isAdmin && allowedProjectIds.length === 0) {
          rdoFilter = rdoFilter
            ? `performed_by = "${userId}" && ${rdoFilter}`
            : `performed_by = "${userId}"`
        }

        let serverRdos: any[] = []
        try {
          serverRdos = await pb.collection('reports_rdo').getFullList({
            filter: rdoFilter || undefined,
            sort: '-updated',
            expand: 'supervised_by,performed_by',
          })
        } catch (rdoQueryErr) {
          console.warn(
            'Filtro de RDO falhou no polling, acionando fallback getFullList:',
            rdoQueryErr,
          )
          let fallbackRdoFilter = ''
          if (!isAdmin && allowedProjectIds.length > 0) {
            fallbackRdoFilter = allowedProjectIds.map((pid) => `project = "${pid}"`).join(' || ')
          } else if (!isAdmin && allowedProjectIds.length === 0) {
            fallbackRdoFilter = `performed_by = "${userId}"`
          }
          serverRdos = await pb.collection('reports_rdo').getFullList({
            filter: fallbackRdoFilter || undefined,
            sort: '-updated',
            expand: 'supervised_by,performed_by',
          })
        }

        // Fallback se vazio suspeito
        if (serverRdos.length === 0) {
          try {
            let fallbackRdoFilter = ''
            if (!isAdmin && allowedProjectIds.length > 0) {
              fallbackRdoFilter = allowedProjectIds.map((pid) => `project = "${pid}"`).join(' || ')
            } else if (!isAdmin && allowedProjectIds.length === 0) {
              fallbackRdoFilter = `performed_by = "${userId}"`
            }
            serverRdos = await pb.collection('reports_rdo').getFullList({
              filter: fallbackRdoFilter || undefined,
              sort: '-updated',
              expand: 'supervised_by,performed_by',
            })
          } catch {
            // ignore
          }
        }

        let hasRdoChanges = false
        for (const record of serverRdos) {
          const local = await offlineStorage.getRdo(record.id)
          const isPending =
            local &&
            (local.syncStatus === 'pending_create' ||
              local.syncStatus === 'pending_update' ||
              local.syncStatus === 'conflict')

          const isDispatchedToTech =
            !isAdmin && (record.status === 'draft' || record.status === 'returned')

          // Se estiver pendente e NÃO for um despacho do escritório recebido pelo Técnico, não sobrescrever
          if (isPending && !isDispatchedToTech) {
            continue
          }

          // Resolução de nomes de usuário via expand ou fallback local
          const expSupervisedName = record.expand?.supervised_by?.name
          const expPerformedName = record.expand?.performed_by?.name
          const supervisedByName = expSupervisedName || local?.supervisedByName || ''
          const performedByName = expPerformedName || local?.performedByName || ''

          // Buscar poços e fotos atualizados do servidor para este RDO
          let wells = local?.wells || []
          let photos = local?.photos || []
          let fieldPhoto = local?.fieldPhoto

          try {
            const [serverWells, serverPhotos] = await Promise.all([
              pb
                .collection('report_wells')
                .getFullList({
                  filter: `report = "${record.id}"`,
                  sort: 'created',
                })
                .catch(() => []),
              pb
                .collection('report_photos')
                .getFullList({
                  filter: `report = "${record.id}"`,
                  sort: 'order',
                })
                .catch(() => []),
            ])

            if (serverWells && serverWells.length > 0) {
              wells = serverWells.map((w: any) => ({
                id: w.id,
                well_id: w.well_id,
                depth: w.depth,
                completion_date: w.completion_date ? w.completion_date.slice(0, 10) : undefined,
                diameter: w.diameter,
              }))
            }

            if (serverPhotos && serverPhotos.length > 0) {
              const inspection = serverPhotos.find((p: any) => p.category === 'field_inspection')
              const generals = serverPhotos.filter((p: any) => p.category !== 'field_inspection')
              if (inspection) {
                fieldPhoto = {
                  id: inspection.id,
                  image: inspection.image,
                  caption: inspection.caption,
                }
              }
              photos = generals.map((p: any) => ({
                id: p.id,
                image: p.image,
                caption: p.caption,
                order: p.order,
                category: 'general' as const,
              }))
            }
          } catch {
            // mantém anteriores em caso de falha de conexão com sub-coleções
          }

          let finalActivityDescription = record.activity_description || ''
          let finalTimeDisplacement = record.time_displacement || ''
          let finalTimeWaiting = record.time_waiting || ''
          let finalInterferences = record.interferences || ''
          let finalPlanChanges = record.plan_changes || ''
          let finalAccidents = record.accidents || ''
          let finalSyncStatus = 'synced'

          // Merge offline: ao receber despacho do Admin (status draft ou returned) no Técnico,
          // preserva anotações diárias já digitadas pelo técnico se houver alteração pendente
          if (isPending && isDispatchedToTech && local) {
            finalActivityDescription =
              local.activityDescription || record.activity_description || ''
            finalTimeDisplacement = local.timeDisplacement || record.time_displacement || ''
            finalTimeWaiting = local.timeWaiting || record.time_waiting || ''
            finalInterferences = local.interferences || record.interferences || ''
            finalPlanChanges = local.planChanges || record.plan_changes || ''
            finalAccidents = local.accidents || record.accidents || ''
            finalSyncStatus = local.syncStatus // mantém status de edição do técnico
          }

          // Snapshot administrativo recebido do servidor ou mantido do local
          let rdoSnapshot =
            record.admin_snapshot && typeof record.admin_snapshot === 'object'
              ? record.admin_snapshot
              : typeof record.admin_snapshot === 'string' && record.admin_snapshot.trim() !== ''
                ? JSON.parse(record.admin_snapshot)
                : local?.admin_snapshot

          // Se o servidor tem admin_snapshot, ele é a autoridade sobre o local
          if (record.admin_snapshot) {
            rdoSnapshot =
              typeof record.admin_snapshot === 'string' && record.admin_snapshot.trim() !== ''
                ? JSON.parse(record.admin_snapshot)
                : record.admin_snapshot
          }

          // Se wells estiver vazio e o snapshot contiver poços pré-configurados pelo Admin, usa-os
          if (
            (!wells || wells.length === 0) &&
            rdoSnapshot?.wells &&
            Array.isArray(rdoSnapshot.wells) &&
            rdoSnapshot.wells.length > 0
          ) {
            wells = rdoSnapshot.wells.map((w: any) => ({
              id: w.id,
              well_id: w.well_id,
              depth: w.depth,
              completion_date: w.completion_date
                ? String(w.completion_date).slice(0, 10)
                : undefined,
              diameter: w.diameter,
            }))
          }

          const updatedRdo: OfflineRdoItem = {
            id: record.id,
            number: record.number,
            projectId: record.project,
            projectName: local?.projectName || 'Projeto EPA',
            clientName: local?.clientName,
            contractCode: local?.contractCode,
            companyName: record.empresa_executora || local?.companyName || 'EPA Gestão Ambiental',
            location: record.location || local?.location,
            reportDate: record.report_date
              ? record.report_date.slice(0, 10)
              : local?.reportDate || '',
            weather: record.weather || local?.weather || 'Sol',
            performedBy: record.performed_by || local?.performedBy || '',
            performedByName,
            supervisedBy: record.supervised_by || local?.supervisedBy,
            supervisedByName: rdoSnapshot?.supervised_by_name || supervisedByName,
            activityTitle: record.activity_title || '',
            activityDescription: finalActivityDescription,
            timeDisplacement: finalTimeDisplacement,
            timeWaiting: finalTimeWaiting,
            interferences: finalInterferences,
            planChanges: finalPlanChanges,
            accidents: finalAccidents,
            status: record.status || 'draft',
            reviewNotes: record.review_notes || '',
            returned_fields: record.returned_fields || undefined,
            returnedByName: record.returned_by_name || undefined,
            returnedAt: record.returned_at || undefined,
            submittedAt: record.submitted_at || local?.submittedAt,
            approvedAt: record.approved_at || local?.approvedAt,
            serverCreatedAt: record.created || local?.serverCreatedAt,
            change_history: record.change_history || undefined,
            admin_snapshot: rdoSnapshot,
            wells,
            photos,
            fieldPhoto,
            syncStatus: finalSyncStatus as any,
            lastModified: new Date(record.updated || Date.now()).getTime(),
            serverUpdatedAt: record.updated,
            archived: Boolean(record.archived),
            deleted: Boolean(record.deleted),
            deletedReason: record.deleted_reason || undefined,
            deletedBy: record.deleted_by || undefined,
            deletedAt: record.deleted_at || undefined,
          }
          await offlineStorage.saveRdo(updatedRdo)
          hasRdoChanges = true
          appliedChangesCount++
        }

        if (hasRdoChanges) {
          anyChangeDetected = true
          window.dispatchEvent(
            new CustomEvent<RealtimeRecordUpdateDetail>(REALTIME_RECORD_UPDATE, {
              detail: { collection: 'reports_rdo', id: '', action: 'update', record: null },
            }),
          )
        }
      } catch (rdoErr) {
        console.warn('Error pulling RDOs in polling:', rdoErr)
      }

      // 3. Pull Field Spreadsheets
      try {
        let fieldFilter = dateFilter || ''
        if (!isAdmin && allowedProjectIds.length > 0) {
          const projClause = allowedProjectIds.map((pid) => `project = "${pid}"`).join(' || ')
          fieldFilter = fieldFilter ? `(${projClause}) && ${fieldFilter}` : `(${projClause})`
        } else if (!isAdmin && allowedProjectIds.length === 0) {
          fieldFilter = fieldFilter
            ? `operator = "${userId}" && ${fieldFilter}`
            : `operator = "${userId}"`
        }

        let serverSheets: any[] = []
        try {
          serverSheets = await pb.collection('field_spreadsheets').getFullList({
            filter: fieldFilter || undefined,
            sort: '-updated',
            expand: 'operator',
          })
        } catch (sheetQueryErr) {
          console.warn(
            'Filtro de Planilhas falhou no polling, acionando fallback getFullList:',
            sheetQueryErr,
          )
          let fallbackFieldFilter = ''
          if (!isAdmin && allowedProjectIds.length > 0) {
            fallbackFieldFilter = allowedProjectIds.map((pid) => `project = "${pid}"`).join(' || ')
          } else if (!isAdmin && allowedProjectIds.length === 0) {
            fallbackFieldFilter = `operator = "${userId}"`
          }
          serverSheets = await pb.collection('field_spreadsheets').getFullList({
            filter: fallbackFieldFilter || undefined,
            sort: '-updated',
            expand: 'operator',
          })
        }

        // Fallback se vazio suspeito
        if (serverSheets.length === 0) {
          try {
            let fallbackFieldFilter = ''
            if (!isAdmin && allowedProjectIds.length > 0) {
              fallbackFieldFilter = allowedProjectIds
                .map((pid) => `project = "${pid}"`)
                .join(' || ')
            } else if (!isAdmin && allowedProjectIds.length === 0) {
              fallbackFieldFilter = `operator = "${userId}"`
            }
            serverSheets = await pb.collection('field_spreadsheets').getFullList({
              filter: fallbackFieldFilter || undefined,
              sort: '-updated',
              expand: 'operator',
            })
          } catch {
            // ignore
          }
        }

        let hasFieldChanges = false
        for (const record of serverSheets) {
          const local = await offlineStorage.getFieldSheet(record.id)
          const isPending =
            local &&
            (local.syncStatus === 'pending_create' ||
              local.syncStatus === 'pending_update' ||
              local.syncStatus === 'conflict')

          const isDispatchedToTech =
            !isAdmin && (record.status === 'draft' || record.status === 'returned')

          // Se estiver pendente e NÃO for um despacho do escritório recebido pelo Técnico, não sobrescrever
          if (isPending && !isDispatchedToTech) {
            continue
          }

          // Resolução do nome do operador via expand ou fallback local
          const expOperatorName = record.expand?.operator?.name
          const operatorName = expOperatorName || local?.operatorName || ''

          const rawExt = ((record.extraction_data as any) || []) as any[]
          const fallbackMorning = rawExt.find((r) => r.morning_time)?.morning_time || ''
          const fallbackAfternoon = rawExt.find((r) => r.afternoon_time)?.afternoon_time || ''

          let finalMorningTime = record.morning_time || fallbackMorning
          let finalAfternoonTime = record.afternoon_time || fallbackAfternoon
          let finalInfiltrationMorningTime = record.infiltration_morning_time || ''
          let finalInfiltrationAfternoonTime = record.infiltration_afternoon_time || ''
          let finalExtractionData = record.extraction_data || []
          let finalInfiltrationData = record.infiltration_data || {}
          let finalNutrientDone = Boolean(record.nutrient_done)
          let finalNutrientMapKg =
            record.nutrient_map_kg === 0 || record.nutrient_map_kg === '0'
              ? ''
              : (record.nutrient_map_kg ?? '')
          let finalNutrientUreiaKg =
            record.nutrient_ureia_kg === 0 || record.nutrient_ureia_kg === '0'
              ? ''
              : (record.nutrient_ureia_kg ?? '')
          let finalCompressorData = record.compressor_data || {}
          let finalOilRemovalData = record.oil_removal_data || {}
          let finalWasteLiquidQty =
            record.waste_liquid_qty === 0 || record.waste_liquid_qty === '0'
              ? ''
              : (record.waste_liquid_qty ?? '')
          let finalWasteSolidQty =
            record.waste_solid_qty === 0 || record.waste_solid_qty === '0'
              ? ''
              : (record.waste_solid_qty ?? '')
          let finalEnv5sCheck = Boolean(record.env_5s_check)
          let finalEnvChecklistMonthly = Boolean(record.env_checklist_monthly)
          let finalObservations = record.observations || ''
          let finalSyncStatus = 'synced'

          // Merge offline: ao receber despacho do Admin (status draft ou returned) no Técnico,
          // preserva cabeçalho/lista de poços do Admin, mantendo as medições operacionais digitadas pelo técnico
          if (isPending && isDispatchedToTech && local) {
            finalMorningTime = local.morning_time || finalMorningTime
            finalAfternoonTime = local.afternoon_time || finalAfternoonTime
            finalInfiltrationMorningTime =
              local.infiltration_morning_time || finalInfiltrationMorningTime
            finalInfiltrationAfternoonTime =
              local.infiltration_afternoon_time || finalInfiltrationAfternoonTime
            finalInfiltrationData = local.infiltration_data || finalInfiltrationData
            finalNutrientDone =
              local.nutrient_done !== undefined ? Boolean(local.nutrient_done) : finalNutrientDone
            finalNutrientMapKg = local.nutrient_map_kg ?? finalNutrientMapKg
            finalNutrientUreiaKg = local.nutrient_ureia_kg ?? finalNutrientUreiaKg
            finalCompressorData = local.compressor_data || finalCompressorData
            finalOilRemovalData = local.oil_removal_data || finalOilRemovalData
            finalWasteLiquidQty = local.waste_liquid_qty ?? finalWasteLiquidQty
            finalWasteSolidQty = local.waste_solid_qty ?? finalWasteSolidQty
            finalEnv5sCheck =
              local.env_5s_check !== undefined ? Boolean(local.env_5s_check) : finalEnv5sCheck
            finalEnvChecklistMonthly =
              local.env_checklist_monthly !== undefined
                ? Boolean(local.env_checklist_monthly)
                : finalEnvChecklistMonthly
            finalObservations = local.observations || finalObservations
            finalSyncStatus = local.syncStatus

            // Para extraction_data: adota a lista estrutural de poços do servidor (definida pelo Admin)
            // mas preserva as medições diárias (morning, afternoon, autopump, autopump_condition) do técnico
            if (Array.isArray(record.extraction_data) && record.extraction_data.length > 0) {
              finalExtractionData = record.extraction_data.map((serverRow: any, idx: number) => {
                const localRow =
                  local.extraction_data?.find((lr: any) => lr.well === serverRow.well) ||
                  local.extraction_data?.[idx]
                return {
                  ...serverRow,
                  morning: localRow?.morning || '',
                  afternoon: localRow?.afternoon || '',
                  autopump: localRow?.autopump || '',
                  autopump_condition: localRow?.autopump_condition || '',
                  autopump_condition_other: localRow?.autopump_condition_other || '',
                }
              })
            } else if (local.extraction_data && local.extraction_data.length > 0) {
              finalExtractionData = local.extraction_data
            }
          }

          // Snapshot administrativo recebido do servidor ou mantido do local
          let sheetSnapshot =
            record.admin_snapshot && typeof record.admin_snapshot === 'object'
              ? record.admin_snapshot
              : typeof record.admin_snapshot === 'string' && record.admin_snapshot.trim() !== ''
                ? JSON.parse(record.admin_snapshot)
                : local?.admin_snapshot

          // Se o servidor tem admin_snapshot, ele é a autoridade sobre o local
          if (record.admin_snapshot) {
            sheetSnapshot =
              typeof record.admin_snapshot === 'string' && record.admin_snapshot.trim() !== ''
                ? JSON.parse(record.admin_snapshot)
                : record.admin_snapshot
          }

          const updatedSheet: OfflineFieldSheetItem = {
            id: record.id,
            number: record.number || local?.number,
            projectId: record.project,
            projectName: local?.projectName || 'Projeto EPA',
            clientName: local?.clientName,
            contractCode: local?.contractCode,
            date: record.date ? record.date.slice(0, 10) : local?.date || '',
            area: record.area || local?.area || '',
            operator: record.operator || local?.operator || '',
            operatorName: sheetSnapshot?.technician_name || operatorName,
            weather: record.weather || local?.weather || 'Sol',
            pluviometer:
              record.pluviometer === 0 || record.pluviometer === '0'
                ? ''
                : (record.pluviometer ?? local?.pluviometer ?? ''),
            morning_time: finalMorningTime,
            afternoon_time: finalAfternoonTime,
            infiltration_morning_time: finalInfiltrationMorningTime,
            infiltration_afternoon_time: finalInfiltrationAfternoonTime,
            extraction_data: finalExtractionData,
            infiltration_data: finalInfiltrationData,
            nutrient_done: finalNutrientDone,
            nutrient_map_kg: finalNutrientMapKg,
            nutrient_ureia_kg: finalNutrientUreiaKg,
            compressor_data: finalCompressorData,
            oil_removal_data: finalOilRemovalData,
            waste_liquid_qty: finalWasteLiquidQty,
            waste_solid_qty: finalWasteSolidQty,
            env_5s_check: finalEnv5sCheck,
            env_checklist_monthly: finalEnvChecklistMonthly,
            observations: finalObservations,
            status: record.status || 'draft',
            reviewNotes: record.review_notes || '',
            returned_fields: record.returned_fields || undefined,
            returnedByName: record.returned_by_name || undefined,
            returnedAt: record.returned_at || undefined,
            submittedAt: record.submitted_at || local?.submittedAt,
            approvedAt: record.approved_at || local?.approvedAt,
            serverCreatedAt: record.created || local?.serverCreatedAt,
            change_history: record.change_history || undefined,
            admin_snapshot: sheetSnapshot,
            syncStatus: finalSyncStatus as any,
            lastModified: new Date(record.updated || Date.now()).getTime(),
            serverUpdatedAt: record.updated,
            archived: Boolean(record.archived),
            deleted: Boolean(record.deleted),
            deletedReason: record.deleted_reason || undefined,
            deletedBy: record.deleted_by || undefined,
            deletedAt: record.deleted_at || undefined,
          }
          await offlineStorage.saveFieldSheet(updatedSheet)
          hasFieldChanges = true
          appliedChangesCount++
        }

        if (hasFieldChanges) {
          anyChangeDetected = true
          window.dispatchEvent(
            new CustomEvent<RealtimeRecordUpdateDetail>(REALTIME_RECORD_UPDATE, {
              detail: { collection: 'field_spreadsheets', id: '', action: 'update', record: null },
            }),
          )
        }
      } catch (sheetErr) {
        console.warn('Error pulling Field Sheets in polling:', sheetErr)
      }

      console.log(`[Polling] ${appliedChangesCount} mudanças aplicadas`)

      // 4. Se qualquer alteração foi baixada pelo polling, emitir broadcast geral
      if (anyChangeDetected) {
        window.dispatchEvent(
          new CustomEvent(SYNC_BROADCAST_EVENT, {
            detail: { syncedCount: 1, timestamp: Date.now() },
          }),
        )
      }

      // 5. Update and persist last pull timestamp
      const newPullTimestamp = formatPbDateFilter(new Date())
      lastPullTimestampRef.current = newPullTimestamp
      localStorage.setItem('epa_last_pull_timestamp', newPullTimestamp)
    } catch (pullErr) {
      console.warn('Error in pullIncrementalServerData:', pullErr)
    } finally {
      pullInProgressRef.current = false
    }
  }, [])

  // Network and window lifecycle listeners (online event, window focus, periodic tick)
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true)
      toast({
        title: '🟢 Conexão restabelecida',
        description: 'Você está online. Sincronizando dados com o sistema...',
      })
      syncNow()
      pullIncrementalServerData()
    }
    const handleOffline = () => {
      setIsOnline(false)
      toast({
        title: '🟠 Trabalhando offline',
        description: 'Sem conexão. Suas alterações serão salvas localmente no dispositivo.',
      })
    }

    const handleWindowFocus = () => {
      if (navigator.onLine && pb.authStore.isValid) {
        checkPending().then(() => {
          syncNow()
          pullIncrementalServerData()
        })
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine && pb.authStore.isValid) {
        checkPending().then(() => {
          syncNow()
          pullIncrementalServerData()
        })
      }
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('focus', handleWindowFocus)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    // Descarte inicial de rascunhos inválidos / travados e purga pré-zeragem
    const purgeInitial = offlineStorage.purgeInvalidOrStuckDrafts().then(() => checkPending())

    // CORREÇÃO 3: reenvio das pendências presas na fila logo na inicialização.
    // Antes: o init fazia apenas purge + checkPending() sem syncNow(), então itens
    // 'pending_create'/'pending_update' que nunca chegaram ao servidor ficavam presos
    // até o usuário mexer na janela (focus/visibility). syncNow é idempotente por
    // client_token e faz authRefresh se a sessão expirou, então o reenvio não duplica.
    const ensureAuthAndResend = async () => {
      try {
        if (!pb.authStore.isValid) {
          // Token morto: chamar authRefresh de novo era a rajada de 401 em loop vista
          // nos logs (POST /api/collections/users/auth-refresh 401). Descarta o
          // authStore e sai — o usuário fará novo login; os itens ficam preservados.
          await pb.collection('users').authRefresh()
        }
      } catch (authErr: any) {
        const initAuthStatus = authErr?.status ?? authErr?.statusCode ?? 0
        if (initAuthStatus === 401 || initAuthStatus === 403 || initAuthStatus === 404) {
          pb.authStore.clear()
        }
        // Sem sessão válida e sem como renová-la: nada a reenviar agora.
        return
      }
      await purgeInitial
      if (navigator.onLine && !syncInProgressRef.current) {
        await syncNow()
      }
    }
    ensureAuthAndResend()

    // Anti-ressincronização inicial no carregamento se online.
    // FAIL-SAFE (correção da purga): a purga só acontece dentro do syncNow, que exige
    // contagem de servidor bem-sucedida. No carregamento (e em qualquer erro/offline)
    // NENHUM registro local é descartado — antes, o catch consultava a purga com o
    // timestamp padrão sem qualquer confirmação do servidor, descartando cache válido.
    // Offline: apenas verifica pendências — cache local sempre preservado.
    checkPending()

    // Polling de segurança a cada ~30s quando online para garantir que dados
    // sincronizados remotos sejam baixados mesmo se o websocket falhar
    const pollInterval = setInterval(() => {
      if (navigator.onLine && pb.authStore.isValid && !syncInProgressRef.current) {
        pullIncrementalServerData().then(() => {
          checkPending()
        })
      }
    }, 30000)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('focus', handleWindowFocus)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      clearInterval(pollInterval)
    }
  }, [syncNow, checkPending, toast])

  // Centralized Realtime Subscriptions for PocketBase collections:
  // 'reports_rdo', 'field_spreadsheets', 'projects', 'report_wells', 'report_photos', 'audit_logs'
  // Com reconexão automática ao evento 'online' e ao realtime reconnect do SDK,
  // tratamento de erro de subscrição com retry e backoff exponencial,
  // e atualização imediata do estado compartilhado com MERGE OBRIGATÓRIO (sobrescreve synced,
  // NUNCA rascunhos offline pendentes).
  useEffect(() => {
    if (!isOnline || !pb.authStore.isValid) return

    let cancelled = false
    const unsubscribes: Array<() => Promise<void>> = []
    let reconnectTimeout: any = null
    let retryAttempt = 0
    let isSubscribing = false
    const currentUserRecord = pb.authStore.record
    const isAdmin = currentUserRecord?.role === 'admin'
    const userId = currentUserRecord?.id || ''

    const broadcastUpdate = (detail: RealtimeRecordUpdateDetail) => {
      window.dispatchEvent(
        new CustomEvent<RealtimeRecordUpdateDetail>(REALTIME_RECORD_UPDATE, { detail }),
      )
    }

    // Helper: Verify if technician has permission to see an event/record
    const isRecordAllowedForTechnician = async (
      collection: 'projects' | 'reports_rdo' | 'field_spreadsheets',
      record: any,
    ): Promise<boolean> => {
      if (isAdmin) return true
      if (!userId) return false

      if (collection === 'projects') {
        const assigned: string[] = Array.isArray(record.assigned_users)
          ? record.assigned_users
          : record.assigned_users
            ? [record.assigned_users]
            : []
        return assigned.includes(userId)
      }

      // Para RDO e Planilhas: se o técnico é o performer/operador ou está no projeto atribuído
      if (collection === 'reports_rdo') {
        if (record.performed_by === userId || record.supervised_by === userId) return true
      }
      if (collection === 'field_spreadsheets') {
        if (record.operator === userId) return true
      }

      // Checa se o projeto do RDO/Planilha está entre os atribuídos ao técnico
      const targetProjId = record.project
      if (targetProjId) {
        try {
          const cachedProj = await offlineStorage.getProject(targetProjId)
          if (cachedProj && (cachedProj.assignedUsersIds || []).includes(userId)) {
            return true
          }
        } catch {
          // ignore
        }
      }

      return false
    }

    // Helper: Merge and Handle RDO realtime events
    const handleRdoEvent = async (action: 'create' | 'update' | 'delete', record: any) => {
      if (!record || !record.id) return
      console.log(`[Realtime] Evento recebido: reports_rdo ${record.id} (${action})`)
      try {
        const allowed = await isRecordAllowedForTechnician('reports_rdo', record)
        if (!allowed && !isAdmin) {
          return
        }

        const local = await offlineStorage.getRdo(record.id)
        const isPending =
          local &&
          (local.syncStatus === 'pending_create' ||
            local.syncStatus === 'pending_update' ||
            local.syncStatus === 'conflict')

        const isDispatchedToTech =
          !isAdmin && (record.status === 'draft' || record.status === 'returned')

        // Se local for pendente e NÃO for um despacho do escritório para o Técnico,
        // não sobrescrever rascunho local
        if (isPending && !isDispatchedToTech) {
          broadcastUpdate({ collection: 'reports_rdo', id: record.id, action, record })
          return
        }

        if (action === 'delete') {
          if (local) {
            await offlineStorage.deleteRdo(record.id)
          }
        } else {
          // Resolver nomes de usuário com getOne expand se record não trouxer expand
          let expSupervisedName = record.expand?.supervised_by?.name
          let expPerformedName = record.expand?.performed_by?.name
          if (
            (!expSupervisedName && record.supervised_by) ||
            (!expPerformedName && record.performed_by)
          ) {
            try {
              const fullRec = await pb
                .collection('reports_rdo')
                .getOne(record.id, { expand: 'supervised_by,performed_by' })
              expSupervisedName = expSupervisedName || fullRec.expand?.supervised_by?.name
              expPerformedName = expPerformedName || fullRec.expand?.performed_by?.name
            } catch {
              // fallback
            }
          }
          const supervisedByName = expSupervisedName || local?.supervisedByName || ''
          const performedByName = expPerformedName || local?.performedByName || ''

          // create ou update: dados do servidor sobrescrevem itens já sincronizados
          let wells = local?.wells || []
          let photos = local?.photos || []
          let fieldPhoto = local?.fieldPhoto

          try {
            const [serverWells, serverPhotos] = await Promise.all([
              pb
                .collection('report_wells')
                .getFullList({
                  filter: `report = "${record.id}"`,
                  sort: 'created',
                })
                .catch(() => []),
              pb
                .collection('report_photos')
                .getFullList({
                  filter: `report = "${record.id}"`,
                  sort: 'order',
                })
                .catch(() => []),
            ])

            if (serverWells && serverWells.length > 0) {
              wells = serverWells.map((w: any) => ({
                id: w.id,
                well_id: w.well_id,
                depth: w.depth,
                completion_date: w.completion_date ? w.completion_date.slice(0, 10) : undefined,
                diameter: w.diameter,
              }))
            }

            if (serverPhotos && serverPhotos.length > 0) {
              const inspection = serverPhotos.find((p: any) => p.category === 'field_inspection')
              const generals = serverPhotos.filter((p: any) => p.category !== 'field_inspection')
              if (inspection) {
                fieldPhoto = {
                  id: inspection.id,
                  image: inspection.image,
                  caption: inspection.caption,
                }
              }
              photos = generals.map((p: any) => ({
                id: p.id,
                image: p.image,
                caption: p.caption,
                order: p.order,
                category: 'general' as const,
              }))
            }
          } catch {
            // Em caso de erro ao buscar sub-itens, mantém os anteriores
          }

          let projectName = local?.projectName || 'Projeto EPA'
          let clientName = local?.clientName
          let contractCode = local?.contractCode
          let location = record.location || local?.location

          if (record.project) {
            try {
              const cachedProj = await offlineStorage.getProject(record.project)
              if (cachedProj) {
                projectName = cachedProj.name || projectName
                clientName = cachedProj.client || clientName
                contractCode = cachedProj.contract || contractCode
                location = location || cachedProj.location
              }
            } catch {
              // ignore
            }
          }

          let finalActivityDescription = record.activity_description || ''
          let finalTimeDisplacement = record.time_displacement || ''
          let finalTimeWaiting = record.time_waiting || ''
          let finalInterferences = record.interferences || ''
          let finalPlanChanges = record.plan_changes || ''
          let finalAccidents = record.accidents || ''
          let finalSyncStatus = 'synced'

          // Merge offline: ao receber despacho do Admin no Técnico, adota cabeçalho e poços do Admin,
          // preservando diário do dia já digitado pelo técnico
          if (isPending && isDispatchedToTech && local) {
            finalActivityDescription =
              local.activityDescription || record.activity_description || ''
            finalTimeDisplacement = local.timeDisplacement || record.time_displacement || ''
            finalTimeWaiting = local.timeWaiting || record.time_waiting || ''
            finalInterferences = local.interferences || record.interferences || ''
            finalPlanChanges = local.planChanges || record.plan_changes || ''
            finalAccidents = local.accidents || record.accidents || ''
            finalSyncStatus = local.syncStatus
          }

          // Snapshot administrativo recebido do servidor ou mantido do local
          const rdoSnapshot =
            record.admin_snapshot && typeof record.admin_snapshot === 'object'
              ? record.admin_snapshot
              : typeof record.admin_snapshot === 'string' && record.admin_snapshot.trim() !== ''
                ? JSON.parse(record.admin_snapshot)
                : local?.admin_snapshot

          if (
            (!wells || wells.length === 0) &&
            rdoSnapshot?.wells &&
            Array.isArray(rdoSnapshot.wells) &&
            rdoSnapshot.wells.length > 0
          ) {
            wells = rdoSnapshot.wells.map((w: any) => ({
              id: w.id,
              well_id: w.well_id,
              depth: w.depth,
              completion_date: w.completion_date
                ? String(w.completion_date).slice(0, 10)
                : undefined,
              diameter: w.diameter,
            }))
          }

          const updatedItem: OfflineRdoItem = {
            id: record.id,
            number: record.number,
            projectId: record.project,
            projectName,
            clientName,
            contractCode,
            companyName: record.empresa_executora || local?.companyName || 'EPA Gestão Ambiental',
            location,
            reportDate: record.report_date
              ? record.report_date.slice(0, 10)
              : local?.reportDate || '',
            weather: record.weather || local?.weather || 'Sol',
            performedBy: record.performed_by || local?.performedBy || '',
            performedByName,
            supervisedBy: record.supervised_by || local?.supervisedBy,
            supervisedByName: rdoSnapshot?.supervised_by_name || supervisedByName,
            activityTitle: record.activity_title || '',
            activityDescription: finalActivityDescription,
            timeDisplacement: finalTimeDisplacement,
            timeWaiting: finalTimeWaiting,
            interferences: finalInterferences,
            planChanges: finalPlanChanges,
            accidents: finalAccidents,
            status: record.status || 'draft',
            reviewNotes: record.review_notes || '',
            returned_fields: record.returned_fields || undefined,
            returnedByName: record.returned_by_name || undefined,
            returnedAt: record.returned_at || undefined,
            submittedAt: record.submitted_at || local?.submittedAt,
            approvedAt: record.approved_at || local?.approvedAt,
            serverCreatedAt: record.created || local?.serverCreatedAt,
            change_history: record.change_history || undefined,
            admin_snapshot: rdoSnapshot,
            wells,
            photos,
            fieldPhoto,
            syncStatus: finalSyncStatus as any,
            lastModified: new Date(record.updated || Date.now()).getTime(),
            serverUpdatedAt: record.updated,
            archived: Boolean(record.archived),
            deleted: Boolean(record.deleted),
            deletedReason: record.deleted_reason || undefined,
            deletedBy: record.deleted_by || undefined,
            deletedAt: record.deleted_at || undefined,
          }
          await offlineStorage.saveRdo(updatedItem)
        }
      } catch (err) {
        console.warn('Error handling realtime RDO event in offlineStorage:', err)
      } finally {
        broadcastUpdate({ collection: 'reports_rdo', id: record.id, action, record })
      }
    }

    // Helper: Merge and Handle Field Spreadsheet realtime events
    const handleFieldEvent = async (action: 'create' | 'update' | 'delete', record: any) => {
      if (!record || !record.id) return
      console.log(`[Realtime] Evento recebido: field_spreadsheets ${record.id} (${action})`)
      try {
        const allowed = await isRecordAllowedForTechnician('field_spreadsheets', record)
        if (!allowed && !isAdmin) {
          return
        }

        const local = await offlineStorage.getFieldSheet(record.id)
        const isPending =
          local &&
          (local.syncStatus === 'pending_create' ||
            local.syncStatus === 'pending_update' ||
            local.syncStatus === 'conflict')

        const isDispatchedToTech =
          !isAdmin && (record.status === 'draft' || record.status === 'returned')

        // Se local for pendente e NÃO for um despacho do escritório para o Técnico,
        // não sobrescrever rascunho local
        if (isPending && !isDispatchedToTech) {
          broadcastUpdate({ collection: 'field_spreadsheets', id: record.id, action, record })
          return
        }

        if (action === 'delete') {
          if (local) {
            await offlineStorage.deleteFieldSheet(record.id)
          }
        } else {
          // Resolver nome do operador com getOne expand se record não trouxer expand
          let expOperatorName = record.expand?.operator?.name
          if (!expOperatorName && record.operator) {
            try {
              const fullRec = await pb
                .collection('field_spreadsheets')
                .getOne(record.id, { expand: 'operator' })
              expOperatorName = fullRec.expand?.operator?.name
            } catch {
              // fallback
            }
          }
          const operatorName = expOperatorName || local?.operatorName || ''

          const rawExt = ((record.extraction_data as any) || []) as any[]
          const fallbackMorning = rawExt.find((r) => r.morning_time)?.morning_time || ''
          const fallbackAfternoon = rawExt.find((r) => r.afternoon_time)?.afternoon_time || ''

          let projectName = local?.projectName || 'Projeto EPA'
          let clientName = local?.clientName
          let contractCode = local?.contractCode

          if (record.project) {
            try {
              const cachedProj = await offlineStorage.getProject(record.project)
              if (cachedProj) {
                projectName = cachedProj.name || projectName
                clientName = cachedProj.client || clientName
                contractCode = cachedProj.contract || contractCode
              }
            } catch {
              // ignore
            }
          }

          let finalMorningTime = record.morning_time || fallbackMorning
          let finalAfternoonTime = record.afternoon_time || fallbackAfternoon
          let finalInfiltrationMorningTime = record.infiltration_morning_time || ''
          let finalInfiltrationAfternoonTime = record.infiltration_afternoon_time || ''
          let finalExtractionData = record.extraction_data || []
          let finalInfiltrationData = record.infiltration_data || {}
          let finalNutrientDone = Boolean(record.nutrient_done)
          let finalNutrientMapKg =
            record.nutrient_map_kg === 0 || record.nutrient_map_kg === '0'
              ? ''
              : (record.nutrient_map_kg ?? '')
          let finalNutrientUreiaKg =
            record.nutrient_ureia_kg === 0 || record.nutrient_ureia_kg === '0'
              ? ''
              : (record.nutrient_ureia_kg ?? '')
          let finalCompressorData = record.compressor_data || {}
          let finalOilRemovalData = record.oil_removal_data || {}
          let finalWasteLiquidQty =
            record.waste_liquid_qty === 0 || record.waste_liquid_qty === '0'
              ? ''
              : (record.waste_liquid_qty ?? '')
          let finalWasteSolidQty =
            record.waste_solid_qty === 0 || record.waste_solid_qty === '0'
              ? ''
              : (record.waste_solid_qty ?? '')
          let finalEnv5sCheck = Boolean(record.env_5s_check)
          let finalEnvChecklistMonthly = Boolean(record.env_checklist_monthly)
          let finalObservations = record.observations || ''
          let finalSyncStatus = 'synced'

          // Merge offline: ao receber despacho do Admin no Técnico, adota cabeçalho e poços do Admin,
          // preservando diário do dia já digitado pelo técnico
          if (isPending && isDispatchedToTech && local) {
            finalMorningTime = local.morning_time || finalMorningTime
            finalAfternoonTime = local.afternoon_time || finalAfternoonTime
            finalInfiltrationMorningTime =
              local.infiltration_morning_time || finalInfiltrationMorningTime
            finalInfiltrationAfternoonTime =
              local.infiltration_afternoon_time || finalInfiltrationAfternoonTime
            finalInfiltrationData = local.infiltration_data || finalInfiltrationData
            finalNutrientDone =
              local.nutrient_done !== undefined ? Boolean(local.nutrient_done) : finalNutrientDone
            finalNutrientMapKg = local.nutrient_map_kg ?? finalNutrientMapKg
            finalNutrientUreiaKg = local.nutrient_ureia_kg ?? finalNutrientUreiaKg
            finalCompressorData = local.compressor_data || finalCompressorData
            finalOilRemovalData = local.oil_removal_data || finalOilRemovalData
            finalWasteLiquidQty = local.waste_liquid_qty ?? finalWasteLiquidQty
            finalWasteSolidQty = local.waste_solid_qty ?? finalWasteSolidQty
            finalEnv5sCheck =
              local.env_5s_check !== undefined ? Boolean(local.env_5s_check) : finalEnv5sCheck
            finalEnvChecklistMonthly =
              local.env_checklist_monthly !== undefined
                ? Boolean(local.env_checklist_monthly)
                : finalEnvChecklistMonthly
            finalObservations = local.observations || finalObservations
            finalSyncStatus = local.syncStatus

            if (Array.isArray(record.extraction_data) && record.extraction_data.length > 0) {
              finalExtractionData = record.extraction_data.map((serverRow: any, idx: number) => {
                const localRow =
                  local.extraction_data?.find((lr: any) => lr.well === serverRow.well) ||
                  local.extraction_data?.[idx]
                return {
                  ...serverRow,
                  morning: localRow?.morning || '',
                  afternoon: localRow?.afternoon || '',
                  autopump: localRow?.autopump || '',
                  autopump_condition: localRow?.autopump_condition || '',
                  autopump_condition_other: localRow?.autopump_condition_other || '',
                }
              })
            } else if (local.extraction_data && local.extraction_data.length > 0) {
              finalExtractionData = local.extraction_data
            }
          }

          // Snapshot administrativo recebido do servidor ou mantido do local
          const sheetSnapshot =
            record.admin_snapshot && typeof record.admin_snapshot === 'object'
              ? record.admin_snapshot
              : typeof record.admin_snapshot === 'string' && record.admin_snapshot.trim() !== ''
                ? JSON.parse(record.admin_snapshot)
                : local?.admin_snapshot

          const updatedSheet: OfflineFieldSheetItem = {
            id: record.id,
            number: record.number || local?.number,
            projectId: record.project,
            projectName,
            clientName,
            contractCode,
            date: record.date ? record.date.slice(0, 10) : local?.date || '',
            area: record.area || local?.area || '',
            operator: record.operator || local?.operator || '',
            operatorName: sheetSnapshot?.technician_name || operatorName,
            weather: record.weather || local?.weather || 'Sol',
            pluviometer:
              record.pluviometer === 0 || record.pluviometer === '0'
                ? ''
                : (record.pluviometer ?? local?.pluviometer ?? ''),
            morning_time: finalMorningTime,
            afternoon_time: finalAfternoonTime,
            infiltration_morning_time: finalInfiltrationMorningTime,
            infiltration_afternoon_time: finalInfiltrationAfternoonTime,
            extraction_data: finalExtractionData,
            infiltration_data: finalInfiltrationData,
            nutrient_done: finalNutrientDone,
            nutrient_map_kg: finalNutrientMapKg,
            nutrient_ureia_kg: finalNutrientUreiaKg,
            compressor_data: finalCompressorData,
            oil_removal_data: finalOilRemovalData,
            waste_liquid_qty: finalWasteLiquidQty,
            waste_solid_qty: finalWasteSolidQty,
            env_5s_check: finalEnv5sCheck,
            env_checklist_monthly: finalEnvChecklistMonthly,
            observations: finalObservations,
            status: record.status || 'draft',
            reviewNotes: record.review_notes || '',
            returned_fields: record.returned_fields || undefined,
            returnedByName: record.returned_by_name || undefined,
            returnedAt: record.returned_at || undefined,
            submittedAt: record.submitted_at || local?.submittedAt,
            approvedAt: record.approved_at || local?.approvedAt,
            serverCreatedAt: record.created || local?.serverCreatedAt,
            change_history: record.change_history || undefined,
            admin_snapshot: sheetSnapshot,
            syncStatus: finalSyncStatus as any,
            lastModified: new Date(record.updated || Date.now()).getTime(),
            serverUpdatedAt: record.updated,
            archived: Boolean(record.archived),
            deleted: Boolean(record.deleted),
            deletedReason: record.deleted_reason || undefined,
            deletedBy: record.deleted_by || undefined,
            deletedAt: record.deleted_at || undefined,
          }
          await offlineStorage.saveFieldSheet(updatedSheet)
        }
      } catch (err) {
        console.warn('Error handling realtime FieldSheet event in offlineStorage:', err)
      } finally {
        broadcastUpdate({ collection: 'field_spreadsheets', id: record.id, action, record })
      }
    }

    // Helper: Merge and Handle Projects realtime events
    const handleProjectEvent = async (action: 'create' | 'update' | 'delete', record: any) => {
      if (!record || !record.id) return
      console.log(`[Realtime] Evento recebido: projects ${record.id} (${action})`)
      try {
        const allowed = await isRecordAllowedForTechnician('projects', record)
        if (!allowed && !isAdmin) {
          await offlineStorage.deleteProject(record.id)
          broadcastUpdate({ collection: 'projects', id: record.id, action: 'delete', record })
          return
        }

        const local = await offlineStorage.getProject(record.id)
        // MERGE OBRIGATÓRIO: rascunhos pendentes locais NUNCA são sobrescritos
        if (
          local &&
          (local.syncStatus === 'pending_create' ||
            local.syncStatus === 'pending_update' ||
            local.syncStatus === 'conflict')
        ) {
          broadcastUpdate({ collection: 'projects', id: record.id, action, record })
          return
        }

        if (action === 'delete') {
          if (local) {
            await offlineStorage.deleteProject(record.id)
          }
        } else {
          const assignedIds: string[] = Array.isArray(record.assigned_users)
            ? record.assigned_users
            : record.assigned_users
              ? [record.assigned_users]
              : []

          const updatedProject: OfflineProjectItem = {
            id: record.id,
            name: record.name,
            client: local?.client || 'Cliente EPA',
            code: record.epa_code || local?.code || 'EPA-001',
            location: record.location || local?.location || 'Área Operacional',
            status: record.status || local?.status || 'active',
            progress: record.progress ?? local?.progress ?? 0,
            contract: local?.contract || 'CT-2025',
            team: local?.team || [],
            rawClient: record.client,
            rawContract: record.contract,
            rawCompany: record.company,
            rawArea: record.area,
            assignedUsersIds: assignedIds,
            archived: Boolean(record.archived),
            deleted: Boolean(record.deleted),
            deletedReason: record.deleted_reason || undefined,
            deletedBy: record.deleted_by || undefined,
            deletedAt: record.deleted_at || undefined,
            base_sheet_rdo: record.base_sheet_rdo || local?.base_sheet_rdo || undefined,
            base_sheet_field: record.base_sheet_field || local?.base_sheet_field || undefined,
            base_sheet_published:
              record.base_sheet_published !== undefined
                ? Boolean(record.base_sheet_published)
                : local?.base_sheet_published,
            base_sheet_updated_at: record.base_sheet_updated_at || local?.base_sheet_updated_at,
            syncStatus: 'synced',
            lastModified: new Date(record.updated || Date.now()).getTime(),
            serverUpdatedAt: record.updated,
          }
          await offlineStorage.saveProject(updatedProject)
        }
      } catch (err) {
        console.warn('Error handling realtime Project event in offlineStorage:', err)
      } finally {
        broadcastUpdate({ collection: 'projects', id: record.id, action, record })
      }
    }

    // Helper: Handle child collections (report_wells, report_photos, wells)
    const handleReportSubCollection = async (
      colName: string,
      action: 'create' | 'update' | 'delete',
      record: any,
    ) => {
      if (!record || !record.id) return
      console.log(`[Realtime] Evento recebido: ${colName} ${record.id} (${action})`)
      if (colName === 'wells' && record?.project) {
        try {
          const updatedWells = await pb.collection('wells').getFullList({
            filter: `project = "${record.project}" && active = true`,
            sort: 'identification',
          })
          await offlineStorage.saveProjectWells(record.project, updatedWells)
        } catch (wErr) {
          console.warn('Erro ao atualizar poços no IndexedDB via realtime:', wErr)
        }
      }
      broadcastUpdate({ collection: colName, id: record?.id || '', action, record })
    }

    // Cancelar subscrições ativas de forma limpa e segura com teardown forçado
    const cancelExistingSubscriptions = async () => {
      while (unsubscribes.length > 0) {
        const fn = unsubscribes.pop()
        try {
          await fn?.()
        } catch {
          // ignore
        }
      }
      await forceRealtimeTeardown()
    }

    // Subscrição serializada com retry, tratamento para 403 e reconexão limpa
    const setupSubscriptions = async () => {
      if (cancelled || !navigator.onLine || !pb.authStore.isValid) return
      if (isSubscribing) return
      isSubscribing = true

      await cancelExistingSubscriptions()

      try {
        const collectionsToSubscribe: Array<{
          name: string
          handler: (e: { action: string; record: any }) => void
        }> = [
          {
            name: 'reports_rdo',
            handler: (e) => handleRdoEvent(e.action as 'create' | 'update' | 'delete', e.record),
          },
          {
            name: 'field_spreadsheets',
            handler: (e) => handleFieldEvent(e.action as 'create' | 'update' | 'delete', e.record),
          },
          {
            name: 'projects',
            handler: (e) =>
              handleProjectEvent(e.action as 'create' | 'update' | 'delete', e.record),
          },
          {
            name: 'report_wells',
            handler: (e) =>
              handleReportSubCollection(
                'report_wells',
                e.action as 'create' | 'update' | 'delete',
                e.record,
              ),
          },
          {
            name: 'report_photos',
            handler: (e) =>
              handleReportSubCollection(
                'report_photos',
                e.action as 'create' | 'update' | 'delete',
                e.record,
              ),
          },
          {
            name: 'wells',
            handler: (e) =>
              handleReportSubCollection(
                'wells',
                e.action as 'create' | 'update' | 'delete',
                e.record,
              ),
          },
        ]

        if (isAdmin) {
          collectionsToSubscribe.push({
            name: 'audit_logs',
            handler: (e) => {
              broadcastUpdate({
                collection: 'audit_logs',
                id: e.record.id,
                action: e.action as 'create' | 'update' | 'delete',
                record: e.record,
              })
            },
          })
        }

        // SERIALIZAÇÃO DAS SUBSCRIÇÕES (evita concorrência e erro 403 no handshake SSE)
        for (const item of collectionsToSubscribe) {
          if (cancelled || !pb.authStore.isValid) break
          try {
            const unsub = await pb.collection(item.name).subscribe('*', item.handler)
            if (cancelled) {
              unsub().catch(() => {})
            } else {
              unsubscribes.push(unsub)
            }
          } catch (oneSubErr: any) {
            const errMsg = String(oneSubErr?.message || oneSubErr || '')
            const is403 =
              oneSubErr?.status === 403 ||
              errMsg.includes('403') ||
              errMsg.toLowerCase().includes('authorization')
            if (is403) {
              console.warn(
                `[Realtime] 403 na subscrição de ${item.name}. Executando teardown forçado...`,
              )
              await forceRealtimeTeardown()
              throw oneSubErr
            }
            throw oneSubErr
          }
        }

        if (!cancelled && unsubscribes.length > 0) {
          retryAttempt = 0 // reset backoff on success
          console.log('[Realtime] Subscrições conectadas com sucesso.')
        }
      } catch (subErr: any) {
        console.warn('[Realtime] Erro ao subscrever coleções PocketBase:', subErr)

        const errMsg = String(subErr?.message || subErr || '')
        const is403 =
          subErr?.status === 403 ||
          errMsg.includes('403') ||
          errMsg.toLowerCase().includes('authorization')

        if (is403) {
          console.warn(
            '[Realtime] Detectado 403 no handshake realtime. Executando teardown forçado e reconexão limpa...',
          )
          await forceRealtimeTeardown()
        }

        // Retry com backoff exponencial: 2s, 4s, 8s, até max 30s
        if (!cancelled && navigator.onLine) {
          retryAttempt++
          const delay = is403 ? 1500 : Math.min(1000 * Math.pow(2, retryAttempt), 30000)
          clearTimeout(reconnectTimeout)
          reconnectTimeout = setTimeout(() => {
            if (!cancelled && navigator.onLine && pb.authStore.isValid) {
              setupSubscriptions()
            }
          }, delay)
        }
      } finally {
        isSubscribing = false
      }
    }

    setupSubscriptions()

    // 1. Reconexão ao evento 'online' do navegador: cancelar e refazer subscrições + polling
    const handleOnlineEvent = () => {
      console.log('[Realtime] Evento online detectado: reconectando subscrições e puxando dados...')
      retryAttempt = 0
      clearTimeout(reconnectTimeout)
      setupSubscriptions()
      pullIncrementalServerData()
    }
    window.addEventListener('online', handleOnlineEvent)

    // 2. Reconexão ao realtime reconnect do PocketBase SDK
    // O PocketBase Client expõe o realtime (EventSource/SSE) com hooks e reconexão automática
    const realtimeService = (pb as any).realtime
    let handleSdkReconnect: (() => void) | null = null
    if (realtimeService && typeof realtimeService.onConnect === 'function') {
      handleSdkReconnect = () => {
        console.log(
          '[Realtime] PocketBase SDK reconectado ao servidor SSE. Renovando subscrições...',
        )
        pullIncrementalServerData()
      }
      try {
        realtimeService.onConnect(handleSdkReconnect)
      } catch {
        // ignore if not supported
      }
    }

    // 3. Observa mudanças de autenticação/token no pb.authStore com teardown imediato
    // Garante que subscrições antigas sejam desfeitas de imediato antes de restabelecer o SSE
    // para eliminar o erro 403 "The current and the previous request authorization don't match"
    let authDebounceTimer: any = null
    const unsubAuth = pb.authStore.onChange(async () => {
      clearTimeout(authDebounceTimer)
      // Teardown forçado imediato no momento da mudança do authStore
      await cancelExistingSubscriptions()
      authDebounceTimer = setTimeout(async () => {
        if (pb.authStore.isValid && !cancelled) {
          await forceRealtimeTeardown()
          setupSubscriptions()
        }
      }, 300)
    })

    return () => {
      cancelled = true
      clearTimeout(reconnectTimeout)
      clearTimeout(authDebounceTimer)
      window.removeEventListener('online', handleOnlineEvent)
      unsubAuth()
      cancelExistingSubscriptions()
    }
  }, [isOnline, pullIncrementalServerData])

  return (
    <SyncContext.Provider
      value={{
        isOnline,
        isSyncing,
        pendingCount,
        failedCount,
        failedItems,
        lastSyncTime,
        syncError,
        conflicts,
        syncNow,
        retryFailed,
        discardFailed,
        retrySyncItem,
        resolveConflict,
      }}
    >
      {children}
    </SyncContext.Provider>
  )
}

export function useSync() {
  return useContext(SyncContext)
}
