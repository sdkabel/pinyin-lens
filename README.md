# Pinyin Lens

Point your phone camera at Chinese text (menus, signs) and see the pinyin and English painted right over it, or as a list that pairs each dish with its price.

- **Offline**: text reading, pinyin, and dictionary all run on the phone. After the first load, scanning uses no data.
- **Toggles**: Pinyin and English switch on and off independently.
- **Photo view**: pinch to zoom, double-tap to zoom, tap a line for a word-by-word breakdown, hold "Hold for original" to see the real text.
- **List view**: organized readout, dish + price on one row.

## Setup before a trip
1. On Wi-Fi, open https://sdkabel.github.io/pinyin-lens/ on your phone.
2. Wait for the "Ready · works offline" badge.
3. Add it to your Home Screen (iPhone: Share → Add to Home Screen). Launch it from there once.

## Credits
- Text detection/recognition: PaddleOCR PP-OCRv6 tiny (Apache 2.0), ONNX exports from snowfluke/ppu-paddle-ocr-models, run with ONNX Runtime Web (MIT).
- Dictionary: CC-CEDICT (CC BY-SA 4.0), https://www.mdbg.net/chinese/dictionary?page=cc-cedict
- Pinyin: pinyin-pro (MIT).
