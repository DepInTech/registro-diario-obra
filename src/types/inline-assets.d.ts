// Declaração de módulo para imports com sufixo ?inline do Vite:
// o build gera um data URI (base64) em tempo de build em vez de uma URL de asset.
declare module '*?inline' {
  const src: string
  export default src
}
