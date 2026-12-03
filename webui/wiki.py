"""The in-page wiki: serves the markdown under docs/ (manual, guides, architecture, ADRs) as linked HTML pages.

A small renderer for the subset those files use (headings, paragraphs, lists, tables, fenced code, quotes, images,
links, inline code/bold/italic) plus the constructs of the illustrated page template: GitHub alerts (`> [!TIP]`, and the
project kinds `HOOD` and `DIDYOUKNOW`), `<details>`/`<summary>`, `<p align="center">`, `<picture>` (its `<img>` and a `prefers-color-scheme: dark` `<source>`),
`<img>`, `<kbd>`, and an italic line after an image as its caption. Only those tags pass; any other tag is escaped. Pages are read and rendered per request, so nothing is held in memory while idle
(SPEC W-1). A link to another markdown file under docs/ becomes a wiki link; any other repo-relative link (SPEC.md,
sim.yaml, source files) is shown as plain code, since the page cannot open files outside docs/.
"""
import html
import posixpath
import re
from pathlib import Path

GROUPS = [("manual", "Manual"), ("tutorials", "Tutorials"), ("guides", "Guides"), ("architecture", "Architecture"), ("adr", "Decisions (ADR)"), ("agents", "For AI agents")]
IMAGES = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"}
SKIP = {"measurements", "assets", "legacy-lab-reuse.md"}
OPEN = {"Manual"}  # the group shown open on a page outside every group (search); otherwise only the current page's group (#1037)
READ_IN_ORDER = {"Manual", "Tutorials"}  # groups whose pages end with Previous / Next links
# group -> (icon, what kind of page it holds): the sidebar tells a tutorial (one task, step by step, timed) from a guide
# (one topic, read as needed) in words, not by colour alone (#1037)
GROUP_INFO = {
    "Manual": ("📘", "Read in order"), "Tutorials": ("🎯", "One task, step by step"), "Guides": ("🧭", "One topic in depth"),
    "Architecture": ("🏛️", "How it is built"), "Decisions (ADR)": ("⚖️", "Why it is built this way"), "For AI agents": ("🤖", "Drive it from code"),
}
MINUTES = re.compile(r"^\*\*You will:\*\*.*?\b[Aa]bout (\d+) minutes", re.MULTILINE)


ALERTS = {  # kind: (icon, label); the label is text, so the kind never depends on colour or icon alone
    "note": ("ℹ️", "Note"), "tip": ("💡", "Tip"), "important": ("❗", "Important"), "warning": ("⚠️", "Warning"),
    "caution": ("🛑", "Caution"), "hood": ("🔧", "Under the hood"), "didyouknow": ("💡", "Did you know?"),
}
ALERT_RE = re.compile(r"^>\s*\[!(" + "|".join(ALERTS) + r")\]\s*$", re.IGNORECASE)


class WikiError(Exception):
    """Unknown page or file; the caller answers 404."""


def esc(text: str) -> str:
    return html.escape(text, quote=True)


class Wiki:
    def __init__(self, docs: Path):
        self.docs = docs.resolve()

    # --- lookup: only files under docs/, never above it ------------------------------------------------------------
    def resolve(self, rel: str, suffix: str) -> Path:
        path = (self.docs / rel).resolve()
        if not path.is_relative_to(self.docs) or path.suffix != suffix or not path.is_file():
            raise WikiError(rel)
        parts = path.relative_to(self.docs).parts
        if parts[0] in SKIP and not (parts[0] == "assets" and len(parts) > 2 and parts[1] in ("art", "snapshots", "palette")):  # generated images only
            raise WikiError(rel)
        return path

    def page_path(self, slug: str) -> Path:
        return self.resolve(f"{slug}.md", ".md")

    def file_path(self, rel: str) -> Path:
        path = self.resolve(rel, Path(rel).suffix)
        if path.suffix not in IMAGES:
            raise WikiError(rel)
        return path

    def title(self, path: Path) -> str:
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.startswith("# "):
                return re.sub(r"[`*]", "", line[2:]).strip()
        return path.stem

    def nav(self) -> list[tuple[str, list[tuple[str, str]]]]:
        """(group title, [(slug, page title)]) for the sidebar; manual chapters in number order."""
        out = []
        for folder, label in GROUPS:
            files = sorted((self.docs / folder).glob("*.md"), key=lambda p: (p.stem != "README", p.name))
            if files:
                readme = "Start here" if folder == "manual" else "Overview"  # one "Start here" in the sidebar (#1037)
                out.append((label, [(f"{folder}/{p.stem}", self.title(p) if p.stem != "README" else readme) for p in files]))
        return out

    # --- search -----------------------------------------------------------------------------------------------------
    def scenario_in(self, row: list[str]) -> str:
        """The scenario a table row names in its first two cells (`node-down`), when scenarios/ has that file; else ""."""
        for c in row[:2]:
            m = re.fullmatch(r"`([a-z0-9][a-z0-9-]*)`", c.strip())
            if m and (self.docs.parent / "scenarios" / f"{m.group(1)}.yaml").is_file():
                return m.group(1)
        return ""

    def scenario_card(self, name: str) -> str:
        """A scenario's timeline (SVG, a picture of the list), its steps and checks in words (the page's own describer,
        benchctl/testwords.py), and how to run it: the command, and the web page's Test run unless only the CLI can."""
        from benchctl import scenario, testwords  # read only when a page lists scenarios
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name):
            return ""
        root = self.docs.parent
        try:
            import yaml
            sim = yaml.safe_load((root / "sim.yaml").read_text())
            pv = scenario.preview(scenario.load(name, root / "scenarios", sim), sim)
        except Exception:  # noqa: BLE001 - a scenario the engine cannot read gets no card, never a broken page
            return ""
        steps, length = pv["steps"], pv["length"] or 0
        lanes = list(dict.fromkeys(s["target"] for s in steps))
        x = lambda t: 130 + (t / length * 480 if length else 0)
        h = 26 + 22 * len(lanes)
        svg = [f'<svg class="scn-tl" viewBox="0 0 640 {h}" aria-hidden="true" focusable="false">']
        for k, lane in enumerate(lanes):
            y = 16 + 22 * k
            plane = LANE_PLANE.get(lane, "")
            svg.append(f'<text class="scn-lane" x="0" y="{y + 4}">{esc(LANE_NAME.get(lane, lane))}</text>'
                       f'<line class="scn-rail" x1="130" y1="{y}" x2="610" y2="{y}"/>')
            for s in (s for s in steps if s["target"] == lane):
                svg.append(f'<circle class="scn-dot pl-fill{"" if s["page"] else " cli"}"{f" data-plane={plane!r}" if plane else ""}'
                           f' cx="{x(s["at"]):.0f}" cy="{y}" r="6"/>')
        y = h - 4
        svg.append(f'<text class="scn-axis" x="130" y="{y}">0 s</text><text class="scn-axis end" x="610" y="{y}">{length:.0f} s</text></svg>')
        items = "".join(f'<li><span class="at">{s["at"]:.0f} s</span> {esc(testwords.describe(s))}'
                        f'{"" if s["page"] else " <em>(terminal only)</em>"}</li>' for s in steps)
        checks = "".join(f"<li>{esc(testwords.expect_words(e['label']))}</li>" for e in (pv.get("expects") or []))
        long = len(steps) > 6
        steps_html = (f'<details class="scn-steps"{"" if long else " open"}><summary>{len(steps)} step{"s" * (len(steps) != 1)}'
                      f' over {length:.0f} s</summary><ol>{items}</ol>'
                      + (f'<p class="ck">It checks</p><ul>{checks}</ul>' if checks else "") + "</details>")
        page_ok = not any(not s["page"] for s in steps)
        checks_cli = any(not e["page"] for e in (pv.get("expects") or []))  # the page plays it but skips these checks (a skip is not a pass)
        web = ((f'<a href="/#run={esc(name)}">open it in Test run on the web page</a>'
                + (" (its checks run only from the terminal)" if checks_cli else "")) if page_ok
               else "terminal only: some steps need Docker access, which the web page does not have")
        run = f'<p class="scn-run"><span class="ck">Run it</span> <code>{esc(pv["cli"])}</code>, or {web}.</p>'
        return f'<div class="scn">{"".join(svg)}{steps_html}{run}</div>'

    def minutes(self, slug: str) -> int | None:
        """A tutorial's duration from its "**You will:** ... About N minutes" line, or None."""
        try:
            m = MINUTES.search(self.page_path(slug).read_text(encoding="utf-8"))
        except WikiError:
            return None
        return int(m.group(1)) if m else None

    def search(self, query: str, limit: int = 30) -> list[dict]:
        words = [w for w in query.lower().split() if w]
        if not words:
            return []
        hits = []
        for folder, _ in GROUPS:
            for p in sorted((self.docs / folder).glob("*.md")):
                text = p.read_text(encoding="utf-8")
                low = text.lower()
                if not all(w in low for w in words):
                    continue
                title = self.title(p)
                score = sum(low.count(w) for w in words) + (20 if all(w in title.lower() for w in words) else 0)
                i = low.find(words[0])
                snippet = " ".join(text[max(0, i - 60):i + 120].split())
                hits.append({"slug": f"{folder}/{p.stem}", "title": title, "snippet": snippet, "score": score})
        return sorted(hits, key=lambda h: -h["score"])[:limit]

    # --- rendering --------------------------------------------------------------------------------------------------
    def link(self, target: str, page: str) -> str | None:
        """The wiki URL for a markdown link target, or None when it does not point inside docs/."""
        if re.match(r"^[a-z]+:", target) or target.startswith("//"):
            return target if target.startswith(("http://", "https://")) else None
        path, _, frag = target.partition("#")
        if not path:
            return f"#{frag}"
        rel = posixpath.normpath(posixpath.join(posixpath.dirname(page), path))
        if rel.startswith(".."):
            return None
        suffix = posixpath.splitext(rel)[1]
        try:
            if suffix == ".md":
                self.page_path(rel[:-3])
                return f"/help/{rel[:-3]}" + (f"#{frag}" if frag else "")
            if suffix in IMAGES:
                self.file_path(rel)
                return f"/help/files/{rel}"
        except WikiError:
            return None
        return None

    def inline(self, text: str, page: str) -> str:
        codes: list[str] = []

        def stash(m: re.Match) -> str:
            body = m.group(2)
            if len(body) > 2 and body[0] == " " and body[-1] == " ":  # ``` `` `x` `` ```: one space each side is padding
                body = body[1:-1]
            codes.append(f"<code>{esc(body)}</code>")
            return f"\x00{len(codes) - 1}\x00"

        # a code span opens with N backticks and closes with exactly N (CommonMark), so ```` ```mermaid ```` shows ```mermaid
        text = re.sub(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)", stash, text)
        text = esc(text)

        def image(m: re.Match) -> str:
            url = self.link(html.unescape(m.group(2)), page)
            alt = m.group(1)
            return f'<img src="{esc(url)}" alt="{alt}" loading="lazy">' if url else f"<em>[image: {alt}]</em>"

        def anchor(m: re.Match) -> str:
            url = self.link(html.unescape(m.group(2)), page)
            if url is None:  # a file outside docs/: keep the label, drop the dead link
                return f"<code>{m.group(1)}</code>" if not m.group(1).startswith("\x00") else m.group(1)
            ext = ' rel="noopener noreferrer" target="_blank"' if url.startswith("http") else ""
            return f'<a href="{esc(url)}"{ext}>{m.group(1)}</a>'

        def html_img(m: re.Match) -> str:  # <img src alt width height>: only those attributes, src resolved like a markdown image
            attrs = dict(re.findall(r"(\w+)=&quot;(.*?)&quot;", m.group(1)))
            url = self.link(html.unescape(attrs.get("src", "")), page)
            alt = attrs.get("alt", "")
            if not url:
                return f"<em>[image: {alt}]</em>"
            size = "".join(f' {k}="{attrs[k]}"' for k in ("width", "height") if attrs.get(k, "").isdigit())
            return f'<img src="{esc(url)}" alt="{alt}"{size} loading="lazy">'

        text = re.sub(r"&lt;img\s+((?:(?!&gt;).)*?)/?&gt;", html_img, text)
        text = re.sub(r"&lt;kbd&gt;((?:(?!&lt;).)*)&lt;/kbd&gt;", r"<kbd>\1</kbd>", text)
        text = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)", image, text)
        text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", anchor, text)
        text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
        text = re.sub(r"(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])", r"<em>\1</em>", text)
        return re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], text)

    def picture(self, block: list[str], page: str) -> str:
        """`<picture>` lines -> the `<img>`, plus the dark `<source>` when it resolves inside docs/. The help follows the
        viewer's scheme like the page's tokens do, so the media query picks the same theme as the page (issue 797)."""
        img = next((self.inline(ln.strip(), page) for ln in block if ln.strip().startswith("<img")), "")
        if not img.startswith("<img"):
            return img
        dark = next((m.group(1) for ln in block if (m := re.search(r'<source media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"', ln))), "")
        url = self.link(dark, page) if dark else None
        return f'<picture><source media="(prefers-color-scheme: dark)" srcset="{esc(url)}">{img}</picture>' if url else img

    def render(self, slug: str) -> tuple[str, str]:
        """(title, body html) for one page."""
        path = self.page_path(slug)
        page = f"{slug}.md"
        lines = path.read_text(encoding="utf-8").splitlines()
        out: list[str] = []
        para: list[str] = []
        i = 0

        centered: list[bool] = []  # open <p align="center"> blocks written over several lines
        details = 0
        mark = ""  # an HTML comment line just before a table names a widget for it, e.g. <!-- map --> (#1043)

        def flush() -> None:
            if not para:
                return
            body = self.inline(" ".join(para), page)
            para.clear()
            caption = re.fullmatch(r"<em>(.+)</em>", body)
            if caption and out and out[-1].startswith('<p class="img'):
                img = out.pop()
                cls = " center" if "center" in img[:24] else ""
                inner = re.sub(r"^<p[^>]*>|</p>$", "", img)
                out.append(f'<figure class="img{cls}">{inner}<figcaption>{caption.group(1)}</figcaption></figure>')
            elif re.fullmatch(r"<img [^>]*>", body):
                out.append(f'<p class="img">{body}</p>')
            else:
                out.append(f"<p>{body}</p>")

        while i < len(lines):
            line = lines[i]
            if line.startswith("```"):
                flush()
                lang = line[3:].strip()
                code = []
                i += 1
                while i < len(lines) and not lines[i].startswith("```"):
                    code.append(lines[i])
                    i += 1
                out.append(f'<pre class="code"><code data-lang="{esc(lang)}">{esc(chr(10).join(code))}</code></pre>')
            elif re.fullmatch(r"\s*<picture>\s*", line):
                flush()
                block = []
                while i + 1 < len(lines) and not re.fullmatch(r"\s*</picture>\s*", lines[i + 1]):
                    i += 1
                    block.append(lines[i])
                i += 1
                body = self.picture(block, page)
                if body:
                    out.append(f'<p class="img">{body}</p>' if body.startswith(("<img", "<picture")) else f"<p>{body}</p>")
            elif m := re.fullmatch(r'\s*<p align="center">(.*)</p>\s*', line):
                flush()
                inner = self.inline(m.group(1).strip(), page)
                out.append(f'<p class="img center">{inner}</p>' if re.fullmatch(r"<img [^>]*>", inner) else f'<p class="center">{inner}</p>')
            elif re.fullmatch(r'\s*<p align="center">\s*', line):
                flush()
                out.append('<div class="center">')
                centered.append(True)
            elif centered and re.fullmatch(r"\s*</p>\s*", line):
                flush()
                out.append("</div>")
                centered.pop()
            elif m := re.fullmatch(r"\s*<!--\s*(.*?)\s*-->\s*", line):  # a comment: hidden, as on GitHub
                flush()
                mark = m.group(1) if re.fullmatch(r"[a-z][a-z-]*", m.group(1)) else ""
            elif m := re.fullmatch(r"\s*<details>\s*(?:<summary>(.*)</summary>)?\s*", line):
                flush()
                details += 1
                out.append("<details>" + (f"<summary>{self.inline(m.group(1), page)}</summary>" if m.group(1) else ""))
            elif m := re.fullmatch(r"\s*<summary>(.*)</summary>\s*", line):
                flush()
                out.append(f"<summary>{self.inline(m.group(1), page)}</summary>")
            elif details and re.fullmatch(r"\s*</details>\s*", line):
                flush()
                details -= 1
                out.append("</details>")
            elif m := re.match(r"^(#{1,6})\s+(.*)$", line):
                flush()
                n = len(m.group(1))
                anchor = re.sub(r"[^\w\- ]", "", re.sub(r"[`*]", "", m.group(2)).lower()).strip().replace(" ", "-")
                out.append(f'<h{n} id="{esc(anchor)}">{self.inline(m.group(2), page)}</h{n}>')
            elif re.match(r"^\s*\|", line) and i + 1 < len(lines) and re.match(r"^\s*\|[\s:|-]+\|\s*$", lines[i + 1]):
                flush()
                cells = lambda s: [c.strip() for c in s.strip().strip("|").replace("\\|", "\x01").split("|")]
                head = cells(line)
                i += 2
                rows = []
                while i < len(lines) and lines[i].strip().startswith("|"):
                    rows.append(cells(lines[i]))
                    i += 1
                i -= 1
                cell = lambda c: self.inline(c.replace(chr(1), "|"), page)
                scn = [] if mark else [self.scenario_in(r) for r in rows]
                if not mark and (heavy(head, rows) or any(scn)):  # a list of scenarios always gets cards, with each one's timeline (#1045)
                    out.append(cards(head, rows, cell, [self.scenario_card(n) if n else "" for n in scn]))
                else:  # a table marked for a widget (<!-- map -->) is never turned into cards: the widget reads the table (#1043)
                    th = "".join(f"<th>{cell(c)}</th>" for c in head)
                    body = "".join("<tr>" + "".join(f"<td>{cell(c)}</td>" for c in r) + "</tr>" for r in rows)
                    wrap = f' data-widget="{esc(mark)}"' if mark else ""
                    out.append(f'<div class="tablewrap"{wrap}><table><thead><tr>{th}</tr></thead><tbody>{body}</tbody></table></div>')
                mark = ""
            elif re.match(r"^\s*([-*]|\d+\.)\s+", line):
                flush()
                ordered = bool(re.match(r"^\s*\d+\.", line))
                marker = re.compile(r"^\s*\d+\.\s+(.*)$" if ordered else r"^\s*[-*]\s+(.*)$")
                # an item is a list of parts: ["text", str] or ["html", str]; a fenced block indented under an item and
                # blank lines between items stay in the list, so numbered steps with their commands are one list (#1037)
                items: list[list[list[str]]] = []
                while i < len(lines):
                    cur = lines[i]
                    if m := marker.match(cur):
                        items.append([["text", m.group(1)]])
                    elif (fence := re.match(r"^(\s{2,})```(\S*)\s*$", cur)) and items:
                        pad, lang, code = len(fence.group(1)), fence.group(2), []
                        i += 1
                        while i < len(lines) and not lines[i].strip().startswith("```"):
                            code.append(lines[i][pad:] if lines[i][:pad].strip() == "" else lines[i].lstrip())
                            i += 1
                        items[-1].append(["html", f'<pre class="code"><code data-lang="{esc(lang)}">{esc(chr(10).join(code))}</code></pre>'])
                    elif (m := re.match(r"^\s{2,}(\S.*)$", cur)) and items:  # a wrapped continuation line
                        if items[-1][-1][0] == "text":
                            items[-1][-1][1] += " " + m.group(1)
                        else:
                            items[-1].append(["text", m.group(1)])
                    elif not cur.strip():  # a blank line: the list goes on only if the next line is its item or indented
                        j = i + 1
                        while j < len(lines) and not lines[j].strip():
                            j += 1
                        if j < len(lines) and (marker.match(lines[j]) or re.match(r"^\s{2,}\S", lines[j])):
                            i = j
                            continue
                        break
                    else:
                        break
                    i += 1
                i -= 1

                def li(parts: list[list[str]]) -> str:
                    html, first = [], True
                    for kind, val in parts:
                        html.append(val if kind == "html" else (self.inline(val, page) if first else f"<p>{self.inline(val, page)}</p>"))
                        first = False
                    return "<li>" + "".join(html) + "</li>"

                tag = "ol" if ordered else "ul"
                n = int(re.match(r"^\s*(\d+)", line).group(1)) if ordered else 1
                out.append(f"<{tag}{f' start={n}' if n != 1 else ''}>" + "".join(li(t) for t in items) + f"</{tag}>")
            elif line.startswith(">"):
                flush()
                alert = ALERT_RE.match(line)
                quote = []
                while i < len(lines) and lines[i].startswith(">"):
                    quote.append(lines[i].lstrip(">").strip())
                    i += 1
                i -= 1
                if alert:  # paragraphs split at empty quote lines
                    kind = alert.group(1).lower()
                    icon, name = ALERTS[kind]
                    paras: list[str] = []
                    cur: list[str] = []
                    for q in quote[1:] + [""]:
                        if q:
                            cur.append(q)
                        elif cur:
                            paras.append(" ".join(cur))
                            cur = []
                    body = "".join(f"<p>{self.inline(t, page)}</p>" for t in paras)
                    out.append(f'<div class="alert alert-{kind}" role="note"><p class="alert-title"><span aria-hidden="true">{icon}</span> '
                               f"<strong>{esc(name)}</strong></p>{body}</div>")
                else:
                    out.append(f"<blockquote>{self.inline(' '.join(quote), page)}</blockquote>")
            elif re.match(r"^(-{3,}|\*{3,})\s*$", line):
                flush()
                out.append("<hr>")
            elif not line.strip():
                flush()
            else:
                para.append(line.strip())
                mark = ""  # the marker belongs to the table right after it, not to a later one
            i += 1
        flush()
        out += ["</div>"] * len(centered) + ["</details>"] * details
        return self.title(path), "\n".join(out)


LANE_NAME = {"bmc-farm": "BMC", "bcm-mock": "BCM", "slurm": "Slurm", "jira": "Jira", "jira-real": "Jira (real)", "k8s": "Kubernetes",
             "gpu-exporter": "GPU metrics", "auth": "Credentials", "ssh": "SSH", "fault": "Node faults", "netem": "Network", "switch": "Switch",
             "slurm-upgrade": "Slurm upgrade"}
LANE_PLANE = {"bmc-farm": "management", "bcm-mock": "management", "jira": "management", "jira-real": "management", "slurm": "control",
              "slurm-upgrade": "control", "switch": "control", "k8s": "k8s", "gpu-exporter": "monitoring", "ssh": "access", "auth": "access",
              "fault": "management", "netem": "data"}  # the dashboard's layer colours (circuitlayout.js), so a lane matches its part
CARD_WORDS = 20  # a table with a cell longer than this reads better as cards: one block per row (#1045)
CARD_SIGNATURE = 30  # ... or with a first-column command signature longer than this many characters


def _words(cell: str) -> int:
    return len(re.sub(r"`[^`]*`", "x", cell).split())


def heavy(head: list[str], rows: list[list[str]]) -> bool:
    """A table of prose (a long cell) or of long command signatures; short comparison tables stay tables."""
    if len(head) < 2 or not rows:
        return False
    long_cell = any(_words(c) > CARD_WORDS for r in rows for c in r)
    signature = any(r and re.fullmatch(r"`[^`]+`(\s*/\s*`[^`]+`)*", r[0]) and len(r[0]) > CARD_SIGNATURE for r in rows)
    return long_cell or signature


def cards(head: list[str], rows: list[list[str]], cell, extras: list[str] | None = None) -> str:
    """Rows as a description list: the first cell is the title (with a short Ref/# cell before it joined in), each other
    non-empty cell a labelled line; with two columns the second needs no label."""
    lead = 2 if len(head) > 2 and head[0].strip().lower() in ("ref", "#", "id") else 1
    items = []
    for r in rows:
        r = r + [""] * (len(head) - len(r))
        title = " ".join(cell(c) for c in r[:lead] if c)
        body = []
        for h, c in zip(head[lead:], r[lead:]):
            if c.strip():
                label = "" if len(head) - lead == 1 else f'<span class="ck">{cell(h)}</span> '
                body.append(f"<dd>{label}{cell(c)}</dd>")
        prose = " class=\"prose\"" if _words(r[0]) > 12 else ""  # a sentence as the title: not all in bold
        extra = extras[len(items)] if extras else ""
        items.append(f'<div class="card"><dt{prose}>{title}</dt>{"".join(body)}{extra}</div>')
    caption = " · ".join(cell(h) for h in head[:lead])
    return f'<dl class="cards" aria-label="{esc(re.sub(r"<[^>]+>", "", caption))}">{"".join(items)}</dl>'


HELP_SCRIPTS = ("/static/js/helpcopy.js", "/static/js/helpmap.js")  # the only scripts help pages load: same-origin modules, no inline script (CSP, #1047)
SCRIPTS = "".join(f'<script type="module" src="{src}"></script>' for src in HELP_SCRIPTS)

STYLE = (Path(__file__).parent / "static" / "help.css").read_text()  # served at /static/help.css; no inline style (#525, ADR 0047)


def neighbours(groups: list[tuple[str, list[tuple[str, str]]]], current: str) -> str:
    """Previous / Next links at the end of a manual chapter or tutorial, in sidebar order."""
    for label, items in groups:
        slugs = [s for s, _ in items]
        if label in READ_IN_ORDER and current in slugs:
            i = slugs.index(current)
            prev = f'<a class="prev" href="/help/{esc(items[i - 1][0])}" rel="prev">← {esc(items[i - 1][1])}</a>' if i else "<span></span>"
            nxt = (f'<a class="next" href="/help/{esc(items[i + 1][0])}" rel="next">{esc(items[i + 1][1])} →</a>'
                   if i + 1 < len(items) else "")
            return f'<nav class="pager" aria-label="{esc(label)}: previous and next page">{prev}{nxt}</nav>'
    return ""


def page(wiki: Wiki, title: str, body: str, current: str = "", query: str = "") -> str:
    groups = wiki.nav()
    here_group = any(s == current for _, items in groups for s, _ in items)  # only the current page's group opens; none: Manual (#1037)

    def entry(label: str, slug: str, t: str) -> str:
        here = " aria-current=page" if slug == current else ""
        m = re.match(r"(\d+)\.\s+(.*)", t)
        if label != "Tutorials" or not m:
            return f'<a href="/help/{esc(slug)}"{here}>{esc(t)}</a>'
        mins = wiki.minutes(slug)  # a tutorial: its number as a step badge, its title, its duration
        dur = f'<span class="dur">{mins} min</span>' if mins else ""
        return (f'<a class="tut" href="/help/{esc(slug)}"{here}><span class="step">{esc(m.group(1))}</span>'
                f'<span class="t">{esc(m.group(2))}</span>{dur}</a>')

    def head(label: str, n: int) -> str:
        icon, hint = GROUP_INFO.get(label, ("", ""))
        return (f'<summary><span class="gicon" aria-hidden="true">{icon}</span><span class="glabel"><span>{esc(label)}</span>'
                f'{f"<small>{esc(hint)}</small>" if hint else ""}</span> <span class="count">{n}</span></summary>')

    nav = "".join(
        f"<details{' open' if any(s == current for s, _ in items) or (label in OPEN and not here_group) else ''}"
        f' data-group="{esc(label.split()[0].lower())}">' + head(label, len(items))
        + "".join(entry(label, slug, t) for slug, t in items) + "</details>"
        for label, items in groups)
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)} · workbench help</title><link rel="stylesheet" href="/static/tokens.css"><link rel="stylesheet" href="/static/help.css">{SCRIPTS}</head><body>
<a class="skip" href="#content">Skip to content</a>
<header class="top"><a class="back" href="/">← Dashboard</a><strong><a class="home" href="/help/">workbench help</a></strong>
<form class="search" action="/help/search" method="get" role="search"><input type="search" name="q" value="{esc(query)}" aria-label="Search the help" placeholder="Search the help"><button type="submit">Search</button></form></header>
<div class="wrap"><nav class="side" aria-label="Help pages">{nav}</nav><article id="content" tabindex="-1">{body}{neighbours(groups, current)}</article></div></body></html>"""
