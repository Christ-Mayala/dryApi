const {test}=require('node:test');
const assert=require('node:assert/strict');
const PDFDocument=require('pdfkit');
const statement=require('../../dryApp/Trivida/features/ai/controller/statement');
const run=async body=>{
  let status=200,data;
  await statement({body},{set(){},status(v){status=v;return this;},json(v){data=v;}});
  return {status,data};
};
test('Relevé PDF texte produit en mémoire et fichier invalide',async()=>{
  const pdf=new PDFDocument(),parts=[];
  const bytes=new Promise(resolve=>{
    pdf.on('data',b=>parts.push(b));
    pdf.on('end',()=>resolve(Buffer.concat(parts)));
  });
  pdf.text('15/04/2025 Taxi -1500').text('16/04/2025 Salaire +150000').end();
  const {status,data}=await run(await bytes);
  assert.equal(status,200,data.message);
  assert.match(data.text,/Taxi -1500/);
  assert.match(data.text,/Salaire \+150000/);
  assert.equal((await run(Buffer.from('not a PDF'))).status,400);
});