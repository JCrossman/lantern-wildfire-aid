# Wallet access review — not approved or enabled

The pass app runs in the private-link-compatible Container Apps environment. The account used by City Pass is **not** attached to Lantern. The dedicated identity `id-lantern-wallet` exists in `rg-lantern-hackathon`; it has no role assignments and is not attached. The pass retains its independent registry pull identity. Do not change any City Pass application, existing identity, vault firewall or network configuration.

**Review only.** An authorized vault administrator would grant the dedicated identity `Key Vault Secrets User` (built-in role ID `4633458b-17de-408a-b874-0445c86b69e6`) on exactly these existing secret resource scopes:

| Secret | Exact scope relative to the vault resource ID |
|---|---|
| Apple pass signing certificate | `/secrets/apple-pass-cert` |
| Apple pass private key | `/secrets/apple-pass-key` |
| Apple WWDR certificate | `/secrets/apple-wwdr-cert` |

No vault-level role, Google Wallet credentials, passphrase, signing-key export, vault listing, or secret write privileges are requested. The deploying operator separately needs permission to create those three scoped role assignments, assign the dedicated identity to the Lantern pass app and update the app's three secret references. These permissions are not requested for the workload itself.

Only after explicit approval: attach the dedicated identity to `lantern-pass` only, add three ACA Key Vault references using the secret URIs and this identity, bind those references to the Wallet module's environment names and load the downloaded `.pkpass` on an actual iPhone. Do not fetch secret values to a workstation. Until then use the web or printed pass and label native installation unavailable.
