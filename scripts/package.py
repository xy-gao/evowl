"""Create the installable ZIP without development-only source sheets."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
import json
root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'extension/manifest.json').read_text())['version']
out = root / 'dist' / f'Evowl-{version}.zip'
out.parent.mkdir(exist_ok=True)
with ZipFile(out, 'w', ZIP_DEFLATED) as z:
    for f in sorted((root / 'extension').rglob('*')) + [root / 'LICENSE', root / 'BRAND.md']:
        if f.is_file() and 'source' not in f.relative_to(root).parts and f.name != '.DS_Store':
            entry = ZipInfo(f.relative_to(root).as_posix(), (2026,12,14,0,0,0))
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, f.read_bytes(), compress_type=ZIP_DEFLATED)
print(out)
