# Pinyin Lens

Point your phone camera at Chinese text (menus, signs) and see the pinyin and English painted right over it, or as a list that pairs each dish with its price.

- **Offline**: text reading, pinyin, and dictionary all run on the phone. After the first load, scanning uses no data.
- **Real translation**: sentences and signs go through an on-device neural translator (Mozilla's Firefox Translations model); dish names come from a curated menu list.
- **Toggles**: Pinyin and English switch on and off independently.
- **Photo view**: pinch to zoom, double-tap to zoom, tap a line for a word-by-word breakdown, hold "Hold for original" to see the real text.
- **List view**: organized readout, dish + price on one row.
- **Say it / Show this**: tap a line, then 🔊 to hear it in Mandarin, or "Show this" to fill the screen with big characters for a server or driver.
- **Saved scans**: the book button (top right of the camera) keeps your last 12 scans, so you can look at a menu again without rescanning.
- **Phrasebook**: built-in phrases for eating out (not spicy, vegetarian, allergies, the bill) and getting around. Works offline.

## Setup before a trip
1. On Wi-Fi, open https://sdkabel.github.io/pinyin-lens/ on your phone.
2. Wait for the "Ready · works offline" badge.
3. Add it to your Home Screen (iPhone: Share → Add to Home Screen). Launch it from there once.

## Credits
- Text detection/recognition: PaddleOCR PP-OCRv6 tiny (Apache 2.0), ONNX exports from snowfluke/ppu-paddle-ocr-models, run with ONNX Runtime Web (MIT).
- Dictionary: CC-CEDICT (CC BY-SA 4.0), https://www.mdbg.net/chinese/dictionary?page=cc-cedict
- Pinyin: pinyin-pro (MIT).
- Sentence translation: Mozilla Firefox Translations zh→en model and Bergamot translator engine (MPL 2.0), https://github.com/mozilla/translations
