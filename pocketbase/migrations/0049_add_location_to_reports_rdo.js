/// <reference path="../pb_data/types.d.ts" />
// 0049: adiciona o campo location (text) à coleção reports_rdo.
// O RDO agora tem dropdown de Local próprio ("São Luís" / "Alto Alegre do Pindaré");
// antes a localidade vinha apenas do projeto pai.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('reports_rdo')
    if (!col.fields.getByName('location')) {
      col.fields.add(new TextField({ name: 'location', required: false, max: 0 }))
    }
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('reports_rdo')
    const field = col.fields.getByName('location')
    if (field) {
      col.fields.removeByName('location')
      app.save(col)
    }
  },
)
