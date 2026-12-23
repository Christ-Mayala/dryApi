# Guide d'utilisation FreeLLM

## 1. Lancer MongoDB
- Soit en local : installe MongoDB Community et lance-le
- Soit en cloud : crée un cluster sur MongoDB Atlas et mettez la connection string dans config/database.js

## 2. Lancer le serveur dryApi
```bash
cd d:\Alvine\dryApi
npm start
```

## 3. Les endpoints FreeLLM disponibles
Les routes sont sur `/v1` (proxy OpenAI) et `/api` (routes applicatives)

- GET `/v1/models` → Liste des modèles
- POST `/v1/chat/completions` → Appel OpenAI-compatible
- GET/POST `/api/keys` → Gestion des clés API
- GET/PUT `/api/fallback` → Configuration de la chaîne de secours
- GET `/api/analytics/...` → Analytics

## 4. Adapter le frontend (freellmapi/client)
Mettez à jour le fichier `d:\Alvine\freellmapi\client\src\lib\api.ts` pour pointer vers :
`http://localhost:5000`
