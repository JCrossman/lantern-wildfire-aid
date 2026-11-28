# Wallet access: approved and applied (Apple only)

On Nov 28, 2026 the user approved exactly three secret-scoped read grants for Lantern Apple Wallet signing. The City Pass identity is **not** attached to Lantern and City Pass was not changed. Vault networking, firewall and vault-wide roles are unchanged.

| Item | Applied state |
|---|---|
| Workload identity | Dedicated `id-lantern-wallet` in `rg-lantern-hackathon`, attached to `lantern-pass` only (alongside its registry pull identity `id-lantern-pull`) |
| Role | `Key Vault Secrets User` (built-in role ID `4633458b-17de-408a-b874-0445c86b69e6`) |
| Scopes (relative to the vault resource ID) | `/secrets/apple-pass-cert`, `/secrets/apple-pass-key`, `/secrets/apple-wwdr-cert`; no other role assignments |
| Container secrets on `lantern-pass` | Versionless Key Vault references with the three names above, using `id-lantern-wallet`, bound to `WALLET_APPLE_PASS_CERT`, `WALLET_APPLE_PASS_KEY`, `WALLET_APPLE_WWDR_CERT` |
| Plain env | `WALLET_APPLE_PASS_TYPE_ID`, `WALLET_APPLE_TEAM_ID` (the certificate-bound identifiers, copied without echoing from the existing pass service's non-secret env) |
| Token key | Fresh Lantern-only `wallet-token-key` container secret as `WALLET_TOKEN_KEY`, generated in memory and never printed or reused |
| Not granted | Google Wallet credentials, passphrases, vault listing, secret write, signing-key export |

`GET /api/wallet/availability` on the pass service then returned `{"apple":true,"google":false}`. Google Wallet stays off (`WALLET_GOOGLE_ENABLED` unset).

Verify with metadata only (never `az keyvault secret show`): `az role assignment list --assignee <principal id of id-lantern-wallet> --all` and `az containerapp show -n lantern-pass --query properties.configuration.secrets[].{name:name,url:keyVaultUrl}`. `infra/deploy.sh pass` changes only the image, so these references persist across deploys. Any new revision resets the pass service's container-local demo data to the seed.

To revoke: remove the three role assignments, then remove the identity, the three references, `wallet-token-key` and the `WALLET_*` env from `lantern-pass`. Native buttons hide automatically when availability is false.
