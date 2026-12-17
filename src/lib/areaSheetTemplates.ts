// Fonte de verdade (frontend) das estruturas das três áreas da Planilha
// Diária de Campo, digitalizadas dos modelos físicos (WhatsApp Scan
// 2026-12-17 — 3 PDFs em src/assets/).
//
// A MESMA estrutura (mesmas chaves) é persistida em area_configs.preset_fields
// pela migração 0053 (o JSVM não pode importar TypeScript; o JSON lá é
// duplicado de propósito — mantenha os dois lados iguais).
//
// Regras:
// - O Técnico NÃO cria/edita áreas: só seleciona uma área cadastrada e o
//   sistema carrega esta estrutura (wells, exits, gauges, compressores,
//   revisão) do snapshot da área.
// - A revisão é POR ÁREA e aparece no topo da Planilha de Campo, no mesmo
//   padrão visual do parâmetro de In-Situ ("OFICINA CENTRAL — REV").
// - Planilhas antigas (legacy) guardam o snapshot de quando foram criadas e
//   NUNCA são sobrescritas por estes padrões.

export interface AreaSheetStructure {
  area_name: string
  /** Rótulo de identificação no topo da planilha (ex.: "REV" ou "Versão") */
  revision_label: string
  /** Número da revisão conforme o modelo físico */
  revision_number: string
  /** Data da revisão (DD/MM/AAAA) conforme o modelo físico */
  revision_date: string
  /** Poços listados na seção 1 (Extração/Volume Bombeado) */
  wells: string[]
  /** Saídas de infiltração da seção 2 (ex.: Saída 01..05) */
  infiltration_exits: string[]
  /** Manômetros/pressões extras da seção 2 */
  gauges: string[]
  /** Quantidade de compressores da seção 4 */
  compressor_count: number
  contract_number: string
  description: string
}

export const AREA_SHEET_STRUCTURES: readonly AreaSheetStructure[] = [
  {
    area_name: 'OFICINA CENTRAL',
    revision_label: 'REV',
    revision_number: 'REV 02',
    revision_date: '01/12/2026',
    wells: ['OF-01', 'OF-02', 'OF-03'],
    infiltration_exits: ['Saída 01', 'Saída 02', 'Saída 03'],
    gauges: ['Manômetro Bomba Infiltração', 'Manômetro Bomba Geral'],
    compressor_count: 2,
    contract_number: 'CT-006/2026',
    description:
      'Área da Oficina Central — rev 02 (modelo físico de 12/2026): Geral + Saídas 01–03 + manômetros da bomba de infiltração e da bomba geral, 2 compressores.',
  },
  {
    area_name: 'DESGASEIFICAÇÃO',
    revision_label: 'Versão',
    revision_number: 'Versão 02',
    revision_date: '01/12/2026',
    wells: ['DG-01', 'DG-02'],
    infiltration_exits: ['Saída 01', 'Saída 02'],
    gauges: ['Manômetro Bomba Infiltração', 'Manômetro Bomba Geral'],
    compressor_count: 2,
    contract_number: 'CT-007/2026',
    description:
      'Área da Desgaseificação — versão 02 (modelo físico de 12/2026): Geral + Saídas 01–02 + manômetros da bomba de infiltração e da bomba geral, 2 compressores.',
  },
  {
    area_name: 'KM-244',
    revision_label: 'REV',
    revision_number: 'REV 03',
    revision_date: '01/12/2026',
    wells: ['KM-244-A', 'KM-244-B', 'KM-244-C', 'KM-244-D'],
    infiltration_exits: ['Saída 01', 'Saída 02', 'Saída 03', 'Saída 04', 'Saída 05'],
    gauges: [
      'Manômetro Filtro Carvão',
      'Manômetro Transferência Bio/Filtro',
      'Pressão da Bomba (Infiltração)',
      'Pressão da Bomba Geral',
    ],
    compressor_count: 3,
    contract_number: 'CT-008/2026',
    description:
      'Área do KM-244 — rev 03 (modelo físico de 12/2026): Geral + Saídas 01–05 + manômetro do filtro de carvão, da transferência bio/filtro e pressões das bombas, 3 compressores.',
  },
]

export function findAreaStructure(areaName: string | null | undefined): AreaSheetStructure | null {
  if (!areaName) return null
  const norm = areaName.trim().toLowerCase()
  return (
    AREA_SHEET_STRUCTURES.find((s) => s.area_name.toLowerCase() === norm) ??
    AREA_SHEET_STRUCTURES.find((s) => norm.includes(s.area_name.toLowerCase())) ??
    null
  )
}

/**
 * Rótulo de revisão exibido no TOPO da Planilha de Campo, no padrão do
 * parâmetro de In-Situ: "OFICINA CENTRAL — REV 02 · 01/12/2026".
 * Lê primeiro do snapshot da planilha (config salva da área; nunca de
 * hardcoded quando o Admin editou a área), e cai para a estrutura padrão.
 */
export function buildAreaRevisionHeading(
  areaName: string | null | undefined,
  preset: Record<string, unknown> | null | undefined,
): string {
  const structure = findAreaStructure(areaName)
  const base = (areaName || structure?.area_name || '').trim()
  if (!base) return ''
  const label = String(preset?.revision_label ?? structure?.revision_label ?? 'REV').trim()
  const number = String(preset?.revision_number ?? '').trim() || structure?.revision_number || ''
  const date = String(preset?.revision_date ?? '').trim() || structure?.revision_date || ''
  const parts: string[] = []
  if (number)
    parts.push(
      `${label === 'Versão' ? 'Versão' : 'REV'} ${number.replace(/^(REV|Versão)\s*/i, '')}`,
    )
  if (date) parts.push(date)
  return parts.length ? `${base.toUpperCase()} — ${parts.join(' · ')}` : base.toUpperCase()
}
