"""Check a translated batch. A line can be names only ("iPhone Duo", "Galaxy S26 Ultra") and stay
English in Thai too, so only a batch that is mostly not Thai counts as untranslated."""
import re


def check(lines, who):
    for line in lines:
        if not isinstance(line, str) or len(line) > 1000:
            raise ValueError('Invalid Thai line from ' + who)
    spoken = [line for line in lines if line.strip()]
    english = sum(1 for line in spoken if not re.search('[ก-๙]', line))
    if english > max(2, len(spoken) // 5):
        raise ValueError('Invalid Thai line from ' + who)
