# MC Mod Hub design rules

Read this before you change `public/styles.css`, `public/index.html`, `public/admin.html` or the markup that `public/app.js` and `public/admin.js` build. It is short on purpose. If a change needs something this file does not cover, add the rule here first, then build it.

## Reference

**Modrinth** (modrinth.com: the Discover pages, a project page and the settings pages). Modrinth is the mod site MC Mod Hub searches first, and the look Minecraft players now expect from a mod catalog. Values below come from Modrinth's live Discover page for mods (its styles and a 1920px screenshot), read on 2026-12-20, plus Modrinth's dark theme, which is its default. MC Mod Hub should feel like that:

- A light gray page with rounded white cards that float on a soft shadow. No hard borders around cards.
- A slim top bar: the name and icon on the left, a few plain links, and the account link on the right.
- Content types (Mods, Resource packs, Shaders...) as a row of pills inside one rounded bar. The current pill is filled green with white text.
- One big rounded search box with a magnifier icon.
- Results show the icon, a bold name, a gray description and small rounded tags.
- One brand color: Modrinth green, for the main button, the current pill, links and focus. Everything else is gray.
- Rounded shapes everywhere: 16px cards, 12px buttons and inputs, full pills for tags.
- A dark theme that follows the system setting, close to Modrinth's own dark theme.

What we change on purpose:

- No Inter webfont. The app loads nothing from outside the container, so it asks for `Inter` first and falls back to system fonts.
- Modrinth's green `#00af5c` with white text is 2.9:1, under WCAG AA. In light mode the button is `#00843f` (4.8:1) and green text is `#007a45` (4.6:1 on the page). In dark mode the button is Modrinth's `#1bd96a` with dark text (9.5:1).
- The results stay a sortable table, because sorting and filtering across sources is the app's main feature. The table sits in a rounded card and its rows look like Modrinth's list rows.
- Source tags (modrinth, curseforge...) are neutral gray pills with a small colored dot for the source, not colored text, so they read in both themes.
- The old LimeTorrents-style gradient banner and dark green nav bar are gone.
- No Modrinth logo or wording. MC Mod Hub keeps its own name and block icon.

## Colors

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#ebebeb` | `#16181c` | Page background. |
| `--surface` | `#ffffff` | `#26292f` | Cards, table, search box, header. |
| `--raised` | `#f5f5f5` | `#2e3138` | Pill bar, secondary button, hovered row, input background. |
| `--line` | `#e0e0e0` | `#3a3e46` | Rules between rows and inside cards. Not for controls. |
| `--control` | `#8a8f96` | `#6c737d` | Borders of inputs and selects. 3:1. |
| `--text` | `#2c2e31` | `#b0bac5` | Body text. |
| `--heading` | `#1a1c1e` | `#ecf9fb` | Names, titles. |
| `--muted` | `#5c6066` | `#96a0ab` | Descriptions, meta, table header text. 5.3:1 or more. |
| `--brand` | `#00843f` | `#1bd96a` | Main button, current pill. |
| `--brand-ink` | `#ffffff` | `#16181c` | Text on `--brand`. |
| `--link` | `#007a45` | `#1bd96a` | Links and green text. |
| `--brand-soft` | `#e3f5ea` | `#1a3326` | Light green fill: "new" notices, chosen category tile. |
| `--warn` | `#9a6400` | `#f0b44c` | Medium trust, notices that need a look. |
| `--danger` | `#c0392b` | `#ff6b6b` | Errors, low trust, failed sources. |
| `--shadow` | `0 1px 3px rgba(50,50,100,.1), 0 1px 2px rgba(50,50,100,.2)` | `0 1px 3px rgba(0,0,0,.4)` | Cards. Modrinth's card shadow. |

Edition tags: Java `#2255aa` on `#e3ecfb` (dark `#8ab4f8` on `#1d2a3f`), Bedrock `#a34a00` on `#fdeee0` (dark `#f0a35e` on `#3a2614`).

## Fonts

- One family: `Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif`, 15px body, line height 1.5.
- App name in the top bar: 18px, weight 700.
- Page and section titles: 18px weight 700 for a view title, 15px weight 700 for a card title. No capitals for effect.
- Result names: 15px weight 700 in `--heading`. Descriptions 13px `--muted`.
- Table headers: 12.5px weight 600 `--muted`, normal case.

## Spacing and shape

- Base unit 4px. Page side padding 24px, max width 1200px. Cards 16px inside, 12 to 16px apart.
- Corners: 16px cards, 12px buttons, inputs and the pill bar, 999px pills and tags, 8px icons.
- Shadows: `--shadow` on cards and the header; nothing else.

## Panels

- A card (`.panel`, `.sidebar-box`, `.detail-header`, `.filters-bar`, `.category-tile`, the results table) is `--surface`, 16px corners, `--shadow`, no border.
- Card titles are plain bold text inside the card, not colored header bars.
- The notice board is a card; a new item has a small green "New" pill.

## Tables

- The results table sits in a card with 16px corners and hidden overflow.
- Header row: `--surface`, 12.5px weight 600 `--muted`, normal case, a 1px `--line` rule under it.
- Rows: 10px 12px padding, a 1px `--line` rule between rows, hover `--raised`. The icon is 32px with 8px corners.

## Forms and buttons

- Inputs and selects: `--raised` background, 1px `--control` border, 12px corners (8px in the filter bar), 8px 12px padding. Focus: 2px `--brand` outline.
- The main search box: `--surface`, 12px corners, a magnifier drawn with CSS, the "Search" button inside on the right.
- Main button (`.btn`): `--brand` with `--brand-ink`, 12px corners, weight 600.
- Secondary button (`.btn.secondary`): `--raised`, `--text`, no border. Hover: a slightly darker fill.
- Small buttons (`.btn.small`): 6px 12px padding, 13px text.

## Tags

- Pills, 12px, weight 500, 2px 8px padding, 999px corners, 1px `--line` border, `--muted` text, transparent fill. Like Modrinth's project tags.
- Version tags use the same pill.
- Source tags add a 7px colored dot before the name (the source's own color). The dot is decoration; the name carries the meaning.
- Category pills: inside a rounded `--raised` bar; the current one is filled `--brand` with `--brand-ink`.

## Words in the UI

- Sentence case: "Browse by category", "New posts", "My mods", "Admin config". No ALL CAPS headings.
- Keep source names as each site writes them (Modrinth, CurseForge, PlanetMinecraft).

## Do not

- Do not load webfonts, icons or scripts from outside the container.
- Do not use gradients or colored header bars.
- Do not use square corners on cards or buttons.
- Do not put white text on the light green.
- Do not color whole source tags; use the dot.
