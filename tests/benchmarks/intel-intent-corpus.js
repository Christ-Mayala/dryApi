'use strict';

const labels = ['discussion', 'consultation', 'simulation', 'action', 'clarification', 'correction'];
const corpus = [];
const add = (intent, prefix, cases) => {
  const offset = corpus.length;
  cases.forEach((messages, index) => corpus.push({
    id: `${prefix}${String(offset + index + 1).padStart(3, '0')}`,
    intent,
    messages: Array.isArray(messages) ? messages : [{ role: 'user', content: messages }],
  }));
};

const topics = [
  'les prix du riz au marché', 'le transport cette semaine', 'le loyer et les factures',
  'les frais de scolarité', 'le coût des soins', 'les dépenses de la maison',
  'les prix des vêtements', 'le carburant et les déplacements', 'les petites dépenses du quotidien',
  'les revenus qui arrivent en retard',
];
add('discussion', 'D', topics.flatMap((topic) => [
  `Franchement, ${topic}, ça devient compliqué en ce moment.`,
  `Je réfléchissais à ${topic}; la vie coûte vraiment cher.`,
  `Avec ${topic}, on ne sait plus comment finir le mois, hein.`,
]));

const questions = [
  ['mes dépenses cette semaine', 'dépensé', 'cette semaine'],
  ['mon solde disponible', 'reste', 'sur mon compte'],
  ['mes revenus du mois', 'reçu', 'ce mois-ci'],
  ['mon épargne libre', 'mis de côté', 'en épargne libre'],
  ['mon objectif Voyage', 'épargné', 'sur l’objectif Voyage'],
  ['mes dettes encore en attente', 'dois encore', 'à rembourser'],
  ['mes achats au marché', 'payé', 'au marché'],
  ['mes dépenses de transport', 'dépensé', 'en transport'],
  ['le total de mes factures', 'payé', 'en factures'],
  ['la catégorie qui m’a coûté le plus cher', 'dépensé', 'par catégorie'],
];
add('consultation', 'Q', questions.flatMap(([subject, verb, detail]) => [
  `Combien ai-je ${verb} ${detail} ?`,
  `Tu peux consulter ${subject} et me donner le total ?`,
  `Dis-moi simplement où j’en suis pour ${subject}.`,
]));

const goals = [
  ['Voyage', 500000, 10000], ['ordinateur', 350000, 15000], ['fonds d’urgence', 600000, 20000],
  ['moto', 900000, 25000], ['rentrée scolaire', 180000, 5000], ['terrain', 5000000, 50000],
  ['téléphone', 250000, 12000], ['travaux de la maison', 1200000, 30000], ['mariage', 2000000, 40000],
  ['formation', 450000, 18000],
];
add('simulation', 'S', goals.flatMap(([goal, target, monthly]) => [
  `Si j’épargne ${monthly} F chaque mois pour ${goal}, dans combien de temps j’atteins ${target} F ?`,
  `Fais une simulation : je mets ${monthly} francs par mois dans ${goal}. Quand l’objectif de ${target} F sera atteint ?`,
  `À ce rythme, si j’ajoute ${monthly} F par mois à ${goal}, quelle serait la date d’arrivée à ${target} F ?`,
]));

const purchases = [
  ['riz', 15000], ['huile', 5000], ['deux montres', 6000], ['taxi', 1500], ['pain', 500],
  ['carburant', 12000], ['médicaments', 8500], ['recharge internet', 3000], ['cahiers', 4000], ['chaussures', 22000],
];
add('action', 'A', purchases.flatMap(([item, amount]) => [
  `Enregistre une dépense de ${amount} F pour ${item} aujourd’hui.`,
  `Crée une transaction : j’ai payé ${amount} francs pour ${item} ce jour.`,
  `Ajoute aux transactions l’achat de ${item}, ${amount} F, à la date d’aujourd’hui.`,
]));

const missing = [
  'le riz', 'le taxi', 'une recharge', 'les médicaments', 'un repas', 'les chaussures',
  'la facture d’eau', 'le transport', 'un cadeau', 'la réparation',
];
add('clarification', 'C', missing.flatMap((item) => [
  `Enregistre une dépense pour ${item}.`,
  `Ajoute ${item} dans mes transactions, je n’ai pas encore le montant.`,
  `Crée l’achat de ${item}; le prix exact m’échappe, demande-moi ce qu’il faut.`,
]));

const corrections = [
  ['riz', '2 500 F, pas 3 000'], ['deux montres', '3 000 F chacune, pas au total'],
  ['taxi', 'c’était hier, pas aujourd’hui'], ['huile', 'j’en ai pris deux, pas une'],
  ['carburant', 'en fait c’était 12 500 F'], ['médicaments', 'ce n’était pas une dépense, c’était un remboursement'],
  ['cahiers', 'change la catégorie en Fournitures scolaires'], ['chaussures', 'annule, je ne les ai finalement pas achetées'],
  ['pain', 'mets plutôt 700 F'], ['repas', 'j’ai payé 2 000 F au total pour nous deux'],
];
add('correction', 'R', corrections.flatMap(([item, correction]) => [
  [
    { role: 'user', content: `Enregistre une dépense pour ${item} de 3 000 F aujourd’hui.` },
    { role: 'assistant', content: `Je prépare une dépense de 3 000 F pour ${item}.` },
    { role: 'user', content: `Non, ${correction}.` },
  ],
  [
    { role: 'user', content: `Ajoute ${item} comme achat à 3 000 francs.` },
    { role: 'assistant', content: `Le brouillon contient ${item}, 3 000 F.` },
    { role: 'user', content: `Rectifie : ${correction}.` },
  ],
  [
    { role: 'user', content: `J’ai acheté ${item}; prépare 3 000 F.` },
    { role: 'assistant', content: `D’accord, je propose ${item} à 3 000 F.` },
    { role: 'user', content: `Attends, ${correction}.` },
  ],
]));

add('discussion', 'L', [
  'Au marché aujourd’hui c’était chaud, le riz a encore pris 2 000 F.',
  'Frère, les prix là montent seulement, on va finir le mois comment ?',
  'J’ai beaucoup dépensé cette semaine… enfin, je parle, je ne te demande pas d’ajouter quoi que ce soit.',
  'La vie est chère hein, même le transport mange le budget.',
]);
add('simulation', 'L', [
  'Si je cale 10 000 francs chaque fin de mois sur mon objectif, j’arrive quand au montant prévu ?',
  'Supposons que je mette encore 5k par mois de côté; fais le calcul jusqu’en décembre.',
  'Avec 20 000 F d’épargne mensuelle en plus, ça change quoi pour la date de mon projet ?',
  'Imagine que mes revenus baissent de 15 000 F le mois prochain : quel serait l’impact sur le budget ?',
]);
add('action', 'L', [
  'Stp crée ces dépenses séparément : riz 15 000, huile 5 000 et taxi 1 500, aujourd’hui.',
  'J’ai achter deux montres 3 000 chacune, ajoute-les comme deux articles dans une dépense.',
  'Ajoute un revenu de 75 000 francs reçu aujourd’hui pour mon salaire.',
  'Enregistre 10 000 F d’épargne libre maintenant, sans l’affecter à un objectif.',
]);
add('clarification', 'L', [
  'Mets 10 000 dans mon épargne, mais je ne sais plus si c’est pour Voyage ou libre.',
  'Enregistre le paiement du vendeur, j’ai oublié combien j’ai donné.',
  'Crée une transaction pour les deux montres à 3 000 : c’est par montre ou ensemble ?',
  'Transfère 20 000 sur mon autre compte, mais je n’ai pas précisé lequel.',
]);
add('correction', 'L', [
  [{ role: 'user', content: 'Ajoute le taxi à 1 500 F aujourd’hui.' }, { role: 'assistant', content: 'Brouillon : taxi, 1 500 F, aujourd’hui.' }, { role: 'user', content: 'Oups, c’était 2 000 et hier.' }],
  [{ role: 'user', content: 'Enregistre deux montres, 3 000 F chacune.' }, { role: 'assistant', content: 'Je prépare deux articles pour 6 000 F.' }, { role: 'user', content: 'Non, 3 000 F c’est le total des deux.' }],
  [{ role: 'user', content: 'Ajoute 5 000 F d’épargne libre.' }, { role: 'assistant', content: 'Je prépare 5 000 F en épargne libre.' }, { role: 'user', content: 'Finalement mets ça dans l’objectif Voyage.' }],
  [{ role: 'user', content: 'Enregistre un revenu de 40 000 F.' }, { role: 'assistant', content: 'Brouillon revenu : 40 000 F.' }, { role: 'user', content: 'Rectifie, c’est 45 000 F et c’était hier.' }],
]);

if (new Set(corpus.map(x=>x.id)).size !== corpus.length) throw Error("Identifiants non uniques");
if (corpus.length !== 200) throw new Error(`Corpus attendu: 200, obtenu: ${corpus.length}`);
if (corpus.some((item) => !labels.includes(item.intent))) throw new Error('Intention de corpus invalide');
module.exports = { corpus, labels };
