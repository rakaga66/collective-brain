"""Extract static links without executing agent-provided markup or fetching URLs."""
import json
import sys
from html.parser import HTMLParser

class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.base = None
        self.styles = []
        self.skip = []

    def handle_starttag(self, tag, attrs):
        if tag in {'template', 'noscript', 'textarea', 'title', 'iframe', 'xmp'}:
            self.skip.append(tag)
        if self.skip:
            return
        a = dict(reversed(attrs))
        if tag == 'base' and self.base is None:
            self.base = a.get('href')
        if tag != 'link' or not a.get('href') or 'disabled' in a:
            return
        rel = (a.get('rel') or '').lower().split()
        if 'stylesheet' in rel and 'alternate' not in rel and (a.get('media') or '').lower().strip() in ('', 'screen', 'all'):
            self.styles.append(a['href'])

    def handle_endtag(self, tag):
        if self.skip and self.skip[-1] == tag:
            self.skip.pop()

parser = Links()
parser.feed(sys.stdin.buffer.read().decode('utf-8-sig'))
parser.close()
print(json.dumps({'base':parser.base,'styles':parser.styles}))
