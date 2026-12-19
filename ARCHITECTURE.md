# Cricbuzz Screenshot OCR Engine — Visual Reverse Engineering & Architecture

## Pixel-Calibrated Cricbuzz Viewport Anatomy (9 Screenshots Analyzed)

- **App Chrome (`normalizedY: 0.000 - 0.145`):** Masked out automatically.
- **Floating `"Move to top"` Pill Overlay (`normalizedX: 0.35 - 0.65, normalizedY: 0.15 - 0.20`):** Detected by luminance drop vs flanking banner and ignored.
- **Batting Columns:** `player [0.015–0.468]`, `runs [0.468–0.570]`, `balls [0.570–0.662]`, `fours [0.662–0.738]`, `sixes [0.738–0.812]`, `strikeRate [0.812–0.935]` (chevron excluded at `x >= 0.935`).
- **Bowling Columns:** `player [0.015–0.470]`, `overs [0.470–0.575]`, `maidens [0.575–0.665]`, `runs [0.665–0.762]`, `wickets [0.762–0.845]`, `economy [0.845–0.944]` (chevron excluded at `x >= 0.944`).
- **Fall of Wickets Columns:** `player [0.015–0.580]`, `score [0.580–0.805]`, `over [0.805–0.965]`.
- **Chromatic Cues:** Player link sky-blue (`H ∈ [190°, 232°]`) + green substitute arrow (`H ∈ [115°, 172°]`) suppressed prior to OCR while setting `isSubstitute: true`.
- **Dual-Backend CV (`cv-backend.js`):** Mobile-RAM-friendly pure-JS TypedArray CV backend (~10–15 MB peak RAM) with optional OpenCV.js WASM adapter (`cvBackend: 'opencv'`).
