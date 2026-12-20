"""Recreate the individual CSV links and browser data from the dated archive. Offline, stdlib."""
import csv
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
public = root / 'public' / 'research'
folder = public / 'claude'
folder.mkdir(exist_ok=True)
rows = []
names = []
with ZipFile(public / 'claude-training-evidence.zip') as archive:
    prefix = 'claude-training-evidence/data/'
    manifest = archive.read(prefix + 'SHA256SUMS.txt').decode().splitlines()
    for line in sorted(manifest, key=lambda line: line.split()[-1]):
        sha, filename = line.split()
        name = Path(filename).name
        if not name.endswith('.csv'):
            continue
        data = archive.read(prefix + name)
        if hashlib.sha256(data).hexdigest() != sha:
            raise ValueError('Mismatched evidence ' + name)
        names.append(name)
        rows.append(list(csv.DictReader(io.StringIO(data.decode()))))
        (folder / name).write_bytes(data)
reports, tables, models, logs, sizes, sources, topics = rows
if list(map(len, rows)) != [11, 19, 14, 100, 7, 48, 5]:
    raise ValueError('Recheck every count and caption against the new edition.')
tools = {n for r in tables if r['hardware_software_field'] == 'Present' for n in r['Claude_names'].split(' + ')}
joint = [m['model'] for m in models if m['model'] in tools and m['software_in_crawled_training_data'] == 'Yes']
if len(joint) != 5:
    raise ValueError('The matched model set changed.')
payload = {'files': names, 'rows': rows, 'joint': joint}
(root / 'src/research/records.json').write_text(json.dumps(payload, indent=2, ensure_ascii=False) + '\n')
