# Lantern matching service

Simulated wildfire mutual aid. Not a Government of Alberta service. No real bookings, medical advice or contact exchange.

## Run

Node 20.19+ (24 recommended). From the repo root:

```sh
npm ci --prefix app
npm run build --prefix app
npm start --prefix app
```

Open `http://localhost:4001/` for the English/French conversational intake and `/board` for the simulated coordinator workspace. Resident intake is a message transcript with clearly labelled automated replies, a composer, relevant missing-fact questions, quick replies and an editable confirmation. It is not a general chatbot. Enter sends; Shift+Enter adds a line; errors preserve the draft. The coordinator login deliberately grants an open **demo** role; it is not production identity verification. Only fictional data belongs here. The same Express server serves the UI and API.

`npm test --prefix app` runs the privacy, parser, dedupe, matching, auth and consent tests. `npm run dev:ui --prefix app` starts Vite with an API proxy to port 4001; run `npm run dev --prefix app` alongside it.

## Configuration

Read from environment, never committed: `PORT` (4001), `PASS_URL`, `PAY_URL`, `SERVICE_SECRET`, `SEED_DIR`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_CLIENT_ID`, optional `AZURE_OPENAI_API_KEY`.

Azure uses `DefaultAzureCredential` with the user-assigned managed identity selected by `AZURE_CLIENT_ID`, including the Container Apps identity endpoint. API-key authentication is also supported for compatible development resources. Structured output is validated at runtime. Missing credentials, malformed output or a failed AI request switches to explicit local-rule mode. Seed loading always uses rules for a repeatable demonstration.

Deploy from the repository root with `AZURE_SUBSCRIPTION_ID` set to the authorized subscription:

```sh
./infra/deploy.sh app
```

The script assembles a service-directory container context with `story/data` and `ui-kit` staged inside it. Do not use the repository root as the Docker context. Azure uses Global Standard inference; a Canada Central resource is **not** a guarantee of Canada-only processing. Synthetic text only.

## Behavior and privacy

- Raw intake is redacted locally before any Azure call or storage. Contact numbers, email, common street-address formats, postal codes and likely surnames are masked. Conservative heuristics can over-redact and cannot guarantee removal of every international name or address. **This is not a production de-identification guarantee. Use synthetic text only.**
- Browser dictation is opt-in and may use the browser vendor's speech service before text reaches Lantern. The UI warns users not to dictate personal information. Typed input works without it.
- Six language codes are accepted. Azure restates text in the detected/supplied language. Local rules recognize some English, French, Spanish, Tagalog, Punjabi and Arabic cues, but preserve the redacted source text rather than claim reliable translation.
- Drafts are private and cannot match until the holder confirms. A random intake token protects confirm/correct actions. Staff APIs require a same-site HttpOnly simulated-role cookie. Service summaries and reset require `x-lantern-service-secret`; missing configuration fails closed.
- Health/medication, children, suspected fraud and instruction attacks require manual review. Instruction attacks never reach Azure. Every match is deterministic: service, destination, transport origin, people/pet capacity, hard step-free and other access requirements, urgency, then age. A reviewed safety flag is retained on the record.
- One need may request multiple services. Offers reserve capacity per service; suggestions never exceed that service's people or pet capacity. Accepted reservations survive later urgent arrivals. Declining releases capacity.
- Both household and host consent must be recorded by the demo coordinator before a match is confirmed. An assisted-handoff override does **not** bypass consent or access constraints. No phone/address is stored, so the demo never reveals actual contact information.
- Exact normalized reposts and high-similarity text with equal structured constraints collapse across channels. Known distinct households/first names stay separate. Counters are measured, not hardcoded to the narrative target; suggestions and confirmed matches are separate.
- State is in-memory, single-replica and deliberately disposable on restart/reset. No production persistence or real identity authentication. Refreshing the intake page loses its in-memory holder token.

## API additions

The shared endpoints are implemented as documented in `docs/contract.md`. The UI also uses:

- `GET /api/config`
- `POST /api/coordinator/login` (open simulated role)
- `POST /api/intake/:id/confirm` and `/correct` with `x-lantern-intake-token`
- `POST /api/records/:id/review {note}` (coordinator); notes are validated then discarded to avoid storing new personal data
- `POST /api/matches/:id/decline` and `/override {reason}` (coordinator)

`GET /api/households/:id/summary` exposes only the contract minimum and reports lodging `done` only after both consents. The pass demonstration uses its own fictional household identities; ordinary intake does not silently create a pass account.

The official GoA design MCP supplied the Public form and Workspace guidance and component APIs. UI uses the shipped GoA React/web components and assets, an alpha tag and persistent prototype banner. The microsite strip is rendered locally because the packaged component unconditionally claims this is a government service; that would be untrue for this prototype. Callouts use semantic HTML and GoA colours because the shipped callout's decorative shadow icon failed the `role-img-alt` accessibility check.
