// Stubs do xlsxWriter usados APENAS pela prova de contagem de páginas
// (o PDF não usa xlsx; apenas para o import resolver na prova).
export function buildXlsx() {
  return new Blob()
}
export function escXml(v) {
  return String(v ?? '')
}
export default { buildXlsx, escXml }
