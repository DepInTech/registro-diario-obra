/// <reference path="../pb_data/types.d.ts" />

// Migração 0056 — grava os BYTES REAIS (base64) das imagens aéreas FIXAS por
// localidade do RDO em system_settings (o mesmo padrão da migração 0050 da
// logo):
//
//   key = epa_aerial_sao_luis_png_base64      ← src/assets/sao-luis-15679.png
//   key = epa_aerial_alto_alegre_png_base64   ← src/assets/km-244-754ef.png
//
// O hook export_rdo_pdf lê esses bytes para montar o data URI da Figura 01
// (Mapa de localização da área de interesse). Sem eles, $os.readFile falha no
// servidor deployado (a árvore de código não existe lá) e a figura saía
// silenciosamente OMITIDA do PDF — a causa raiz do desaparecimento da imagem
// aérea na exportação/impressão. O cliente (Rdos.tsx) também completa o
// marcador __EPA_AERIAL_PENDING__ com o data URI embutido no bundle — esta
// migração garante que o PRÓPRIO servidor já emita o PDF completo.
//
// Idempotente: upsert por key; re-executar atualiza o valor.
// O base64 vem de módulos gerados (scripts/generateAerialDataUri.mjs →
// src/lib/aerialSaoLuisBytes.mjs / src/lib/aerialKm244Bytes.mjs); enquanto
// eles não rodarem, os módulos exportam string vazia e nada é gravado — o
// hook segue com o marcador __EPA_AERIAL_PENDING__ (o cliente completa).
var __SAO_LUIS_MODULE = null /* __EPB_MODULE_SLOT__ */
var __KM244_MODULE = null /* __EPB_MODULE_SLOT__ */
migrate(
  (app) => {
    const pairs = [
      {
        key: 'epa_aerial_sao_luis_png_base64',
        label: 'São Luís',
        mod: __SAO_LUIS_MODULE,
        desc: 'Bytes base64 da imagem aérea FIXA da localidade São Luís (uso interno do hook export_rdo_pdf)',
      },
      {
        key: 'epa_aerial_alto_alegre_png_base64',
        label: 'Alto Alegre do Pindaré',
        mod: __KM244_MODULE,
        desc: 'Bytes base64 da imagem aérea FIXA da localidade Alto Alegre do Pindaré — KM 244 (uso interno do hook export_rdo_pdf)',
      },
    ]

    let settingsCol
    try {
      settingsCol = app.findCollectionByNameOrId('system_settings')
    } catch (_) {
      return
    }

    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[i]
      const b64 = String((p.mod && p.mod.aerialPngBase64) || '')
      if (!b64 || b64.indexOf('PLACEHOLDER') !== -1 || b64.indexOf('iVBORw0KGgo') !== 0) {
        console.log(
          '[0056] base64 da imagem aérea (' + p.label + ') ainda indisponível — nada gravado',
        )
        continue
      }
      let settingRec
      try {
        settingRec = app.findFirstRecordByData('system_settings', 'key', p.key)
      } catch (_) {
        settingRec = new Record(settingsCol)
        settingRec.set('key', p.key)
        settingRec.set('description', p.desc)
      }
      settingRec.set('value', b64)
      app.save(settingRec)
      console.log('[0056] system_settings.' + p.key + ' gravado (' + b64.length + ' caracteres)')
    }
  },
  (app) => {
    const keys = ['epa_aerial_sao_luis_png_base64', 'epa_aerial_alto_alegre_png_base64']
    for (let i = 0; i < keys.length; i++) {
      try {
        const rec = app.findFirstRecordByData('system_settings', 'key', keys[i])
        app.delete(rec)
      } catch (_) {}
    }
  },
)
