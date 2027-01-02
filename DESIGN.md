---
name: Circuit
description: Cobalt fields, white planes, and yellow highlights, in one variable typeface, for the website and Circuit Studio.
colors:
    cobalt: "#0a47b8"
    cobalt-deep: "#08337f"
    navy: "#0a1a36"
    yellow: "#f8e347"
    yellow-deep: "#e8cd1c"
    signal-red: "#d42a2f"
    on-cobalt: "#ffffff"
    on-cobalt-soft: "#c9d7f5"
    paper: "#ffffff"
    mist: "#eff2f9"
    ink: "#11141b"
    soft-ink: "#49536a"
    line: "#d3d9e7"
    head: "#e4e9f4"
    edge: "#7b86a0"
    code-text: "#e6ecfa"
    removed: "#c0262c"
    added: "#11733b"
    warning: "#b35a00"
    warning-strong: "#f0a030"
    selected: "#fff7c2"
    night-paper: "#0b1122"
    night-mist: "#121a30"
    night-ink: "#f1f4fb"
    night-soft-ink: "#a9b4cc"
    night-line: "#26314d"
    night-head: "#18223d"
    night-link: "#9cb9ff"
    night-removed: "#ff8086"
    night-added: "#5fd38f"
    night-warning: "#ffad4f"
    night-selected: "#3a3510"
typography:
    display:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "8.07vw"
        fontWeight: 700
        lineHeight: 0.94
        letterSpacing: "-0.035em"
        fontVariation: "'wdth' 94"
    headline:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "6.25vw"
        fontWeight: 700
        lineHeight: 1.08
        letterSpacing: "-0.04em"
    title:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "clamp(30px, 3.2vw, 44px)"
        fontWeight: 700
        lineHeight: 1.2
        letterSpacing: "-0.03em"
    body:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "16.5px"
        fontWeight: 400
        lineHeight: 1.75
    body-studio:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "15px"
        fontWeight: 400
        lineHeight: 1.5
    label:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "12px"
        fontWeight: 700
        letterSpacing: "0.08em"
        fontVariation: "'wdth' 115"
    wordmark:
        fontFamily: "Special Gothic, Segoe UI, system-ui, sans-serif"
        fontSize: "24px"
        fontWeight: 700
        letterSpacing: "0.04em"
        fontVariation: "'wdth' 125"
    mono:
        fontFamily: "ui-monospace, Cascadia Code, SFMono-Regular, Menlo, Consolas, monospace"
        fontSize: "12.5px"
        fontWeight: 400
        lineHeight: 1.55
rounded:
    none: "0px"
    control: "2px"
    node: "8px"
    segment: "14px"
    dot: "50%"
spacing:
    xs: "6px"
    sm: "8px"
    md: "12px"
    lg: "18px"
    xl: "22px"
    gutter: "3.65vw"
    gutter-narrow: "16px"
components:
    button-primary:
        backgroundColor: "{colors.yellow}"
        textColor: "{colors.navy}"
        rounded: "{rounded.control}"
        padding: "0 28px"
        height: "50px"
    button-primary-hover:
        backgroundColor: "{colors.yellow-deep}"
        textColor: "{colors.navy}"
    button-default:
        backgroundColor: "{colors.paper}"
        textColor: "{colors.ink}"
        rounded: "{rounded.control}"
        padding: "6px 12px"
        height: "36px"
    button-pressed:
        backgroundColor: "{colors.cobalt}"
        textColor: "{colors.on-cobalt}"
        rounded: "{rounded.control}"
    command-copy:
        backgroundColor: "{colors.navy}"
        textColor: "{colors.on-cobalt}"
        typography: "{typography.mono}"
        rounded: "{rounded.control}"
        padding: "0 26px"
    input-field:
        backgroundColor: "{colors.mist}"
        textColor: "{colors.ink}"
        rounded: "{rounded.control}"
        padding: "5px 9px"
        height: "36px"
    label-chip:
        backgroundColor: "{colors.ink}"
        textColor: "{colors.paper}"
        typography: "{typography.label}"
        rounded: "{rounded.none}"
        padding: "2px 8px"
    label-chip-caution:
        backgroundColor: "{colors.signal-red}"
        textColor: "{colors.on-cobalt}"
    studio-tag:
        backgroundColor: "{colors.yellow}"
        textColor: "{colors.navy}"
        rounded: "{rounded.control}"
        padding: "2px 7px"
    callout-dot:
        backgroundColor: "{colors.on-cobalt}"
        textColor: "{colors.cobalt}"
        rounded: "{rounded.dot}"
    callout-dot-lit:
        backgroundColor: "{colors.yellow}"
        textColor: "{colors.navy}"
    step-dot:
        backgroundColor: "{colors.cobalt}"
        textColor: "{colors.on-cobalt}"
        rounded: "{rounded.dot}"
    file-chip:
        textColor: "{colors.soft-ink}"
        typography: "{typography.mono}"
        rounded: "{rounded.control}"
        padding: "2px 8px"
---

# The design of Circuit

This file gives the design of the website and of Circuit Studio. The YAML header of this file holds the tokens. The look of the two comes from the numbered parts plate of a service manual. It has a cobalt field, flat drawings, and white callouts with a legend. The website shows less data on each page than Studio. In the dark theme, only the paper, the ink, the lines, and the link color change.

## Rules

1. **Yellow highlights.** Yellow marks the one action in a view, the current item, and the selection. Do not use yellow as decoration, or to fill a panel. The only exception is the last chapter of the home page, which is a full yellow field. Text on yellow is navy or ink.
2. **Red shows an item that is removed or broken.** Use red only for these items and for DANGER notes. The warnings of Studio are orange.
3. **Color is not the only signal.** Each color state also has a word, a filled or hollow dot, or a dash pattern.
4. **Code is on navy** in the two themes, with light text and a yellow `$` prompt.
5. **There is one typeface.** All words that are not code are in Special Gothic. Change the width and the weight, but do not change the typeface.
6. **Uppercase is only for short labels.** Their width is 112% or more, and their tracking is 0.06em or more. Do not write headings or body text in uppercase.
7. **Cards and panels have no shadow.** A container has a 2px ink frame, or it is on a different plane.
8. **Shapes are square.** Controls have a 2px radius, and frames have no radius.
9. **Each numbered callout has an entry in the legend** with the same number. The page highlights the callout and its entry together.
10. **The dotted underline** marks a heading that has more text below it. A link has a dotted line, and the line becomes solid on hover.
11. **Drawings of devices** are flat and to scale. Do not use a photograph of a device. Each socket has its real position, dimensions, row, and number. The chassis has the color of the real device, and the logo of the vendor is where the device has it. The data is in `src/platforms/<os>/panels.ts`. If no source shows a part, a color, or a logo, do not show it in the drawing.
12. **A marketing page starts with a cobalt field** and white type. Below this field, the planes change between paper and mist.

## Colors

- `cobalt`: the field, pressed buttons, and step dots. The field is the opening and the nav of the home page, and the rail of Studio. The bar of the active tab in the tables of Studio is also cobalt. In light themes, links and the dotted underline are cobalt.
- `cobalt-deep`: the text of inline code in the light docs, and brand links on hover.
- `yellow`: the action and the selection (rule 1).
- `yellow-deep`: the hover color of `yellow`, and the outline of VLAN segments.
- `signal-red`: DANGER notes.
- `removed`: removed lines in a diff, errors, and the frames and badges of errors.
- `warning` and `warning-strong`: the warnings of Studio, the dashed cables that only one end declares, and WARNING notes.
- `added`: added lines in a diff, added cables, the live indicator, and linked ports.
- `paper`: the planes for body text, and the surfaces of Studio.
- `mist`: each second plane of the website, the drawing board of Studio, and inputs.
- `navy`: code blocks and the footer of the docs. In the dark docs, code blocks are #060c1a.
- `ink`: text, and each frame and line that shows structure.
- `soft-ink`: secondary text, file chips, and captions.
- `line`: thin dividers and light borders.
- `edge`: the cables of Studio, and the default borders of controls.
- `head`: the head band of a table. The heads in Studio have a stronger color: #e1e7f3 in the light theme, and #26325a in the dark theme.
- `on-cobalt-soft`: tabs that are not active, placeholder text, and thin lines on cobalt.
- `selected`: a selected node in the graph, and a row that Studio highlights after it scrolls to that row.

Each token that starts with `night-` is the value for the dark theme. On hover, a row in Studio gets 4.5% cobalt, or 5% `night-link` in the dark theme. If one row is in a different row, only the inner row gets this color.

## Typography

Special Gothic is a variable font. Its weight is from 400 to 700, and its width is from 75% to 125%. The width does the work of a second typeface. The wordmark and the uppercase labels are wide, and body text has a width of 100%. The title of the home page has a width of 94%. The website has the font in `docs/public/fonts`, and Studio has it in `src/studio/app/public`.

| Style    | Weight | Size                                                                                                       | Line height                                   | Tracking and width                  | Use                                                                                                                           |
| -------- | ------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Display  | 700    | 146px in a window of 1536px, in proportion to the window. Below 1000px: `clamp(60px, 18.5vw, 132px)`.      | 0.88                                          | -0.04em, width 94%                  | Only the title of the home page                                                                                               |
| Headline | 700    | 96px in a window of 1536px, and 48px below 900px                                                           | 1.2                                           | -0.04em                             | The headings of the home page chapters, each with the dotted underline                                                        |
| Title    | 700    | Docs h1: 46px. Docs h2: 30px. Studio table heading: `clamp(30px, 3.2vw, 44px)`. Studio panel heading: 26px | -                                             | -0.015em to -0.03em                 | The titles of pages and panels                                                                                                |
| Body     | 400    | Docs pages: 16.5px. Home page: 17px to 19px. Studio: 15px                                                  | Docs pages: 1.75. Home page: 1.6. Studio: 1.5 | -                                   | All body text, with a line length from approximately 60ch to 720px                                                            |
| Label    | 700    | 11px to 13px, uppercase                                                                                    | -                                             | 0.06em to 0.1em, width 112% to 120% | Nav links, the view tabs of Studio, group names in the sidebar, table heads, note chips, badges, and section heads in a panel |
| Wordmark | 700    | Uppercase                                                                                                  | -                                             | 0.02em to 0.05em, width 125%        | CIRCUIT in the docs nav and in the Studio rail                                                                                |
| Mono     | 400    | 12px to 22px                                                                                               | -                                             | -                                   | Code, commands, file names, labels of VLAN segments, and model numbers                                                        |

## Layout

The layout of the home page is for a window that is 1536px wide:

- 1px of the layout is 0.0651vw.
- The side gutter is 3.65vw. Below 760px, it is 16px.
- The opening has the title and the two methods to start on the left. The exploded view is on the right, and its width is 840px of the 1536px. The legend and the logos of the vendors are below them.
- Each chapter has a different layout, with one main drawing. In sequence, the drawings are these:
    - A file next to its router.
    - A terminal with notes.
    - A screenshot of Studio.
    - Four maps in one frame.
    - A staircase.
    - A rack.
- The heading of a chapter is at the top, and the first text is next to it.
- The sequence of the chapter colors is paper, mist, cobalt, paper, mist, and paper. The page ends with a full yellow field.
- Below a limit from 900px to 1000px, a chapter has one column, and its sizes do not change with the window.

The docs pages use the layout of VitePress, with a nav that is 72px high. On the home page, the nav is on cobalt, and its height is from 64px to 84px.

Studio fills the window. From top to bottom, it has the cobalt rail with 52px tabs, a 38px status rail, a 52px toolbar, and the drawing board. A 390px panel is on the right of the drawing board.

- Below 1180px, the search moves below the tabs.
- Below 760px, the tabs scroll from side to side. The panel moves below the graph, and its height is 42%.
- Tables are in a column with a side padding of `clamp(16px, 4vw, 56px)`.
- The spacing steps are 6px, 8px, 12px, 18px, and 22px.
- The drawing board has a grid of dots at 24px intervals.
- The minimum space between tags is 24px from side to side, and 34px from top to bottom.

## Depth

Planes and ink frames show depth. Note blocks, tool forms, faceplates, the drawings of the home page, and screenshots have a 2px frame. Rows have a 1px line between them. The head of a table is a band with a light color, not a line. Only the dropdown menus of Studio have a shadow: `box-shadow: 0 8px 20px rgba(10, 26, 54, 0.18)`.

## Motion

Motion shows a change while the change moves through the page. A part that comes into view uses the curve `cubic-bezier(0.16, 1, 0.3, 1)`. The time for a usual change of state is from 0.2 to 0.3 seconds. If the system of the reader has the reduced-motion setting, each change of state occurs immediately. An animation in a loop stops while it is out of view. No animation in the rails of Studio is a loop.

- When the reader goes from one docs page to a different page, the new page fades in and moves up 8px.
- A new view or a new panel selection in Studio fades in and moves up 6px.
- When a part of the home page scrolls into view, it moves in one time. If a part is in view when the page opens, it does not move.
- The bar below a selected tab becomes wider from its center.
- When the layout of the Studio graph changes, the devices move to their new positions in 0.7 seconds.
- When Studio highlights a part of the graph, the other parts become dim in 0.25 seconds.
- Dots move along each cable that the two ends declare. On a highlighted cable, the dots become yellow.
- When a changed config comes in, the live mark flashes yellow one time.

## Shapes

- **2px radius:** controls, such as buttons, inputs, menus, segmented controls, chips, badges, and inline code.
- **No radius:** note blocks, code blocks, screenshots, table frames, and pager links.
- **Circles:** only numbered dots and status dots.
- **Drawing board of Studio:** device tags have an 8px radius, and VLAN segments have a 14px radius. This shape shows that they are tags, not controls.
- **Device front:** the real front of the model. It has the colors and the logo of the model. Each socket is a dark hole with a gray edge, thus it is clear on light and dark metal. When the reader selects the device, the sockets become yellow with a dark edge. All fronts in one drawing have the same scale. A virtual machine has no front.

## Components

### Buttons

- **Primary:** yellow with navy text, weight 700, and an arrow. Its height is from 50px to 67px on the home page, and 36px in Studio, where it has an ink border. On hover, it becomes `yellow-deep` on paper, and white on the cobalt opening. The arrow then moves 3px to the right.
- **Default (Studio):** paper with a 1.5px `edge` border, and weight 600. On hover, the border and the text get the link color.
- **Pressed or selected:** cobalt with white text. A segmented control has one 1.5px ink frame around the group, and 1.5px dividers.
- **Focus:** a 3px outline with an offset from 2px to 3px. The outline has the link color on paper and mist. It is yellow on the cobalt nav and on the Studio rail. It is white in the cobalt opening and in the Studio chapter.

### Command copy

The control shows a mono command on navy, or on translucent navy when the field is cobalt. It has a 2px border, a 2px radius, and a copy icon on the right. When the reader clicks the control, it copies the command and shows "Copied" in yellow. The last chapter also has a switch for the package manager. The switch has a 2px navy frame, and its selected segment is navy with yellow text.

### Chips

- **File chips:** mono, `soft-ink`, a 1px `line` border, and a padding of 2px and 8px. They show files, not actions.
- **Studio chips:** small default buttons that select a VLAN or an item of a layer. Their height is 28px.
- **Badges:** label chips in uppercase. ERROR is red with white text, and WARNING is orange with ink text.

### Containers

A container is paper with a 2px ink border and a padding from 16px to 22px. Note blocks and plates have square corners. The tool forms and the faceplates of Studio have a 2px radius.

### Notes

A note has a square 2px frame. A label chip at the top shows the type of the note in uppercase:

| Type         | Chip                        | Frame      |
| ------------ | --------------------------- | ---------- |
| NOTE         | Ink, with paper text        | Ink        |
| TIP and INFO | Cobalt                      | Ink        |
| WARNING      | Orange, with white text     | Orange     |
| DANGER       | Signal red, with white text | Signal red |

### Academy lessons

- **Try it:** a 2px ink frame around a widget, with a cobalt TRY IT chip and the task in bold. A widget shows devices with `SvgDevice` on paper. Cables are gray (`edge`), and a highlighted cable has the link color. Packets are yellow dots with a navy outline.
- **Check:** a quiz in a 2px ink frame, with an ink CHECK chip. Each answer is a 44px row with a letter in a dot. A correct answer becomes green with a tick. An incorrect answer becomes red and dashed, with an X mark. A line below the answers tells why the answer is correct or incorrect.
- **Word with a meaning:** a dotted underline in the link color. On hover, focus, or tap, a small paper note with a 2px navy frame shows the meaning.
- **End of a lesson:** a 2px ink frame with the result of the lesson and the one yellow action, "Mark as done". After this action, the frame and its chip become green. The lesson also gets a green tick in the sidebar and on the Academy page.
- **Entry check:** the questions are in 2px ink frames, with 40px answer rows. If an answer is incorrect, its frame becomes red and dashed, and shows the name of the lesson to read again.
- **Locked lesson:** a mist panel with an ink LOCKED chip. The entry check is the one yellow action.
- **Feedback line:** a small uppercase chip, and then the result in the widget. The chip is green DELIVERED, red DROPPED, orange CAREFUL, or a word that is only for that widget.

### Inputs

An input is 36px high. It has a 1.5px `edge` border, a 2px radius, and a mist background. The label is above the input, in 13px `soft-ink` with weight 600. On focus, the border becomes cobalt.

The search of Studio is on cobalt. It has a translucent navy background and a soft blue border. On focus, the border becomes white, and the search gets a 3px yellow outline.

### Navigation

- **Docs nav:** the wide uppercase wordmark, and then links in 13px uppercase, with width 112% and tracking 0.06em. The active link has the link color and a 2px dotted underline. On the home page, the bar is on cobalt, and its white links become yellow on hover.
- **Docs sidebar:** group names in 12px wide uppercase. The current page has a yellow band behind its text.
- **Studio rail:** the CIRCUIT wordmark and the yellow STUDIO tag on cobalt. They are a link to the graph. The view tabs come next, in soft blue uppercase that becomes white. The active tab has a 4px yellow bar below it.
- **Studio table tabs:** `soft-ink` text, with a 4px cobalt bar below the active tab.

### Dotted underline

The dotted underline is a row of round dots below a heading, in the link color. The dots come from a radial gradient, and the interval between them is from 14px to 19px. It follows each line of the heading. The headings of the home page chapters, the table titles of Studio, and the title of the Studio panel have this underline.

The dotted line of a link is from 1.5px to 2px thick. On docs pages, each h2 has a 3px ink line above it, not a dotted underline.

### Numbered callouts and legend

A callout is a white dot with a cobalt number. In the exploded view, the callouts are next to the drawing, and a thin white line connects each callout to its layer. On the screenshot of Studio, the callouts are on the image, and they have a navy outline.

A legend below the drawing has the same numbers. On hover or focus of a callout or of its entry, the page highlights the two. The dot becomes yellow, and its size becomes 1.12 times larger. The steps of a list use the same dot, as a cobalt circle with a white number.

### Status rail (Studio)

The status rail is a white bar of counts, and each count has a dot. The dot is filled for errors and warnings, and hollow for other counts. The live indicator is on the right. It is green while Studio is connected, and orange if there is no connection.

### Panels

A panel shows each side of a device that has ports, with its real proportions. The device page of Studio and the platform pages of the docs (`DevicePanel`) use it. Each socket shows the number or the word that the real device shows at that socket, such as `0`, `C0`, or `SFP+`. Below the chassis is a line for each group of ports with the same type and the same speeds. Each line has the names of the ports in Circuit, and then all their speeds, such as `1G / 10G / 25G`. A narrow group uses more lines of text. A sentence tells the reader the difference between the number and the name. The color of the metal selects ink or white for the text on the chassis. If the panel shows a logo, a sentence tells the reader that the logo is a trademark of its vendor.

On a small screen, the panel scrolls from side to side and keeps its shape. If no source shows which port each socket is, the sockets have no numbers, and a sentence tells the reader. If a port has no known socket, it is in a row that is not part of the drawing.

### Graph nodes (Studio)

A node is a flat paper tag with a 2px ink frame. From top to bottom, it shows the name of the device, its platform and model, and its front.

| Node or cable     | Look                                                    |
| ----------------- | ------------------------------------------------------- |
| Error             | 4px red frame                                           |
| Warning           | 4px orange frame, dashed                                |
| Selected          | `selected` background, with a 4px cobalt frame          |
| VLAN segment      | Light yellow, a `yellow-deep` outline, and a mono label |
| External node     | Dotted frame                                            |
| Cable             | 2px `edge` line                                         |
| Highlighted cable | 4px line in the link color                              |
| Added cable       | Green                                                   |
| Removed cable     | Red, dashed                                             |

### Drawings of the home page

The drawings are SVG and CSS with real text, not images. Thus they stay sharp, and it is possible to change their words.

- **Exploded view:** the file, the check, the plan, and the device are four slabs. The four slabs use the same two axes, which are not horizontal or vertical. Dashed white lines connect the slabs. The file is navy. The check and the plan are white. The device shows its real front. The top and the side of the device have a lighter color and a darker color than its front. If a source shows the color of the lid, the top has that color. When the reader selects a change, the change goes through the layers from the top. The colors are the same in the dark theme.
- **Terminal with notes:** one navy screen. Each step has a numbered cobalt dot and a line that connects the dot to the screen.
- **Maps:** one map for each example project. The home page and the page of examples show the maps. A map has the look of the graph of Studio. It shows device tags with their real fronts, dotted external nodes, and light yellow VLANs.
- **Rack:** a navy frame with rail holes, and one cobalt unit for each platform. Each unit shows the real fronts of its models, and all fronts have the same scale.

The illustrations of the Academy are flat. They have thick outlines, and they use two or three inks. Their format is transparent WebP.
