# projectproof

## Microsoft sign-in for admin actions

ProofDesk can run standalone before it moves into Platinum. Until Microsoft sign-in is configured, saved proofs can be opened, edited, and exported, but saved-proof deletion and the protected queue and user-management actions are unavailable.

1. Register a single-tenant **Web** application in Microsoft Entra ID. Add the HTTPS callback `<ProofDesk URL>/signin-oidc` (for the local HTTPS profile, `https://localhost:7291/signin-oidc`).
2. Create a user app role with the value `ProofDesk.Admin`. Assign it only to admins under **Enterprise applications → Users and groups**. The ProofDesk profile picker does not grant this role.
3. Supply `Authentication__Microsoft__TenantId`, `Authentication__Microsoft__ClientId`, and `Authentication__Microsoft__ClientSecret` as environment variables, or use the equivalent `Authentication:Microsoft:*` keys in .NET user secrets for local development.
4. Serve the Angular UI and API together over HTTPS and use **Sign in with Microsoft**. If the UI and API use different origins on the same site, configure the trusted UI origins using `Authentication__AllowedOrigins__0`, etc. If HTTPS terminates at a proxy, configure the hosting environment to pass the original HTTPS scheme through a trusted proxy.
