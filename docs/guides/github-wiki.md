# Publishing the GitHub Wiki

The repository's Wiki tab is **generated** from `docs/` (the manual, the guides, the architecture notes and the ADRs).
Edit the files in `docs/`, never the wiki: the next sync overwrites it. The same pages are also available inside the
web page (**? Help**), see [the web page](../manual/05-web-page.md).

## First time

GitHub creates the wiki's git repository only when its first page is saved in the browser:

1. Open the repository on GitHub, then the **Wiki** tab, then **Create the first page**, and save it with any text.
2. Run the sync (below). It replaces that page with the generated ones.

## Automatic publishing

The wiki shows released documentation. A GitHub Actions workflow (`.github/workflows/wiki.yml`) publishes it, using the repository's own `GITHUB_TOKEN`.

- **When:** after a push to `main` (the release merge) that changes `docs/`, `scripts/sync_wiki.py` or `webui/wiki.py`.
- **Check it:** open the repository's **Actions** tab and read the run.
- **Preview unreleased docs:** choose **Run workflow** and pick the branch `dev`. It publishes the branch it runs on.
- **Without CI:** use the command below.

## Every time the docs change (by hand, when CI is not an option)

```bash
python scripts/sync_wiki.py --push
```

It clones the wiki repository, replaces its pages, and commits and pushes only when something changed. It prints the
page count, and never the access token. If the wiki repository does not exist yet it says so and what to do.

To look at the result without publishing:

```bash
python scripts/sync_wiki.py --out /tmp/wiki-preview
```

## When the web page changes

The manual, the tutorials and the guides describe the web page in words and in screenshots, and the wiki copies both. A change to the page's look, a label, a button or a tab makes them stale without any test failing. So with every such change:

1. Find the pages that mention it: `grep -rn "LABEL" docs/` for each renamed or moved label, button or tab.
2. Update the words, including each tutorial's **On the web page** steps.
3. Regenerate the screenshots: `.venv/bin/python scripts/doc_shots.py`, then commit only the images of what changed.
4. Check the in-page help shows the change (`/help/`), then publish the wiki (it is published when a release merges to `main`, or by hand as above).

## What you get

| In the wiki | From |
|---|---|
| `Home` | the manual's README as a landing page: the hero art, "Start here" in three steps, a grid of six illustrated links (Install, Use, Break things, Watch it, Configure, Fix it; `TILES` in `scripts/sync_wiki.py`), then the chapter table |
| `Manual-NN-...` | `docs/manual/` |
| `Guide-...` | `docs/guides/` |
| `Architecture-...` | `docs/architecture/` |
| `ADR-NNNN-...` | `docs/adr/` |
| `_Sidebar`, `_Footer` | generated: navigation, each group with a small icon (`group-*.svg`, decorative, the label is text) and a "generated from docs/" note; every page also ends with an **Edit this page** link to its source on `dev` (a wiki footer is the same on every page, so the link sits at the end of each page) |

Links between pages become wiki links, images are copied to `images/`, and a link to a file outside `docs/` (for
example `SPEC.md`) opens that file in the repository.

## Constructs a page may use

The same markdown is shown on GitHub, in the wiki and in the page's **? Help** (`webui/wiki.py`, a small renderer with a
fixed subset). Use only these; anything else is escaped in the help.

| Write | Help | Wiki |
|---|---|---|
| `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]` then `> text` | a box with an icon and a text label | kept as is (GitHub alerts) |
| `> [!HOOD]` (under the hood), `> [!DIDYOUKNOW]` | the same kind of box | rewritten to a quote headed by `**🔧 Under the hood**` or `**💡 Did you know?**` |
| `<details><summary>Title</summary>` ... `</details>` | collapsible block | same |
| `<p align="center"><img src="..." alt="..." width="720"></p>` | centred image | image path rewritten to `images/` |
| `<picture>` with `<source media srcset>` and an `<img>` | the `<img>`, and the `prefers-color-scheme: dark` source when it is inside `docs/` | `srcset` and `src` rewritten |
| an image, then an italic line (`*caption*`) | `<figure>` with a caption | plain image and italic line |
| `<kbd>Ctrl</kbd>` | key cap | same |

Illustrations come from `docs/assets/art/` ([brand and art](brand-assets.md)); the wiki copies them to `images/art-NAME.svg`.

Code snapshots come from `docs/assets/snapshots/` (same guide); the wiki copies them to `images/snap-NAME.svg`.

A project callout kind that GitHub does not know would show as a plain quote in the repository view, which is acceptable.
Check in a wiki preview that the five GitHub kinds render as alerts in the Wiki; if they do not, rewrite them as the two project kinds are.

## Keep pages short to read

A page is for someone doing a task, not for reading top to bottom. Lead with what to do and the copy-paste command, then why.

- Steps go in a numbered list, one action each.
- Comparisons and option lists go in a small table.
- A paragraph is about 4 lines; split it, or make it a list.
- Rarely needed background goes in a short **Details** section at the end, or links to the ADR instead of repeating it.

`python scripts/check_wiki_shape.py` (run by `validate.sh` and `tests/test_wiki_shape.py`) fails on a published page with:
- a paragraph over 150 words;
- more than 120 lines under one heading without a subheading;
- in a manual, guide or agent page, a paragraph or list item over 70 words (a how-to is one action per line).

`--table` prints the ranked audit of every page: lines, words, longest paragraph, longest run, headings, tables, code blocks, images, longest list.

Two lists in the script hold the exceptions:
- `ALLOW`: a page left as it is on purpose, with the reason (today: ADRs, which record a decision as taken).
- `STEP_TODO`: pages not yet rewritten for the 70-word rule. It only shrinks: remove a page when it passes, never add one. The test fails when a listed page already passes.
