"""CU lead, 16 Dec 2026. Score learning-trial runs. Usage: python3 summarize.py runs/ [plan.txt]"""
import json
import pathlib
import sys

runs = pathlib.Path(sys.argv[1])
plan = [l.strip() for l in open(sys.argv[2] if len(sys.argv) > 2 else 'cases/plan.txt') if l.strip()]
rows = []
for name in plan:
    p = runs / name / 'report.json'
    if not p.is_file():
        rows.append({'name': name, 'missing': True})
        continue
    r = json.load(open(p))
    c = r['case']
    need = ((c['start'] - c['target']) // 90) % 4  # left quarter turns needed
    turns = r.get('turns', [])
    rows.append({'name': name, 'case': c['caseId'], 'arm': c['arm'], 'passed': r.get('passed'), 'need': need,
                 'presses': r.get('pressCount'), 'calls': r.get('modelCalls'), 'modelS': round((r.get('modelMs') or 0) / 1000, 1),
                 'totalS': round((r.get('elapsedMs') or 0) / 1000, 1), 'error': r.get('error'),
                 'first': [t['reply'].get('presses') for t in turns][:1], 'stop': any(t['reply'].get('stopAfterPresses') for t in turns),
                 'notes': [t['reply'].get('observation', '')[:90] for t in turns]})
print('| Episode | Passed | Left turns needed | Presses | Model calls | Model s | Total s |')
print('|---|---|---:|---:|---:|---:|---:|')
for x in rows:
    if x.get('missing'):
        print(f"| {x['name']} | missing | | | | | |")
        continue
    print(f"| {x['name']} | {'yes' if x['passed'] else 'NO'} | {x['need']} | {x['presses']} | {x['calls']} | {x['modelS']} | {x['totalS']} |")
print()
arms = {}
for x in rows:
    if x.get('missing'):
        continue
    a = arms.setdefault(x['arm'], {'n': 0, 'passed': 0, 'excess': 0, 'calls': 0, 'modelS': 0, 'totalS': 0})
    a['n'] += 1
    a['passed'] += bool(x['passed'])
    a['excess'] += max(0, (x['presses'] or 0) - x['need'])
    a['calls'] += x['calls'] or 0
    a['modelS'] += x['modelS']
    a['totalS'] += x['totalS']
print('| Arm | Passed | Extra presses | Model calls | Model s | Total s |')
print('|---|---:|---:|---:|---:|---:|')
for k in ['fresh', 'guide', 'retained']:
    if k in arms:
        a = arms[k]
        print(f"| {k} | {a['passed']}/{a['n']} | {a['excess']} | {a['calls']} | {a['modelS']:.1f} | {a['totalS']:.1f} |")
if '-v' in sys.argv:
    for x in rows:
        print(x.get('name'), x.get('error'), x.get('notes'))
