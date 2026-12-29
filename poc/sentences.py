"""Join Thai subtitle lines into spoken sentences for paid (Gemini) voices.

Gemini picks a fresh pitch for every request, so a sentence the captions cut into three lines
came out in three different voices. One request per sentence keeps it in one voice; the
subtitles still change line by line (the panel times them from the subs, not the voice).

YouTube cuts its lines anywhere ("...while it was on my / wrist. A long time ago, I had"). A clip that stops
after "on my" leaves its last word for seconds later, and Gemini may finish the sentence with words that are
not in the script. So relines() first ends the lines where sentences end, and group(..., lines=2) cuts a
sentence that is too long for one clip at a comma, or at least not after a word like "my"."""
import re

LINES = 2       # recorded as "lines" in new subs; without it a file keeps the cuts its voices were made with
ENDS = ('.', '?', '!', '。', '？', '！')
GAP = 0.6       # a longer pause between lines starts a new sentence
SPAN = 10.0     # seconds from a sentence's first line start to its last line start
SHORT = 1.5     # seconds: a shorter piece of a line joins the line its sentence is on
LEAST = 3.0     # seconds a clip should have before a sentence is cut
CLOSERS = '"\'”’)]」』）'
PAUSES = (',', ';', ':', '、', '，', '；', '：', '—', '–')
TITLES = {'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'etc', 'inc', 'ltd', 'jr', 'sr', 'approx',
          'e.g', 'i.e', 'u.s', 'u.k', 'a.m', 'p.m'}
# English words a line should not stop after: what they belong to comes next
WEAK = set('a an the my your his her its our their this that these those of in on at to for with from by into '
           'about as and or but so if when while because than is are was were be been am i you he she it we they '
           'not very more most'.split())
INNER = re.compile(r'(?<=[.?!])["\'”’)\]]*(\s+)|(?<=[。？！])(?=[^。？！」』）\s])')


def source_by_start(rows):
    return {round(a, 3): t for a, _, t in rows}


def ended(text):
    return text.rstrip().rstrip(CLOSERS).endswith(ENDS)


def _pieces(text):
    """The text cut after each sentence that ends inside it."""
    out, a = [], 0
    for m in INNER.finditer(text):
        head, rest = text[a:m.start(1) if m.group(1) else m.end()].rstrip(), text[m.end():]
        if not head or not rest.strip():
            continue
        if head.endswith('.'):
            word = head.split()[-1].lower().rstrip('.').lstrip('("\'')
            if (word in TITLES or head.endswith('..') or rest[0].islower() or
                    (word == 'no' and rest[0].isdigit()) or (len(word) == 1 and word.isalpha() and word != 'i')):
                continue
        out.append(head)
        a = m.end()
    return out + [text[a:]]


def relines(rows):
    """The same words in lines that end where sentences end. A cut inside a line gets its time from its place
    in the text; every other line keeps its own times."""
    out, carry = [], None       # [start, end shown, text, end spoken]
    for i, (start, end, text) in enumerate(rows):
        nxt = rows[i + 1][0] if i + 1 < len(rows) else None
        stop = min(end, nxt) if nxt is not None and nxt > start else end
        parts = _pieces(text)
        size, at, new = sum(map(len, parts)) or 1, 0, []
        for part in parts:
            a = start + (stop - start) * at / size if at else start
            at += len(part)
            b = start + (stop - start) * at / size
            new.append([a, b, part, b])
        new[-1][1], new[-1][3] = end, stop
        for k, piece in enumerate(new):
            last = k == len(new) - 1
            if carry:
                piece = [carry[0], piece[1], carry[2] + '\n' + piece[2], piece[3]]
                carry = None
            if len(new) > 1 and piece[3] - piece[0] < SHORT:
                before = out[-1] if out else None
                if (before and (not last or ended(piece[2])) and piece[0] - before[3] <= GAP
                        and (k or not ended(before[2]))):
                    before[1], before[2], before[3] = piece[1], before[2] + ' ' + piece[2], piece[3]
                    continue
                if last and not ended(piece[2]) and nxt is not None and nxt - piece[3] <= GAP:
                    carry = piece
                    continue
            out.append(piece)
    return [[round(a, 3), round(b, 3), t] for a, b, t, _ in out]


def _cut_cost(text):
    text = text.rstrip()
    if text.endswith(PAUSES):
        return 0
    words = text.split()
    return 2 if words and re.sub(r'\W', '', words[-1].lower()) in WEAK else 1


def _group2(cues, source):
    text = [source.get(round(c[0], 3), '') for c in cues]
    out, a = [], 0
    for z in range(len(cues)):
        if z + 1 < len(cues) and not ended(text[z]) and cues[z + 1][0] - cues[z][1] <= GAP:
            continue
        # lines a..z are one sentence
        while cues[z][0] - cues[a][0] > SPAN:
            fits = [k for k in range(a, z) if cues[k][0] - cues[a][0] <= SPAN]
            cuts = [k for k in fits if cues[k + 1][0] - cues[a][0] >= LEAST] or fits
            k = min(cuts, key=lambda k: (_cut_cost(text[k]), -k))
            out.append([a, k])
            a = k + 1
        out.append([a, z])
        a = z + 1
    return out


def group(cues, rows, lines=1):
    """[[first, last], ...] line indexes per sentence. rows: the original [start, end, text] lines,
    matched to cues by start time (untranslated rows were dropped, so they are not index-aligned).
    lines: the subs file's "lines"; an older file must keep its cuts, or its paid clips no longer match."""
    source = source_by_start(rows)
    if lines >= 2:
        return _group2(cues, source)
    out = []
    for i, (start, _, _) in enumerate(cues):
        if out:
            a, b = out[-1]
            ended = source.get(round(cues[b][0], 3), '').rstrip().endswith(ENDS)
            if not ended and start - cues[b][1] <= GAP and start - cues[a][0] <= SPAN:
                out[-1][1] = i
                continue
        out.append([i, i])
    return out


def voice_cues(cues, groups):
    """One [start, end, text] per sentence: its first start, its last end, the Thai joined by spaces."""
    return [[cues[a][0], cues[b][1], ' '.join(c[2].strip() for c in cues[a:b + 1])] for a, b in groups]


def originals(cues, rows, groups):
    """The original text of each sentence, for the listening director."""
    source = source_by_start(rows)
    return [' '.join(t for t in (source.get(round(c[0], 3), '').strip() for c in cues[a:b + 1]) if t)
            for a, b in groups]
