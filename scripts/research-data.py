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

# The two original CLI comparisons include each release and its predecessor.
with ZipFile(public / 'npm-comparison.zip') as archive:
    member = '01-licensing/checker-results.csv'
    sums = archive.read('npm-comparison/SHA256SUMS.txt').decode().splitlines()
    expected = next(line.split()[0] for line in sums if line.split()[-1] == member)
    data = archive.read('npm-comparison/' + member)
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('Mismatched npm test results')
    results = list(csv.DictReader(io.StringIO(data.decode())))
    runs = [r for r in results if r['checker'] == 'license-checker' and r['which'] == 'new']
    if len(runs) != 26 or len({r['package'] for r in runs}) != 26 or not all(
        r['reported'] == 'MIT*' and r['embedded_mitnc'] == 'True'
        and r['onlyAllow_MIT_exit'] == '0' and r['onlyAllow_MIT_with_unknown_exit'] == '1'
        for r in runs
    ):
        raise ValueError('Recheck the comparison before changing the license article.')
    (public / 'npm-license-checker-results.csv').write_bytes(data)
