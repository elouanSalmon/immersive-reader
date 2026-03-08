# Immersive Reader

Application web de lecture immersive qui transforme automatiquement un livre en audio et synchronise la lecture mot-a-mot (effet karaoke).

## Objectifs couverts

- Import multi-format: `epub`, `pdf`, `txt`, `md`, `html`, `xhtml`
- Extraction de texte automatique
- Lecture audio via Web Speech API
- Lecture audio locale open-source (Piper) en option
- Synchronisation du mot en cours (`boundary`) avec fallback temporel
- Interface responsive mobile/tablette/desktop
- Theme `light`/`dark`/`system`
- Sauvegarde locale des preferences et de la position de lecture

## Stack

- Frontend: React + TypeScript + Vite
- API locale TTS: Express + Piper
- Parsing EPUB: `jszip` + `fast-xml-parser`
- Parsing PDF: `pdfjs-dist`
- Audio: API native `speechSynthesis`

## Demarrage

```bash
npm install
npm run setup:local-tts
npm run dev:all
```

Si tu veux seulement l'UI:

```bash
npm run dev
```

Build production:

```bash
npm run build
npm run preview
```

## Notes de fiabilite

- Le mode `Browser` fonctionne sans backend.
- Le mode `Local AI (Piper)` demande `npm run setup:local-tts` puis `npm run dev:all`.
- Le niveau de qualite audio du mode `Browser` depend des voix systeme disponibles sur chaque appareil.
- La synchro est tres precise sur les navigateurs qui emettent `onboundary`; sinon un fallback temporel garantit une lecture continue.

## Prochaines evolutions recommandees

1. Export audio MP3 (TTS serveur haute qualite)
2. OCR pour PDF scannes sans couche texte
3. Mode bibliotheque multi-livres + annotations
4. Web app installee (PWA offline complet)
5. Synchronisation cloud multi-appareils
