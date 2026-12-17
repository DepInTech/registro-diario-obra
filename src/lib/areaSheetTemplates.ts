// Estrutura OFICIAL das três áreas da Planilha Diária de Campo (Grupo EPA),
// conforme os modelos físicos digitalizados (PDFs em src/assets/).
//
// Fonte única compartilhada pela migração 0053 (estrutura inicial no banco),
// pela Configuração de Áreas (Admin) e pelo cabeçalho da Planilha de Campo
// (identificação da revisão). As ESTRUTURAS (nº de compressores, saídas de
// infiltração, manômetros, rótulo da revisão) são fixas por área; os VALORES
// textuais (hidrômetros, poços, leituras) NUNCA são inventados aqui — poços
// existentes são preservados e a lista de poços da KM-244 fica editável pelo
// Admin na configuração (o PDF é digitalização em imagem).

export interface AreaManometerSpec {
  /** sub-chave em infiltration_data / preset "infiltration.<key>" */
  key: string
  label: string
}

export interface AreaSheetStructure {
  area_name: string
  /** Rótulo da identificação de revisão impresso no topo ("REV" ou "Versão") */
  revLabel: 'REV' | 'Versão'
  exits: number
  compressors: number
  /** Manômetros da seção 2 (Infiltração), na ordem do modelo físico */
  manometers: AreaManometerSpec[]
}

export const AREA_SHEET_STRUCTURES: readonly AreaSheetStructure[] = [
  {
    area_name: 'Oficina Central',
    revLabel: 'REV',
    exits: 3,
    compressors: 2,
    manometers: [
      { key: 'bombaInfiltracao', label: 'Manômetro Bomba Infiltração' },
      { key: 'bombaGeral', label: 'Manômetro Bomba Geral' },
    ],
  },
  {
    area_name: 'Desgaseificação',
    revLabel: 'Versão',
    exits: 2,
    compressors: 2,
    manometers: [
      { key: 'bombaInfiltracao', label: 'Manômetro Bomba Infiltração' },
      { key: 'bombaGeral', label: 'Manômetro Bomba Geral' },
    ],
  },
  {
    area_name: 'KM-244',
    revLabel: 'REV',
    exits: 5,
    compressors: 3,
    manometers: [
      { key: 'filtroCarvao', label: 'Manômetro Filtro Carvão' },
      { key: 'transferenciaBioFiltro', label: 'Manômetro Transferência Bio/Filtro' },
      { key: 'bombaInfiltracao', label: 'Pressão da Bomba (Infiltração)' },
      { key: 'bombaGeral', label: 'Pressão da Bomba Geral' },
    ],
  },
]

export function findAreaStructure(areaName: string | null | undefined): AreaSheetStructure | null {
  const name = (areaName || '').trim().toLowerCase()
  if (!name) return null
  return AREA_SHEET_STRUCTURES.find((s) => s.area_name.toLowerCase() === name) ?? null
}

/**
 * Identificação da revisão no padrão visual do In-Situ:
 * "OFICINA CENTRAL — REV 02 — 01/12/2025".
 * Omitir o trecho que estiver vazio (sem nº → "ÁREA — REV"; sem data idem).
 */
export function buildAreaRevisionHeading(
  areaName: string | null | undefined,
  revNumber: string | null | undefined,
  revDate: string | null | undefined,
): string {
  const parts: string[] = [(areaName || '').trim()]
  let rev = (revNumber || '').trim()
  // Aceita tanto "03" quanto "REV 03" (Admin pode gravar em qualquer forma na
  // configuração): o rótulo "REV" é normalizado aqui — nunca duplicado.
  rev = rev.replace(/^rev\.?\s*/i, '').trim()
  if (rev) parts.push(`REV ${rev}`)
  const date = (revDate || '').trim()
  if (date) parts.push(date)
  return parts.filter(Boolean).join(' — ')
}
