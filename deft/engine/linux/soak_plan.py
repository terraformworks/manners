"""CU lead, 13 Dec 2026: pure schedule decisions; proofs never extend a lease."""


def plan(schedule, proofs, *, now, lease_until, stopped=False):
    """Match exact proof revisions and return eligible IDs without issuing work."""
    def seconds(value):
        return type(value) is int and value >= 0

    def key(value):
        return type(value) is str and bool(value) and value.strip() == value

    if (type(schedule) is not list or type(proofs) is not dict or
            not seconds(now) or not seconds(lease_until) or type(stopped) is not bool):
        raise ValueError('Invalid schedule, proofs, clock or stop flag')
    if any(not key(slot_id) or not key(revision) for slot_id, revision in proofs.items()):
        raise ValueError('Invalid proof identity or revision')
    slots = {}
    fields = {'id', 'revision', 'released', 'deadline'}
    for row in schedule:
        if type(row) is not dict or set(row) != fields:
            raise ValueError('Invalid schedule row fields')
        slot_id = row['id']
        if not key(slot_id) or not key(row['revision']):
            raise ValueError('Invalid schedule identity or revision')
        if slot_id in slots:
            raise ValueError('Duplicate schedule identity')
        if (not seconds(row['released']) or not seconds(row['deadline']) or
                row['released'] > row['deadline']):
            raise ValueError('Invalid schedule timestamps')
        slots[slot_id] = row
    missing = sorted(slot_id for slot_id, row in slots.items()
                     if proofs.get(slot_id) != row['revision'])
    result = {'status': 'complete', 'ready': [], 'missing': missing, 'wake': None}
    # Validate everything first, including rows already proved or stopped.
    if stopped:
        result['status'] = 'stopped'
    elif not missing:
        pass
    elif any(now >= slots[slot_id]['deadline'] for slot_id in missing):
        result['status'] = 'late'
    elif now >= lease_until:
        result['status'] = 'expired'
    else:
        ready = [slot_id for slot_id in missing if slots[slot_id]['released'] <= now]
        result['status'] = 'ready' if ready else 'waiting'
        result['ready'] = ready
        if not ready:
            result['wake'] = min(lease_until, min(slots[slot_id]['released'] for slot_id in missing))
    return result
