# Deploiement Render de l'API DRY (Fayl)

Ce guide explique comment deployer l'API pour la conversion PDF -> Word.
La conversion Office -> PDF se fait maintenant dans le navigateur.

## Fichiers concernes
- `Dockerfile.render` : image Docker basee sur `node:20-bookworm-slim`
  avec `apt-get install libreoffice fonts-dejavu fonts-liberation`,
  puis `pip3 install pdf2docx yt-dlp`.
- `dryApp/Fayl/features/office/services/office.service.js` : detection de
  `soffice` (chemins Debian ajoutes) et de `pdf2docx`.
- `render.yaml` : service Render en mode Docker.

## Etapes dans Render
1. Pousser les changements sur la branche `main` de `dryApi`.
2. Dans le dashboard Render, ouvrir le service `dryapi`.
3. Si le service etait en runtime Node :
   - soit supprimer et recreer le service en choisissant "Docker",
   - soit changer le runtime en Docker et indiquer `Dockerfile.render`
     comme fichier Docker (Dockerfile Path).
4. Verifier que le plan est au moins "Standard" (l'image avec LibreOffice
   est lourde, ~1 Go ; le plan gratuit peut manquer de memoire/temps).
5. Garder les variables d'environnement deja configurees
   (`NODE_ENV`, `SERVER_URL`, `ALLOWED_ORIGINS`, `CORS_ORIGINS`, etc.).
   `SOFICE_PATH` et `YTDLP_BIN` sont definis dans le Dockerfile.
6. Lancer un deploiement manuel ("Manual Deploy" -> "Deploy latest commit").
7. Attendre la fin du build (plusieurs minutes la premiere fois).

## Verification
- Ouvrir `https://dryapi.onrender.com/api/v1/fayl/etat` (ou le chemin etat
  correspondant).
- La reponse doit contenir :
  `"capacites": { "officeVersPdf": false, "pdfVersWord": true }`
  (Office -> PDF se fait maintenant dans le navigateur, donc le serveur
  ne convertit plus Office -> PDF ; seul PDF -> Word reste cote serveur).
- Sur `https://mon-fayl.netlify.app`, la page "Documents Office" propose la
  conversion Office -> PDF dans le navigateur (aucun message LibreOffice).

## Notes
- La detection est mise en cache au premier appel. Apres un redemarrage,
  le premier appel a `/etat` declenche la detection.
- LibreOffice tourne en mode headless (`--headless`), sans interface.
- Si la conversion echoue, verifier les logs Render (timeout 120 s).
