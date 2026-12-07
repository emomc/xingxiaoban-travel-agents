"""Read-only current journey diagnostics without account IDs or credentials."""
import json
import sqlite3
import sys
from collections import Counter

db = sqlite3.connect('file:/var/lib/emc-agents/conversations.sqlite?mode=ro', uri=True)
db.row_factory = sqlite3.Row
wanted_run = sys.argv[1] if len(sys.argv) > 1 else None
selected = None
for row in db.execute('SELECT scope, trip_id, revision, state FROM sessions ORDER BY updated DESC'):
    state = json.loads(row['state'])
    run_id = state.get('run', {}).get('id')
    if wanted_run == run_id or (wanted_run is None and state.get('journeyStops')):
        selected = (row, state)
        break
if selected is None:
    raise RuntimeError('No matching multi-city run')
row, state = selected
run_id = state.get('run', {}).get('id')
task_rows = db.execute(
    'SELECT task_id, role, status, input FROM tasks WHERE scope=? AND run_id=? ORDER BY ordinal',
    (row['scope'], run_id),
).fetchall()
tasks = []
for task in task_rows:
    task_input = json.loads(task['input'])
    scoped = task_input.get('journeyTask') or {}
    tasks.append({
        'taskId': task['task_id'], 'role': task['role'], 'status': task['status'],
        'kind': scoped.get('kind'), 'stopId': scoped.get('stopId'), 'legId': scoped.get('legId'),
        'target': scoped.get('target'), 'conditionRevision': scoped.get('conditionRevision'),
    })
execution = state.get('journeyExecution') or {}
stops = []
for stop in state.get('journeyStops', []):
    entry = execution.get('stops', {}).get(stop['id'], {})
    stops.append({
        'stop': stop, 'selectedSpots': entry.get('selectedSpots'),
        'selectionConfirmed': entry.get('selectionConfirmed'),
        'costQuantities': entry.get('costQuantities'), 'costSelections': entry.get('costSelections'),
        'venueComplete': (entry.get('venue') or {}).get('complete'),
        'routeComplete': (entry.get('route') or {}).get('complete'),
        'budgetComplete': (entry.get('budget') or {}).get('complete'),
    })
legs = []
for leg in (state.get('journeyLegPlan') or {}).get('legs', []):
    entry = execution.get('legs', {}).get(leg['id'], {})
    legs.append({
        'leg': leg, 'selected': entry.get('selected'), 'recommended': entry.get('recommended'),
        'deferred': entry.get('deferred'), 'candidateCount': len(entry.get('options') or []),
        'complete': (entry.get('artifact') or {}).get('complete'),
    })
artifacts = state.get('artifacts') or {}
result = {
    'runId': run_id, 'tripId': row['trip_id'], 'revision': row['revision'],
    'requirements': state.get('requirements'), 'stops': stops, 'legs': legs,
    'pendingStops': state.get('pendingJourneyStops'), 'pendingLegs': state.get('pendingJourneyLegs'),
    'pendingQuantities': state.get('pendingJourneyQuantities'), 'awaiting': state.get('awaiting'),
    'tasks': tasks, 'taskCounts': dict(Counter(t['role'] + ':' + t['status'] for t in tasks)),
    'roleResults': {role: {k: artifact.get(k) for k in [
        'complete', 'stale', 'executionSource', 'generationTaskIds', 'taskId'
    ]} for role, artifact in artifacts.items()},
    'days': (artifacts.get('05') or {}).get('result', {}).get('data', {}).get('days'),
    'budget': (artifacts.get('06') or {}).get('result', {}).get('data'),
    'review': (artifacts.get('07') or {}).get('result', {}).get('data'),
    'lastReply': state.get('lastReply'),
}
print(json.dumps(result, ensure_ascii=False))
db.close()
