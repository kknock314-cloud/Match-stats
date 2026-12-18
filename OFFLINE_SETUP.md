# PitchStats Pro — 100% Offline Cricket OCR Setup & Deployment Guide

## Why Local Assets Are Required
Tesseract.js requires its JavaScript runtime, Web Worker, WASM binary, and English LSTM language model (`eng.traineddata.gz`). Caching only `index.html` does **not** make OCR work offline.

This project is pre-configured to load all OCR files strictly from `./vendor/tesseract/` and precache them in `sw.js` (`pitchstats-v100-offline-cricket-ocr`).

## Option A — Mobile-Only Setup (No PC Needed, GitHub + Netlify)
1. Extract `PitchStats-Pro-OCR-v2.zip` and replace the files in your GitHub repository (keeping `.github/workflows/bundle-offline-ocr.yml`, `ocr/`, `vendor/`, `scripts/`, `tests/`, `index.html`, `sw.js`, and all existing JS/icon files).
2. Open your GitHub repository in Chrome on your phone.
3. Tap **Actions** → **Bundle 100% Offline OCR Assets** → **Run workflow**.
4. Wait ~15 seconds; GitHub automatically downloads the exact pinned Tesseract.js v5 WASM & English model files into `vendor/tesseract/` and commits them.
5. Netlify automatically deploys the updated commit.

## Option B — Terminal / Android Termux / Desktop Setup
Run from the project root:
- Linux / macOS / Android Termux: `bash scripts/download-offline-ocr-assets.sh`
- Windows PowerShell: `powershell -ExecutionPolicy Bypass -File scripts/download-offline-ocr-assets.ps1`

## Verifying 100% Offline Scanning
1. Open your deployed PitchStats Pro PWA once while online and wait 5 seconds for Service Worker `pitchstats-v100-offline-cricket-ocr` to finish caching.
2. Open any match's **🏏 Players** modal and verify the badge shows **`🟢 100% Offline Ready`**.
3. Turn on **Airplane Mode** (disable Wi-Fi and Mobile Data completely).
4. Re-open PitchStats Pro from your home screen, open **🏏 Players**, tap **📷 Scan SS (No Save)**, and scan a cricket scorecard screenshot.
5. Inspect the **OCR Completeness & Validation Report** directly below the scan bar.
