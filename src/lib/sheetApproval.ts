// Fluxo de aprovação compartilhado entre Planilha de Campo, In-Situ e Monitoramento (NA).
// Espelha o ciclo já existente na Planilha de Campo: draft -> submitted -> approved/returned.

export type SheetStatus = 'draft' | 'submitted' | 'approved' | 'returned'

export const SHEET_STATUS_LABEL: Record<SheetStatus, string> = {
  draft: 'Rascunho',
  submitted: 'Enviado (aguardando aprovação)',
  approved: 'Aprovado',
  returned: 'Devolvido para correção',
}

/** Classe de badge por status (mesma paleta usada na Planilha de Campo). */
export function sheetStatusBadgeClass(status: SheetStatus | string | undefined): string {
  switch (status) {
    case 'approved':
      return 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
    case 'submitted':
      return 'border-blue-500 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-300'
    case 'returned':
      return 'border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
    default:
      return 'border-slate-300 bg-slate-50 text-slate-700 dark:bg-slate-900 dark:text-slate-300'
  }
}

export function sheetStatusLabel(status: SheetStatus | string | undefined): string {
  return SHEET_STATUS_LABEL[(status as SheetStatus) || 'draft'] || 'Rascunho'
}

/**
 * Técnico pode editar os campos do formulário?
 * - Admin sempre pode.
 * - draft: editável.
 * - submitted/approved: bloqueado (aguardando decisão do Admin).
 * - returned: editável somente nos campos autorizados pelo Admin (returned_fields);
 *   lista vazia/ausente = todos os campos liberados (compatibilidade com registros antigos).
 */
export function canEditSheetFields(
  isAdmin: boolean | undefined,
  status: SheetStatus | string | undefined,
  returnedFields?: unknown,
): boolean {
  if (isAdmin) return true
  const st = (status || 'draft') as SheetStatus
  if (st === 'draft') return true
  if (st === 'submitted' || st === 'approved') return false
  // returned
  const allowed = parseReturnedFields(returnedFields)
  return allowed.length === 0 ? true : allowed.length > 0
}

/** Lista de campos liberados na devolução (null se todos). */
export function parseReturnedFields(returnedFields: unknown): string[] {
  if (!Array.isArray(returnedFields)) return []
  return returnedFields.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
}

/** Campo simples do formulário está liberado para edição na devolução? */
export function isFieldAllowedOnReturn(
  field: string,
  returnedFields: unknown,
  status: SheetStatus | string | undefined,
): boolean {
  if ((status || 'draft') !== 'returned') return true
  const allowed = parseReturnedFields(returnedFields)
  if (allowed.length === 0) return true
  return allowed.includes(field)
}

// ---------------------------------------------------------------------------
// ORP: aceita valores negativos (ex: -150, -85,5, 0, 120)
// ---------------------------------------------------------------------------

/** Máscara do campo ORP: preserva o sinal negativo, dígitos e vírgula/ponto decimal. */
export function applyOrpMask(value: string): string {
  let v = String(value ?? '')
  // Usuário apagou tudo: mantém vazio
  if (v === '') return ''
  // Usuário digitou só "-" ou trocou o sinal: preserva a intenção do sinal
  const hadLeadingMinus = v.trimStart().startsWith('-')
  // Remove tudo que não é dígito, vírgula ou ponto
  v = v.replace(/[^\d.,-]/g, '')
  // Mantém apenas o primeiro separador decimal (vírgula tem precedência)
  const firstComma = v.indexOf(',')
  const firstDot = v.indexOf('.')
  const sepIdx = firstComma >= 0 ? firstComma : firstDot
  if (sepIdx >= 0) {
    const sep = v[sepIdx]
    v = v.slice(0, sepIdx + 1) + v.slice(sepIdx + 1).replace(/[.,]/g, '')
    v = v.slice(0, sepIdx + 1) + v.slice(sepIdx + 1)
    void sep
  }
  // Sinal: apenas no início
  v = v.replace(/-/g, '')
  if (hadLeadingMinus) v = '-' + v
  return v
}

/** Valor de ORP digitado é válido? Aceita -150, -85,5, 0, 120 (vírgula ou ponto decimal). */
export function isValidOrpValue(value: string | undefined | null): boolean {
  const v = String(value ?? '').trim()
  if (v === '') return true
  return /^-\d+(?:[.,]\d+)?$|^\d+(?:[.,]\d+)?$/.test(v)
}

export const INVALID_ORP_MESSAGE =
  'Valor de ORP inválido. Exemplos válidos: -150, -85,5, 0, 120 (mV).'
