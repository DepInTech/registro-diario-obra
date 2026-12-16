/**
 * Logo oficial do Grupo EPA como data URI — ÚNICA FONTE da logo para o
 * frontend (gerador local do PDF em src/pages/Rdos.tsx).
 *
 * Mecanismo BUILD-TIME: o Vite embute o PNG oficial
 * src/assets/logo-epa-e1bdb.png (anexo oficial validado pelo usuário) no
 * bundle como data URI base64 real, assinatura iVBORw0KGgo — nenhum fetch
 * de rede no momento da exportação do PDF (popup about:blank não resolve
 * URLs relativas; fetch em runtime era a causa raiz da logo quebrada).
 *
 * Para os BYTES LITERAIS no slot EPB do hook do servidor
 * (pocketbase/hooks/export_rdo_pdf.js), rodar fora do agente de build:
 *   node scripts/generateLogoDataUri.mjs
 *
 * Este é o único módulo de logo aprovado: os antigos epaLogoBase64.ts
 * (src/assets/ e src/components/) carregam dados corrompidos e não devem ser
 * usados em código novo.
 */
import logoDataUri from '@/assets/logo-epa-e1bdb.png?inline'

export default logoDataUri
