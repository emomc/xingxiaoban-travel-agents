"""Upgrade an existing authorized installation without changing credentials or access."""
import os, json, subprocess, time
from pathlib import Path
from urllib.request import urlopen

base=Path('/opt/emc-agents').resolve()
release=Path(__file__).resolve().parent
if base not in release.parents or release.parent.name!='releases':
    raise RuntimeError('Unexpected release path')
def run(args):
    p=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,universal_newlines=True)
    if p.returncode: raise RuntimeError(p.stdout[-2500:])
    return p.stdout
tests=[p.name for p in sorted(release.glob('*.test.cjs'))]
test_run=subprocess.run(['/usr/local/node/bin/node','--test']+[str(release/x) for x in tests],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,universal_newlines=True)
test_log=release/'test-results.private.log'
fd=os.open(str(test_log),os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
with os.fdopen(fd,'w',encoding='utf-8') as stream:
    stream.write(test_run.stdout)
os.chmod(str(test_log),0o600)
if test_run.returncode:
    raise RuntimeError('Release tests failed; private log: '+str(test_log)+'\n'+test_run.stdout[-500:])
result=test_run.stdout
print(result[-220:])
current=base/'current'
old=current.resolve()
if not current.is_symlink() or base not in old.parents: raise RuntimeError('Unexpected current installation')
stamp=time.strftime('%Y%m%d-%H%M%S')
backup='/var/lib/emc-agents/conversations.before-'+stamp+'.sqlite'
run(['systemctl','stop','emc-agents.service'])
try:
    code="const {DatabaseSync}=require('node:sqlite'),fs=require('node:fs');const p=process.argv[1];if(fs.existsSync(p))throw Error('Backup already exists');new DatabaseSync('/var/lib/emc-agents/conversations.sqlite').exec(\"VACUUM INTO '\"+p+\"'\");fs.chmodSync(p,0o600);"
    run(['/usr/local/node/bin/node','-e',code,backup])
    (base/('previous-'+stamp)).symlink_to(old)
    staging=base/('current-next-'+stamp);staging.symlink_to(release);os.replace(str(staging),str(current))
    run(['systemctl','start','emc-agents.service'])
    health=None
    for _ in range(15):
        try:
            health=json.loads(urlopen('http://127.0.0.1:3220/api/agents/health',timeout=3).read().decode())
            if health.get('ok'): break
        except Exception: time.sleep(.3)
    if not health or not health.get('ok'): raise RuntimeError('Health check failed')
except Exception:
    rollback=base/('current-rollback-'+stamp);rollback.symlink_to(old);os.replace(str(rollback),str(current))
    run(['systemctl','start','emc-agents.service']);raise
print(json.dumps({'release':str(release),'backupCreated':True,'health':health},ensure_ascii=False))
