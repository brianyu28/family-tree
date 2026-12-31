# Family Tree

![A family tree with a relationship path highlighted](screenshot.png)

An interactive, browser-based viewer and editor for family trees kept in YAML
files (see [File format](#file-format)). It is plain HTML, CSS and ES modules,
with [d3](https://d3js.org) and [js-yaml](https://github.com/nodeca/js-yaml)
loaded from a CDN, so there is nothing to install or build. Serve this
directory and open it:

```sh
python serve.py
# then visit http://localhost:8000/
```

`serve.py` is `python -m http.server` with caching turned off, so the
browser always picks up updated viewer files. Plain `python -m http.server`
also works, but after updating the viewer you may
need to reload without the cache (Safari ⌥⌘R, Chrome ⇧⌘R).

(It needs to be served over HTTP rather than opened as a `file://` URL so it
can read `examples/`. Files you open or drop in work either way.)

**Hosting on a static site** (GitHub Pages, Cloudflare, Netlify…): those don't
list directories, so add `examples/index.json` naming the files for the
dropdown, e.g. `["family.yaml"]`. An entry can also give a display title, used
for the dropdown, the page title and the overview panel instead of the file
name: `[{"file": "family.yaml", "title": "Our Family Tree"}]`. With only one file listed, the file menu is hidden. Without it, the viewer reads the directory
listing that `serve.py` provides, and falls back to `example.yaml`. Link to a
starting view with the URL parameters under [Links](#links), e.g.
`/?focus=Someone&panel=closed` (with several files, add `file=family.yaml`).

## Viewing

- **Load a family**: pick any file in `examples/` from the dropdown, use
  **Open…**, or drop a `.yaml` file onto the page.
- **Focus and degrees**: double-click anyone to centre the tree on them, then
  choose how many steps out to show (1–6, or **All**). A step is from parent
  to child; under **Options → Tree settings** you choose how far away partners
  (0 or 1 steps) and siblings (1, or 2 through a parent) are:
  - **A partner is 0 steps away** (the default): you see "William and
    Catherine's family" rather than William's alone. Free partner steps can't
    be chained, so an ex-partner's ex-partner still costs a step.
  - **A sibling is 2 steps away** (the default) counts the usual way, through
    a parent, matching degrees of kinship (a first cousin is 4). With **1**,
    1 step shows someone's immediate family: parents, siblings, partners and
    children.
- **Ancestors and descendants**: switch the **Family** menu to **Ancestors**
  (an ancestor or pedigree chart) or **Descendants** (a descendant chart,
  with partners) to show only those lines, 1–6 generations or all of them.
- **Reset**: **↺ Reset** goes back to the view the page opened with (or, after
  switching views, that view as saved): the
  same focus and depth, nobody extra selected, no highlighted path or lineage,
  hidden or revealed relatives back as they were, and the search box cleared.
  (On a computer, <kbd>Esc</kbd> clears just the selection and highlights.)
- **Clear focus**: the **×** on the focus chip shows everyone, with nobody's
  family given priority in the layout. Picking a number or a view refocuses
  on the selected person.
- **Lineage**: selecting someone highlights their lines up through all their
  ancestors and down through all their descendants. Turn this off under
  **Options**.
- **Hidden relatives**: a **+N** badge on a box counts relatives who aren't
  shown (parents, children and partners, plus siblings when a sibling is 1
  step away). Click it to reveal them without changing focus; the badge turns
  into **−**, which hides them again (and anyone revealed from them).
- **Stable layout**: revealing or hiding people (badges, degrees, *Hide
  ancestors*, the Outline) and editing keep everyone else in the same
  order. New people go beside the relatives they were revealed from, and
  the tree moves only to make room. **Options → Tidy layout** (or <kbd>t</kbd>) lays
  out the current view from scratch, with the fewest crossing lines.
  Changing the focus or loading a file always gives a tidy layout.
- **Small screens**: on screens 820px wide or less (phones), the side panel
  starts closed so the tree gets the whole screen, and the file and editing
  buttons, legend and keyboard hints are hidden. Phones open
  **view-only** (see Editing). Tapping someone selects
  them and shows a one-line summary (name, years, relationship to the focus
  person) at the bottom; tap it, or **☰**, for their full details, and
  **✕** beside the tabs to close them again.
- **Zoom**: scroll or pinch, or use the zoom bar in the bottom-right corner
  (**−**, slider, **+**, **Fit**).
- **Animation**: view changes animate; turn this off under **Options**
  (**Animate changes**). It starts off if your system asks for reduced
  motion.
- **Find**: press <kbd>/</kbd> and type any part of a name, secondary name or
  identifier.
- **English names first**: when someone's name is in another script and their
  secondary name is in English (*王小明*, *Oscar Wang*), **Options → English
  names first** swaps the two everywhere names are shown: boxes, panels,
  search results, relationships and dates. It doesn't change the file, and is
  only offered when it would make a difference. "English" here means the Latin
  alphabet, so pinyin counts; a secondary name with digits (*1940–1973*) doesn't.
- **Hide ancestors / Collapse here** (Details panel) tuck parts of the tree
  away *in this view only*. **Hide ancestors** hides a person's parents and
  everyone above, plus relatives only connected through them (aunts,
  cousins). Their box gets a **↑N** badge; click it to bring them back.
  **Collapse here** stops the view expanding beyond that person (a dashed
  **+N** badge; click to expand). The Outline lists both with one-click
  undo, and they're kept in the URL.
- **Views** are the file's saved views of the tree, its `config` and
  `configs` (see [Config](#config)). The file opens with
  its `config`; the **Views** tab lists the others to switch between (viewers
  too, in view-only mode). A view sets the focus person,
  Family/Ancestors/Descendants and how many degrees, how many steps partners
  and siblings count as, whether boxes show years, badges and the lineage
  highlight, whether English names come first, whose hidden relatives are shown (`expand`), and who's left out
  (`skipVisit`; focusing on someone always shows them) or not expanded beyond
  (`skipExpansion`, a dashed **+N** badge). The toolbar, **Options → This
  view** and badges change what's shown without changing the file; once it
  differs, the tab offers **Save to view** (which also leaves out anyone
  hidden or collapsed) and **Revert**. When editing, the tab also edits every
  setting of a view, adds one from what's shown, renames, deletes, and picks
  the default. **Animate changes** is a setting of the device, not a view.

## Relationships

The **Relationship** tab names how two people are related, in both
directions, and highlights it on the tree. For blood relatives it lists their
**common ancestors** and highlights both people's lines up to them. Switch to
**Shortest connection** to see the fewest steps between them instead (this is
the only option for people related by partnership). The **Details** tab also
shows each person's relationship to whoever is in focus.

- Blood relatives are named from their nearest common ancestors: *great-grandparent*,
  *great-aunt/uncle*, *first cousin once removed*, *third cousin*, and *half-*
  variants when the two lines descend through different partnerships.
- When people are related in more than one way (common in royal families),
  every relationship is listed. In `examples/royal-extended.yaml`, Philip is
  Elizabeth II's *partner, second cousin once removed and third cousin*.
- Relationships by partnership cover step-parents, stepchildren and
  step-siblings, parents-, children- and siblings-in-law (including your
  partner's sibling's partner), and *X's partner*.
- Anything else falls back to a chain along the shortest path, e.g.
  *sibling's partner's sibling*.

Terms are gender-neutral (*aunt/uncle*, *step-sibling*), since the format has
no gender field.

## File format

A family is one `.yaml` file. [`examples/example.yaml`](examples/example.yaml) is a
small one.

### People

Each person can have a `name` and `secondaryName`. `secondaryName` can be used
for names in other languages, year of birth, or other information to display.
See [Optional fields](#optional-fields) for
the rest.

```yaml
ElizabethII:
  name: Queen Elizabeth II
```

### Relationships

Relationships specify parents and children. `current` optionally indicates
whether the relationship is current.

```yaml
- partners:
    - ElizabethII
    - Philip
  children:
    - CharlesIII
    - Anne
    - AndrewMountbattenWindsor
    - Edward
```

### Config

A config is a saved view of the tree: who it's built around, who it shows
and how. The viewer opens with it, and calls configs *views*.

```yaml
config:
  origin: ElizabethII        # the person the tree is built around (default: the first person)
  view: family               # family, ancestors or descendants
  degrees: all               # steps (or generations) from the origin: a number or all
  partnerSteps: 0            # a partner counts as 0 or 1 steps away
  siblingSteps: 2            # a sibling counts as 1 or 2 (through a parent) steps away
  showYears: true            # years line on boxes
  showBadges: true           # +N badges for hidden relatives
  highlightLineage: true     # highlight the selected person's ancestors and descendants
  unnamed: identifier        # boxes of people with no name: identifier, unknown ("Name unknown") or blank
                             # (default: identifier if the file opens for editing, unknown if for viewing)
  englishFirst: false        # show an English secondaryName before a name in another script
  expand: []                 # people whose hidden relatives are shown, as if their +N badge were clicked
  skipExpansion:             # shown, but not expanded any further
    - AndrewMountbattenWindsor
  skipVisit: []              # left out entirely
```

Every field is optional.

#### Multiple configs

List other views under `configs`, by name. `config` is the default, and can be
a config of its own or the name of one of `configs`:

```yaml
configs:
  queen:
    origin: ElizabethII
  grandchildren:
    origin: CharlesIII
    view: descendants
    degrees: 2

config: queen
```

(A YAML alias such as `config: *queen` also works.) Switch between and edit
configs in the **Views** tab.

### Optional fields

Besides `name` and `secondaryName`, the viewer shows and edits these:

| Field | Shown as |
| --- | --- |
| `born`, `died` | Dates; a years line on each box (toggle under **Options**) |
| `birthPlace`, `deathPlace` | With the dates in the Details panel |
| `burialPlace`, `burialPlot` | “Buried …” in the Details panel, with a map link for the place, e.g. `"St George's Chapel, Windsor Castle"` and `"King George VI Memorial Chapel"` |
| `fullName` | The formal or legal name (e.g. *Charles Philip Arthur George* for *King Charles III*), under the name in the Details panel when it differs; searchable. Boxes keep showing `name` |
| `maidenName`, `previousName` | “née …” under the name; both are searchable |
| `gender` | Female, male or unspecified (relationship terms stay neutral) |
| `notes` | Free text |
| `married`, `marriagePlace` | On a relationship, in the partnership panel |

Dates are free text, so they can keep whatever precision the source has:
`"1910-06-15"`, `"1832-08"`, `"1893"`, `"1883/1884"`, `"c. 1831"`,
`"before 1935"`. Full dates are shown as “15 Jun 1910”. Quote them in YAML;
if you don't, the viewer converts the date back into text when loading. If you
know the day but not the year, write `"????-01-09"`, or `"c. 1992-04-18"` for a
guess at the year. Every format the viewer understands is listed in
`DATE_FORMATS` in [`js/dates.js`](js/dates.js); anything else is shown as
written.

Any other field is a **custom field**. It's shown under *Custom fields* in
the Details or partnership panel, where you can edit its value, rename it,
remove it, or add a new one. Nested values (lists or maps) are shown
read-only; edit those in the YAML tab. On export, the fields above come
first in a fixed order, followed by custom fields in their original order.

## Partnerships

Click a line to select that partnership (or a single parent's family). Its
lines and people are highlighted, and the **Details** tab shows the partners
and children. From there you can mark it current or former, add or remove a
child or a second partner, or delete the partnership. Deleting keeps the
people and only removes the link between them. Click a box to go back to that
person.

To record a guess, tick **Speculative**. This adds `speculative: true` to the
relationship in the file, draws its lines dotted, tags it "guess", and the
**Relationship** tab warns when a connection depends on it.

## Outline

The **Outline** tab shows the family as a nested checkbox list: each person,
then their partnerships, then their children. Unchecking someone hides them
and everyone listed under them; <kbd>⌥</kbd>-click toggles one person. The
hidden set can be saved to the current view (**Save hidden to view**).

## Dates

The **Dates** tab lists birthdays and wedding anniversaries over the coming
year, soonest first, for the people in the **Current view** or **Everyone**
in the file. Click a name to go to that person. A date with a
month but no day comes at the end of its month, marked **?**. **Not listed**,
at the bottom, has the dates that can't be placed (only a year, say) and the
people with no dates at all.

- **Who's living**: anyone without a `died`, up to 105 years old. If someone
  has died but you don't know when, `died: "unknown"` leaves them out.
- **Anniversaries** are for current partnerships with a `married` date, where
  everyone is presumed living.
- 29 February is marked on 1 March in other years.

These rules are constants at the top of [`js/dates.js`](js/dates.js). To
support another date format, add a line to `DATE_FORMATS` there.

## Timeline

The **Tree | Timeline** switch at the top left (or <kbd>l</kbd>) draws the
people shown as bars on a timeline instead, oldest first. Degrees, hidden
people and everything else that decides who's in view work the same on both.
Click a bar to select that person: their lifetime is shaded, and anyone who
wasn't alive during it is dimmed, apart from their own ancestors and
descendants. Double-click to focus on them.

- A solid bar is what's known: up to someone's death, or else until they were
  last known to be alive (a marriage, or the birth of a child).
- A dotted line is a guess, to about 75 years old, or to the limit given by a
  `died` like `before 1930`. A dotted circle marks an uncertain year.
- Who's living is decided as for [Dates](#dates).
- People with no birth year can't be placed. They're counted at the top and
  listed at the bottom.

The rules are in [`js/timeline.js`](js/timeline.js).

## Editing

Select a person to edit their name, secondary name, identifier (renaming
updates every reference), and to:

- add a parent, partner, child or sibling, either a new person or someone
  already in the file;
- mark a partnership as current or former (former partnerships are drawn
  dashed), unlink a child, or delete a relationship;
- leave them, or their relatives beyond them, out of the current view, or
  start the view from them (**Set as origin**);
- delete them.

**Edit** at the top of the panel turns editing on, and **Done** goes back to
viewing. It works the same on computers and phones. Which one a file opens in
depends on where it's from:

- A file the site can save (see *Saving to the host* below) opens for viewing,
  with an **Edit** button for people whose edits the site takes.
- Any other file, such as your own, opens with editing on. On a phone it's
  view-only, because edits made there are hard to get off the device.

Add `edit=1` to the URL to open any file with editing on, or `edit=0` for no
editing at all, e.g. for a read-only family site. Viewing hides the editing
fields, add/delete buttons, YAML tab and file buttons. Phones hide the YAML
tab and file buttons while editing too (`edit=1` shows the YAML tab).

Every change can be undone: with **Undo** on the message it shows, the undo and
redo buttons beside **Done**, or <kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd>. Edits are also
saved in the browser, so a reload offers to restore them. But they stay on
that device until submitted or exported. Until then a bar says so, with
**Submit changes** (or **Export**), **Discard**, which goes back to the tree
without your changes, and **Hide**, which hides the bar and keeps them. Closing
or reloading the tab asks for confirmation. This compares the tree itself, so
undoing back to the original clears it. Mobile browsers mostly skip the close
prompt; the bar still shows.

**Options → Export YAML**
downloads the file in the same layout as the examples, keeping any extra
fields. While there are unsaved
edits, **Options** shows a dot. The **YAML** tab shows the live source and lets
you edit it directly.

**Saving to the host**: a hosted site can let people save their edits back
to it instead of exporting a file. Give the file's `examples/index.json`
entry a `save` field with an address on the site, and the version of the
file being served:

```json
[{ "file": "family.yaml", "title": "Our Family Tree",
   "save": { "url": "/api/save", "base": "<version id, e.g. a git commit>" } }]
```

The viewer asks `GET <url>?file=family.yaml` whether this person may submit.
An answer of `{"submit": true}` shows **Submit changes** in **Options** and on
the unsaved-changes bar, in place of Export (which stays in **Options**). Submitting (with an optional note)
sends `POST <url>` with JSON `{"file", "base", "yaml", "note"}`, where `base`
is the version the edits started from. The site answers:

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `{"commit", "message"?}` | Saved. `commit` becomes the new base, so a second submit works before the site has updated. `message` is shown with "Saved." |
| 403 | `{"message"?}` | This person may not submit. |
| 409 | `{"message"?}` | The file changed since it was opened. The edits stay; the viewer offers to export them and load the latest version. |
| other | `{"message"?}` | Not saved; the edits stay. |

How the site checks who's signed in and stores the file is up to it. With
no `save` field (any plain static host, `serve.py`, or a file opened or
dropped in), nothing changes.

**Options → Export PNG** saves the tree as it is shown now (everyone currently
visible, not just the part in view) as an image, without the focus,
selection or lineage highlighting, or the badges for showing and hiding relatives.

## Keyboard

| Key | Action |
| --- | --- |
| <kbd>/</kbd> | Find a person |
| <kbd>1</kbd>–<kbd>6</kbd>, <kbd>a</kbd> | Degrees shown (<kbd>a</kbd> = all) |
| <kbd>f</kbd> | Focus the selected person |
| <kbd>c</kbd> / <kbd>0</kbd> | Centre on selection / fit everything |
| <kbd>t</kbd> | Tidy layout |
| <kbd>l</kbd> | Switch between tree and timeline |
| <kbd>+</kbd> / <kbd>−</kbd> | Zoom in / out |
| <kbd>Esc</kbd> | Clear selection and highlights |
| <kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd> | Undo / redo |

## Links

The address bar tracks the current view, so you can copy it to share or
bookmark a view, e.g.
`/?file=royal-extended.yaml&focus=William&deg=2&sel=Harry`. Parameters:
`file` (a file in `examples/`; left out when there is only one), `config` (one of the file's `configs`;
left out for the default view), `focus` (empty when cleared), `mode`
(`family`, `anc` or `desc`), `deg` (`1`–`6` or `all`), `sel` (empty for nobody
selected; otherwise the focus person is selected), `rel` (a selected
partnership, by its position in `relationships`), `show=timeline`, `tab` (`relate`,
`outline`, `dates`, `views`, `yaml`), `dates=all` (the Dates tab lists
everyone), `partner` / `sibling` (steps, when they differ from the view), `edit` (`1`/`0`, see Editing), `a`/`b` for the Relationship tab, and `panel=closed`
to start with the side panel closed (clicking someone opens it).
The URL is updated in place with `history.replaceState`, so clicking around
doesn't add browser history and Back leaves the page as usual. The link
describes the view, not your edits: uploaded files and unsaved changes aren't
part of it.

## Layout

The viewer has its own layout in JavaScript (`js/layout.js`), one row per
generation:

- Generations are assigned by breadth-first search from the focus person. People joined by partnerships form
  rigid blocks.
- Block order within each generation starts from a walk down the tree that
  places an in-law's parents and siblings as soon as the in-law is reached.
  It's then refined by barycentre sweeps, swaps of neighbouring blocks, and
  trying each block at every position in its row, to minimise crossing lines.
- **The focus person's family comes first.** Within a couple, the partner
  closer to the focus pulls harder toward their own parents. Ties between
  orderings with equal crossings go to the one with shorter lines on the
  focus's side. So the focus's siblings and cousins stay together, and
  in-law families take the longer lines. Change the focus to change whose
  family gets priority.
- Partners someone has children with sit directly beside them; childless
  partners go further out, so a child line never drops from beside the
  wrong partner.
- **Changes keep the order.** When the view changes but the focus doesn't,
  blocks already shown keep their left-to-right order. A new block starts
  at the average position of the relatives it shares a family with, and is
  then moved to wherever it crosses the fewest lines. A block already shown
  moves only if that removes a crossing. Everything is then shifted so the
  people already shown stay where they were. If fewer than a third of the
  people in the new view were shown before (e.g. going from 1 degree to
  *All*), the view is laid out from scratch instead. **Tidy layout** does
  that on request.
- Horizontal positions are solved iteratively. Each block is pulled toward
  its parents and children, and isotonic regression keeps boxes from
  overlapping.
- Lines: child lines from different families run on separate lanes so they
  never lie on top of each other. A line that has to skip a generation
  (intermarriage can force this) is routed through a gap rather than
  through someone's box. Each family's lines have a thin background-coloured
  outline, so where two families' lines cross, the one on top shows a small
  break.

Families that intermarry across several generations (see the full view of
[`royal-extended.yaml`](examples/royal-extended.yaml)) may still have a
few unavoidable crossings; focused views are usually clean.

## Tests

The model, relationship naming, date and layout code have no DOM dependencies and
are covered by Node's built-in test runner:

```sh
# from the repository root
node --test tests/*.test.mjs
```
