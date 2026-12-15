"""Inspect public production HTML and the advertised analytics script without sending RUM."""
import json
from html.parser import HTMLParser
from pathlib import Path
import sys
from urllib.request import urlopen

ORIGIN = "https://antivartual-cpu.github.io/blog/"
BEACON = "https://static.cloudflareinsights.com/beacon.min.js"

class Page(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.beacons = []
        self.canonicals = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and ("data-cf-beacon" in attrs or "cloudflareinsights" in attrs.get("src", "")):
            self.beacons.append(attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonicals.append(attrs.get("href"))

def inspect(path, token):
    url = ORIGIN + path
    result = {"url": url}
    try:
        with urlopen(url, timeout=10) as response:
            page = Page(response.read().decode("utf-8", errors="replace"))
            matches = []
            for beacon in page.beacons:
                try:
                    matches.append(json.loads(beacon.get("data-cf-beacon", "{}")).get("token") == token)
                except ValueError:
                    matches.append(False)
            result.update(status=response.status, final_url=response.url,
                          csp=response.headers.get("Content-Security-Policy"),
                          canonical=page.canonicals, beacon_count=len(page.beacons),
                          token_matches=matches,
                          expected_script=[x.get("src") == BEACON for x in page.beacons])
    except OSError as error:
        result["error"] = str(error)
    return result

def main():
    source = Page(Path("_layouts/default.html").read_text())
    token = json.loads(source.beacons[0]["data-cf-beacon"])["token"]
    pages = [inspect(path, token) for path in ("", "posts/cassetteman-story/",
             "articles/2026/12/07/cassetteman-story-en/", "articles/2026/12/07/cassetteman-story-ja/")]
    script = {}
    try:
        with urlopen(BEACON, timeout=10) as response:
            script.update(status=response.status, content_type=response.headers.get("Content-Type"),
                          cors=response.headers.get("Access-Control-Allow-Origin"))
    except OSError as error:
        script["error"] = str(error)
    output = {"pages": pages, "beacon_http": script}
    print(json.dumps(output, indent=2))
    return int("error" in script or all("error" in page for page in pages))

if __name__ == "__main__":
    sys.exit(main())
