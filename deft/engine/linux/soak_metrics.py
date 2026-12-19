"""Pure soak metrics over stored attempt records. CU lead, 13 Dec 2026.

summarize() measures wall-clock time only. It reports no cost, no accelerated
credit and never invents a memory figure: peak_rss_kib is returned unchanged.
"""

FIELDS = frozenset({'id', 'revision', 'started', 'finished', 'verified'})


def _time(value, label):
    if type(value) is not int or value < 0:
        raise ValueError(f'{label} must be a nonnegative int of seconds')
    return value


def summarize(attempts, *, started, now, peak_rss_kib=None):
    """Return the exact seven-field summary for attempts in [started, now]."""
    _time(started, 'started')
    _time(now, 'now')
    if now < started:
        raise ValueError('now precedes started')
    if peak_rss_kib is not None:
        _time(peak_rss_kib, 'peak_rss_kib')
    if type(attempts) is not list:
        raise ValueError('attempts must be a list')
    seen, spans = set(), []
    counts = {True: 0, False: 0, None: 0}
    for attempt in attempts:
        if type(attempt) is not dict or set(attempt) != FIELDS:
            raise ValueError('attempt must have exactly id, revision, started, finished, verified')
        key = (attempt['id'], attempt['revision'])
        if any(type(part) is not str or not part for part in key):
            raise ValueError('id and revision must be nonempty strings')
        if key in seen:
            raise ValueError(f'duplicate attempt {key!r}')
        seen.add(key)
        begin, end, verified = attempt['started'], attempt['finished'], attempt['verified']
        _time(begin, 'attempt started')
        if begin > now:
            raise ValueError('attempt starts after now')
        if end is None:
            if verified is not None:
                raise ValueError('unfinished attempt cannot carry a verdict')
            end = now
        else:
            _time(end, 'attempt finished')
            if not begin <= end <= now:
                raise ValueError('attempt finish is outside [started, now]')
            if type(verified) is not bool:
                raise ValueError('finished attempt needs a boolean verdict')
        counts[verified] += 1
        low, high = max(begin, started), min(end, now)
        if low < high:
            spans.append((low, high))
    active, reach = 0, started
    for low, high in sorted(spans):
        if high > reach:
            active += high - max(low, reach)
            reach = high
    elapsed = now - started
    return {
        'verified': counts[True],
        'failed': counts[False],
        'unfinished': counts[None],
        'activeSeconds': active,
        'idleSeconds': elapsed - active,
        'elapsedSeconds': elapsed,
        'peakRssKiB': peak_rss_kib,
    }
