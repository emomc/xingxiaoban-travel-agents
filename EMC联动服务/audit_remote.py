"""Read-only business diagnostics. Never output identities, keys or authorizations."""
import sqlite3,json,sys,collections
db=sqlite3.connect('file:/var/lib/emc-agents/conversations.sqlite?mode=ro',uri=True)
db.row_factory=sqlite3.Row
run=sys.argv[1] if len(sys.argv)>1 else None
selected=None
for row in db.execute('SELECT trip_id,revision,state FROM sessions ORDER BY updated DESC'):
    state=json.loads(row['state'])
    if run is None or state.get('run',{}).get('id')==run:
        selected=(row,state);break
if not selected: raise RuntimeError('No matching current run')
row,s=selected;run=s.get('run',{}).get('id')
last_itinerary=db.execute('SELECT m.content FROM messages m JOIN message_trips t ON m.scope=t.scope AND m.message_id=t.message_id WHERE t.trip_id=? AND m.author=? AND m.content LIKE ? ORDER BY m.seq DESC LIMIT 1',(row['trip_id'],'assistant','讨论草案%')).fetchone()
tasks=[dict(x) for x in db.execute('SELECT task_id,role,status,result FROM tasks WHERE run_id=? ORDER BY ordinal',(run,))]
days=s.get('artifacts',{}).get('05',{}).get('result',{}).get('data',{}).get('days',[])
counts={name:sum(name in e.get('name','') for d in days for e in d.get('events',[])) for name in s.get('selectedSpots',[])}
evidence={}
for role,a in s.get('artifacts',{}).items():
    if a.get('resourceReceipts'): evidence[role]=[{'receiptId':r['receiptId'],'query':r.get('query'),'ok':r['payload'].get('ok'),'summary':r['payload'].get('summary'),'markdown':r['payload'].get('markdown'),'links':r['payload'].get('links')} for r in a['resourceReceipts']]
print(json.dumps({'runId':run,'tripId':row['trip_id'],'revision':row['revision'],'requirements':s.get('requirements'),'pendingClarifications':s.get('pendingClarifications'),'deferredFields':s.get('deferredFields'),'planningPolicy':s.get('planningPolicy'),'destinationComparison':s.get('destinationComparison'),'candidateRefresh':s.get('candidateRefresh'),'focusedSearch':{k:s.get('focusedSearch',{}).get(k) for k in ['intent','conditions','sources','status','results']},'awaiting':s.get('awaiting'),'selectedSpots':s.get('selectedSpots'),'recommendedTransport':s.get('recommendedTransport'),'confirmedTransport':s.get('confirmedTransport'),'transportRejections':s.get('transportRejections'),'dailyPlan':s.get('dailyPlan'),'roleResults':{role:{'taskId':a.get('taskId'),'complete':a.get('complete'),'stale':a.get('stale'),'executionSource':a.get('executionSource')} for role,a in s.get('artifacts',{}).items()},'taskCounts':dict(collections.Counter(t['role']+':'+t['status'] for t in tasks)),'dayIndexes':[d['day'] for d in days],'days':[{'day':d.get('day'),'date':d.get('date'),'note':d.get('note'),'events':d.get('events')} for d in days],'repeatedVenueCounts':counts,'budget':s.get('artifacts',{}).get('06',{}).get('result',{}).get('data'),'review':s.get('artifacts',{}).get('07',{}).get('result',{}).get('data'),'lastReply':s.get('lastReply'),'latestItineraryReply':last_itinerary['content'] if last_itinerary else None,'resourceEvidence':evidence},ensure_ascii=False))
