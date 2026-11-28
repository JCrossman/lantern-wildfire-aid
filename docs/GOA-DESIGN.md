# Government of Alberta Design System setup (all UI sessions)

Source: https://design.alberta.ca/get-started/ai-tools-and-resources/

1. **MCP (do this first):** `npx -y @abgov/design-system-mcp` (Node 20+). Register it with your agent session if the harness lets you; otherwise run it as a stdio server and query it. It gives component APIs, examples, product types (Workspace, Public form), guidance and WCAG 2.2 AA notes. If it will not start within five minutes, use the fallback below and move on.
2. **Skills:** `npx skills add GovAlta/ui-components --skill using-goa-design-system`, then `content-design`, `component-search`.
3. **Fallback docs:** `curl -sL -A "Mozilla/5.0" https://design.alberta.ca/llms.txt` lists a Markdown page per component (`/components/{slug}.md`) and per pattern (`/examples/...`).
4. **Packages:** `@abgov/react-components` (8.x on npm), `@abgov/web-components`, `@abgov/ui-components-common`. Trust the MCP or the installed `.d.ts` files for prop names. Known gotchas from an earlier version (v7): `GoabAppHeader` uses `heading`; there is no `GoabAlert` (use `GoabCallout`); form controls need a `GoabFormItem` wrapper; `onChange` passes a detail object (`d.value`).
5. **Product types:** *Public form* for citizen pages (sign-in, "Your pass", intake). *Workspace* for desk, merchant PWA, `/gov`, coordinator board.
6. **Useful components and patterns:** Microsite header (alpha tag, feedback link), Header, Footer, Container, Page block, Grid, Table, Data grid, Callout, Notification banner, Badge, Form item, Input, Radio, Dropdown, Button, Tabs, Side menu, Work side menu, Modal, Workspace layout; examples: Start page, Question page, Review page, Result page, Task list page, Error pages, Switch between English and French, Show status in a table.
7. **Honest label:** every page carries "Prototype for a hackathon. Simulated data. Not a Government of Alberta service." Use design-system components and tokens; do not fabricate or redraw the official Alberta wordmark. Use the design system's own header/footer assets only as the package ships them.
8. **Quality bar:** WCAG 2.2 AA, 44px touch targets, keyboard and screen-reader labels, colour never the only cue, no countdown timers, mobile-first for the merchant PWA and the pass page, grade-6 plain language (use the `content-design` skill).
9. **Shared kit:** `ui-kit/` (Session E) exports the prototype banner, header/footer wrappers and theme so the apps look like one family. Until it lands, copy the pattern; do not block on it.
