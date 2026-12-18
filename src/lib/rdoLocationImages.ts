/**
 * Imagens aéreas FIXAS por localidade do RDO — ÚNICA FONTE para a tela
 * (src/pages/Rdos.tsx) e para o gerador local de PDF do RDO.
 *
 * Mecanismo BUILD-TIME: o Vite embute cada PNG oficial no bundle como data URI
 * base64 real (?inline) — nenhuma URL externa, nenhum caminho relativo: o
 * popup de impressão (about:blank) e a exportação em campo/offline não
 * dependem de rede.
 *
 * Localidade → imagem (anexos oficiais fornecidos pelo Grupo EPA):
 *   - São Luís               → src/assets/sao-luis-15679.png
 *   - Alto Alegre do Pindaré → src/assets/km-244-754ef.png
 *
 * As imagens são FIXAS e gerenciadas pelo sistema: o técnico não anexa nem
 * exclui — trocar o local troca a imagem automaticamente. Fotos reais de
 * campo (report.photos / fieldPhoto anexado pelo técnico) permanecem
 * totalmente independentes.
 */
import saoLuisAerial from '@/assets/sao-luis-15679.png?inline'
import km244Aerial from '@/assets/km-244-754ef.png?inline'

/** Data URI da imagem aérea FIXA de São Luís (Sistema EPA). */
export const SAO_LUIS_AERIAL_DATA_URI: string = saoLuisAerial

/** Data URI da imagem aérea FIXA do KM 244 — Alto Alegre do Pindaré. */
export const ALTO_ALEGRE_AERIAL_DATA_URI: string = km244Aerial

/** Nome oficial de exibição de cada localidade da imagem aérea. */
export const AERIAL_IMAGE_LOCATION_LABELS = {
  saoLuis: 'São Luís',
  altoAlegre: 'Alto Alegre do Pindaré',
} as const

/**
 * Legenda oficial do modelo EPA para a Figura 01 (Mapa de localização da área
 * de interesse) por localidade.
 */
export const AERIAL_IMAGE_CAPTIONS: Record<string, string> = {
  'São Luís': 'Figura 01 – Mapa de localização da área de interesse – São Luís.',
  'Alto Alegre do Pindaré':
    'Figura 01 – Mapa de localização da área de interesse – KM 244, Alto Alegre do Pindaré.',
}

/** Legenda padrão quando o local não tem imagem aérea mapeada. */
export const DEFAULT_AERIAL_CAPTION = 'Figura 01 – Mapa de localização da área de interesse.'

/**
 * Devolve a data URI da imagem aérea FIXA da localidade informada
 * (aceita variações — "São Luís/MA", "ALTO ALEGRE", etc. — normalizadas como
 * no dropdown do RDO) ou '' quando a localidade não tem imagem mapeada.
 */
export function aerialImageForLocation(rawLocation?: string | null): string {
  const v = String(rawLocation || '').trim()
  if (!v) return ''
  if (/^s[ãa]o\s+lu[íi]s/i.test(v)) return SAO_LUIS_AERIAL_DATA_URI
  if (/^alto\s+alegre/i.test(v)) return ALTO_ALEGRE_AERIAL_DATA_URI
  return ''
}

/**
 * Devolve a legenda oficial da imagem aérea da localidade ou a legenda
 * neutra do modelo oficial.
 */
export function aerialCaptionForLocation(rawLocation?: string | null): string {
  const v = String(rawLocation || '').trim()
  if (!v) return DEFAULT_AERIAL_CAPTION
  if (/^s[ãa]o\s+lu[íi]s/i.test(v)) return AERIAL_IMAGE_CAPTIONS['São Luís']
  if (/^alto\s+alegre/i.test(v)) return AERIAL_IMAGE_CAPTIONS['Alto Alegre do Pindaré']
  return DEFAULT_AERIAL_CAPTION
}
