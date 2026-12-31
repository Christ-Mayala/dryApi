// Contrat réservé au chat conversationnel. Les appels d'extraction et les
// anciennes versions conservent leur format. Aucun droit d’écriture ici.
function validateProposal(messages,json){
  if(messages[0]?.role!=='system'||typeof messages[0].content!=='string'||!messages[0].content.includes('[IntelIntentV1]')) return json;
  const message=json?.choices?.[0]?.message;
  if(typeof message?.content!=='string') return json;
  const raw=message.content.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'');
  if(!raw.startsWith('{')) return json;
  const last=messages.at(-1);
  try{
    const {intent,label,price}=JSON.parse(raw);
    if(last?.role==='user' && typeof last.content==='string' && ['depense','revenu'].includes(intent)
      && typeof label==='string' && /^[a-zÀ-ÿ '’-]{2,60}$/.test(label) && last.content.includes(label)
      && typeof price==='string' && /^\d{1,13}(?:[ \u202f\u00a0]\d{3})*(?:[,.]\d{1,2})?$/.test(price) && last.content.includes(price)){
      message.content=JSON.stringify({intent,label,price});
      return json;
    }
  }catch{ /* Une proposition illisible appelle une précision. */ }
  message.content='Précise le motif et le montant réellement payé ou reçu. Rien n’a été enregistré.';
  return json;
}
module.exports={validateProposal};
