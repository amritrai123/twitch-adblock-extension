"""Builds the store ZIPs for Chrome and Firefox from extension/. Run: python build.py (EXT=folder builds another copy)"""
import json, os, pathlib, re, struct, subprocess, zipfile

root = pathlib.Path(__file__).resolve().parent
ext = root / os.environ.get('EXT', 'extension')
subprocess.run(['node', '--test', 'test/adblock.test.js'], cwd=root, check=True, stdout=subprocess.DEVNULL,
               env={**os.environ, 'ADBLOCK': str(ext / 'adblock.js')})

manifest = json.loads((ext / 'manifest.json').read_text('utf-8'))
assert len(manifest['description']) <= 132, 'The store allows 132 characters in the description'
files = sorted(p.relative_to(ext).as_posix() for p in ext.rglob('*') if p.is_file())
worker = manifest['background']['service_worker']
used = {'adblock.js', worker, *manifest['icons'].values(),
        *re.findall(r"'([\w./-]+\.(?:js|html))'", (ext / worker).read_text('utf-8')),
        *re.findall(r'(?:src|href)="(?!https?:)([^"]+)"', (ext / 'consent.html').read_text('utf-8'))}
assert used <= set(files), f'Missing from extension/: {sorted(used - set(files))}'
icon = (ext / manifest['icons']['128']).read_bytes()
assert icon[:8] == b'\x89PNG\r\n\x1a\n' and struct.unpack('>II', icon[16:24]) == (128, 128), 'The icon must be a 128x128 PNG'

firefox = {key: value for key, value in manifest.items() if key != 'minimum_chrome_version'} | {
    'background': {'scripts': [worker]},  # Firefox does not run service workers in extensions
    'browser_specific_settings': {'gecko': {
        'id': 'ad-break-skipper@amritrai123.github.io',  # never change it: Firefox would treat it as another extension
        'strict_min_version': '140.0',  # the first version that shows the line below when installing
        'data_collection_permissions': {'required': ['browsingActivity', 'websiteContent']},  # the channel name and recording ID are sent to Twitch
    }},
}


def build(suffix, manifest_bytes):
    contents = {name: (ext / name).read_bytes() for name in files} | {'manifest.json': manifest_bytes}
    out = root / f'ad-break-skipper-{manifest["version"]}{suffix}.zip'
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in contents.items():
            z.writestr(name, data)
    with zipfile.ZipFile(out) as z:
        assert all(z.read(name) == data for name, data in contents.items())
        print(out.name, z.namelist())


build('', (ext / 'manifest.json').read_bytes())
build('-firefox', json.dumps(firefox, indent=2).encode())
