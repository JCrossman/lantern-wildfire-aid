# Lantern UI kit

Use the official Government of Alberta React wrappers, web components and tokens. No custom government or merchant wordmarks are included. The shells include the prototype disclaimer on every route; do not omit it on login, receipt or error screens.

From `app/`, `pass/` or `pay/`: `npm install --install-links ../ui-kit`. This packs the kit into the service's dependency tree instead of creating a symlink with an independent copy of React. Use the same `install-links=true` setting for `npm ci` (for example in the service `.npmrc`). The [deployment template](../infra/templates/Dockerfile.node) stages the kit next to the service before install. Source is TypeScript/TSX; bundle with Vite or equivalent. Keep `react` and `react-dom` at matching versions 18.2+ or 19.

```tsx
import { PublicFormShell } from '@lantern/ui-kit';

<PublicFormShell serviceName="Lantern Pass" homeUrl="/signin"
  languageSwitch={<a href="?lang=fr" lang="fr" hrefLang="fr">Français</a>}>
  <h1>Your pass</h1>
  <p>Show your pass at the desk. A printed copy works too.</p>
</PublicFormShell>
```

Only supply `languageSwitch` when the service actually translates the destination. `WorkspaceShell` accepts the same props plus `sideMenu` (a navigation node); it supplies the official workspace layout. The demo uses a labelled native nav in this slot because the current GoA work-side-menu produced accessible-name/parent violations on desktop. Both shells provide `<main>` and a skip link: put a single route-specific `<h1>` inside and do not nest another main. Pass `feedbackUrl` if you have a real, privacy-safe feedback page. `PrototypeBanner` also works alone. Styles and web component registration load with the kit. The kit uses the GoA alpha badge and feedback link rather than the microsite component's fixed claim that this is a government service.

To try both shells offline after installation: `cd ui-kit && npm ci && npm run demo`. Use the link in each example to switch between views. `npm run build` type-checks and bundles the demo. Product patterns and component APIs were checked against `@abgov/design-system-mcp` 3.2.0 and the installed React 8.2 declarations.
