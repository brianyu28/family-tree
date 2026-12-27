# Family Tree Generator

A Python script for generating family tree diagrams.

## Example

![Example family tree diagram](examples/example.png)

## Usage

With `python`:

```sh
python main.py examples/example.yaml
```

With `uv`:

```sh
uv run main.py examples/example.yaml
```

## Configuration

All family configuration is stored in a `.yaml` file.

### People

Each person can have a `name` and `secondaryName`. `secondaryName` can be used
for names in other languages, year of birth, or other information to display.
Other properties are ignored.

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
and how. The web viewer opens with it (and calls configs *views*), and the
PNG generator draws it.

```yaml
config:
  origin: ElizabethII        # the person the tree is built around (default: the first person)
  view: family               # family, ancestors or descendants (web only)
  degrees: all               # steps (or generations) from the origin: a number or all (web only)
  partnerSteps: 0            # a partner counts as 0 or 1 steps away (web only)
  siblingSteps: 2            # a sibling counts as 1 or 2 (through a parent) steps away (web only)
  showYears: true            # years line on boxes (web only)
  showBadges: true           # +N badges for hidden relatives (web only)
  highlightLineage: true     # highlight the selected person's ancestors and descendants (web only)
  unnamed: identifier        # boxes of people with no name: identifier, unknown ("Name unknown") or blank
                             # (default: identifier when editing, unknown when view-only; blank for the PNG generator)
  englishFirst: false        # show an English secondaryName before a name in another script (web only)
  expand: []                 # people whose hidden relatives are shown, as if their +N badge were clicked (web only)
  skipExpansion:             # shown, but not expanded any further
    - AndrewMountbattenWindsor
  skipVisit: []              # left out entirely
```

Every field is optional. The PNG generator reads only `origin`,
`skipExpansion`, `skipVisit` and `unnamed`, and always draws everyone reachable from the
origin.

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

(A YAML alias such as `config: *queen` also works.) In the web viewer, switch
between and edit configs in the Views tab. For the PNG, pick one with `--config`:

```sh
uv run main.py examples/example.yaml --config grandchildren
```

Update `FONT_CANDIDATES` in `constants.py` to specify the fonts to use for
rendering the family tree.
