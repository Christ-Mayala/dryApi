// Contrôle inter-dépôts quand les trois projets sont disponibles côte à côte.
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const assert=require('node:assert/strict');
const paths=['trivida-v2/src/utils/intelBatch.js','trivida-web/src/lib/intelBatch.mjs'].map(p=>path.resolve(__dirname,'../../..',p));
test('Même moteur de conversation sur le web et le mobile',{skip:!paths.every(p=>fs.existsSync(p))},()=>{
  const [mobile,web]=paths.map(p=>fs.readFileSync(p,'utf8').replace(/\r/g,'').match(/\/\/ Routage commun Intel\.[\s\S]*?\/\/ Fin routage Intel\./)?.[0]);
  assert.ok(mobile);
  assert.equal(web,mobile);
});
