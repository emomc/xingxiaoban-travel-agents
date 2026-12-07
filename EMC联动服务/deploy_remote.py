"""Run on the authorized EMC host, after uploading this release. Never prints secrets."""
import os
import json
import re
import shutil
import subprocess
import time
from pathlib import Path

BASE = Path('/opt/emc-agents')
RELEASE = Path(__file__).resolve().parent
if BASE not in RELEASE.parents:
    raise RuntimeError('Release must remain under the dedicated /opt/emc-agents directory')

def run(args):
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    if p.returncode:
        raise RuntimeError('Command failed: ' + args[0] + '\n' + p.stderr[-2000:])
    return p.stdout.strip()

def env_values(p):
    out = {}
    for line in Path(p).read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            out[key.strip()] = value.strip().strip(chr(34)).strip(chr(39))
    return out

site = env_values('/opt/emc-site/.env.local')
bridge = env_values('/etc/meituan-bridge.env')
if len(site.get('MCP_ACCESS_TOKEN', '')) < 32 or not bridge.get('BRIDGE_KEY'):
    raise RuntimeError('Existing service authentication is not configured')
for value in [site['MCP_ACCESS_TOKEN'], bridge['BRIDGE_KEY']]:
    if not re.match(r'^[A-Za-z0-9_./+=:@-]+$', value):
        raise RuntimeError('Existing token format needs an explicitly quoted environment-file writer')

try:
    run(['id', 'emcagents'])
except RuntimeError:
    run(['useradd', '--system', '--home-dir', '/var/lib/emc-agents', '--shell', '/sbin/nologin', 'emcagents'])
data = Path('/var/lib/emc-agents')
data.mkdir(mode=0o700, exist_ok=True)
run(['chown', 'emcagents:emcagents', str(data)])
os.chmod(str(data), 0o700)

configuration = '\n'.join([
    'NODE_ENV=production', 'PORT=3220', 'EMC_UNIT_ID=353067',
    'EMC_AGENTS_DATA=/var/lib/emc-agents', 'EMC_SDK_PACKAGE=/opt/emc-site/package.json',
    'MCP_ACCESS_TOKEN=' + site['MCP_ACCESS_TOKEN'],
    'BRIDGE_KEY=' + bridge['BRIDGE_KEY'], '',
])
env_path = Path('/etc/emc-agents.env')
fd = os.open(str(env_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as f:
    f.write(configuration)
os.chmod(str(env_path), 0o600)
for p in RELEASE.iterdir():
    if p.is_file():
        os.chmod(str(p), 0o644)

current = BASE / 'current'
if current.exists() or current.is_symlink():
    if not current.is_symlink() or BASE not in current.resolve().parents:
        raise RuntimeError('Refusing to replace an unexpected current path')
    (BASE / ('previous-' + time.strftime('%Y%m%d-%H%M%S'))).symlink_to(current.resolve())
    current.unlink()
current.symlink_to(RELEASE)
shutil.copy2(str(RELEASE / 'emc-agents.service'), '/etc/systemd/system/emc-agents.service')
run(['systemctl', 'daemon-reload'])
run(['systemctl', 'enable', 'emc-agents.service'])
run(['systemctl', 'restart', 'emc-agents.service'])

nginx = Path('/etc/nginx/nginx.conf')
original = nginx.read_text()
marker = '# --- emc agents task exchange ---'
if marker not in original:
    anchor = '        # --- meituan travel bridge ---'
    if anchor not in original:
        raise RuntimeError('Nginx route anchor does not match; service remains loopback-only')
    backup = BASE / ('nginx.conf.before-' + time.strftime('%Y%m%d-%H%M%S'))
    shutil.copy2(str(nginx), str(backup))
    route = '''        # --- emc agents task exchange ---
        location ^~ /api/agents/ {
            proxy_pass http://127.0.0.1:3220;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            client_max_body_size 256k;
            proxy_buffering off;
            proxy_read_timeout 90s;
            proxy_send_timeout 90s;
        }

'''
    nginx.write_text(original.replace(anchor, route + anchor, 1))
    try:
        run(['nginx', '-t'])
        run(['systemctl', 'reload', 'nginx'])
    except Exception:
        nginx.write_text(original)
        run(['nginx', '-t'])
        raise
else:
    run(['nginx', '-t'])

print(json.dumps({'release': str(RELEASE), 'service': run(['systemctl', 'is-active', 'emc-agents.service']), 'health': 'https://www.emomc.cn/api/agents/health', 'mcp': 'https://www.emomc.cn/api/agents/mcp', 'plugin': 'https://www.emomc.cn/api/agents/run'}, ensure_ascii=False))
