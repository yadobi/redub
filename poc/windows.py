"""Fixed windows of source subtitle rows for progressive dubbing."""
import sentences


def _can_cut(rows, i):
    prev_start, prev_end, prev_text = rows[i - 1]
    gap = max(0.0, rows[i][0] - max(prev_end, prev_start + 1.3))
    return gap > sentences.GAP or prev_text.rstrip().endswith(sentences.ENDS)


def split(rows, size=40, least=20):
    """Split source rows into inclusive [first, last] windows covering all rows in order."""
    n = len(rows)
    out = []
    a = 0
    while a < n:
        if n - a <= size:
            out.append([a, n - 1])
            break
        cut = a + size
        for i in range(a + size, a + least - 1, -1):
            if _can_cut(rows, i):
                cut = i
                break
        out.append([a, cut - 1])
        a = cut
    return out


def overlapping(bounds, rows, start, end):
    """Window indexes with any row overlapping (start, end); None is an open end.
    If no row overlaps, returns the nearest window after start, or [] if none."""
    hits = [
        wi for wi, (a, b) in enumerate(bounds)
        if any(
            (end is None or rows[i][0] < end) and (start is None or rows[i][1] > start)
            for i in range(a, b + 1)
        )
    ]
    if hits:
        return hits
    for wi, (a, b) in enumerate(bounds):
        if any(start is None or rows[i][0] >= start for i in range(a, b + 1)):
            return [wi]
    return []
