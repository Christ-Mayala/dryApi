const {validateProposal}=require('../../dryApp/Trivida/features/ai/controller/conversation');
const test=require('node:test');
const assert=require('node:assert/strict');
const reply=(value,marker='[IntelIntentV1]')=>validateProposal([{role:'system',content:marker},{role:'user',content:'garage 3000'}],{choices:[{message:{content:value}}]}).choices[0].message.content;
test('Le modèle ne peut pas transmettre de confirmation',()=>{
 const item={intent:'depense',label:'garage',price:'3000'};
 assert.deepEqual(JSON.parse(reply(JSON.stringify({...item,confirmed:true}))),item);
 for(const change of [{price:'5000'},{label:'taxi'},{intent:'delete'}])assert.match(reply(JSON.stringify({...item,...change})),/Précise/);
});
test('Conversation libre et anciens clients préservés',()=>{
 assert.equal(reply('Bonjour'),'Bonjour');
 assert.equal(reply('{}','local'),'{}');
});
