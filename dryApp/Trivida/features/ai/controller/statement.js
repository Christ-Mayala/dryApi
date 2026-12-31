// Extraction de texte uniquement. Aucune persistance ni transmission au modèle.
module.exports = async function statement(req,res) {
  res.set('Cache-Control','no-store');
  const bytes=req.body;
  if(!Buffer.isBuffer(bytes)||bytes.length>4*1024*1024||bytes.subarray(0,5).toString()!=='%PDF-')
    return res.status(400).json({message:'PDF invalide ou supérieur à 4 Mo.'});
  let pdf;
  try {
    const {PDFParse}=require('pdf-parse');
    pdf=new PDFParse({data:new Uint8Array(bytes),isEvalSupported:false,stopAtErrors:true});
    const info=await pdf.getInfo();
    if(info.total>12) return res.status(413).json({message:'Sélectionne 12 pages au maximum.'});
    const result=await pdf.getText({pageJoiner:'\n'});
    const text=result.pages.map(p=>p.text).join('\n').trim();
    if(!text || text.length>30000) return res.status(422).json({message:'Choisis un extrait plus court ou importe les pages scannées comme photos.'});
    return res.json({text});
  } catch {
    return res.status(422).json({message:'Impossible de lire ce PDF. Vérifie qu’il contient du texte et n’est pas verrouillé.'});
  } finally { if(pdf) await pdf.destroy().catch(()=>{}); }
};
