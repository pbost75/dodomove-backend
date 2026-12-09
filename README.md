# Dodomove Backend Centralisé

Backend Express centralisé pour les applications Dodomove, gérant les leads et les interactions avec Airtable et Resend.

## Description

Ce backend sert de point central pour toutes les applications frontend de Dodomove. Il gère :

- L'envoi de leads vers Airtable
- L'envoi d'emails via Resend
- La validation des données
- La génération de références uniques pour les demandes

## Points d'Entrée API

- **GET /** - Healthcheck pour Railway
- **GET /health** - Route de santé avec informations détaillées
- **GET /ping** - Simple route ping/pong
- **GET /env** - Affiche les variables d'environnement (valeurs sensibles masquées)
- **GET /test** - Route de test indépendante des variables d'environnement
- **GET /api/message** - Simple message API
- **POST /send-email** - Endpoint pour le calculateur de volume
- **POST /submit-funnel** - Endpoint pour le funnel de demande de devis

## Technologies Utilisées

- Node.js
- Express
- Airtable (stockage de données)
- Resend (emails transactionnels)
- Railway (déploiement)

## Variables d'Environnement

Les variables d'environnement suivantes sont requises:

```
NODE_ENV=development
PORT=8080
AIRTABLE_API_KEY=your_airtable_api_key
AIRTABLE_BASE_ID=your_airtable_base_id
RESEND_API_KEY=your_resend_api_key
ADMIN_EMAIL=your_admin_email
FRONTEND_URL=http://localhost:3000
```

## Installation Locale

```bash
# Cloner le dépôt
git clone https://github.com/pbost75/dodomove-backend.git
cd dodomove-backend

# Installer les dépendances
npm install

# Créer un fichier .env avec les variables requises
cp .env.example .env
# (Puis modifiez le fichier .env avec vos propres valeurs)

# Démarrer le serveur de développement
npm run dev
```

## Déploiement

Ce backend est déployé sur Railway à l'adresse https://web-production-7b738.up.railway.app/

### Réference des routes

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | / | Healthcheck pour Railway |
| GET | /health | Informations détaillées sur l'état du serveur |
| GET | /ping | Simple réponse "pong" |
| GET | /env | Variables d'environnement (masquées) |
| GET | /test | Données de test indépendantes |
| GET | /api/message | Simple message API |
| POST | /send-email | Traitement des leads du calculateur de volume |
| POST | /submit-funnel | Traitement des leads du funnel de devis | 
## Terminer plus tard et étape photos (lots 1 et 2, 09/12/2026)

Code : `drafts.js` (routes `/api/drafts`), modèle d'email `resumeDraftEmail` dans `lead-emails.js`,
tests `test/drafts.test.js`. Spec : `kompasio/dodomove/site-web/fonction-reprise/SPEC.md` (dossier du studio).

| Méthode et chemin | Rôle |
|---|---|
| `POST /api/drafts` | Crée ou met à jour le brouillon (`draftId` facultatif, `email`, `state`, `step`, `stepNumber`, `stepTotal`, `device`, champ piège `website`) et envoie le lien de reprise. 3 emails par heure et 5 par jour par adresse. |
| `GET /api/drafts/resolve?t=` | Réponses et étape (`active`), `410 expired`, `converted` (avec le lien de suivi) ou `404 unknown`. |
| `DELETE /api/drafts?t=` | « Effacer mes réponses maintenant » : la ligne est supprimée, photos comprises. |
| `POST /api/drafts/:draftId/photos` | Une photo compressée (base64, 5 Mo au plus, JPEG/PNG/WebP), envoyée en pièce jointe Airtable. `draftId` = `new` crée un brouillon sans email (7 jours). 10 photos au plus. |
| `DELETE /api/drafts/:draftId/photos/:attachmentId` | Retire une photo. |
| `POST /submit-funnel` (existant) | Reçoit `draftId` : photos recopiées dans la demande (`photos`, `nb_photos`, `fichiers_a_effacer_le`), brouillon passé à « converti » et vidé. |

Table Airtable `Brouillons` (nom modifiable par `AIRTABLE_DRAFTS_TABLE`) et champs à ajouter à la
table des demandes : voir la spec, § 4. Si la table manque, les routes répondent `503` avec un message
clair (« Cette fonction est momentanément indisponible. Vos réponses restent sur cet appareil. »),
une alerte part une fois par démarrage à `LEAD_ALERT_EMAIL`, et l'envoi de la demande n'est pas touché.

**Effacement** (`scripts/retention.js`) : brouillons expirés supprimés (30 jours, 7 sans email),
photos des brouillons convertis retirées un jour après l'envoi, photos des demandes retirées à
`fichiers_a_effacer_le` (6 mois après l'envoi). Pas planifié par défaut :

```bash
node scripts/retention.js --dry-run   # compte sans rien effacer
node scripts/retention.js             # efface
```

ou `RETENTION_SCHEDULE_ENABLED=true` sur le serveur pour un passage par jour.
