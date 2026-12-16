/**
 * Logo oficial do Grupo EPA como data URI gerado em BUILD TIME.
 *
 * O sufixo `?inline` do Vite embute o PNG no bundle como data URI base64 —
 * nenhum fetch de rede no momento da exportação do PDF local (gerador local
 * dos RDOs antigos nº 1-3, cujo id provisório devolve 404 no servidor).
 * Mesmo mecanismo já usado pelo hook export_rdo_pdf.js no servidor.
 *
 * Este é o único módulo de logo aprovado: o antigo epaLogoBase64.ts
 * (src/assets/ e src/components/) carrega dados corrompidos e não deve ser
 * usado em código novo.
 */
import logoDataUri from '@/assets/logo-epa-69a19.png?inline'

export default logoDataUri
