// Stubs mínimos usados apenas pela prova (buildXlsx/escXml do xlsxWriter).
export function buildXlsx() {
  return new Blob()
}
export function escXml(v) {
  return String(v ?? '')
}
export default { buildXlsx, escXml }
