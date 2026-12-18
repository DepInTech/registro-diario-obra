import { useState, useEffect, useMemo, useRef } from 'react'
import { applyDateMask, isValidBrDate, INVALID_BR_DATE_MESSAGE } from '@/lib/dateMask'
import {
  isValidDeletionJustification,
  INVALID_JUSTIFICATION_MESSAGE,
} from '@/lib/justificationValidator'
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileText,
  Filter,
  Layers,
  Loader2,
  MapPin,
  Plus,
  Save,
  Search,
  Send,
  Trash2,
  Upload,
  User,
  Wrench,
  X,
  Building,
  CloudSun,
  ShieldCheck,
  RotateCcw,
  Archive,
  ArchiveRestore,
} from 'lucide-react'
import { StatusBadge } from '@/components/StatusBadge'
import { SheetSyncBadge } from '@/components/SheetSyncBadge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { useAuth } from '@/context/AuthContext'
import {
  useSync,
  SYNC_BROADCAST_EVENT,
  REALTIME_RECORD_UPDATE,
  RealtimeRecordUpdateDetail,
} from '@/context/SyncContext'
import { offlineStorage, OfflineRdoItem } from '@/services/offlineStorage'
import { authHeaders, exportUrl, updateRdoStatus } from '@/services/workspace'
import { cn } from '@/lib/utils'
import pb from '@/lib/pocketbase/client'
import { parseAdminSnapshot } from '@/lib/payloadSanitizer'
import { type Status } from '@/data/epa'
// Logo oficial do Grupo EPA (anexo do usuário) — importada como asset do Vite
// para a TELA e para a IMPRESSÃO local. O antigo módulo base64 manual
// (src/components/epaLogoBase64.ts) foi descartado aqui: dados corrompidos
// deixavam a logo quebrada no PDF/impressão.
import epaLogoDataUri from '@/lib/epaLogoDataUri'
import { aerialImageForLocation, aerialCaptionForLocation } from '@/lib/rdoLocationImages'
import { CorrectionHistorySection } from '@/components/CorrectionHistorySection'
import {
  RDO_RETURN_OPTIONS,
  createRdoSnapshot,
  diffRdo,
  appendOrUpdateReturnCycle,
} from '@/services/historyDiffService'
import { RDO_RETURN_GROUPS, parseReturnedList, isRecordFieldAuthorized } from '@/lib/returnFields'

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

// Resolução do nome do Técnico/Responsável (assigned_technicians) apenas para EXIBIÇÃO.
// Os cadastros expandidos vêm da consulta de reports_rdo (loadRdos) e ficam em memória
// (rdoTechNamesById). NUNCA devolve UUID/código interno: sem cadastro disponível
// (consulta falhou, offline, vínculo quebrado) retorna 'Nome indisponível'.
const rdoTechNamesById = new Map<string, string[]>()

function looksLikeInternalId(value: string): boolean {
  const v = value.trim()
  if (!v) return false
  return /^[a-z0-9]{15}$/i.test(v) || /^(user_|rdo_|temp_)/i.test(v)
}

function techNameOf(report: {
  id?: string
  performedByName?: string
  assigned_technicians?: unknown
  assignedTechnicians?: unknown
}): string {
  // 1. Nomes resolvidos via expand de assigned_technicians (um ou vários responsáveis)
  const fromMap = rdoTechNamesById.get(report?.id || '')
  if (fromMap && fromMap.length > 0) return fromMap.join(', ')
  // 2. Dados brutos no item (ex.: chegou por realtime sem expand): só exibe nome legível
  const raw = report?.assigned_technicians ?? report?.assignedTechnicians
  if (raw !== undefined && raw !== null) {
    const rawNames = (Array.isArray(raw) ? raw : [raw])
      .map((t: any) => String(t?.name ?? (typeof t === 'string' ? t : '')).trim())
      .filter((n) => n && !looksLikeInternalId(n))
    if (rawNames.length > 0) return rawNames.join(', ')
  }
  // 3. Fallback para o nome já persistido (nunca UUID)
  const fallback = String(report?.performedByName || '').trim()
  if (fallback && !looksLikeInternalId(fallback)) return fallback
  return 'Nome indisponível'
}

// Localidades oficiais do RDO — o campo "Local" é um dropdown com EXATAMENTE
// estas duas opções. Valores legados fora da lista (ex.: "São Luís/MA") são
// mapeados para a opção mais próxima; qualquer outro valor permanece exibido
// como opção extra até ser alterado (nunca perde dados antigos).
const RDO_LOCATION_OPTIONS = ['São Luís', 'Alto Alegre do Pindaré']

function normalizeRdoLocation(raw?: string | null): string {
  const v = String(raw || '').trim()
  if (!v) return ''
  if (/^s[ãa]o\s+lu[íi]s/i.test(v)) return 'São Luís'
  if (/^alto\s+alegre/i.test(v)) return 'Alto Alegre do Pindaré'
  return v
}

export function RdosPage({ query }: { query: string }) {
  const [editing, setEditing] = useState<OfflineRdoItem | null>(null)
  const [items, setItems] = useState<OfflineRdoItem[]>([])
  const [loading, setLoading] = useState(true)
  const [tabFilter, setTabFilter] = useState<'active' | 'archived' | 'deleted'>('active')
  const [filter, setFilter] = useState<'all' | Status>('all')
  const [isNew, setIsNew] = useState(false)
  const [deleteModalRdo, setDeleteModalRdo] = useState<OfflineRdoItem | null>(null)
  const [deleteReason, setDeleteReason] = useState('')
  const [isDeleting, setIsDeleting] = useState(false)
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null)
  const { user } = useAuth()
  const { toast } = useToast()
  const { isSyncing: isGlobalSyncing, retrySyncItem } = useSync()

  const loadRdos = async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true)
    }
    try {
      // 1. Load from IndexedDB
      // RBAC check: Técnico e Administrador têm acesso ao RDO
      if (user && user.role !== 'admin' && user.role !== 'technician') {
        toast({
          title: 'Você não possui permissão para esta função.',
          description: 'Acesso restrito ao perfil Técnico e Administrador.',
          variant: 'destructive',
        })
        setItems([])
        setLoading(false)
        return
      }

      // Verificação da data da zeragem operacional do sistema (v0.0.70+)
      // Fallback seguro: data de criação da zeragem no backend: 2025-05-28T00:00:00Z
      let wipeTimestamp = new Date('2025-05-28T00:00:00Z').getTime()
      try {
        if (navigator.onLine && pb.authStore.isValid) {
          const wipeSetting = await pb
            .collection('system_settings')
            .getFirstListItem('key = "last_operation_wipe_at"')
            .catch(() => null)
          if (wipeSetting?.value) {
            wipeTimestamp = new Date(wipeSetting.value).getTime()
          }
        }
      } catch (err) {
        console.warn('Erro ao consultar data da zeragem em RDOs:', err)
      }

      // Descarte preventivo de rascunhos inválidos/travados
      await offlineStorage.purgeInvalidOrStuckDrafts()

      let localRdos = await offlineStorage.getAllRdos()

      // 2. Se online e PocketBase disponível, sincroniza cache com os IDs reais do servidor
      if (navigator.onLine && pb.authStore.isValid) {
        try {
          const records = await pb.collection('reports_rdo').getFullList({
            sort: '-number',
            expand:
              'project,project.client,project.contract,project.company,performed_by,supervised_by,deleted_by,assigned_technicians',
          })

          const serverRdoIds = new Set(records.map((r) => r.id))

          // Purga do IndexedDB: qualquer registro pré-zeragem ou registro sincronizado que
          // não exista no servidor é removido (preservando rascunhos pendentes pós-zeragem).
          await offlineStorage.purgePreWipeOperationalData(wipeTimestamp, {
            knownServerRdoIds: serverRdoIds,
            purgeAllSynced: records.length === 0,
          })

          for (const rec of records) {
            const existingLocal = localRdos.find((l) => l.id === rec.id)
            if (!existingLocal || existingLocal.syncStatus === 'synced') {
              // Fetch report wells and photos if not cached
              const wells = await pb.collection('report_wells').getFullList({
                filter: `report = "${rec.id}"`,
                sort: 'created',
              })
              const photos = await pb.collection('report_photos').getFullList({
                filter: `report = "${rec.id}"`,
                sort: 'order',
              })

              const proj = rec.expand?.project as any
              const client = proj?.expand?.client as any
              const contract = proj?.expand?.contract as any
              const company = proj?.expand?.company as any
              const performer = rec.expand?.performed_by as any
              const supervisor = rec.expand?.supervised_by as any

              // Técnicos atribuídos: nomes resolvidos via expand para techNameOf (exibição)
              const assignedTechRaw = (rec.expand as any)?.assigned_technicians
              const assignedTechRecs: any[] = Array.isArray(assignedTechRaw)
                ? assignedTechRaw
                : assignedTechRaw
                  ? [assignedTechRaw]
                  : []
              const assignedTechNames = assignedTechRecs
                .map((t: any) => String(t?.name || '').trim())
                .filter(Boolean)
              if (assignedTechNames.length > 0) {
                rdoTechNamesById.set(rec.id, assignedTechNames)
              }

              const fieldInspectionPhoto = photos.find(
                (p) => (p as any).category === 'field_inspection',
              )
              const generalPhotos = photos.filter((p) => (p as any).category !== 'field_inspection')

              const rawSnapshot = (rec as any).admin_snapshot
              const parsedSnapshot = parseAdminSnapshot(rawSnapshot) || undefined

              // Poços: se vieram de report_wells, usa eles. Se não houver nenhum em report_wells,
              // usa os poços guardados dentro do admin_snapshot do próprio registro!
              let finalWells = wells.map((w) => ({
                id: w.id,
                well_id: w.well_id,
                depth: w.depth,
                completion_date: w.completion_date ? w.completion_date.slice(0, 10) : undefined,
                diameter: w.diameter,
              }))
              if (
                finalWells.length === 0 &&
                parsedSnapshot?.wells &&
                Array.isArray(parsedSnapshot.wells) &&
                parsedSnapshot.wells.length > 0
              ) {
                finalWells = parsedSnapshot.wells.map((w: any) => ({
                  id: w.id,
                  well_id: w.well_id,
                  depth: w.depth,
                  completion_date: w.completion_date
                    ? String(w.completion_date).slice(0, 10)
                    : undefined,
                  diameter: w.diameter,
                }))
              }

              const item: OfflineRdoItem = {
                id: rec.id,
                number: rec.number,
                projectId: rec.project,
                projectName: proj?.name || 'Recuperação Ambiental Lote A',
                clientName: client?.name || 'Petrobras — Refinaria Sul',
                contractCode: contract?.code || 'CT-EPA-2025-017',
                companyName:
                  (rec as any).empresa_executora || company?.name || 'EPA Gestão Ambiental',
                location:
                  (rec as any).location || proj?.location || 'Refinaria Sul — Área Industrial',
                reportDate: rec.report_date ? rec.report_date.slice(0, 10) : '2025-05-28',
                weather: rec.weather || 'Ensolarado',
                performedBy: rec.performed_by,
                performedByName: performer?.name || parsedSnapshot?.performed_by_name || '',
                supervisedBy: rec.supervised_by,
                supervisedByName: parsedSnapshot?.supervised_by_name || supervisor?.name || '',
                activityTitle: rec.activity_title || '',
                activityDescription: rec.activity_description || '',
                timeDisplacement: rec.time_displacement || '',
                timeWaiting: rec.time_waiting || '',
                interferences: rec.interferences || '',
                planChanges: rec.plan_changes || '',
                accidents: rec.accidents || '',
                status: rec.status,
                reviewNotes: rec.review_notes || '',
                returned_fields: (rec as any).returned_fields || undefined,
                returnedByName: (rec as any).returned_by_name || undefined,
                returnedAt: (rec as any).returned_at || undefined,
                submittedAt: (rec as any).submitted_at || undefined,
                approvedAt: (rec as any).approved_at || undefined,
                serverCreatedAt: rec.created || undefined,
                change_history: (rec as any).change_history || undefined,
                admin_snapshot: parsedSnapshot || existingLocal?.admin_snapshot,
                wells: finalWells,
                photos: generalPhotos.map((p) => ({
                  id: p.id,
                  image: p.image,
                  caption: p.caption,
                  order: p.order,
                  category: 'general',
                })),
                fieldPhoto: fieldInspectionPhoto
                  ? {
                      id: fieldInspectionPhoto.id,
                      image: fieldInspectionPhoto.image,
                      caption: fieldInspectionPhoto.caption,
                    }
                  : undefined,
                syncStatus: 'synced',
                lastModified: new Date(rec.updated).getTime(),
                serverUpdatedAt: rec.updated,
                archived: Boolean(rec.archived),
                deleted: Boolean(rec.deleted),
                deletedReason: rec.deleted_reason || undefined,
                deletedBy: rec.deleted_by || undefined,
                deletedByName: (rec.expand?.deleted_by as any)?.name || undefined,
                deletedAt: rec.deleted_at || undefined,
              }
              await offlineStorage.saveRdo(item)
            }
          }
          localRdos = await offlineStorage.getAllRdos()
        } catch (err) {
          console.warn('Could not refresh RDOs from server:', err)
        }
      } else {
        // Modo offline: purga local para garantir que nenhum dado pré-zeragem seja exibido
        await offlineStorage.purgePreWipeOperationalData(wipeTimestamp)
        localRdos = await offlineStorage.getAllRdos()
      }

      // Sort by number descending (se não tiver número no servidor, ordena pela data de criação/modificação)
      localRdos.sort((a, b) => {
        const numA = typeof a.number === 'number' && a.number > 0 ? a.number : 0
        const numB = typeof b.number === 'number' && b.number > 0 ? b.number : 0
        if (numA !== numB) return numB - numA
        const dateA = a.serverCreatedAt
          ? new Date(a.serverCreatedAt).getTime()
          : a.lastModified || 0
        const dateB = b.serverCreatedAt
          ? new Date(b.serverCreatedAt).getTime()
          : b.lastModified || 0
        return dateB - dateA
      })
      setItems(localRdos)
    } catch (err) {
      console.error('Error loading RDOs:', err)
    } finally {
      if (!options?.silent) {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    loadRdos()

    const handleSyncComplete = () => {
      loadRdos({ silent: true })
    }

    const handleRealtimeUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<RealtimeRecordUpdateDetail>
      const col = customEvent.detail?.collection
      if (
        col === 'reports_rdo' ||
        col === 'report_wells' ||
        col === 'report_photos' ||
        col === 'projects' ||
        col === 'wells'
      ) {
        loadRdos({ silent: true })
      }
    }

    window.addEventListener(SYNC_BROADCAST_EVENT, handleSyncComplete)
    window.addEventListener(REALTIME_RECORD_UPDATE, handleRealtimeUpdate)
    return () => {
      window.removeEventListener(SYNC_BROADCAST_EVENT, handleSyncComplete)
      window.removeEventListener(REALTIME_RECORD_UPDATE, handleRealtimeUpdate)
    }
  }, [])

  const filtered = items.filter((r) => {
    let matchesTab = false
    if (tabFilter === 'deleted') {
      matchesTab = Boolean(r.deleted)
    } else if (tabFilter === 'archived') {
      matchesTab = !r.deleted && Boolean(r.archived)
    } else {
      matchesTab = !r.deleted && !r.archived
    }
    const matchesStatus = tabFilter === 'deleted' ? true : filter === 'all' || r.status === filter
    const numDisplay =
      typeof r.number === 'number' && r.number > 0 ? `RDO Nº ${r.number}` : 'RDO Offline'
    const matchesQuery =
      `${numDisplay} ${r.projectName} ${r.activityTitle} ${r.deletedReason || ''}`
        .toLowerCase()
        .includes(query.toLowerCase())
    return matchesTab && matchesStatus && matchesQuery
  })

  const openNew = async () => {
    // Look up an active project to prefill project references
    let initialProjectId = ''
    let initialProjectName = ''
    let initialClientName = 'Petrobras — Refinaria Sul'
    let initialContractCode = 'CT-EPA-2025-017'
    let initialCompanyName = 'EPA Engenharia de Proteção Ambiental'
    let initialLocation = 'Refinaria Sul — Área Operacional'
    let baseSheetRdo: any = undefined

    try {
      const localProjects = await offlineStorage.getAllProjects()
      let activeProj: any = undefined

      if (user?.role === 'technician') {
        activeProj = localProjects.find(
          (p) =>
            !p.deleted &&
            !p.archived &&
            p.status === 'active' &&
            Array.isArray(p.assignedUsersIds) &&
            p.assignedUsersIds.includes(user.id),
        )
      }
      if (!activeProj) {
        activeProj =
          localProjects.find((p) => !p.deleted && !p.archived && p.status === 'active') ||
          localProjects[0]
      }

      if (activeProj) {
        initialProjectId = activeProj.id
        initialProjectName = activeProj.name
        initialClientName = activeProj.client || initialClientName
        initialContractCode = activeProj.contract || initialContractCode
        initialLocation = activeProj.location || initialLocation
        if (activeProj.base_sheet_published && activeProj.base_sheet_rdo) {
          const rawBaseRdo = activeProj.base_sheet_rdo
          baseSheetRdo = parseAdminSnapshot(rawBaseRdo) || rawBaseRdo
        }
      }
    } catch (e) {
      console.warn('Could not read cached projects for new RDO:', e)
    }

    // Os poços são gerenciados diretamente na ficha (report_wells / formData.wells)
    let preloadedWells: OfflineRdoItem['wells'] = []

    if (baseSheetRdo?.wells && Array.isArray(baseSheetRdo.wells) && baseSheetRdo.wells.length > 0) {
      preloadedWells = baseSheetRdo.wells.map((w: any) => ({
        well_id: w.well_id,
        depth: w.depth !== undefined && w.depth !== null ? Number(w.depth) : undefined,
        completion_date: w.completion_date || '',
        diameter: w.diameter || '4"',
      }))
    } else {
      try {
        if (initialProjectId) {
          let projectWells = await offlineStorage.getProjectWells(initialProjectId)
          if (
            (!projectWells || projectWells.length === 0) &&
            navigator.onLine &&
            pb.authStore.isValid
          ) {
            try {
              projectWells = await pb.collection('wells').getFullList({
                filter: `project = "${initialProjectId}" && active = true`,
                sort: 'identification',
              })
              if (projectWells.length > 0) {
                await offlineStorage.saveProjectWells(initialProjectId, projectWells)
              }
            } catch {
              // fallback
            }
          }
          if (projectWells && projectWells.length > 0) {
            preloadedWells = projectWells
              .filter((pw: any) => pw.active !== false)
              .map((pw: any) => ({
                well_id: pw.identification || pw.well_id,
                depth: pw.depth !== undefined && pw.depth !== null ? Number(pw.depth) : undefined,
                completion_date: '',
                diameter: pw.default_diameter || pw.diameter || '4"',
              }))
          }
        }

        if (preloadedWells.length === 0) {
          const existingRdos = items.filter(
            (r) =>
              !r.deleted &&
              (r.projectId === initialProjectId || r.projectName === initialProjectName),
          )
          const lastRdo = existingRdos[0]
          if (lastRdo && lastRdo.wells && lastRdo.wells.length > 0) {
            preloadedWells = lastRdo.wells.map((w) => ({
              well_id: w.well_id,
              depth: w.depth,
              completion_date: '',
              diameter: w.diameter || '4"',
            }))
          } else {
            preloadedWells = [
              {
                well_id: 'PR-01',
                depth: 8.0,
                completion_date: '',
                diameter: '4"',
              },
              {
                well_id: 'PR-02',
                depth: 8.0,
                completion_date: '',
                diameter: '4"',
              },
            ]
          }
        }
      } catch (e) {
        preloadedWells = [
          {
            well_id: 'PR-01',
            depth: 8.0,
            completion_date: '',
            diameter: '4"',
          },
        ]
      }
    }

    const nowIso = new Date().toISOString()
    const baseFilled = (baseSheetRdo?.filled_fields || {}) as Record<string, any>
    const finalCompanyName = (
      baseSheetRdo?.empresa_executora ||
      baseSheetRdo?.companyName ||
      baseFilled.companyName ||
      baseFilled.empresa_executora ||
      initialCompanyName
    ).trim()
    const finalSupervisedBy = (
      baseSheetRdo?.supervised_by ||
      baseSheetRdo?.supervisedBy ||
      baseFilled.supervisedBy ||
      baseFilled.supervised_by ||
      (user?.role === 'admin' ? user?.id : '') ||
      ''
    ).trim()
    const finalSupervisedByName = (
      baseSheetRdo?.supervised_by_name ||
      baseSheetRdo?.supervisedByName ||
      baseFilled.supervisedByName ||
      baseFilled.supervised_by_name ||
      (user?.role === 'admin' ? user?.name : '') ||
      ''
    ).trim()
    const finalActivityTitle = (
      baseSheetRdo?.activity_title ||
      baseSheetRdo?.activityTitle ||
      baseFilled.activityTitle ||
      baseFilled.activity_title ||
      ''
    ).trim()
    const finalActivityDescription = (
      baseSheetRdo?.activity_description_base ||
      baseSheetRdo?.activityDescription ||
      baseFilled.activityDescription ||
      baseFilled.activity_description_base ||
      ''
    ).trim()
    const inheritedWeather = (baseSheetRdo?.weather || baseFilled.weather || 'Ensolarado').trim()
    const inheritedReportDate = (
      baseSheetRdo?.reportDate ||
      baseSheetRdo?.report_date ||
      baseFilled.reportDate ||
      baseFilled.report_date ||
      nowIso.slice(0, 10)
    ).trim()
    const inheritedTimeDisplacement = (
      baseSheetRdo?.timeDisplacement ||
      baseSheetRdo?.time_displacement ||
      baseFilled.timeDisplacement ||
      baseFilled.time_displacement ||
      ''
    ).trim()
    const inheritedTimeWaiting = (
      baseSheetRdo?.timeWaiting ||
      baseSheetRdo?.time_waiting ||
      baseFilled.timeWaiting ||
      baseFilled.time_waiting ||
      ''
    ).trim()
    const inheritedInterferences = (
      baseSheetRdo?.interferences ||
      baseFilled.interferences ||
      ''
    ).trim()
    const inheritedPlanChanges = (
      baseSheetRdo?.planChanges ||
      baseSheetRdo?.plan_changes ||
      baseFilled.planChanges ||
      baseFilled.plan_changes ||
      ''
    ).trim()
    const inheritedAccidents = (baseSheetRdo?.accidents || baseFilled.accidents || '').trim()

    let initialSnapshot: any = undefined

    if (baseSheetRdo) {
      // Ficha base ativa do projeto: gera o snapshot que trava os campos no Técnico
      const mergedFilledFields: Record<string, any> = {
        ...(baseSheetRdo.filled_fields || {}),
      }
      if (finalSupervisedBy) mergedFilledFields.supervisedBy = finalSupervisedBy
      if (finalSupervisedByName) mergedFilledFields.supervisedByName = finalSupervisedByName
      if (finalCompanyName) mergedFilledFields.companyName = finalCompanyName
      if (finalActivityTitle) mergedFilledFields.activityTitle = finalActivityTitle
      if (finalActivityDescription)
        mergedFilledFields.activityDescription = finalActivityDescription
      if (baseSheetRdo.weather || baseFilled.weather) mergedFilledFields.weather = inheritedWeather
      if (
        baseSheetRdo.reportDate ||
        baseSheetRdo.report_date ||
        baseFilled.reportDate ||
        baseFilled.report_date
      )
        mergedFilledFields.reportDate = inheritedReportDate
      if (inheritedTimeDisplacement) mergedFilledFields.timeDisplacement = inheritedTimeDisplacement
      if (inheritedTimeWaiting) mergedFilledFields.timeWaiting = inheritedTimeWaiting
      if (inheritedInterferences) mergedFilledFields.interferences = inheritedInterferences
      if (inheritedPlanChanges) mergedFilledFields.planChanges = inheritedPlanChanges
      if (inheritedAccidents) mergedFilledFields.accidents = inheritedAccidents

      initialSnapshot = {
        supervised_by: finalSupervisedBy,
        supervised_by_name: finalSupervisedByName,
        performed_by: (
          baseSheetRdo.performed_by ||
          baseSheetRdo.performedBy ||
          baseFilled.performedBy ||
          ''
        ).trim(),
        performed_by_name: (
          baseSheetRdo.performed_by_name ||
          baseSheetRdo.performedByName ||
          baseFilled.performedByName ||
          ''
        ).trim(),
        empresa_executora: finalCompanyName,
        wells: (preloadedWells || []).map((w) => ({
          well_id: w.well_id,
          depth: w.depth,
          completion_date: w.completion_date || '',
          diameter: w.diameter || '',
        })),
        filled_fields: mergedFilledFields,
        captured_at: nowIso,
      }
    } else if (user?.role === 'admin') {
      initialSnapshot = {
        supervised_by: user?.id || '',
        supervised_by_name: (user?.name || '').trim(),
        performed_by: '',
        performed_by_name: '',
        empresa_executora: initialCompanyName,
        wells: (preloadedWells || []).map((w) => ({
          well_id: w.well_id,
          depth: w.depth,
          completion_date: w.completion_date || '',
          diameter: w.diameter || '',
        })),
        filled_fields: {
          supervisedBy: user?.id || '',
          supervisedByName: (user?.name || '').trim(),
          companyName: initialCompanyName,
        },
        captured_at: nowIso,
      }
    }

    const finalPerformedBy = (
      user?.role === 'technician'
        ? user?.id || ''
        : baseSheetRdo?.performed_by && baseSheetRdo.performed_by !== 'cfpekk93zx4j1pr'
          ? baseSheetRdo.performed_by
          : user?.id || ''
    ).trim()

    const finalPerformedByName = (
      user?.role === 'technician'
        ? user?.name || ''
        : baseSheetRdo?.performed_by_name || user?.name || ''
    ).trim()

    const newReport: OfflineRdoItem = {
      id: 'rdo_' + Date.now(),
      number: undefined,
      projectId: initialProjectId,
      projectName: initialProjectName,
      clientName: initialClientName,
      contractCode: initialContractCode,
      companyName: finalCompanyName,
      location: normalizeRdoLocation(initialLocation) || 'São Luís',
      reportDate: inheritedReportDate,
      weather: inheritedWeather,
      performedBy: finalPerformedBy,
      performedByName: finalPerformedByName,
      supervisedBy: finalSupervisedBy,
      supervisedByName: finalSupervisedByName,
      activityTitle: finalActivityTitle,
      activityDescription: finalActivityDescription,
      timeDisplacement: inheritedTimeDisplacement,
      timeWaiting: inheritedTimeWaiting,
      interferences: inheritedInterferences,
      planChanges: inheritedPlanChanges,
      accidents: inheritedAccidents,
      status: 'draft',
      wells: preloadedWells,
      photos: [],
      fieldPhoto: undefined,
      admin_snapshot: initialSnapshot,
      syncStatus: 'pending_create',
      lastModified: Date.now(),
    }
    setIsNew(true)
    setEditing(newReport)
  }

  if (editing) {
    return (
      <RdoFullPageEditor
        report={editing}
        isNew={isNew}
        onBack={() => {
          setEditing(null)
          setIsNew(false)
          loadRdos()
        }}
        onSaved={() => {
          loadRdos()
        }}
        onDelete={() => setDeleteModalRdo(editing)}
        onToggleArchive={() => handleToggleArchiveRdo(editing)}
        actionLoading={actionLoadingId === editing.id}
      />
    )
  }

  const activeCount = items.filter((r) => !r.deleted && !r.archived).length
  const archivedCount = items.filter((r) => !r.deleted && Boolean(r.archived)).length
  const deletedCount = items.filter((r) => Boolean(r.deleted)).length

  const confirmDeleteRdo = async () => {
    if (!deleteModalRdo) return
    if (user?.role !== 'admin') {
      toast({
        title: 'Você não possui permissão para esta ação.',
        description: 'Apenas Administradores podem excluir relatórios.',
        variant: 'destructive',
      })
      setDeleteModalRdo(null)
      setDeleteReason('')
      return
    }

    const trimmedReason = deleteReason.trim()
    if (!isValidDeletionJustification(trimmedReason)) {
      toast({
        title: 'Justificativa inválida',
        description: INVALID_JUSTIFICATION_MESSAGE,
        variant: 'destructive',
      })
      return
    }

    const rdoToDelete = deleteModalRdo
    setIsDeleting(true)
    try {
      const nowIso = new Date().toISOString()
      const updatedItem: OfflineRdoItem = {
        ...rdoToDelete,
        deleted: true,
        deletedReason: trimmedReason,
        deletedBy: user?.id,
        deletedByName: user?.name,
        deletedAt: nowIso,
        syncStatus: 'pending_update',
        lastModified: Date.now(),
      }

      // Sync to PocketBase backend first if online to validate permissions and real server persistence
      if (navigator.onLine && pb.authStore.isValid) {
        try {
          const deletePayload: Record<string, unknown> = {
            deleted: true,
            deleted_reason: trimmedReason,
            deleted_by: user?.id && !user.id.startsWith('user_') ? user.id : null,
            deleted_at: nowIso,
          }
          await pb.collection('reports_rdo').update(rdoToDelete.id, deletePayload)
          updatedItem.syncStatus = 'synced'
        } catch (pbErr: any) {
          console.error('Backend soft delete error:', pbErr)
          const reason =
            pbErr?.data?.message ||
            pbErr?.message ||
            'Erro de permissão ou falha de comunicação com o servidor ao excluir o RDO.'
          throw new Error(reason)
        }
      }

      // Save soft-deleted in local IndexedDB
      await offlineStorage.saveRdo(updatedItem)

      setItems((prev) => prev.map((item) => (item.id === rdoToDelete.id ? updatedItem : item)))
      if (editing?.id === rdoToDelete.id) {
        setEditing(null)
      }

      const deleteLabel =
        typeof rdoToDelete.number === 'number' && rdoToDelete.number > 0
          ? `RDO Nº ${rdoToDelete.number}`
          : 'RDO Offline'
      toast({
        title: 'RDO excluído e arquivado com sucesso',
        description: `O ${deleteLabel} foi movido para os itens excluídos com justificativa registrada.`,
      })
      setDeleteModalRdo(null)
      setDeleteReason('')
    } catch (err: any) {
      console.error('Delete RDO error:', err)
      toast({
        title: 'Não foi possível excluir o RDO',
        description:
          err.message ||
          'Falha ao registrar a exclusão. O modal permanece aberto para nova tentativa.',
        variant: 'destructive',
      })
      // Mantém o modal aberto e não limpa deleteReason para o Admin tentar novamente
    } finally {
      setIsDeleting(false)
    }
  }

  const handleToggleArchiveRdo = async (rdo: OfflineRdoItem) => {
    const nextArchived = !rdo.archived
    setActionLoadingId(rdo.id)
    try {
      const updated: OfflineRdoItem = {
        ...rdo,
        archived: nextArchived,
        syncStatus: 'pending_update',
        lastModified: Date.now(),
      }

      // Update in local IndexedDB
      await offlineStorage.saveRdo(updated)

      // Update in PocketBase if online
      if (navigator.onLine && pb.authStore.isValid) {
        try {
          await pb.collection('reports_rdo').update(rdo.id, {
            archived: nextArchived,
          })
          updated.syncStatus = 'synced'
          await offlineStorage.saveRdo(updated)
        } catch (serverErr: any) {
          console.warn('Archive update failed on server, queued for sync:', serverErr)
        }
      }

      setItems((prev) => prev.map((item) => (item.id === rdo.id ? updated : item)))
      if (editing?.id === rdo.id) {
        setEditing(updated)
      }

      const archiveLabel =
        typeof rdo.number === 'number' && rdo.number > 0 ? `RDO Nº ${rdo.number}` : 'RDO Offline'
      toast({
        title: nextArchived ? 'RDO arquivado' : 'RDO desarquivado',
        description: nextArchived
          ? `O ${archiveLabel} foi movido para os arquivados.`
          : `O ${archiveLabel} foi restaurado para a listagem ativa.`,
      })
    } catch (err: any) {
      console.error('Toggle archive error:', err)
      toast({
        title: 'Erro ao alterar estado de arquivamento',
        description: err.message || 'Verifique suas permissões.',
        variant: 'destructive',
      })
    } finally {
      setActionLoadingId(null)
    }
  }

  const baseItems = items.filter((r) =>
    tabFilter === 'deleted'
      ? Boolean(r.deleted)
      : tabFilter === 'archived'
        ? !r.deleted && Boolean(r.archived)
        : !r.deleted && !r.archived,
  )

  const counts = {
    draft: baseItems.filter((r) => r.status === 'draft').length,
    submitted: baseItems.filter((r) => r.status === 'submitted').length,
    approved: baseItems.filter((r) => r.status === 'approved').length,
    returned: baseItems.filter((r) => r.status === 'returned').length,
  }

  return (
    <div className="space-y-6">
      {/* Abas Ativos vs Arquivados vs Excluídos (Admin) */}
      <div className="flex items-center gap-2 border-b pb-2 dark:border-slate-800">
        <button
          onClick={() => setTabFilter('active')}
          className={cn(
            'flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition',
            tabFilter === 'active'
              ? 'bg-emerald-700 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
          )}
        >
          <FileText className="h-4 w-4" />
          RDOs Ativos ({activeCount})
        </button>
        {user?.role !== 'technician' && (
          <button
            onClick={() => setTabFilter('archived')}
            className={cn(
              'flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition',
              tabFilter === 'archived'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
            )}
          >
            <Archive className="h-4 w-4" />
            Arquivados ({archivedCount})
          </button>
        )}
        {user?.role === 'admin' && (
          <button
            onClick={() => setTabFilter('deleted')}
            className={cn(
              'flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition',
              tabFilter === 'deleted'
                ? 'bg-red-700 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
            )}
          >
            <Trash2 className="h-4 w-4" />
            Excluídos ({deletedCount})
          </button>
        )}
      </div>

      {tabFilter === 'archived' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              <b>Visualização de RDOs Arquivados:</b> Relatórios arquivados para histórico em modo
              somente leitura. Você pode desarquivá-los a qualquer momento para retorná-los à
              listagem ativa.
            </span>
          </div>
        </div>
      )}

      {tabFilter === 'deleted' && (
        <div className="rounded-xl border border-red-200 bg-red-50/60 p-3.5 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 shrink-0 text-red-600" />
            <span>
              <b>Arquivo de RDOs Excluídos (Acesso Restrito a Administrador):</b> Registros
              excluídos logicamente do sistema. Seus dados, poços vinculados e fotografias
              permanecem preservados para auditoria junto à justificativa do responsável.
            </span>
          </div>
        </div>
      )}

      {/* Counters filter */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Rascunhos', count: counts.draft, status: 'draft' as Status },
          { label: 'Aguardando aprovação', count: counts.submitted, status: 'submitted' as Status },
          { label: 'Aprovados', count: counts.approved, status: 'approved' as Status },
          { label: 'Devolvidos', count: counts.returned, status: 'returned' as Status },
        ].map((item) => (
          <button
            key={item.label}
            onClick={() => setFilter(filter === item.status ? 'all' : item.status)}
            className={cn(
              'epa-card flex items-center justify-between p-4 text-left transition hover:shadow-md min-h-[72px]',
              filter === item.status &&
                'border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/40 dark:bg-emerald-950/20',
            )}
          >
            <div>
              <p className="text-2xl font-semibold">{item.count}</p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{item.label}</p>
            </div>
            <StatusBadge status={item.status} compact />
          </button>
        ))}
      </div>

      <section className="epa-card overflow-hidden">
        <div className="flex flex-col gap-3 border-b p-5 lg:flex-row lg:items-center dark:border-slate-800">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              readOnly
              placeholder="Filtro de busca ativo no topo..."
              className="pl-9 dark:border-slate-800 dark:bg-slate-950"
            />
          </div>
          {filter !== 'all' && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFilter('all')}
              className="w-fit text-xs dark:border-slate-800"
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              Limpar filtro ({filter})
            </Button>
          )}
          <Button
            onClick={openNew}
            className="w-full sm:w-fit bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm min-h-[44px]"
          >
            <Plus className="mr-2 h-4 w-4" />
            Novo RDO
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center p-12">
            <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
            <span className="ml-2 text-sm text-slate-500">Carregando RDOs...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center">
            <FileText className="mx-auto h-10 w-10 text-slate-300 dark:text-slate-700" />
            <p className="mt-3 text-sm font-semibold">Nenhum RDO encontrado</p>
            <p className="mt-1 text-xs text-slate-500">
              {filter !== 'all'
                ? `Não há relatórios com status "${filter}".`
                : 'Clique no botão acima para criar o primeiro RDO.'}
            </p>
          </div>
        ) : (
          <div className="table-scroll-container">
            <table className="w-full min-w-[860px] text-left">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-[.1em] text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3.5">RDO / Data</th>
                  <th className="px-5 py-3.5">Projeto & Local</th>
                  <th className="px-5 py-3.5">Atividade</th>
                  <th className="px-5 py-3.5">Responsáveis</th>
                  <th className="px-5 py-3.5">Status & Sync</th>
                  <th className="px-5 py-3.5 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-800">
                {filtered.map((report) => (
                  <tr
                    key={report.id}
                    className="group hover:bg-slate-50 dark:hover:bg-slate-900/50 transition"
                  >
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {typeof report.number === 'number' && report.number > 0 ? (
                          <span className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-400">
                            RDO Nº {report.number}
                          </span>
                        ) : (
                          <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            RDO Offline
                          </span>
                        )}
                      </div>
                      <p className="mt-1 flex items-center gap-1 text-[10px] text-slate-400">
                        <CalendarDays className="h-3 w-3" />
                        {report.reportDate} · {report.weather}
                      </p>
                      {report.serverCreatedAt && (
                        <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                          Criado:{' '}
                          {new Date(report.serverCreatedAt).toLocaleString('pt-BR', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })}
                        </p>
                      )}
                      {report.submittedAt && report.status !== 'draft' && (
                        <p className="mt-0.5 text-[10px] text-blue-600 dark:text-blue-400">
                          Enviado:{' '}
                          {new Date(report.submittedAt).toLocaleString('pt-BR', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })}
                        </p>
                      )}
                      {report.approvedAt && report.status === 'approved' && (
                        <p className="mt-0.5 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                          Aprovado:{' '}
                          {new Date(report.approvedAt).toLocaleString('pt-BR', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })}
                        </p>
                      )}
                      {report.returnedAt && report.status === 'returned' && (
                        <p className="mt-0.5 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                          Devolvido:{' '}
                          {new Date(report.returnedAt).toLocaleString('pt-BR', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })}
                        </p>
                      )}
                    </td>
                    <td className="max-w-[220px] px-5 py-4">
                      <p className="truncate text-sm font-medium">{report.projectName}</p>
                      <p className="mt-1 flex items-center gap-1 text-[10px] text-slate-400">
                        <MapPin className="h-3 w-3" />
                        {report.location || 'Área operacional'}
                      </p>
                    </td>
                    <td className="max-w-[260px] px-5 py-4">
                      <p className="truncate text-sm text-slate-700 dark:text-slate-300">
                        {report.activityTitle || '(Sem título)'}
                      </p>
                      <p className="mt-1 flex gap-3 text-[10px] text-slate-400">
                        <span>{report.wells?.length || 0} poços</span>
                        <span>{report.photos?.length || 0} fotos</span>
                      </p>
                    </td>
                    <td className="px-5 py-4">
                      <p className="text-xs font-medium">{techNameOf(report)}</p>
                      <p className="text-[10px] text-slate-400">
                        {(() => {
                          const supFromMap = rdoTechNamesById.get(`${report.id}::supervisor`)
                          if (supFromMap && supFromMap.length > 0) return supFromMap.join(', ')
                          const supName = String(report.supervisedByName || '').trim()
                          return supName && !looksLikeInternalId(supName)
                            ? supName
                            : 'Nome indisponível'
                        })()}
                      </p>
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <StatusBadge status={report.status} />
                          <SheetSyncBadge
                            syncStatus={report.syncStatus}
                            isGlobalSyncing={isGlobalSyncing}
                            syncError={report.syncError}
                            onRetry={() => retrySyncItem?.(report.id, 'rdo')}
                          />
                        </div>
                        {report.syncError && report.syncStatus === 'failed' && (
                          <p
                            className="max-w-[200px] truncate text-[10px] text-red-600 dark:text-red-400 font-medium"
                            title={report.syncError}
                          >
                            Motivo: {report.syncError}
                          </p>
                        )}
                        {report.reviewNotes && (
                          <p className="max-w-40 truncate text-[10px] text-amber-700 dark:text-amber-400">
                            {report.reviewNotes}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="flex items-center justify-end gap-1">
                        {!report.deleted && (
                          <>
                            {user?.role !== 'technician' && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleToggleArchiveRdo(report)
                                }}
                                disabled={actionLoadingId === report.id}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                                title={report.archived ? 'Desarquivar RDO' : 'Arquivar RDO'}
                              >
                                {actionLoadingId === report.id ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : report.archived ? (
                                  <ArchiveRestore className="h-4 w-4 text-amber-600" />
                                ) : (
                                  <Archive className="h-4 w-4" />
                                )}
                              </button>
                            )}
                            {user?.role === 'admin' && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setDeleteModalRdo(report)
                                  setDeleteReason('')
                                }}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                                title="Excluir RDO (apenas Admin com justificativa)"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </>
                        )}
                        {report.deleted && (
                          <span className="rounded bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                            Excluído
                          </span>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            // Se o RDO não possui poços carregados, busca poços ativos do projeto para herança
                            if (!report.wells || report.wells.length === 0) {
                              try {
                                const targetPid = report.projectId
                                if (targetPid) {
                                  let projWells = await offlineStorage.getProjectWells(targetPid)
                                  if (
                                    (!projWells || projWells.length === 0) &&
                                    navigator.onLine &&
                                    pb.authStore.isValid
                                  ) {
                                    try {
                                      projWells = await pb.collection('wells').getFullList({
                                        filter: `project = "${targetPid}" && active = true`,
                                        sort: 'identification',
                                      })
                                      if (projWells.length > 0) {
                                        await offlineStorage.saveProjectWells(targetPid, projWells)
                                      }
                                    } catch {
                                      // ignore
                                    }
                                  }
                                  if (projWells && projWells.length > 0) {
                                    report.wells = projWells
                                      .filter((pw: any) => pw.active !== false)
                                      .map((pw: any) => ({
                                        well_id: pw.identification || pw.well_id,
                                        depth:
                                          pw.depth !== undefined && pw.depth !== null
                                            ? Number(pw.depth)
                                            : undefined,
                                        completion_date: '',
                                        diameter: pw.default_diameter || pw.diameter || '4"',
                                      }))
                                    await offlineStorage.saveRdo(report)
                                  }
                                }
                              } catch (wErr) {
                                console.warn('Erro ao herdar poços do projeto ao abrir RDO:', wErr)
                              }
                            }
                            setEditing(report)
                            setIsNew(false)
                          }}
                          className="text-xs hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-slate-800 min-h-[36px]"
                        >
                          <Eye className="mr-1.5 h-4 w-4" />
                          {report.deleted
                            ? 'Ver Arquivado'
                            : report.archived
                              ? 'Visualizar'
                              : user?.role === 'technician' &&
                                  (report.status === 'submitted' || report.status === 'approved')
                                ? 'Visualizar'
                                : 'Abrir / Editar'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Modal de confirmação de exclusão do RDO com justificativa obrigatória */}
      {deleteModalRdo && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl dark:border dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-3 text-red-600">
              <div className="grid h-10 w-10 place-items-center rounded-full bg-red-100 dark:bg-red-950/50">
                <Trash2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Excluir{' '}
                  {typeof deleteModalRdo.number === 'number' && deleteModalRdo.number > 0
                    ? `RDO Nº ${deleteModalRdo.number}`
                    : 'RDO Offline'}
                </h3>
                <p className="text-xs text-slate-500">
                  Exclusão com método de segurança e auditoria
                </p>
              </div>
            </div>

            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
              Você está prestes a excluir o relatório{' '}
              <b className="text-slate-900 dark:text-white">
                {typeof deleteModalRdo.number === 'number' && deleteModalRdo.number > 0
                  ? `RDO Nº ${deleteModalRdo.number}`
                  : 'RDO Offline'}{' '}
                — {deleteModalRdo.projectName}
              </b>
              .
            </p>

            <div className="mt-3 rounded-lg bg-blue-50 p-3 text-xs text-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
              🛡️ <b>Registro e Arquivamento:</b> O item não desaparecerá do banco de dados. Ele será
              marcado como excluído logicamente e ficará arquivado na aba <b>"Excluídos"</b>{' '}
              (visível apenas para Administradores), preservando os poços e fotos para trilha de
              auditoria.
            </div>

            <div className="mt-4 space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Justificativa da Exclusão{' '}
                <span className="text-red-500">* (obrigatória e fundamentada)</span>
              </label>
              <textarea
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Informe uma justificativa válida explicando o motivo da exclusão..."
                rows={3}
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 shadow-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {isValidDeletionJustification(deleteReason)
                    ? '✓ Justificativa válida'
                    : 'Informe uma justificativa real para a exclusão'}
                </span>
                <span>{deleteReason.length} caracteres</span>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={isDeleting}
                onClick={() => {
                  setDeleteModalRdo(null)
                  setDeleteReason('')
                }}
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                disabled={isDeleting}
                onClick={confirmDeleteRdo}
                className="bg-red-600 hover:bg-red-700 text-white min-w-[130px] disabled:opacity-50"
              >
                {isDeleting ? (
                  <span className="flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Excluindo...
                  </span>
                ) : (
                  'Confirmar Exclusão'
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * REQUISITO OBRIGATÓRIO #3: TODAS AS INFORMAÇÕES EM UMA ÚNICA TELA (RDO)
 * Sem múltiplos passos "Próximo". Numa mesma página, rolável, na ordem:
 * Cabeçalho → Atividade → Descrição → Tabela de Poços → Registro Fotográfico →
 * Acidentes/Incidentes → Interferências/Dificuldades → Mudanças no Plano → Tempos → Ações.
 */
function RdoFullPageEditor({
  report: initialReport,
  isNew,
  onBack,
  onSaved,
  onDelete,
  onToggleArchive,
  actionLoading,
}: {
  report: OfflineRdoItem
  isNew: boolean
  onBack: () => void
  onSaved: () => void
  onDelete?: () => void
  onToggleArchive?: () => void
  actionLoading?: boolean
}) {
  const [formData, setFormData] = useState<OfflineRdoItem>({ ...initialReport })
  const [isSaving, setIsSaving] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewNotes, setReviewNotes] = useState(initialReport.reviewNotes || '')
  const [reviewReturnedFields, setReviewReturnedFields] = useState<string[]>(
    initialReport.returned_fields || [],
  )

  const clearReturnedField = (fieldName: string) => {
    if (formData.returned_fields?.includes(fieldName)) {
      setFormData((prev) => ({
        ...prev,
        returned_fields: prev.returned_fields?.filter((f) => f !== fieldName),
      }))
    }
  }
  const galleryPhotosInputRef = useRef<HTMLInputElement>(null)
  const cameraPhotosInputRef = useRef<HTMLInputElement>(null)
  const galleryFieldPhotoInputRef = useRef<HTMLInputElement>(null)
  const cameraFieldPhotoInputRef = useRef<HTMLInputElement>(null)

  const { user, setHasUnsavedChanges } = useAuth()
  const { isOnline, syncNow } = useSync()
  const { toast } = useToast()

  // Sincronização em tempo real do editor com o IndexedDB e eventos do servidor
  const currentRdoIdRef = useRef(formData.id)
  useEffect(() => {
    currentRdoIdRef.current = formData.id
  }, [formData.id])

  useEffect(() => {
    const handleSyncComplete = async () => {
      try {
        const idToCheck = currentRdoIdRef.current
        // 1. Tenta carregar pelo ID atual
        let persisted = await offlineStorage.getRdo(idToCheck)
        // 2. Se o ID for provisório e não achou, procura se foi migrado para ID do servidor
        if (!persisted && isProvisionalId(idToCheck)) {
          const allRdos = await offlineStorage.getAllRdos()
          persisted = allRdos.find(
            (r) =>
              r.client_token === idToCheck ||
              r.lastModified === formData.lastModified ||
              (r.activityTitle === formData.activityTitle && r.reportDate === formData.reportDate),
          )
        }
        if (persisted) {
          setFormData((prev) => ({
            ...prev,
            id: persisted.id,
            number: persisted.number !== undefined ? persisted.number : prev.number,
            syncStatus: persisted.syncStatus || 'synced',
            serverCreatedAt: persisted.serverCreatedAt || prev.serverCreatedAt,
            serverUpdatedAt: persisted.serverUpdatedAt || prev.serverUpdatedAt,
            submittedAt: persisted.submittedAt || prev.submittedAt,
            approvedAt: persisted.approvedAt || prev.approvedAt,
            returnedAt: persisted.returnedAt || prev.returnedAt,
            status: persisted.status || prev.status,
          }))
        }
      } catch (err) {
        console.warn('Erro ao atualizar RdoFullPageEditor pós-sync:', err)
      }
    }

    const handleRealtimeUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<RealtimeRecordUpdateDetail>
      const detail = customEvent.detail
      if (!detail) return
      if (detail.collection === 'reports_rdo') {
        const rec = detail.record as any
        const currentId = currentRdoIdRef.current
        if (rec && (detail.id === currentId || (rec.number && rec.number === formData.number))) {
          setFormData((prev) => ({
            ...prev,
            id: rec.id || prev.id,
            number: rec.number !== undefined ? rec.number : prev.number,
            syncStatus: 'synced',
            status: rec.status || prev.status,
            serverCreatedAt: rec.created || prev.serverCreatedAt,
            serverUpdatedAt: rec.updated || prev.serverUpdatedAt,
          }))
        } else {
          handleSyncComplete()
        }
      }
    }

    window.addEventListener(SYNC_BROADCAST_EVENT, handleSyncComplete)
    window.addEventListener(REALTIME_RECORD_UPDATE, handleRealtimeUpdate)
    return () => {
      window.removeEventListener(SYNC_BROADCAST_EVENT, handleSyncComplete)
      window.removeEventListener(REALTIME_RECORD_UPDATE, handleRealtimeUpdate)
    }
  }, [formData.activityTitle, formData.reportDate, formData.lastModified, formData.number])

  const isAdmin = user?.role === 'admin'
  const isTechnician = user?.role === 'technician'
  const isDeleted = Boolean(formData.deleted)
  // O Técnico fica estritamente bloqueado (somente leitura) quando o status for 'submitted' ou 'approved'.
  // Apenas Administradores podem editar nesses estados, ou o Técnico quando o Admin devolver ('returned' / 'draft').
  const isLocked =
    (!isAdmin && (formData.status === 'approved' || formData.status === 'submitted')) || isDeleted

  // Snapshot administrativo gravado no registro persistido (fonte da verdade definitiva)
  // Prioriza initialReport.admin_snapshot ou formData.admin_snapshot normalizados com parseAdminSnapshot
  const adminSnapshot =
    parseAdminSnapshot(initialReport?.admin_snapshot) ||
    parseAdminSnapshot(formData.admin_snapshot) ||
    null
  const snapshotWells = Array.isArray(adminSnapshot?.wells) ? adminSnapshot.wells : []
  const snapshotFilledFields = (
    adminSnapshot?.filled_fields &&
    typeof adminSnapshot.filled_fields === 'object' &&
    !Array.isArray(adminSnapshot.filled_fields)
      ? adminSnapshot.filled_fields
      : {}
  ) as Record<string, any>
  const isFieldLockedByAdmin = (field: string) => {
    if (isAdmin) return false
    const val = snapshotFilledFields[field]
    if (val === undefined || val === null) return false
    if (typeof val === 'boolean') {
      // Compatibilidade legada com snapshots antigos onde o valor era booleano true
      return val
    }
    if (typeof val === 'object') {
      return Object.values(val).some(
        (v) => v !== undefined && v !== null && String(v).trim() !== '' && v !== false,
      )
    }
    return String(val).trim() !== ''
  }

  // DEVOLUÇÃO POR CAMPO: quando o Admin devolve o RDO ('returned'), o Técnico só
  // pode editar os campos das seções listadas em returned_fields (o servidor também
  // valida: guard em pocketbase/hooks/returned_fields_guard.js).
  // O campo returned_fields é JSON no PocketBase e PODE chegar como STRING JSON — o
  // parsing sempre passa por parseReturnedList (aceita array e string JSON).
  // REGRA DE SEGURANÇA: lista vazia/inválida/ausente NÃO libera — bloqueia por padrão.
  const rawReturnedUi =
    (formData as any).returned_fields ?? (formData as any).returnedFields ?? null
  const returnedFieldsList: string[] = useMemo(() => {
    const parsed = parseReturnedList(rawReturnedUi)
    // Aceita apenas grupos válidos e/ou nomes de campo reais do registro
    const knownGroups = Object.keys(RDO_RETURN_GROUPS)
    const allGroupFields = Object.values(RDO_RETURN_GROUPS).flat()
    return parsed.filter((entry) => knownGroups.includes(entry) || allGroupFields.includes(entry))
  }, [rawReturnedUi])
  const isReturnedCycle = !isAdmin && formData.status === 'returned'
  // Em ciclo de correção SEM lista válida: TUDO bloqueado (falha segura).
  const returnedListIsValid = returnedFieldsList.length > 0
  // Nomes de campo do cliente (camelCase do IndexedDB) → nomes reais do registro
  // PocketBase (reports_rdo) — o mesmo mapeamento que o guard do servidor usa.
  const RDO_DB_FIELD_OF_CLIENT: Record<string, string> = {
    reportDate: 'report_date',
    activityTitle: 'activity_title',
    activityDescription: 'activity_description',
    timeDisplacement: 'time_displacement',
    timeWaiting: 'time_waiting',
    planChanges: 'plan_changes',
    wells: 'wells',
    photos: 'photos',
    // a foto do campo pertence à mesma seção 'fotos' das fotografias do relatório
    fieldPhoto: 'photos',
    weather: 'weather',
    accidents: 'accidents',
    interferences: 'interferences',
  }
  const rdoDbFieldOf = (field: string) => RDO_DB_FIELD_OF_CLIENT[field] || field
  const isFieldEditableForTechnician = (field: string) =>
    !isReturnedCycle ||
    (returnedListIsValid && isRecordFieldAuthorized('rdo', rdoDbFieldOf(field), returnedFieldsList))
  // Bloqueio visual por campo na devolução: true somente quando o ciclo de correção está
  // ativo e o campo NÃO está autorizado (lista vazia/inválida bloqueia tudo).
  const isReturnBlocked = (field: string) => !isFieldEditableForTechnician(field)
  // Destaque visual: campo solicitado pelo Admin no ciclo de correção corrente.
  const isReturnedField = (fieldName: string) =>
    formData.status === 'returned' &&
    isRecordFieldAuthorized('rdo', rdoDbFieldOf(fieldName), returnedFieldsList)
  // Aparência de campo bloqueado pela devolução (o input já vem desabilitado).
  const returnBlockedClass =
    'bg-slate-100 text-slate-400 cursor-not-allowed dark:bg-slate-800/60 dark:text-slate-500'

  const handleFieldChange = (field: keyof OfflineRdoItem, value: any) => {
    if (isFieldLockedByAdmin(field as string)) {
      return
    }
    if (!isFieldEditableForTechnician(field as string)) {
      return
    }
    setFormData((prev) => ({ ...prev, [field]: value }))
    setHasUnsavedChanges(true)
  }

  // Wells Handlers (Os poços são cadastrados diretamente na ficha pelo Administrador)
  // O Técnico só pode adicionar poço se o Admin não pré-configurou poços na ficha (snapshotWells vazio e initialReport.wells vazio)
  const canAddWell =
    isAdmin ||
    ((!snapshotWells || snapshotWells.length === 0) &&
      (!initialReport.wells || initialReport.wells.length === 0))
  const handleAddWell = () => {
    if (!canAddWell) return
    const nextIndex = (formData.wells?.length || 0) + 1
    const newWell = {
      well_id: `PM-${String(nextIndex).padStart(2, '0')}`,
      depth: 8.0,
      completion_date: formData.reportDate || new Date().toISOString().slice(0, 10),
      diameter: '2"',
    }
    const updated = [...(formData.wells || []), newWell]
    handleFieldChange('wells', updated)
    toast({
      title: 'Poço adicionado à ficha',
      description: `Poço ${newWell.well_id} inserido na tabela.`,
    })
  }

  const isWellRowEmpty = (well: any) => {
    if (!well) return true
    const idEmpty = !well.well_id || !String(well.well_id).trim()
    const depthEmpty =
      well.depth === undefined || well.depth === null || String(well.depth).trim() === ''
    const dateEmpty = !well.completion_date || !String(well.completion_date).trim()
    const diamEmpty = !well.diameter || !String(well.diameter).trim()
    return idEmpty && depthEmpty && dateEmpty && diamEmpty
  }

  const handleRemoveWell = (index: number) => {
    const persistedWell = initialReport.wells?.[index]
    const snapWell = snapshotWells?.[index]
    const lockedWell = snapWell || persistedWell
    if (!isAdmin && lockedWell && !isWellRowEmpty(lockedWell)) {
      toast({
        title: 'Ação não permitida',
        description: 'Técnicos não podem remover poços configurados pelo Administrador.',
        variant: 'destructive',
      })
      return
    }
    const targetWell = formData.wells?.[index]
    if (!isAdmin && !isWellRowEmpty(targetWell)) {
      toast({
        title: 'Ação não permitida',
        description: 'Técnicos só podem remover poços vazios inseridos na ficha.',
        variant: 'destructive',
      })
      return
    }
    const updated = [...(formData.wells || [])]
    updated.splice(index, 1)
    handleFieldChange('wells', updated)
    toast({ title: 'Poço removido', description: 'Linha excluída da tabela.' })
  }

  const handleWellFieldChange = (index: number, field: string, value: any) => {
    const currentWell = formData.wells?.[index]
    if (!currentWell) return

    if (!isAdmin) {
      const snapWell = snapshotWells?.[index]
      const persistedWell = initialReport.wells?.[index]
      const rawSnapVal = snapWell ? (snapWell as any)[field] : undefined
      const rawPersistedVal = persistedWell ? (persistedWell as any)[field] : undefined
      const valToCheck = rawSnapVal !== undefined ? rawSnapVal : rawPersistedVal
      const hasLockedVal =
        valToCheck !== undefined && valToCheck !== null && String(valToCheck).trim() !== ''
      if (hasLockedVal) {
        return
      }
    }

    const updated = [...(formData.wells || [])]
    updated[index] = { ...updated[index], [field]: value }
    handleFieldChange('wells', updated)
  }

  // Photos Handlers
  const handleAddPhotoFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return

    Array.from(files).forEach((file) => {
      const reader = new FileReader()
      reader.onload = (uploadEvent) => {
        const dataUrl = uploadEvent.target?.result as string
        const newPhoto = {
          id: 'photo_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
          caption: `Registro de campo — ${formData.projectName}`,
          order: formData.photos?.length || 0,
          dataUrl,
        }
        setFormData((prev) => ({
          ...prev,
          photos: [...(prev.photos || []), newPhoto],
        }))
        setHasUnsavedChanges(true)
        toast({
          title: 'Foto adicionada',
          description: 'Imagem armazenada localmente com sucesso.',
        })
      }
      reader.readAsDataURL(file)
    })
    if (galleryPhotosInputRef.current) galleryPhotosInputRef.current.value = ''
    if (cameraPhotosInputRef.current) cameraPhotosInputRef.current.value = ''
  }

  const handleRemovePhoto = (index: number) => {
    const updated = [...(formData.photos || [])]
    updated.splice(index, 1)
    handleFieldChange('photos', updated)
    toast({ title: 'Foto excluída', description: 'Registro fotográfico removido.' })
  }

  const handlePhotoCaptionChange = (index: number, caption: string) => {
    const updated = [...(formData.photos || [])]
    updated[index] = { ...updated[index], caption }
    handleFieldChange('photos', updated)
  }

  // Field/Inspection Photo Handlers
  const handleSelectFieldPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (uploadEvent) => {
      const dataUrl = uploadEvent.target?.result as string
      const fieldPhotoObj = {
        id: 'field_photo_' + Date.now(),
        caption:
          formData.fieldPhoto?.caption || 'Figura 01 – Mapa de localização da área de interesse.',
        dataUrl,
      }
      setFormData((prev) => ({
        ...prev,
        fieldPhoto: fieldPhotoObj,
      }))
      setHasUnsavedChanges(true)
      toast({
        title: 'Foto do campo adicionada',
        description: 'Imagem do local da inspeção salva localmente com sucesso.',
      })
    }
    reader.readAsDataURL(file)
    if (galleryFieldPhotoInputRef.current) galleryFieldPhotoInputRef.current.value = ''
    if (cameraFieldPhotoInputRef.current) cameraFieldPhotoInputRef.current.value = ''
  }

  const handleRemoveFieldPhoto = () => {
    setFormData((prev) => ({
      ...prev,
      fieldPhoto: undefined,
    }))
    setHasUnsavedChanges(true)
    toast({
      title: 'Foto do campo removida',
      description: 'A fotografia do local da inspeção foi excluída.',
    })
  }

  const handleFieldPhotoCaptionChange = (caption: string) => {
    setFormData((prev) => ({
      ...prev,
      fieldPhoto: prev.fieldPhoto ? { ...prev.fieldPhoto, caption } : undefined,
    }))
    setHasUnsavedChanges(true)
  }

  // Save logic (Draft or Submitted)
  const saveReport = async (targetStatus?: Status) => {
    if (isLocked) {
      toast({
        title: 'Documento bloqueado para edição',
        description:
          'Não é possível alterar este RDO enquanto aguarda aprovação ou estiver aprovado.',
        variant: 'destructive',
      })
      return
    }

    // Validação de datas preenchidas com isValidBrDate
    if (formData.reportDate && !isValidBrDate(formData.reportDate)) {
      toast({
        title: 'Data inválida',
        description: INVALID_BR_DATE_MESSAGE,
        variant: 'destructive',
      })
      return
    }

    if (formData.wells && formData.wells.length > 0) {
      for (const w of formData.wells) {
        if (w.completion_date && !isValidBrDate(w.completion_date)) {
          toast({
            title: 'Data inválida',
            description: INVALID_BR_DATE_MESSAGE,
            variant: 'destructive',
          })
          return
        }
      }
    }

    // Check project association
    if (!formData.projectId || isProvisionalId(formData.projectId)) {
      try {
        const localProjects = await offlineStorage.getAllProjects()
        const activeProj =
          localProjects.find((p) => !p.deleted && !p.archived && p.status === 'active') ||
          localProjects[0]
        if (activeProj && !isProvisionalId(activeProj.id)) {
          formData.projectId = activeProj.id
          formData.projectName = formData.projectName || activeProj.name
        }
      } catch (e) {
        console.warn('Error resolving active project on RDO save:', e)
      }
    }

    if (!formData.projectId) {
      toast({
        title: 'Projeto obrigatório não selecionado para o RDO',
        description: 'Vincule um projeto ao relatório antes de salvar.',
        variant: 'destructive',
      })
      return
    }

    setIsSaving(true)
    // Se o Admin estiver despachando/atribuindo o RDO ao Técnico, o status mantém-se 'draft'
    // (a permissão já permite ao Técnico editar rascunhos 'draft' e devoluções 'returned', sem sujar o histórico com devolução).
    // O status 'returned' ocorre EXCLUSIVAMENTE quando o RDO já estava 'submitted' e o Admin clica expressamente em "Devolver para correção".
    // Para o Técnico enviando para aprovação, targetStatus é 'submitted'.
    const effectiveStatus: Status =
      targetStatus === 'submitted'
        ? isAdmin
          ? 'draft'
          : 'submitted'
        : targetStatus || formData.status

    // Rastreamento de alterações pós-devolução pelo Técnico
    let updatedHistory = formData.change_history ? [...formData.change_history] : []
    const nowIso = new Date().toISOString()

    if (formData.status === 'returned' || updatedHistory.length > 0) {
      const lastIndex = updatedHistory.length - 1
      const activeCycle = lastIndex >= 0 ? updatedHistory[lastIndex] : null
      if (activeCycle?.snapshot) {
        const changes = diffRdo(activeCycle.snapshot, formData, user?.id, user?.name || 'Técnico')
        updatedHistory[lastIndex] = {
          ...activeCycle,
          changes,
          correctedBy: user?.id,
          correctedByName: user?.name || 'Técnico',
          correctedAt: nowIso,
          submittedAt: targetStatus === 'submitted' ? nowIso : activeCycle.submittedAt,
        }
      }
    }

    // Mapeia genericamente todos os campos do formulário preenchidos
    const excludedKeys = new Set([
      'id',
      'status',
      'syncStatus',
      'lastModified',
      'photos',
      'fieldPhoto',
      'wells',
      'change_history',
      'admin_snapshot',
      'created',
      'updated',
      'projectId',
      'projectName',
    ])
    const filledFieldsMap: Record<string, any> = {}
    Object.entries(formData).forEach(([key, value]) => {
      if (excludedKeys.has(key)) return
      if (value === undefined || value === null) return
      if (typeof value === 'string' && value.trim() === '') return
      filledFieldsMap[key] = value
    })
    if (formData.companyName && String(formData.companyName).trim()) {
      filledFieldsMap.empresa_executora = String(formData.companyName).trim()
    }

    // Se quem está salvando é o Admin, gera e atualiza o admin_snapshot contendo
    // supervised_by_name (texto puro), performed_by/performed_by_name, empresa_executora,
    // wells completos com valores preenchidos e o dicionário completo filled_fields.
    // Se for o Técnico salvando, preserva o admin_snapshot que já veio do Admin/servidor.
    let currentAdminSnapshot =
      parseAdminSnapshot(formData.admin_snapshot) ||
      parseAdminSnapshot(initialReport.admin_snapshot) ||
      formData.admin_snapshot ||
      initialReport.admin_snapshot
    if (isAdmin) {
      const wellsSnapshot = (formData.wells || []).map((w) => ({
        id: w.id,
        well_id: String(w.well_id || '').trim(),
        depth:
          w.depth !== undefined && w.depth !== null && String(w.depth).trim() !== ''
            ? Number(w.depth)
            : undefined,
        completion_date: w.completion_date ? String(w.completion_date).trim() : '',
        diameter: w.diameter ? String(w.diameter).trim() : '',
      }))

      const effectiveSupName = (formData.supervisedByName || user?.name || '').trim()

      currentAdminSnapshot = {
        supervised_by: formData.supervisedBy || user?.id || '',
        supervised_by_name: effectiveSupName,
        performed_by: formData.performedBy || '',
        performed_by_name: (formData.performedByName || '').trim(),
        empresa_executora: (formData.companyName || '').trim(),
        wells: wellsSnapshot,
        filled_fields: filledFieldsMap,
        captured_at: nowIso,
      }
    }

    // Sanitização de relations locais caso formData contenha IDs provisórios
    const safePerformedBy =
      formData.performedBy &&
      !formData.performedBy.startsWith('user_') &&
      !formData.performedBy.startsWith('rdo_')
        ? formData.performedBy
        : user?.id && !user.id.startsWith('user_')
          ? user.id
          : formData.performedBy
    const safeSupervisedBy =
      formData.supervisedBy &&
      !formData.supervisedBy.startsWith('user_') &&
      !formData.supervisedBy.startsWith('rdo_')
        ? formData.supervisedBy
        : undefined

    const updatedItem: OfflineRdoItem = {
      ...formData,
      performedBy: safePerformedBy,
      supervisedBy: safeSupervisedBy,
      status: effectiveStatus,
      change_history: updatedHistory,
      admin_snapshot:
        currentAdminSnapshot &&
        typeof currentAdminSnapshot === 'object' &&
        !Array.isArray(currentAdminSnapshot)
          ? currentAdminSnapshot
          : undefined,
      syncStatus: isNew || isProvisionalId(formData.id) ? 'pending_create' : 'pending_update',
      lastModified: Date.now(),
    }

    try {
      await offlineStorage.saveRdo(updatedItem)
      setFormData(updatedItem)
      setHasUnsavedChanges(false)

      if (isAdmin && formData.projectId) {
        const structuralWells = (formData.wells || []).map((w: any) => ({
          well_id: w.well_id || w.wellId || w.id || '',
          wellId: w.well_id || w.wellId || w.id || '',
          identification: w.well_id || w.identification || '',
          depth: w.depth !== undefined && w.depth !== null ? String(w.depth) : '',
          diameter: w.diameter || '',
          completion_date: w.completion_date || w.completionDate || '',
          completionDate: w.completion_date || w.completionDate || '',
        }))

        const baseSheetRdoPayload = {
          projectId: formData.projectId,
          projectName: formData.projectName || '',
          clientName: formData.clientName || '',
          contractCode: formData.contractCode || '',
          location: formData.location || '',
          companyName: formData.companyName || '',
          supervisedBy: formData.supervisedBy || '',
          supervised_by: formData.supervisedBy || '',
          supervised_by_name: formData.supervisedByName || '',
          performedBy: formData.performedBy || '',
          performed_by: formData.performedBy || '',
          performed_by_name: formData.performedByName || '',
          technicianName: formData.performedByName || '',
          empresa_executora: formData.companyName || '',
          activity_title: formData.activityTitle || '',
          activity_description_base: formData.activityDescription || '',
          area: formData.location || '',
          reportDate: formData.reportDate || '',
          report_date: formData.reportDate || '',
          weather: formData.weather || '',
          timeDisplacement: formData.timeDisplacement || '',
          time_displacement: formData.timeDisplacement || '',
          timeWaiting: formData.timeWaiting || '',
          time_waiting: formData.timeWaiting || '',
          interferences: formData.interferences || '',
          planChanges: formData.planChanges || '',
          plan_changes: formData.planChanges || '',
          accidents: formData.accidents || '',
          wells: structuralWells,
          ...filledFieldsMap,
          filled_fields: { ...filledFieldsMap },
          published: true,
          published_at: new Date().toISOString(),
        }
        // Validação anti-downgrade e integridade estrutural no frontend:
        const requiredKeys = ['weather', 'activityTitle', 'wells']
        const missingKeys = requiredKeys.filter((k) => !(k in baseSheetRdoPayload))
        if (missingKeys.length > 0) {
          toast({
            title: 'Atenção: Versão desatualizada em cache detectada',
            description: `O formulário está com chaves ausentes (${missingKeys.join(', ')}). Recarregue a página com Ctrl+F5 para atualizar o aplicativo.`,
            variant: 'destructive',
          })
          return
        }

        try {
          const proj = await offlineStorage.getProject(formData.projectId)
          const nowIso = new Date().toISOString()
          if (proj) {
            await offlineStorage.saveProject({
              ...proj,
              base_sheet_rdo: baseSheetRdoPayload,
              base_sheet_published: true,
              base_sheet_updated_at: nowIso,
              lastModified: Date.now(),
              syncStatus: 'pending_update',
            })
          }
          if (navigator.onLine && pb.authStore.isValid) {
            await pb.collection('projects').update(formData.projectId, {
              base_sheet_rdo: baseSheetRdoPayload,
              base_sheet_published: true,
              base_sheet_updated_at: nowIso,
            })
          }
        } catch (e: any) {
          console.warn('Falha ao publicar ficha base (RDO):', e)
          if (e?.message?.includes('servidor') || e?.message?.includes('recente')) {
            toast({
              title: 'Bloqueio de versão pelo servidor',
              description: e.message,
              variant: 'destructive',
            })
            return
          }
        }
      }

      if (isOnline) {
        await syncNow()
        // Após o sync online imediato, recarrega a versão persistida atualizada com number e ID do servidor
        try {
          let syncedRdo = await offlineStorage.getRdo(updatedItem.id)
          if (!syncedRdo && isProvisionalId(updatedItem.id)) {
            const allRdos = await offlineStorage.getAllRdos()
            syncedRdo = allRdos.find(
              (r) =>
                r.lastModified === updatedItem.lastModified ||
                (r.activityTitle === updatedItem.activityTitle &&
                  r.reportDate === updatedItem.reportDate),
            )
          }
          if (syncedRdo) {
            setFormData(syncedRdo)
          }
        } catch {
          // ignore
        }
      }

      toast({
        title:
          targetStatus === 'submitted'
            ? isAdmin
              ? 'RDO disponibilizado ao Técnico'
              : 'RDO enviado para aprovação'
            : 'RDO salvo com sucesso',
        description:
          targetStatus === 'submitted' && isAdmin
            ? 'RDO atribuído e liberado para preenchimento do Técnico.'
            : isOnline
              ? 'Dados sincronizados com o servidor.'
              : 'Salvo localmente no dispositivo (IndexedDB). Sincronizará quando voltar a internet.',
      })
      onSaved()
    } catch (err) {
      console.error('Error saving RDO:', err)
      toast({
        title: 'Não foi possível realizar esta ação',
        description: 'Erro ao gravar informações.',
        variant: 'destructive',
      })
    } finally {
      setIsSaving(false)
    }
  }

  // Admin Approval / Return
  const handleAdminStatusChange = async (nextStatus: 'approved' | 'returned') => {
    if (!isAdmin) {
      toast({
        title: 'Você não possui permissão para esta função',
        description: 'Apenas Administradores podem aprovar ou devolver relatórios.',
        variant: 'destructive',
      })
      return
    }

    setIsSaving(true)
    try {
      const nowIso = new Date().toISOString()
      let updatedHistory = formData.change_history ? [...formData.change_history] : []

      if (nextStatus === 'returned') {
        const snapshot = createRdoSnapshot(formData)
        const requestedLabels = reviewReturnedFields.map((fId) => {
          const opt = RDO_RETURN_OPTIONS.find((o) => o.id === fId)
          return opt ? opt.label : fId
        })

        const cycleResult = appendOrUpdateReturnCycle(updatedHistory, undefined, {
          returnedAt: nowIso,
          returnedBy: user?.id,
          returnedByName: user?.name || 'Administrador',
          returnReason: reviewNotes || 'Ajustes solicitados.',
          requestedFields: reviewReturnedFields,
          requestedFieldsLabels: requestedLabels,
          snapshot,
        })
        updatedHistory = cycleResult.history
      }

      const updatedItem: OfflineRdoItem = {
        ...formData,
        status: nextStatus,
        reviewNotes: nextStatus === 'returned' ? reviewNotes : '',
        returned_fields:
          nextStatus === 'returned' ? reviewReturnedFields : formData.returned_fields,
        returnedByName:
          nextStatus === 'returned' ? user?.name || 'Administrador' : formData.returnedByName,
        returnedAt: nextStatus === 'returned' ? nowIso : formData.returnedAt,
        change_history: updatedHistory.length > 0 ? updatedHistory : formData.change_history,
        syncStatus: 'pending_update',
        lastModified: Date.now(),
      }

      await offlineStorage.saveRdo(updatedItem)
      setFormData(updatedItem)
      setReviewOpen(false)
      setHasUnsavedChanges(false)

      if (isOnline) {
        try {
          await updateRdoStatus(
            formData.id,
            nextStatus,
            reviewNotes,
            nextStatus === 'returned' ? reviewReturnedFields : undefined,
            user?.name || 'Administrador',
            nextStatus === 'returned' ? updatedHistory : undefined,
          )
        } catch {
          // ignore if offline / mock
        }
        await syncNow()
      }

      toast({
        title:
          nextStatus === 'approved' ? 'RDO aprovado com sucesso' : 'RDO devolvido para correção',
        description:
          nextStatus === 'approved'
            ? 'O relatório foi bloqueado para edições.'
            : 'O técnico foi notificado para os ajustes.',
      })
      onSaved()
    } catch (err) {
      console.error('Admin status error:', err)
      toast({
        title: 'Erro ao processar alteração',
        description: 'Tente novamente.',
        variant: 'destructive',
      })
    } finally {
      setIsSaving(false)
    }
  }

  // PDF Export (Apenas Administradores têm permissão de visualizar/exportar PDF do RDO)
  const canExportPdf = isAdmin

  const handleExportPdf = async () => {
    if (!canExportPdf) {
      toast({
        title: 'Você não possui permissão para esta função.',
        description: 'Exportação permitida para Administradores.',
        variant: 'destructive',
      })
      return
    }

    setIsExporting(true)
    try {
      if (isOnline) {
        try {
          const res = await fetch(exportUrl('rdo', formData.id), { headers: authHeaders() })
          if (res.ok) {
            const html = await res.text()
            const popup = window.open('', '_blank')
            if (popup) {
              popup.document.open()
              popup.document.write(html)
              popup.document.close()
              popup.focus()
              // Espera REAL: todas as <img> do HTML (fotos) devem carregar/decodificar
              // antes do print — setTimeout fixo imprimia com imagens quebradas.
              await waitPopupImagesLoaded(popup)
              popup.print()
              toast({
                title: 'PDF gerado com sucesso',
                description: 'Documento oficial pronto para impressão/salvar em PDF.',
              })
              return
            }
          }
        } catch (serverErr) {
          console.warn('Server export failed, falling back to local generator:', serverErr)
        }
      }

      // Offline / Fallback client-side HTML print generation matching official model
      await generateLocalPdfPrint(formData)
      toast({
        title: 'PDF gerado com sucesso',
        description: 'Documento oficial formatado segundo o padrão EPA.',
      })
    } catch (err) {
      console.error('PDF error:', err)
      toast({
        title: 'Não foi possível gerar o PDF',
        description: 'Erro ao gerar documento para impressão.',
        variant: 'destructive',
      })
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Top sticky bar for easy actions on tablet & desktop */}
      <div className="sticky top-[72px] z-20 flex flex-col gap-4 rounded-2xl border border-slate-200/80 bg-white/95 p-4 shadow-md backdrop-blur md:flex-row md:items-center md:justify-between dark:border-slate-800 dark:bg-slate-900/95">
        <div>
          <button
            onClick={onBack}
            className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-emerald-700 dark:hover:text-emerald-400"
          >
            <ArrowLeft className="h-4 w-4" />
            Voltar à lista de RDOs
          </button>
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-bold tracking-tight">
              {typeof formData.number === 'number' && formData.number > 0
                ? `RDO Nº ${formData.number}`
                : 'RDO (Rascunho Offline)'}
            </h2>
            <StatusBadge status={formData.status} />
            <SheetSyncBadge
              syncStatus={formData.syncStatus}
              isGlobalSyncing={isOnline && formData.syncStatus === 'pending_update'}
              syncError={formData.syncError}
            />
            {formData.serverCreatedAt && (
              <span className="hidden sm:inline-block rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                Criado:{' '}
                {new Date(formData.serverCreatedAt).toLocaleString('pt-BR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </span>
            )}
            {formData.submittedAt && (
              <span className="hidden md:inline-block rounded-md bg-blue-50 px-2 py-0.5 text-[11px] text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                Enviado:{' '}
                {new Date(formData.submittedAt).toLocaleString('pt-BR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </span>
            )}
            {formData.approvedAt && (
              <span className="hidden md:inline-block rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                Aprovado:{' '}
                {new Date(formData.approvedAt).toLocaleString('pt-BR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </span>
            )}
            {formData.returnedAt && (
              <span className="hidden md:inline-block rounded-md bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                Devolvido:{' '}
                {new Date(formData.returnedAt).toLocaleString('pt-BR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </span>
            )}
            {isDeleted ? (
              <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-semibold text-red-800 dark:bg-red-950 dark:text-red-300">
                Item Excluído (Arquivado para auditoria)
              </span>
            ) : isLocked ? (
              <span
                className={cn(
                  'rounded-full px-2.5 py-0.5 text-[10px] font-semibold',
                  formData.status === 'submitted'
                    ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'
                    : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
                )}
              >
                {formData.status === 'submitted'
                  ? 'Bloqueado — Aguardando aprovação do Administrador'
                  : 'Bloqueado após aprovação'}
              </span>
            ) : null}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Arquivar / Desarquivar (não aplicável a itens excluídos nem para técnicos) */}
          {!isDeleted && !isTechnician && onToggleArchive && (
            <Button
              variant="outline"
              onClick={onToggleArchive}
              disabled={actionLoading}
              className="min-h-[44px] text-xs font-semibold dark:border-slate-800"
            >
              {actionLoading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : formData.archived ? (
                <ArchiveRestore className="mr-1.5 h-4 w-4 text-amber-600" />
              ) : (
                <Archive className="mr-1.5 h-4 w-4 text-slate-500" />
              )}
              {formData.archived ? 'Desarquivar RDO' : 'Arquivar RDO'}
            </Button>
          )}

          {/* Excluir (Admin apenas, quando ainda não estiver excluído) */}
          {!isDeleted && isAdmin && onDelete && (
            <Button
              variant="ghost"
              onClick={onDelete}
              className="min-h-[44px] text-xs font-semibold text-red-600 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/40"
            >
              <Trash2 className="mr-1.5 h-4 w-4" />
              Excluir
            </Button>
          )}

          {canExportPdf && (
            <Button
              variant="outline"
              onClick={handleExportPdf}
              disabled={isExporting}
              className="min-h-[44px] text-xs font-semibold dark:border-slate-800"
            >
              {isExporting ? (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Gerando PDF...
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <Download className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  Visualizar / Exportar PDF
                </span>
              )}
            </Button>
          )}

          {!isLocked && !formData.archived && (
            <>
              <Button
                variant="outline"
                onClick={() => saveReport('draft')}
                disabled={isSaving}
                className="min-h-[44px] text-xs font-semibold dark:border-slate-800"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-4 w-4" />
                )}
                Salvar rascunho
              </Button>
              <Button
                onClick={() => saveReport('submitted')}
                disabled={isSaving || !formData.activityTitle.trim()}
                className="min-h-[44px] bg-emerald-700 hover:bg-emerald-800 text-white flex-1 sm:flex-none"
              >
                <Send className="mr-1.5 h-4 w-4" />
                {isAdmin ? 'Atribuir ao Técnico' : 'Enviar para aprovação'}
              </Button>{' '}
            </>
          )}

          {isAdmin && formData.status === 'submitted' && !formData.archived && (
            <>
              <Button
                onClick={() => handleAdminStatusChange('approved')}
                disabled={isSaving}
                className="min-h-[44px] bg-emerald-700 text-white hover:bg-emerald-800 text-xs font-semibold"
              >
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
                Aprovar RDO
              </Button>
              <Button
                variant="outline"
                onClick={() => setReviewOpen(true)}
                disabled={isSaving}
                className="min-h-[44px] border-amber-300 text-amber-800 hover:bg-amber-50 text-xs font-semibold dark:border-amber-700 dark:text-amber-300"
              >
                <AlertCircle className="mr-1.5 h-4 w-4" />
                Devolver para correção
              </Button>
            </>
          )}
        </div>
      </div>

      {isDeleted && (
        <div className="rounded-2xl border border-red-300 bg-red-50 p-5 dark:border-red-800 dark:bg-red-950/40 space-y-2">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-200">
              <Trash2 className="h-5 w-5" />
            </div>
            <div>
              <p className="font-bold text-red-900 dark:text-red-200 text-sm">
                RDO Excluído pelo Administrador
              </p>
              <p className="text-xs text-red-700 dark:text-red-300">
                Excluído em:{' '}
                {formData.deletedAt
                  ? new Date(formData.deletedAt).toLocaleString('pt-BR')
                  : 'Data registrada no servidor'}{' '}
                {formData.deletedByName ? `· por ${formData.deletedByName}` : ''}
              </p>
            </div>
          </div>
          <div className="rounded-xl bg-white/80 p-3.5 text-xs text-slate-800 dark:bg-slate-900/80 dark:text-slate-200 border border-red-200 dark:border-red-900">
            <span className="font-semibold text-red-800 dark:text-red-300">
              Justificativa registrada:{' '}
            </span>
            <span className="italic">
              {formData.deletedReason || '(Sem justificativa fornecida)'}
            </span>
          </div>
        </div>
      )}

      {formData.archived && !isDeleted && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Archive className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0" />
            <div>
              <p className="font-semibold text-amber-900 dark:text-amber-200 text-sm">
                RDO Arquivado
              </p>
              <p className="text-xs text-amber-800 dark:text-amber-300">
                Este relatório está em modo de leitura nos arquivos. Você pode desarquivá-lo a
                qualquer momento.
              </p>
            </div>
          </div>
          {onToggleArchive && (
            <Button
              size="sm"
              onClick={onToggleArchive}
              disabled={actionLoading}
              className="bg-amber-700 hover:bg-amber-800 text-white text-xs"
            >
              {actionLoading ? (
                <Loader2 className="h-3 w-3 animate-spin mr-1" />
              ) : (
                <ArchiveRestore className="h-3.5 w-3.5 mr-1" />
              )}
              Desarquivar
            </Button>
          )}
        </div>
      )}

      {formData.reviewNotes && formData.status === 'returned' && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-amber-900 dark:text-amber-200 text-sm">
                Motivo da Devolução (Ajustes Solicitados)
              </p>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">
                {formData.reviewNotes}
              </p>
              {(formData.returnedByName || formData.returnedAt) && (
                <p className="mt-1.5 text-[11px] text-amber-800/90 dark:text-amber-400">
                  {formData.returnedByName && (
                    <>
                      Devolvido por: <b>{formData.returnedByName}</b>
                    </>
                  )}
                  {formData.returnedByName && formData.returnedAt && ' · '}
                  {formData.returnedAt && (
                    <>em {new Date(formData.returnedAt).toLocaleString('pt-BR')}</>
                  )}
                </p>
              )}
              {formData.returned_fields && formData.returned_fields.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5 items-center">
                  <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                    Campos apontados:
                  </span>
                  {formData.returned_fields.map((f) => {
                    const opt = RDO_RETURN_OPTIONS.find((o) => o.id === f)
                    return (
                      <span
                        key={f}
                        className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-900/60 dark:text-amber-200"
                      >
                        {opt?.label || f}
                      </span>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Histórico completo de correções pós-devolução — exibido SOMENTE para o Admin (diffs do ciclo).
          O Técnico vê apenas o banner de solicitação de correção (campos + justificativa) acima. */}
      {isAdmin && formData.change_history && formData.change_history.length > 0 && (
        <CorrectionHistorySection
          cycles={formData.change_history}
          currentStatus={formData.status}
          isAdmin
          documentType="rdo"
        />
      )}
      {/* 1. CABEÇALHO DO RELATÓRIO */}
      <section className="epa-card p-6">
        <SectionHeader
          icon={FileText}
          title="1. Cabeçalho do Relatório"
          subtitle="Data do relatório, condições climáticas, equipe responsável e numeração sequencial"
        />
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Data do Relatório</label>
              {isReturnedField('reportDate') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            <Input
              value={formData.reportDate ?? ''}
              onChange={(e) => {
                handleFieldChange('reportDate', applyDateMask(e.target.value))
                clearReturnedField('reportDate')
              }}
              placeholder="DD/MM/AAAA"
              disabled={
                isLocked || isFieldLockedByAdmin('reportDate') || isReturnBlocked('reportDate')
              }
              readOnly={isFieldLockedByAdmin('reportDate')}
              className={cn(
                'mt-1.5',
                isFieldLockedByAdmin('reportDate') &&
                  'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200 cursor-not-allowed select-none',
                isReturnBlocked('reportDate') && returnBlockedClass,
                isReturnedField('reportDate') &&
                  'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
              )}
            />
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Condição Climática</label>
              {isReturnedField('weather') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            {isFieldLockedByAdmin('weather') ? (
              <div className="mt-1.5 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{formData.weather || 'Ensolarado'}</span>
              </div>
            ) : (
              (() => {
                const fixedChoices = ['Ensolarado', 'Chuvoso', 'Instável']
                const rawWeather = formData.weather ?? 'Ensolarado'
                const isOtherText =
                  rawWeather === 'Outros' ||
                  (rawWeather !== '' && !fixedChoices.includes(rawWeather))

                if (isOtherText) {
                  const displayVal = rawWeather === 'Outros' ? '' : rawWeather
                  return (
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <Input
                        type="text"
                        value={displayVal}
                        onChange={(e) => {
                          handleFieldChange('weather', e.target.value)
                          clearReturnedField('weather')
                        }}
                        disabled={isLocked || isReturnBlocked('weather')}
                        placeholder="Descreva a condição do clima..."
                        className={cn(
                          'min-h-[42px] text-xs sm:text-sm flex-1',
                          isReturnBlocked('weather') && returnBlockedClass,
                          isReturnedField('weather') &&
                            'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                        )}
                      />
                      {!isLocked && !isReturnBlocked('weather') && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            handleFieldChange('weather', 'Ensolarado')
                            clearReturnedField('weather')
                          }}
                          className="min-h-[42px] px-2.5 text-[11px] shrink-0 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                          title="Voltar às opções de clima"
                        >
                          Opções
                        </Button>
                      )}
                    </div>
                  )
                }

                return (
                  <select
                    value={rawWeather}
                    onChange={(e) => {
                      const selected = e.target.value
                      handleFieldChange('weather', selected === 'Outros' ? 'Outros' : selected)
                      clearReturnedField('weather')
                    }}
                    disabled={isLocked || isReturnBlocked('weather')}
                    className={cn(
                      'epa-input mt-1.5 min-h-[42px]',
                      isReturnBlocked('weather') && returnBlockedClass,
                      isReturnedField('weather') &&
                        'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                    )}
                  >
                    <option value="Ensolarado">Ensolarado</option>
                    <option value="Chuvoso">Chuvoso</option>
                    <option value="Instável">Instável</option>
                    <option value="Outros">Outros</option>
                  </select>
                )
              })()
            )}
          </div>
          {/* LOCAL (DROPDOWN OFICIAL): exatamente duas localidades — São Luís e Alto Alegre do Pindaré.
              Valores legados fora da lista são mapeados (normalizeRdoLocation) ou mantidos como
              opção extra preservada; ao reabrir o RDO a seleção anterior permanece. */}
          <div>
            <label className="epa-label" htmlFor="rdo-location-select">
              Local (Cidade/Região)
            </label>
            {isFieldLockedByAdmin('location') ? (
              <div className="mt-1.5 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{normalizeRdoLocation(formData.location) || 'São Luís'}</span>
              </div>
            ) : (
              <select
                id="rdo-location-select"
                value={
                  RDO_LOCATION_OPTIONS.includes(normalizeRdoLocation(formData.location))
                    ? normalizeRdoLocation(formData.location)
                    : ''
                }
                onChange={(e) => {
                  if (!e.target.value) return
                  handleFieldChange('location', e.target.value)
                }}
                disabled={isLocked || isReturnBlocked('location')}
                className={cn(
                  'epa-input mt-1.5 min-h-[42px]',
                  isReturnBlocked('location') && returnBlockedClass,
                )}
              >
                {RDO_LOCATION_OPTIONS.includes(normalizeRdoLocation(formData.location)) ? null : (
                  <option value="">{normalizeRdoLocation(formData.location)}</option>
                )}
                <option value="São Luís">São Luís</option>
                <option value="Alto Alegre do Pindaré">Alto Alegre do Pindaré</option>
              </select>
            )}
          </div>
          <div>
            <label className="epa-label">Número do RDO (Sequencial do Servidor)</label>
            <Input
              readOnly
              disabled
              value={
                typeof formData.number === 'number' && formData.number > 0
                  ? `RDO Nº ${formData.number}`
                  : 'RDO Offline'
              }
              className="mt-1.5 font-mono min-h-[42px] bg-slate-100 cursor-not-allowed text-slate-700 font-semibold dark:bg-slate-800 dark:text-slate-300"
            />
          </div>
          <div className="sm:col-span-1 lg:col-span-1.5">
            <label className="epa-label">Realizado por (Técnico Executor)</label>
            {(() => {
              // MELHORIA 3: o Técnico nunca edita "Realizado por" — sempre vem da identidade
              // autenticada (novo) ou do responsável já registrado (existente). Admin mantém edição.
              const isPerformedLocked = !isAdmin
              const techResolvedDisplay = techNameOf(formData)
              const performedDisplay =
                techResolvedDisplay !== 'Nome indisponível'
                  ? techResolvedDisplay
                  : adminSnapshot?.performed_by_name ||
                    (!isAdmin ? user?.name || '' : '') ||
                    'Nome indisponível'
              if (isPerformedLocked) {
                return (
                  <div className="mt-1.5 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                    <span>{performedDisplay}</span>
                  </div>
                )
              }
              return (
                <Input
                  placeholder="Nome do técnico executor"
                  value={formData.performedByName ?? ''}
                  onChange={(e) => handleFieldChange('performedByName', e.target.value)}
                  disabled={isLocked || isReturnBlocked('performedByName')}
                  className={cn('mt-1.5', isReturnBlocked('performedByName') && returnBlockedClass)}
                />
              )
            })()}
          </div>
          <div className="sm:col-span-1 lg:col-span-1.5">
            <label className="epa-label">Supervisionado por (Responsável Técnico)</label>
            {(() => {
              const isSupervisorLocked =
                isFieldLockedByAdmin('supervisedByName') ||
                isFieldLockedByAdmin('supervisedBy') ||
                (!isAdmin && Boolean((adminSnapshot?.supervised_by_name || '').trim()))
              const supervisorDisplay =
                formData.supervisedByName || adminSnapshot?.supervised_by_name || ''
              if (isSupervisorLocked) {
                return (
                  <div className="mt-1.5 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                    <span>{supervisorDisplay}</span>
                  </div>
                )
              }
              return (
                <Input
                  placeholder="Nome do responsável técnico ou supervisor"
                  value={formData.supervisedByName ?? ''}
                  onChange={(e) => handleFieldChange('supervisedByName', e.target.value)}
                  disabled={isLocked || isReturnBlocked('supervisedByName')}
                  className={cn(
                    'mt-1.5',
                    isReturnBlocked('supervisedByName') && returnBlockedClass,
                  )}
                />
              )
            })()}
          </div>
        </div>
      </section>

      {/* 2. ATIVIDADE E DESCRIÇÃO DOS SERVIÇOS (CONFORME MODELO OFICIAL EPA) */}
      <section className="epa-card p-6">
        <SectionHeader
          icon={Wrench}
          title="2. Atividade e Descrição dos Serviços"
          subtitle="Formatação idêntica ao modelo oficial EPA (faixas ATIVIDADE e DESCRIÇÃO DA ATIVIDADE com foto do campo/local centralizada)"
        />

        <div className="mt-6 space-y-6">
          {/* FAIXA: ATIVIDADE */}
          <div
            className={cn(
              'overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700 shadow-sm transition',
              isReturnedField('activityTitle') &&
                'border-amber-400 ring-2 ring-amber-300 dark:ring-amber-700',
            )}
          >
            <div className="bg-slate-100 dark:bg-slate-800/90 px-4 py-2 text-center border-b border-slate-300 dark:border-slate-700 flex items-center justify-center gap-2">
              <h3 className="text-xs font-bold tracking-wider text-slate-800 dark:text-slate-100 uppercase">
                ATIVIDADE
              </h3>
              {isReturnedField('activityTitle') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            <div className="p-4 bg-white dark:bg-slate-900">
              {isFieldLockedByAdmin('activityTitle') ? (
                <div className="flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-sm font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                  <span>{formData.activityTitle || ''}</span>
                </div>
              ) : (
                <Input
                  placeholder="Ex.: Tamponamento de poços de monitoramento ou Operação de Extração"
                  value={formData.activityTitle ?? ''}
                  onChange={(e) => {
                    handleFieldChange('activityTitle', e.target.value)
                    clearReturnedField('activityTitle')
                  }}
                  disabled={isLocked || isReturnBlocked('activityTitle')}
                  className={cn(
                    'font-medium text-sm border-slate-300 dark:border-slate-700',
                    isReturnBlocked('activityTitle') && returnBlockedClass,
                    isReturnedField('activityTitle') &&
                      'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30',
                  )}
                />
              )}
            </div>
          </div>

          {/* FAIXA: DESCRIÇÃO DA ATIVIDADE */}
          <div
            className={cn(
              'overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700 shadow-sm transition',
              isReturnedField('activityDescription') &&
                'border-amber-400 ring-2 ring-amber-300 dark:ring-amber-700',
            )}
          >
            <div className="bg-slate-100 dark:bg-slate-800/90 px-4 py-2 text-center border-b border-slate-300 dark:border-slate-700 flex items-center justify-center gap-2">
              <h3 className="text-xs font-bold tracking-wider text-slate-800 dark:text-slate-100 uppercase">
                DESCRIÇÃO DA ATIVIDADE
              </h3>
              {isReturnedField('activityDescription') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            <div className="p-4 bg-white dark:bg-slate-900 space-y-6">
              <div>
                {isFieldLockedByAdmin('activityDescription') ? (
                  <div className="p-3 rounded-lg bg-slate-100 text-slate-800 text-xs sm:text-sm border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[100px] whitespace-pre-wrap cursor-not-allowed select-none">
                    <span>{formData.activityDescription || ''}</span>
                  </div>
                ) : (
                  <Textarea
                    placeholder="Descreva minuciosamente os serviços executados, procedimentos e informações de campo..."
                    value={formData.activityDescription ?? ''}
                    onChange={(e) => {
                      handleFieldChange('activityDescription', e.target.value)
                      clearReturnedField('activityDescription')
                    }}
                    disabled={isLocked || isReturnBlocked('activityDescription')}
                    className={cn(
                      'epa-textarea min-h-[120px] text-xs sm:text-sm',
                      isReturnBlocked('activityDescription') && returnBlockedClass,
                      isReturnedField('activityDescription') &&
                        'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30',
                    )}
                  />
                )}
              </div>

              {/* FOTO DO CAMPO / LOCAL DA INSPEÇÃO (CENTRALIZADA COM LEGENDA ACIMA) */}
              <div
                className={cn(
                  'rounded-xl border border-slate-200 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40 transition',
                  isReturnedField('fieldPhoto') &&
                    'border-amber-400 ring-2 ring-amber-300 dark:ring-amber-700 bg-amber-50/30 dark:bg-amber-950/20',
                )}
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
                  <div>
                    <div className="flex items-center gap-2">
                      <Camera className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                      <span className="text-xs font-bold uppercase tracking-wide text-slate-800 dark:text-slate-200">
                        Foto do Campo / Local da Inspeção (Modelo Oficial)
                      </span>
                      {isReturnedField('fieldPhoto') && (
                        <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                          🟨 CORREÇÃO SOLICITADA
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Exibida sob a descrição da atividade com legenda centralizada no topo da
                      imagem.
                    </p>
                  </div>

                  {!isLocked && !isReturnBlocked('fieldPhoto') && (
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Input Galeria (sem capture) */}
                      <input
                        type="file"
                        ref={galleryFieldPhotoInputRef}
                        onChange={handleSelectFieldPhoto}
                        accept="image/*"
                        className="hidden"
                      />
                      {/* Input Câmera (com capture="environment") */}
                      <input
                        type="file"
                        ref={cameraFieldPhotoInputRef}
                        onChange={handleSelectFieldPhoto}
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => galleryFieldPhotoInputRef.current?.click()}
                        className="flex-1 sm:flex-initial text-xs border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900 active:scale-[0.98] transition shadow-sm dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-slate-800 min-h-[44px] px-3 font-semibold"
                      >
                        <Upload className="mr-1.5 h-4 w-4 shrink-0" />
                        Galeria
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => cameraFieldPhotoInputRef.current?.click()}
                        className="flex-1 sm:flex-initial text-xs border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900 active:scale-[0.98] transition shadow-sm dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-slate-800 min-h-[44px] px-3 font-semibold"
                      >
                        <Camera className="mr-1.5 h-4 w-4 shrink-0" />
                        Tirar foto
                      </Button>
                    </div>
                  )}
                </div>

                {formData.fieldPhoto ? (
                  <div className="mt-4 flex flex-col items-center">
                    {/* Legenda centralizada no topo exatamente como no modelo: Figura 01 – Mapa de localização da área de interesse. */}
                    <div className="w-full max-w-2xl mb-3 text-center">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block mb-1">
                        Legenda da Imagem (Centralizada no topo da foto)
                      </label>
                      <Input
                        value={formData.fieldPhoto.caption ?? ''}
                        onChange={(e) => handleFieldPhotoCaptionChange(e.target.value)}
                        disabled={isLocked || isReturnBlocked('fieldPhoto')}
                        placeholder="Ex.: Figura 01 – Mapa de localização da área de interesse."
                        className={cn(
                          'text-center font-bold text-xs sm:text-sm h-9 border-slate-300 dark:border-slate-700',
                          isReturnBlocked('fieldPhoto') && returnBlockedClass,
                        )}
                      />
                    </div>

                    {/* Imagem do Campo */}
                    <div className="relative w-full max-w-2xl overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
                      {(() => {
                        const fieldPhotoSrc =
                          formData.fieldPhoto.dataUrl ||
                          pbPhotoFileUrl(formData.fieldPhoto.id, formData.fieldPhoto.image)
                        // Sem arquivo (rascunho ainda não sincronizado): bloco vazio
                        // com a legenda — nunca placeholder externo.
                        return fieldPhotoSrc ? (
                          <img
                            src={fieldPhotoSrc}
                            alt={formData.fieldPhoto.caption || 'Foto do campo / local da inspeção'}
                            className="w-full h-auto max-h-[500px] object-contain mx-auto block"
                          />
                        ) : (
                          <div className="flex h-40 w-full items-center justify-center rounded bg-slate-100 text-xs text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                            Imagem ainda não sincronizada com o servidor
                          </div>
                        )
                      })()}
                      {!isLocked && !isReturnBlocked('fieldPhoto') && (
                        <div className="absolute right-2 top-2 flex flex-wrap items-center gap-1.5 bg-slate-950/80 backdrop-blur p-1 rounded-md shadow">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => galleryFieldPhotoInputRef.current?.click()}
                            className="h-7 px-2 text-[11px] text-white hover:bg-white/20"
                            title="Selecionar outra foto da galeria"
                          >
                            <Upload className="mr-1 h-3 w-3" />
                            Galeria
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => cameraFieldPhotoInputRef.current?.click()}
                            className="h-7 px-2 text-[11px] text-white hover:bg-white/20"
                            title="Tirar nova foto com a câmera"
                          >
                            <Camera className="mr-1 h-3 w-3" />
                            Câmera
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={handleRemoveFieldPhoto}
                            className="h-7 px-2 text-[11px] text-red-300 hover:bg-red-500/30 hover:text-red-100"
                          >
                            <Trash2 className="mr-1 h-3 w-3" />
                            Excluir
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white/70 p-6 text-center transition dark:border-slate-700 dark:bg-slate-900/50">
                    <div className="grid h-11 w-11 place-items-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                      <Camera className="h-5 w-5" />
                    </div>
                    <p className="mt-2 text-xs font-bold text-slate-700 dark:text-slate-300">
                      Nenhuma foto do local/campo inserida
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 max-w-sm">
                      Adicione a fotografia da área de interesse selecionando da galeria ou tirando
                      uma foto na câmera. Conforme o modelo oficial, ela será exibida centralizada
                      sob a descrição.
                    </p>
                    {!isLocked && !isReturnBlocked('fieldPhoto') && (
                      <div className="mt-4 flex flex-wrap justify-center gap-2 w-full max-w-sm">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => galleryFieldPhotoInputRef.current?.click()}
                          className="flex-1 text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[44px] font-semibold"
                        >
                          <Upload className="mr-1.5 h-4 w-4" />
                          Selecionar da galeria
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => cameraFieldPhotoInputRef.current?.click()}
                          className="flex-1 text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[44px] font-semibold"
                        >
                          <Camera className="mr-1.5 h-4 w-4" />
                          Tirar foto
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* IMAGEM AÉREA FIXA POR LOCAL (MODELO OFICIAL): inserida
                  automaticamente conforme o local selecionado — São Luís →
                  imagem de São Luís; Alto Alegre do Pindaré → imagem do
                  KM 244. É FIXA e gerenciada pelo sistema: o técnico não
                  anexa nem exclui (sem botões de ação); trocar o local no
                  dropdown troca a imagem automaticamente. Embutida no bundle
                  como data URI (?inline) — independe de rede/caminhos
                  externos. As fotos reais de campo (bloco acima) permanecem
                  independentes — adicionar/excluir/excluir legenda delas não
                  muda este bloco. */}
              {(() => {
                const fixedSrc = aerialImageForLocation(formData.location)
                if (!fixedSrc) return null
                return (
                  <div className="mt-4 flex flex-col items-center">
                    <div className="w-full max-w-2xl mb-3 text-center">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block mb-1">
                        Legenda da Imagem (Fixa — vinculada ao local)
                      </p>
                      <p className="text-center font-bold text-xs sm:text-sm h-9 flex items-center justify-center border border-slate-200 rounded-md bg-white dark:bg-slate-900 dark:border-slate-700">
                        {aerialCaptionForLocation(formData.location)}
                      </p>
                    </div>
                    <div className="relative w-full max-w-2xl overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
                      <img
                        src={fixedSrc}
                        alt={`Imagem aérea fixa do local — ${normalizeRdoLocation(formData.location) || 'Local da inspeção'}`}
                        className="w-full h-auto max-h-[500px] object-contain mx-auto block"
                      />
                      <span className="absolute left-2 top-2 rounded bg-slate-950/70 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
                        Imagem fixa —{' '}
                        {normalizeRdoLocation(formData.location) || 'Local da inspeção'}
                      </span>
                    </div>
                  </div>
                )
              })()}
            </div>
          </div>
        </div>
      </section>

      {/* 3. TABELA DE POÇOS */}
      <section className="epa-card p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <SectionHeader
              icon={Layers}
              title="3. Tabela de Poços"
              subtitle="Identificação, profundidade, data de conclusão e diâmetro dos poços trabalhados"
            />
            {isReturnedField('wells') && (
              <span className="rounded bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-amber-950 uppercase shadow-sm">
                🟨 CORREÇÃO SOLICITADA
              </span>
            )}
          </div>
          {!isLocked && !isReturnBlocked('wells') && canAddWell && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleAddWell}
              className="w-full sm:w-fit text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[40px]"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Adicionar Poço
            </Button>
          )}
        </div>

        {/* Mensagem de orientação / banner para o Técnico */}
        {isTechnician && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50/80 p-3.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5 dark:text-amber-400" />
            <div className="leading-relaxed">
              Poços definidos pelo Administrador. Se o poço necessário não constar na lista,
              solicite o cadastro prévio ao Administrador.
            </div>
          </div>
        )}

        {/* Dica para mobile */}
        <p className="mt-2 text-[11px] text-slate-400 sm:hidden flex items-center gap-1">
          <span>👉 Deslize para visualizar e editar os dados dos poços</span>
        </p>

        {formData.wells && formData.wells.length > 0 ? (
          <div className="mt-3 table-scroll-container rounded-xl border border-slate-200 dark:border-slate-800 shadow-inner">
            <table className="w-full min-w-[620px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
                <tr>
                  <th className="p-3 w-48">ID do Poço</th>
                  <th className="p-3">Profundidade (m)</th>
                  <th className="p-3">Data Conclusão</th>
                  <th className="p-3">Diâmetro</th>
                  {!isLocked && (isAdmin || isTechnician) && (
                    <th className="p-3 w-12 text-center">Ações</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-800">
                {formData.wells.map((well, index) => {
                  const snapWell = snapshotWells?.[index]
                  const persistedWell = initialReport?.wells?.[index]
                  const lockedWell = snapWell || persistedWell

                  const effectiveWellId = (snapWell?.well_id || persistedWell?.well_id || '').trim()
                  const hasLockedWellId = isTechnician && Boolean(effectiveWellId)

                  const effectiveDepth =
                    snapWell?.depth !== undefined &&
                    snapWell?.depth !== null &&
                    String(snapWell.depth).trim() !== ''
                      ? snapWell.depth
                      : persistedWell?.depth !== undefined &&
                          persistedWell?.depth !== null &&
                          String(persistedWell.depth).trim() !== ''
                        ? persistedWell.depth
                        : undefined
                  const hasLockedDepth = isTechnician && effectiveDepth !== undefined

                  const effectiveDate = (
                    snapWell?.completion_date ||
                    persistedWell?.completion_date ||
                    ''
                  ).trim()
                  const hasLockedCompletionDate = isTechnician && Boolean(effectiveDate)

                  const effectiveDiameter = (
                    snapWell?.diameter ||
                    persistedWell?.diameter ||
                    ''
                  ).trim()
                  const hasLockedDiameter = isTechnician && Boolean(effectiveDiameter)

                  return (
                    <tr key={index} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                      <td className="p-2">
                        {hasLockedWellId ? (
                          <div className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                            <span>{effectiveWellId}</span>
                          </div>
                        ) : (
                          <Input
                            value={well.well_id ?? ''}
                            onChange={(e) =>
                              handleWellFieldChange(index, 'well_id', e.target.value)
                            }
                            disabled={isLocked || isReturnBlocked('wells')}
                            placeholder="PM-01"
                            className={cn(
                              'h-10 text-xs sm:text-sm font-semibold uppercase font-mono',
                              isReturnBlocked('wells') && returnBlockedClass,
                            )}
                          />
                        )}
                      </td>
                      <td className="p-2">
                        {hasLockedDepth ? (
                          <div className="flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-mono border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                            <span>{`${effectiveDepth} m`}</span>
                          </div>
                        ) : (
                          <Input
                            type="number"
                            inputMode="decimal"
                            step="0.1"
                            value={well.depth ?? ''}
                            onChange={(e) => handleWellFieldChange(index, 'depth', e.target.value)}
                            disabled={isLocked || isReturnBlocked('wells')}
                            placeholder="8.5"
                            className={cn(
                              'h-10 text-xs sm:text-sm font-mono',
                              isReturnBlocked('wells') && returnBlockedClass,
                            )}
                          />
                        )}
                      </td>
                      <td className="p-2">
                        {hasLockedCompletionDate ? (
                          <div className="flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-mono border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                            <span>
                              {(() => {
                                const parts = String(effectiveDate).slice(0, 10).split('-')
                                return parts.length === 3
                                  ? `${parts[2]}/${parts[1]}/${parts[0]}`
                                  : effectiveDate
                              })()}
                            </span>
                          </div>
                        ) : (
                          <Input
                            value={well.completion_date ?? ''}
                            onChange={(e) =>
                              handleWellFieldChange(
                                index,
                                'completion_date',
                                applyDateMask(e.target.value),
                              )
                            }
                            placeholder="DD/MM/AAAA"
                            disabled={isLocked || isReturnBlocked('wells')}
                            className={cn(
                              'h-10 text-xs sm:text-sm',
                              isReturnBlocked('wells') && returnBlockedClass,
                            )}
                          />
                        )}
                      </td>
                      <td className="p-2">
                        {hasLockedDiameter ? (
                          <div className="flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-mono border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                            <span>{effectiveDiameter}</span>
                          </div>
                        ) : (
                          <Input
                            value={well.diameter ?? ''}
                            onChange={(e) =>
                              handleWellFieldChange(index, 'diameter', e.target.value)
                            }
                            disabled={isLocked || isReturnBlocked('wells')}
                            placeholder='2"'
                            className={cn(
                              'h-10 text-xs sm:text-sm font-mono',
                              isReturnBlocked('wells') && returnBlockedClass,
                            )}
                          />
                        )}
                      </td>
                      {!isLocked &&
                        !isReturnBlocked('wells') &&
                        (isAdmin || isWellRowEmpty(lockedWell || well)) && (
                          <td className="p-2 text-center">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => handleRemoveWell(index)}
                              className="h-9 w-9 text-red-500 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/50"
                              title={isAdmin ? 'Remover poço (Admin)' : 'Remover poço vazio'}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </td>
                        )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50/50 p-6 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/30 dark:text-slate-400">
            {isTechnician
              ? 'Nenhum poço vinculado a este RDO. Como não há poços cadastrados, a tabela de poços não será incluída no PDF final.'
              : 'Nenhum poço vinculado a este RDO. Não haverá tabela de poços no PDF final a menos que poços sejam adicionados.'}
          </div>
        )}

        {/* Aviso abaixo da tabela para o Técnico */}
        {isTechnician && (
          <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400 italic">
            * Poços definidos pelo Administrador. Se o poço necessário não constar na lista,
            solicite o cadastro prévio ao Administrador.
          </p>
        )}
      </section>

      {/* 4. REGISTRO FOTOGRÁFICO */}
      <section
        className={cn(
          'epa-card p-6 transition',
          isReturnedField('photos') && 'border-amber-400 ring-2 ring-amber-300 dark:ring-amber-700',
        )}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <SectionHeader
              icon={Camera}
              title="4. Registro Fotográfico"
              subtitle="Fotos de campo com legendas (aparecem fielmente distribuídas no PDF do RDO)"
            />
            {isReturnedField('photos') && (
              <span className="rounded bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-amber-950 uppercase shadow-sm">
                🟨 CORREÇÃO SOLICITADA
              </span>
            )}
          </div>
          {!isLocked && !isReturnBlocked('photos') && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="file"
                ref={galleryPhotosInputRef}
                onChange={handleAddPhotoFiles}
                multiple
                accept="image/*"
                className="hidden"
              />
              <input
                type="file"
                ref={cameraPhotosInputRef}
                onChange={handleAddPhotoFiles}
                accept="image/*"
                capture="environment"
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => galleryPhotosInputRef.current?.click()}
                className="flex-1 sm:flex-initial text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[44px] px-3 font-semibold shadow-sm"
              >
                <Upload className="mr-1.5 h-4 w-4" />
                Galeria
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => cameraPhotosInputRef.current?.click()}
                className="flex-1 sm:flex-initial text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[44px] px-3 font-semibold shadow-sm"
              >
                <Camera className="mr-1.5 h-4 w-4" />
                Tirar foto
              </Button>
            </div>
          )}
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {formData.photos?.map((photo, index) => {
            const imgSrc = photo.dataUrl || pbPhotoFileUrl(photo.id, photo.image)

            return (
              <div
                key={photo.id || index}
                className="group relative overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="relative aspect-video w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                  {imgSrc ? (
                    <img
                      src={imgSrc}
                      alt={photo.caption}
                      className="h-full w-full object-cover transition group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[11px] text-slate-400 dark:text-slate-500">
                      Imagem ainda não sincronizada com o servidor
                    </div>
                  )}
                  {!isLocked && !isReturnBlocked('photos') && (
                    <button
                      type="button"
                      onClick={() => handleRemovePhoto(index)}
                      className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-slate-900/70 text-white hover:bg-red-600 transition"
                      title="Excluir foto"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                  <span className="absolute left-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                    Foto {index + 1}
                  </span>
                </div>
                <div className="p-3">
                  <label className="text-[9px] uppercase font-semibold text-slate-400">
                    Legenda da Foto
                  </label>
                  <Input
                    value={photo.caption ?? ''}
                    onChange={(e) => handlePhotoCaptionChange(index, e.target.value)}
                    disabled={isLocked || isReturnBlocked('photos')}
                    placeholder="Legenda descritiva da imagem..."
                    className={cn(
                      'mt-1 h-10 text-xs sm:text-sm',
                      isReturnBlocked('photos') && returnBlockedClass,
                    )}
                  />
                </div>
              </div>
            )
          })}

          {!isLocked && !isReturnBlocked('photos') && (
            <div className="flex min-h-[180px] flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 p-6 text-center text-slate-500 dark:border-slate-800 dark:bg-slate-900/40">
              <Camera className="h-8 w-8 mb-2 text-slate-400" />
              <span className="text-xs font-semibold">Adicionar nova fotografia</span>
              <span className="text-[10px] text-slate-400 mt-1 mb-3">
                Formatos JPG, PNG (Galeria do dispositivo ou Câmera)
              </span>
              <div className="flex flex-wrap justify-center gap-2 w-full max-w-sm">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => galleryPhotosInputRef.current?.click()}
                  className="flex-1 text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[44px] font-semibold"
                >
                  <Upload className="mr-1.5 h-4 w-4" />
                  Galeria
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => cameraPhotosInputRef.current?.click()}
                  className="flex-1 text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 min-h-[44px] font-semibold"
                >
                  <Camera className="mr-1.5 h-4 w-4" />
                  Tirar foto
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 5. OBSERVAÇÕES TÉCNICAS: ACIDENTES, INTERFERÊNCIAS, MUDANÇAS, TEMPOS */}
      <section className="epa-card p-6">
        <SectionHeader
          icon={AlertCircle}
          title="5. Observações Técnicas & Controle Operacional"
          subtitle="Acidentes/incidentes, interferências, alterações no plano e tempos de deslocamento/espera"
        />
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Acidentes / Incidentes</label>
              {isReturnedField('accidents') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            {isFieldLockedByAdmin('accidents') ? (
              <div className="mt-1 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-medium border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{formData.accidents || '—'}</span>
              </div>
            ) : (
              <Input
                placeholder="Ex.: Não houve"
                value={formData.accidents ?? ''}
                onChange={(e) => {
                  handleFieldChange('accidents', e.target.value)
                  clearReturnedField('accidents')
                }}
                disabled={isLocked || isReturnBlocked('accidents')}
                className={cn(
                  'mt-1.5',
                  isReturnBlocked('accidents') && returnBlockedClass,
                  isReturnedField('accidents') &&
                    'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                )}
              />
            )}
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Interferências / Dificuldades</label>
              {isReturnedField('interferences') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            {isFieldLockedByAdmin('interferences') ? (
              <div className="mt-1 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-medium border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{formData.interferences || '—'}</span>
              </div>
            ) : (
              <Input
                placeholder="Ex.: Chuva intensa, falta de energia"
                value={formData.interferences ?? ''}
                onChange={(e) => {
                  handleFieldChange('interferences', e.target.value)
                  clearReturnedField('interferences')
                }}
                disabled={isLocked || isReturnBlocked('interferences')}
                className={cn(
                  'mt-1.5',
                  isReturnBlocked('interferences') && returnBlockedClass,
                  isReturnedField('interferences') &&
                    'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                )}
              />
            )}{' '}
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Mudanças no Plano de Trabalho</label>
              {isReturnedField('planChanges') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            {isFieldLockedByAdmin('planChanges') ? (
              <div className="mt-1.5 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{formData.planChanges || ''}</span>
              </div>
            ) : (
              <Input
                placeholder="Ex.: Não houve"
                value={formData.planChanges ?? ''}
                onChange={(e) => {
                  handleFieldChange('planChanges', e.target.value)
                  clearReturnedField('planChanges')
                }}
                disabled={isLocked || isReturnBlocked('planChanges')}
                className={cn(
                  'mt-1.5',
                  isReturnBlocked('planChanges') && returnBlockedClass,
                  isReturnedField('planChanges') &&
                    'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                )}
              />
            )}
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Tempo em Espera (Horas ou Horários)</label>
              {isReturnedField('timeWaiting') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            {isFieldLockedByAdmin('timeWaiting') ? (
              <div className="mt-1 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-medium border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{formData.timeWaiting || '—'}</span>
              </div>
            ) : (
              <Input
                placeholder="Ex.: 01h30 (aguardando liberação da portaria)"
                value={formData.timeWaiting ?? ''}
                onChange={(e) => {
                  handleFieldChange('timeWaiting', e.target.value)
                  clearReturnedField('timeWaiting')
                }}
                disabled={isLocked || isReturnBlocked('timeWaiting')}
                className={cn(
                  'mt-1.5',
                  isReturnBlocked('timeWaiting') && returnBlockedClass,
                  isReturnedField('timeWaiting') &&
                    'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                )}
              />
            )}
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="epa-label">Tempo de Deslocamento (Horas ou Horários)</label>
              {isReturnedField('timeDisplacement') && (
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-amber-950 uppercase">
                  🟨 CORREÇÃO SOLICITADA
                </span>
              )}
            </div>
            {isFieldLockedByAdmin('timeDisplacement') ? (
              <div className="mt-1 flex items-center px-3 py-2 rounded-lg bg-slate-100 text-slate-800 text-xs font-medium border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 min-h-[42px] cursor-not-allowed select-none">
                <span>{formData.timeDisplacement || '—'}</span>
              </div>
            ) : (
              <Input
                placeholder="Ex.: 02h00 (trajeto base -> campo)"
                value={formData.timeDisplacement ?? ''}
                onChange={(e) => {
                  handleFieldChange('timeDisplacement', e.target.value)
                  clearReturnedField('timeDisplacement')
                }}
                disabled={isLocked || isReturnBlocked('timeDisplacement')}
                className={cn(
                  'mt-1.5',
                  isReturnBlocked('timeDisplacement') && returnBlockedClass,
                  isReturnedField('timeDisplacement') &&
                    'border-amber-400 bg-amber-50/50 dark:bg-amber-950/30 ring-1 ring-amber-400',
                )}
              />
            )}{' '}
          </div>
        </div>
      </section>

      {/* 6. BOTÕES FINAIS DE AÇÃO */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 epa-card p-6">
        <div>
          <p className="text-sm font-semibold">Finalização do Relatório</p>
          <p className="text-xs text-slate-500">
            {isLocked
              ? formData.status === 'submitted'
                ? 'Este RDO foi enviado para aprovação e está bloqueado para edição. Aguarde a liberação do Administrador.'
                : 'Este RDO já foi aprovado e está bloqueado para modificações.'
              : 'Verifique todos os dados antes de salvar ou enviar para aprovação.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <Button variant="outline" onClick={onBack} className="min-h-[44px] flex-1 sm:flex-none">
            Voltar
          </Button>
          {!isLocked && (
            <>
              <Button
                variant="outline"
                onClick={() => saveReport('draft')}
                disabled={isSaving}
                className="min-h-[44px] flex-1 sm:flex-none"
              >
                Salvar Rascunho
              </Button>
              <Button
                onClick={() => saveReport('submitted')}
                disabled={isSaving || !formData.activityTitle.trim()}
                className="min-h-[44px] bg-emerald-700 hover:bg-emerald-800 text-white flex-1 sm:flex-none"
              >
                {isAdmin ? 'Enviar para o Técnico' : 'Enviar para aprovação'}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Devolução modal com seleção de campos e justificativa */}
      {reviewOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-3 sm:p-4 backdrop-blur-sm overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 sm:p-6 shadow-2xl dark:border dark:border-slate-800 dark:bg-slate-900 my-auto">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-semibold text-base">Devolver RDO para Correção</h3>
                <p className="mt-1 text-xs text-slate-500">
                  Selecione os campos que necessitam de ajuste e descreva as correções para o
                  técnico.
                </p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setReviewOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="mt-4 space-y-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Campos com Pendência (opcional / selecione os que se aplicam):
              </label>
              <div className="grid grid-cols-2 gap-2 text-xs max-h-48 overflow-y-auto p-1 border rounded-lg border-slate-200 dark:border-slate-800">
                {RDO_RETURN_OPTIONS.map((field) => {
                  const checked = reviewReturnedFields.includes(field.id)
                  return (
                    <label
                      key={field.id}
                      className={cn(
                        'flex items-center gap-2 p-2 rounded-lg border text-xs cursor-pointer transition',
                        checked
                          ? 'border-amber-400 bg-amber-50/70 font-semibold text-amber-950 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200'
                          : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setReviewReturnedFields((prev) => [...prev, field.id])
                          } else {
                            setReviewReturnedFields((prev) => prev.filter((f) => f !== field.id))
                          }
                        }}
                        className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                      />
                      <span className="truncate">{field.label}</span>
                    </label>
                  )
                })}
              </div>
            </div>

            <div className="mt-4 space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Descrição detalhada das correções <span className="text-red-500">*</span>:
              </label>
              <Textarea
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                className="min-h-[100px] dark:border-slate-800 dark:bg-slate-950"
                placeholder="Ex.: Favor conferir a profundidade do PZ-02 e anexar a foto da leitura final do hidrômetro."
              />
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setReviewOpen(false)}>
                Cancelar
              </Button>
              <Button
                onClick={() => handleAdminStatusChange('returned')}
                disabled={!reviewNotes.trim() || isSaving}
                className="bg-amber-600 hover:bg-amber-700 text-white"
              >
                Confirmar Devolução
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SectionHeader({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: any
  title: string
  subtitle?: string
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="grid h-9 w-9 place-items-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
        <Icon className="h-5 w-5" />
      </div>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {subtitle && <p className="text-[11px] text-slate-500 dark:text-slate-400">{subtitle}</p>}
      </div>
    </div>
  )
}

/** Origem ABSOLUTA para URLs de arquivo do PocketBase (fotos do RDO).
 * O popup de impressão roda em about:blank — URL relativa não resolve lá;
 * e pb.baseUrl pode ser vazio/relativo. Sempre resolve para http(s) absoluto. */
function pbAbsoluteFileOrigin(): string {
  try {
    const base = String(pb.baseUrl || '').trim()
    if (base && /^https?:\/\//i.test(base)) return base.replace(/\/+$/, '')
  } catch (_) {
    /* fallback abaixo */
  }
  return window.location.origin
}

/** URL absoluta de uma foto de report_photos (ou '' se sem arquivo). */
function pbPhotoFileUrl(photoId: string | undefined, filename: string | undefined): string {
  if (!filename) return ''
  if (filename.startsWith('http')) return filename
  if (!photoId) return ''
  return `${pbAbsoluteFileOrigin()}/api/files/report_photos/${photoId}/${filename}`
}

/**
 * Baixa uma imagem da origem correta (pbAbsoluteFileOrigin) e converte para
 * data URI (fetch + blob + FileReader) ANTES de montar o HTML de impressão.
 * Motivo: o host do frontend é estático (*.goskip.app) e o popup de impressão
 * roda em about:blank — /api/files/ não existe nele, então <img src> por URL
 * sai quebrado no PDF. Data URI no HTML é incorporada e independe de rede.
 * Falha (offline/rascunho sem arquivo): resolve '' — célula vazia com legenda.
 */
async function fetchAsDataUri(url: string | undefined): Promise<string> {
  if (!url) return ''
  if (url.startsWith('data:')) return url
  try {
    const res = await fetch(url, { mode: 'cors' })
    if (!res.ok) return ''
    const blob = await res.blob()
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
  } catch (_) {
    return ''
  }
}

/**
 * Espera REAL do carregamento das <img> do popup antes do print: Promise.all
 * sobre cada imagem (decode() com fallback onload/onerror). Imagens quebradas
 * contam como concluídas — o print sai em vez de travar para sempre.
 */
async function waitPopupImagesLoaded(popup: Window) {
  try {
    const imgs = Array.from(popup.document.images || [])
    if (imgs.length === 0) return
    await Promise.all(
      imgs.map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) {
              resolve()
              return
            }
            const done = () => resolve()
            img.addEventListener('load', done, { once: true })
            img.addEventListener('error', done, { once: true })
            // Rede de segurança: nunca segura o print por mais de 15s
            setTimeout(done, 15000)
          }),
      ),
    )
    try {
      await Promise.all(imgs.map((img) => img.decode?.().catch(() => undefined)))
    } catch (_) {
      /* decode() opcional */
    }
  } catch (_) {
    /* popup sem documento acessível: segue para o print */
  }
}

/**
 * Generates offline A4 printable HTML with EPA Logo strictly repeated on EVERY single page via @page and running headers.
 */
async function generateLocalPdfPrint(report: OfflineRdoItem) {
  const popup = window.open('', '_blank')
  if (!popup) return

  // Logo INCORPORADA como data URI gerado em build time (Vite ?inline):
  // nenhum fetch no momento da exportação. Nos RDOs antigos (exportados
  // sempre pelo gerador local, pois o servidor não encontra o id provisório)
  // a logo era a única imagem do documento dependente de rede no contexto de
  // impressão — o fetch do asset podia falhar (tablet offline em campo) e o
  // print saía sem a logo (alt "Grupo EPA"). Como data URI embutida no
  // bundle, ela não depende de rede — mesmo mecanismo já usado pelo hook
  // export_rdo_pdf.js no servidor.
  const logoSrc = epaLogoDataUri
  // Guarda de regressão: a logo DEVE ser data URI de build (Vite ?inline) —
  // qualquer outra coisa (URL/relativa) quebra no popup about:blank.
  if (!logoSrc.startsWith('data:')) {
    console.warn(
      '[RDO PDF] logoSrc não é data URI — inline do Vite pode ter regredido (epaLogoDataUri.ts)',
    )
  }

  // Lista de poços: cadastrados no relatório. Se não houver nenhum poço, a tabela não deve aparecer no PDF.
  const wellsList = report.wells && report.wells.length > 0 ? report.wells : []

  // Divide poços em páginas de tabela (~25 por folha)
  const wellsPage1 = wellsList.slice(0, 25)
  const wellsPage2 = wellsList.slice(25)

  const renderWellsTable = (list: typeof wellsList) => `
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
        ${list
          .map(
            (w) => `
          <tr>
            <td style="text-align:center;font-weight:bold;">${w.well_id || ''}</td>
            <td style="text-align:center;">${w.depth || ''}</td>
            <td style="text-align:center;">${w.completion_date || ''}</td>
            <td style="text-align:center;">${w.diameter || ''}</td>
          </tr>
        `,
          )
          .join('')}
      </tbody>
    </table>
  `

  // IMAGEM AÉREA FIXA POR LOCAL (modelo oficial EPA): embutida no bundle como
  // data URI (?inline) — nenhuma URL externa, nenhum caminho relativo (o
  // popup de impressão roda em about:blank). Escolhida pela localidade do
  // RDO (São Luís → imagem de São Luís; Alto Alegre do Pindaré → KM 244).
  // SEMPRE renderizada na Página 1, independente da foto de campo anexada —
  // que permanece totalmente independente.
  const normalizedLoc = normalizeRdoLocation(report.location)
  const aerialSrc = aerialImageForLocation(report.location)
  const aerialCaption = aerialCaptionForLocation(report.location)
  // AJUSTE VISUAL: a figura fixa deve aproveitar ao máximo a área restante da
  // Página 1. Sem foto de campo na descrição, a altura máxima sobe de 78mm
  // para 145mm (largura continua limitada à área útil da caixa); com foto de
  // campo presente mantém 78mm para não alterar a paginação do relatório. A
  // moldura agora "abraça" a imagem (inline-block sem altura fixa — sem faixa
  // em branco interna) e a imagem usa max-width/max-height com width/height
  // auto: proporcional, sem distorção e sem corte.
  const hasFieldPhotoForSizing = !!(
    report.fieldPhoto &&
    (report.fieldPhoto.dataUrl || report.fieldPhoto.image)
  )
  const aerialMaxHeight = hasFieldPhotoForSizing ? '78mm' : '145mm'
  const aerialHtml = aerialSrc
    ? `
    <div style="margin-top:14px;text-align:center;break-inside:avoid;page-break-inside:avoid;">
      <p style="margin:0 0 8px 0;text-align:center;font-size:11px;font-weight:bold;color:#000;">${aerialCaption}</p>
      <div style="display:inline-block;max-width:100%;text-align:center;border:1px solid #000;">
        <img src="${aerialSrc}" style="display:block;max-width:175mm;max-height:${aerialMaxHeight};width:auto;height:auto;margin:0 auto;" alt="Imagem aérea fixa do local — ${normalizedLoc || 'Local da inspeção'}" />
      </div>
    </div>`
    : ''

  // Field/Inspection Photo HTML for Section 2 (exact official EPA PDF model: centered caption on top, centered full-width image below)
  let fieldPhotoHtml = ''
  if (report.fieldPhoto && (report.fieldPhoto.dataUrl || report.fieldPhoto.image)) {
    // Origem SEMPRE pbAbsoluteFileOrigin (a mesma da tela) — nunca
    // window.location.origin, que aponta para o host estático onde
    // /api/files/ não existe. A foto é baixada e INCORPORADA como data URI
    // antes do HTML (fetchAsDataUri): '' em falha = célula vazia com legenda.
    const fieldSrc = await fetchAsDataUri(
      report.fieldPhoto.dataUrl ||
        (report.fieldPhoto.image?.startsWith('http')
          ? report.fieldPhoto.image
          : pbPhotoFileUrl(report.fieldPhoto.id, report.fieldPhoto.image)),
    )
    const fieldCaption =
      report.fieldPhoto.caption || 'Figura 01 – Mapa de localização da área de interesse.'

    // Sem arquivo (rascunho ainda não sincronizado): bloco vazio com a legenda —
    // nunca placeholder externo.
    fieldPhotoHtml = `
    <div style="margin-top:14px;text-align:center;break-inside:avoid;page-break-inside:avoid;">
      <p style="margin:0 0 8px 0;text-align:center;font-size:11px;font-weight:bold;color:#000;">${fieldCaption}</p>
      <div style="display:inline-block;width:100%;max-width:680px;text-align:center;">
        <div style="height:78mm;display:flex;align-items:center;justify-content:center;overflow:hidden;border:1px solid #000;">
          ${fieldSrc ? `<img src="${fieldSrc}" style="max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block;margin:0 auto;" alt="${fieldCaption}" />` : ''}
        </div>
      </div>
    </div>`
  }

  const rdoNumStr = `RDO ${String(report.number).padStart(2, '0')} – ${report.location || 'Açailândia - MA'}`
  const activityValue = report.activityTitle?.trim() || 'Tamponamento de poços – Açailândia - MA'

  // Cabeçalho Oficial Repetido no topo de cada página (Logo + Título + Metadados)
  const renderPageHeader = () => `
    <div class="rdo-page-header">
      <div class="logo-title-box">
        <div class="logo-cell">
          <img src="${logoSrc}" class="epa-logo-img" alt="Grupo EPA" />
        </div>
        <div class="title-cell">
          Relatório Diário de Acompanhamento de Obras
        </div>
      </div>
      <table class="header-meta-table">
        <tr>
          <td style="width:50%;"><b>Cliente:</b> ${report.clientName || 'VALE S.A.'}</td>
          <td style="width:50%;"><b>Local:</b> ${normalizeRdoLocation(report.location) || 'São Luís'}</td>
        </tr>
        <tr>
          <td><b>Contrato:</b> ${report.contractCode || '5900117667'}</td>
          <td><b>Projeto EPA:</b> ${report.projectName || '24-0234'}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Empresa:</b> ${report.companyName || 'EPA Engenharia de Proteção Ambiental'}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Realizado por:</b> ${techNameOf(report)}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Supervisionado por:</b> ${report.supervisedByName || 'Karoline Ferreira.'}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Data:</b> ${report.reportDate || ''}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Clima:</b> ${report.weather || 'Ensolarado'}</td>
        </tr>
      </table>
    </div>
  `

  const renderPageFooter = () => `
    <div class="rdo-page-footer">
      <div class="footer-line"></div>
      <div class="footer-text">${rdoNumStr}</div>
    </div>
  `

  let wellsPagesHtml = ''
  if (wellsList.length > 0) {
    wellsPagesHtml = `
    <!-- PÁGINA: TABELA DE POÇOS PARTE 1 -->
    <div class="rdo-page">
      ${renderPageHeader()}
      <div class="rdo-page-content">
        ${renderWellsTable(wellsPage1)}
      </div>
      ${renderPageFooter()}
    </div>
    ${
      wellsPage2.length > 0
        ? `
    <!-- PÁGINA: TABELA DE POÇOS PARTE 2 -->
    <div class="rdo-page">
      ${renderPageHeader()}
      <div class="rdo-page-content">
        ${renderWellsTable(wellsPage2)}
      </div>
      ${renderPageFooter()}
    </div>
    `
        : ''
    }`
  }

  // Seção de Fotos: grade 2×2 — até 4 fotos por página, na ordem original,
  // cada célula com a imagem proporcional (sem corte/distorção) e a própria legenda
  const photoPagesHtml: string[] = []
  if (report.photos && report.photos.length > 0) {
    // Origem SEMPRE pbAbsoluteFileOrigin + INCORPORAÇÃO: todas as fotos são
    // baixadas (da origem do PocketBase) e viram data URI ANTES do HTML ser
    // escrito (Promise.all). Falha (offline/rascunho sem arquivo) => '' —
    // célula vazia com a legenda, nunca placeholder externo nem URL relativa.
    // Rascunho com dataUrl local continua usando o dataUrl direto.
    const gridDataUris = await Promise.all(
      report.photos.map((p) =>
        fetchAsDataUri(
          p.dataUrl || (p.image?.startsWith('http') ? p.image : pbPhotoFileUrl(p.id, p.image)),
        ),
      ),
    )
    const photoSrcOf = (photoIndex: number) => gridDataUris[photoIndex] || ''

    for (let pageStart = 0; pageStart < report.photos.length; pageStart += 4) {
      const pagePhotos = report.photos.slice(pageStart, pageStart + 4)
      const cells = pagePhotos
        .map((p, cellIdx) => {
          const photoNum = pageStart + cellIdx + 1
          const caption = `Foto ${String(photoNum).padStart(2, '0')} – ${p.caption || 'Registro fotográfico de campo'}`
          const src = photoSrcOf(pageStart + cellIdx)
          return `
              <div class="photo-cell">
                <div class="photo-cell-img">
                  ${src ? `<img src="${src}" alt="Foto ${photoNum}" />` : ''}
                </div>
                <div class="photo-cell-caption">${caption}</div>
              </div>`
        })
        .join('')
      const isFirstPhotoPage = pageStart === 0
      photoPagesHtml.push(`
        <div class="rdo-page">
          ${renderPageHeader()}
          <div class="rdo-page-content">
            ${isFirstPhotoPage ? `<div style="font-size:11px;font-weight:normal;margin-bottom:8px;text-align:center;">As fotos 01 a ${String(report.photos.length).padStart(2, '0')} evidenciam os trabalhos executados.</div>` : ''}
            <div class="photo-grid">${cells}</div>
          </div>
          ${renderPageFooter()}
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
        margin-bottom: -1px; /* une a borda com a tabela abaixo */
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
      ${renderPageHeader()}
      <div class="rdo-page-content">
        <div class="official-banner" style="margin-top:0;">ATIVIDADE</div>
        <div class="official-box">${activityValue}</div>

        <div class="official-banner">DESCRIÇÃO DA ATIVIDADE</div>
        <div class="official-box">
          <div style="white-space:pre-wrap;">${report.activityDescription || 'No dia de hoje, a equipe da EPA Engenharia realizou atividades de tamponamento na área.'}</div>
          ${fieldPhotoHtml}
          ${aerialHtml}
        </div>
      </div>
      ${renderPageFooter()}
    </div>

    <!-- TABELA DE POÇOS (DINÂMICA: NÃO APARECE SE NÃO HOUVER POÇOS) -->
    ${wellsPagesHtml}

    <!-- PÁGINAS FOTOGRÁFICAS (EM PARES) -->
    ${photoPagesHtml.join('\n')}

    <!-- PÁGINA FINAL: CONTROLE OPERACIONAL / OBSERVAÇÕES -->
    <div class="rdo-page">
      ${renderPageHeader()}
      <div class="rdo-page-content">
        <div class="control-section-item">
          <div class="official-banner" style="margin-top:0;">Tempo em deslocamento de máquinas e equipamentos</div>
          <div class="official-box">${report.timeDisplacement || 'N.A'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Tempo aguardando liberação (externa)</div>
          <div class="official-box">${report.timeWaiting || 'N.A'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Interferências/Dificuldades</div>
          <div class="official-box">${report.interferences || 'Sem interferências ou dificuldades.'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Mudanças no Plano de Trabalho</div>
          <div class="official-box">${report.planChanges || 'Sem mudanças no Plano de Trabalho.'}</div>
        </div>

        <div class="control-section-item">
          <div class="official-banner">Acidentes/Incidentes</div>
          <div class="official-box">${report.accidents || 'Sem acidentes e/ou incidentes.'}</div>
        </div>

        <div style="display:flex;justify-content:space-between;margin-top:40px;gap:40px;">
          <div style="flex:1;text-align:center;border-top:1px solid #000;padding-top:6px;font-size:10px;">
            <b>${techNameOf(report)}</b><br />
            Realizado por
          </div>
          <div style="flex:1;text-align:center;border-top:1px solid #000;padding-top:6px;font-size:10px;">
            <b>${report.supervisedByName || 'Karoline Ferreira.'}</b><br />
            Supervisionado por
          </div>
        </div>
      </div>
      ${renderPageFooter()}
    </div>

  </body>
  </html>`

  popup.document.open()
  popup.document.write(html)
  popup.document.close()
  popup.focus()
  // Espera REAL: todas as <img> (fotos, logo) devem carregar/decodificar antes
  // do print — setTimeout fixo imprimia com imagens quebradas.
  await waitPopupImagesLoaded(popup)
  popup.print()
}
