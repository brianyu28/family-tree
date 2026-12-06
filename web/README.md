# Family Tree web viewer and editor

![Web viewer showing a relationship path](screenshot.png)

An interactive, browser-based viewer and editor for the family YAML files
used by the [PNG generator](../README.md). It is plain HTML, CSS and ES
modules, with [d3](https://d3js.org) and
[js-yaml](https://github.com/nodeca/js-yaml) loaded from a CDN, so there is
nothing to install or build. Serve the **repository root** (not this
directory) and open `/web/`:

```sh
python -m http.server 8000
# then visit http://localhost:8000/web/
```

(It needs to be served over HTTP rather than opened as a `file://` URL so it
can read `examples/`. Files you open or drop in work either way.)

## Viewing

- **Load a family**: pick any file in `examples/` from the dropdown, use
  **Open…**, or drop a `.yaml` file onto the page.
- **Focus and degrees**: double-click anyone to centre the tree on them, then
  choose how many steps out to show (1–6, or **All**). By default a partner
  doesn't count as a step, so you see "William and Catherine's family" rather
  than William's alone; change this under **Options**. Partner hops can't be
  chained for free, so an ex-partner's ex-partner still costs a step.
- **Hidden relatives**: a badge on a box counts relatives who aren't shown.
  Click it to reveal them without changing focus.
- **Find**: press <kbd>/</kbd> and type any part of a name, secondary name or
  identifier.
- `config.skipExpansion` is respected (toggle under **Options**), and people
  in `config.skipVisit` start out hidden.

## Relationships

The **Relationship** tab names how two people are related, in both
directions, and highlights the shortest connection on the tree. The Person
tab also shows each person's relationship to whoever is in focus.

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

## Outline

The **Outline** tab shows the family as a nested checkbox list: each person,
then their partnerships, then their children. Unchecking someone hides them
and everyone listed under them; <kbd>⌥</kbd>-click toggles one person. The
hidden set can be written back to the file as `config.skipVisit`.

## Editing

Select a person to edit their name, secondary name, identifier (renaming
updates every reference), and to:

- add a parent, partner, child or sibling, either a new person or someone
  already in the file;
- mark a partnership as current or former (former partnerships are drawn
  dashed), unlink a child, or delete a relationship;
- set `skipExpansion`, `skipVisit` or `origin` for that person;
- delete them.

Every change can be undone (<kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd>). Edits are also
saved in the browser, so a reload offers to restore them. **Export YAML**
downloads the file in the same layout as the examples, keeping any extra
fields, ready for [`main.py`](../README.md#usage). The **YAML** tab shows the live source and lets
you edit it directly.

## Keyboard

| Key | Action |
| --- | --- |
| <kbd>/</kbd> | Find a person |
| <kbd>1</kbd>–<kbd>6</kbd>, <kbd>a</kbd> | Degrees shown (<kbd>a</kbd> = all) |
| <kbd>f</kbd> | Focus the selected person |
| <kbd>c</kbd> / <kbd>0</kbd> | Centre on selection / fit everything |
| <kbd>Esc</kbd> | Clear selection and highlighted path |
| <kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd> | Undo / redo |

## Links

The address bar tracks the current view, so you can copy it to share or
bookmark a view, e.g.
`/web/?file=royal-extended.yaml&focus=William&deg=2&sel=Harry`. Parameters:
`file` (a file in `examples/`), `focus`, `deg` (`1`–`6` or `all`), `sel`,
`tab` (`relate`, `outline`, `yaml`), and `a`/`b` for the Relationship tab.
The URL is updated in place with `history.replaceState`, so clicking around
doesn't add browser history and Back leaves the page as usual. The link
describes the view, not your edits: uploaded files and unsaved changes aren't
part of it.

## Layout

The viewer has its own layout in JavaScript (`js/layout.js`), styled after
the PNG renderer:

- Generations are assigned by breadth-first search from the focus person, as
  in [`src/graph.py`](../src/graph.py). People joined by partnerships form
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
- Horizontal positions are solved iteratively. Each block is pulled toward
  its parents and children, and isotonic regression keeps boxes from
  overlapping.

Families that intermarry across several generations (see the full view of
[`royal-extended.yaml`](../examples/royal-extended.yaml)) may still have a
few unavoidable crossings; focused views are usually clean.

## Tests

The model, relationship naming and layout code have no DOM dependencies and
are covered by Node's built-in test runner:

```sh
# from the repository root
node --test web/tests/
```
