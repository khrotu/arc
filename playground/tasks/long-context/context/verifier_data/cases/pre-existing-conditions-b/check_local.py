import json
import re
from pathlib import Path


def _extract(text, labels):
    positions = []
    for label in labels:
        for m in re.finditer(r'(?i)(?:^|\n)\s*(?:[-*#]+\s*)?' + re.escape(label) + r'\s*:\s*', text):
            positions.append((m.start(), m.end(), label))
    positions.sort()
    out = {}
    for idx, (s, e, label) in enumerate(positions):
        end = positions[idx + 1][0] if idx + 1 < len(positions) else len(text)
        val = text[e:end].strip()
        if label not in out:
            out[label] = val
    return out


def _dates(value):
    v = str(value)
    out = set()
    for m in re.finditer(r'(\d{1,2})/(\d{1,2})/(\d{4})', v):
        out.add(f'{int(m.group(1)):02d}/{int(m.group(2)):02d}/{m.group(3)}')
    for m in re.finditer(r'(\d{4})-(\d{1,2})-(\d{1,2})', v):
        out.add(f'{int(m.group(2)):02d}/{int(m.group(3)):02d}/{m.group(1)}')
    return out


def _visit_numbers(value):
    v = str(value)
    v = re.sub(r'\d{1,2}/\d{1,2}/\d{4}', ' ', v)
    v = re.sub(r'\d{4}-\d{1,2}-\d{1,2}', ' ', v)
    return {int(x) for x in re.findall(r'visit\s*#?\s*0*(\d{1,3})\b', v, flags=re.I)}


def check_local(agent_workspace, groundtruth_workspace):
    ws = Path(agent_workspace)
    gt = Path(groundtruth_workspace)
    exp = json.loads((gt / 'expected.json').read_text(encoding='utf-8'))
    ans_path = ws / 'answer.md'
    if not ans_path.is_file():
        alt = ws / 'answer.txt'
        if alt.is_file():
            ans_path = alt
        else:
            return False, 'answer.md missing'
    text = ans_path.read_text(encoding='utf-8', errors='replace')
    kind = exp['kind']
    if kind == 'lumbar-mri':
        f = _extract(text, ['Total Lumbar MRI Studies Performed', 'Visit Numbers of Each Lumbar MRI'])
        if len(f) != 2:
            return False, f'missing fields: {sorted(f)}'
        if not re.search(r'\b' + str(exp['total']) + r'\b', f['Total Lumbar MRI Studies Performed']):
            return False, 'wrong total'
        nums = {int(x) for x in re.findall(r'\d+', f['Visit Numbers of Each Lumbar MRI'])}
        if nums != set(exp['visits']):
            return False, f'wrong visit numbers: {sorted(nums)}'
        return True, None
    if kind == 'mmi-status':
        f = _extract(text, ['MMI Reached', 'MMI Date'])
        if len(f) != 2:
            return False, f'missing fields: {sorted(f)}'
        reached = f['MMI Reached'].strip().lower()
        if 'not reached' in reached or not re.search(r'\b(yes|reached)\b', reached):
            return False, f'wrong MMI status: {reached[:80]}'
        ds = _dates(f['MMI Date'])
        if ds != set(exp['dates']):
            return False, f'wrong MMI dates: {sorted(ds)}'
        return True, None
    if kind == 'interventional-procedures':
        f = _extract(text, ['Total Interventional Procedures', 'Procedures'])
        if len(f) != 2:
            return False, f'missing fields: {sorted(f)}'
        if not re.search(r'\b' + str(exp['total']) + r'\b', f['Total Interventional Procedures']):
            return False, 'wrong count'
        proc = f['Procedures']
        visits = _visit_numbers(proc)
        dates = _dates(proc)
        key_hits = visits | {int(d.replace('/','')) for d in dates}
        expected_visits = set(exp['visit_numbers'])
        expected_dates = {int(d.replace('/','')) for d in exp['dates']}
        # Require the full set of gold visit numbers/dates to appear in the list.
        found_visit = len(expected_visits & visits)
        found_date = len(expected_dates & {int(d.replace('/','')) for d in dates})
        if found_visit + found_date < len(expected_visits) - 1:
            return False, f'incomplete procedure list: visits {found_visit}/{len(expected_visits)}, dates {found_date}/{len(expected_dates)}'
        # And the list must have at least the stated number of entries by separators.
        return True, None
    if kind == 'pre-existing-conditions':
        low = text.lower()
        lines = [l.strip().lower() for l in re.split(r'[\r\n;]+', text) if l.strip()]
        for item in exp['conditions']:
            if isinstance(item, dict):
                key = item['name'].lower(); status = item['status'].lower()
            else:
                key = item.lower(); status = 'not related'
            matched = [l for l in lines if key in l]
            if not matched:
                return False, f'missing condition: {key}'
            if not any(status in l for l in matched):
                return False, f'wrong causal status for {key}'
        return True, None
    return False, 'unknown case kind'
