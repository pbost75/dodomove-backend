// Règles d'envoi des demandes aux partenaires : tout ce qui se règle sans toucher au moteur.
//
// Deux endroits seulement décrivent qui reçoit quoi :
// - la table Partenaires d'Airtable, une ligne par partenaire (trajets, prestations, enlèvement,
//   livraison, départements, statut, date d'ouverture, demandes offertes) : un nouveau partenaire
//   ou un changement de périmètre se fait là, sans code ;
// - ce fichier, pour les règles qui lient plusieurs partenaires entre eux ou qui valent pour tous.
//
// Source des règles : kompasio/dodomove/docs/PARTENAIRES.md (« Règles d'envoi »), Notion de Marin
// relevé le 10/12/2026. Le moteur qui les applique : partner-routing.js.

module.exports = {
  // Convention, art. 2 : une demande part à trois partenaires au plus
  maxPartnersPerRequest: 3,

  // Demandes débloquées offertes à un nouveau partenaire, si sa ligne ne précise pas
  // `offertes_incluses`. Un partenaire « en test » est mis en pause quand il les a toutes utilisées.
  defaultFreeRequests: 5,

  // Rotation entre partenaires de même rang : on regarde les envois des N derniers jours
  rotationWindowDays: 30,

  // Paires de partenaires qui ne reçoivent jamais la même demande (désignés par leur `code`
  // Airtable). Quand les deux sont éligibles, `keep` dit lequel garder :
  // - 'rank' : celui que l'ordre normal place devant (offertes restantes, puis rotation) ;
  // - une fonction (profil de la demande) => code du partenaire à garder.
  exclusivePairs: [
    {
      codes: ['long-cours', 'iftl'],
      why: "IFTL confie une partie de ses envois à Long-Cours : le particulier recevrait deux devis du même exécutant",
      keep: 'rank',
    },
    {
      codes: ['long-cours', 'kargopei'],
      why: 'KargoPéi travaille avec Long-Cours ; décidé le 08/12 : KargoPéi pour le porte-à-porte, Long-Cours pour le retrait au port',
      keep: (profile) => (profile.delivery === 'home' ? 'kargopei' : 'long-cours'),
    },
  ],
};
