# Handwriting Converter

Fast handwriting reader that preserves **every line, word, spelling, comma (`,`), and repeated word**, with A4-sized **Excel (`.xlsx`)** and **Word (`.docx`)** display and download.

## Deploying via GitHub & Netlify

This project includes `netlify.toml` and serverless functions under `netlify/functions/` (`ocr.ts`, `refine.ts`, `health.ts`) sharing the exact same OCR engine (`lib/ocrService.ts`) used in development.

1. Push this repository to GitHub and connect it to Netlify.
2. Netlify will automatically read `netlify.toml` (`npm run build`, publish `dist`, functions `netlify/functions`).
3. In **Netlify → Site configuration → Environment variables**, add:
   - `GEMINI_API_KEY` = your Gemini API key
4. Trigger a redeploy. `/api/ocr`, `/api/refine`, line/word/comma counts, and A4 Excel/Word exports will work identically to the preview.
