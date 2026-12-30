# Handwriting to Excel and Word

Accurate handwriting reader that preserves **every line, word, spelling, Hindi matra, comma (`,`), and repeated word**, with compulsory **A4 Excel (`.xlsx`)** and **A4 Word (`.docx`)** folder display and downloads.

## Deploying via GitHub & Netlify

This project includes `netlify.toml` and serverless functions under `netlify/functions/` (`ocr.ts`, `refine.ts`, `health.ts`) sharing the exact same OCR engine (`lib/ocrService.ts`).

1. Push this repository to GitHub and connect it to Netlify.
2. Netlify automatically uses `netlify.toml` (`npm run build`, publish `dist`, functions `netlify/functions`).
3. In **Netlify → Site configuration → Environment variables**, add:
   - `GEMINI_API_KEY` = your Gemini API key
4. Trigger a **redeploy** so the environment variable takes effect. Accurate Gemini vision OCR, line/word/comma counts, and A4 Excel/Word exports will then work identically to the preview.
