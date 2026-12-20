# Deploy GATE Practice Lab API

1. Create a MongoDB Atlas free cluster, preferably in the same region as the Render services. Create a dedicated database user with readWrite on gate_lab. Configure Atlas network access for the backend's outbound IP ranges (see Render service Connect / outbound IPs). Avoid a global allowlist where possible. Use the Atlas TLS connection string; URL-encode special characters in the database password.
2. Create a private GitHub repository for this folder. Keep seed.json private (it contains answers). Do not commit .env or node_modules.
3. Create a Render Web Service using the private repository and these settings:

| Setting | Value |
|---|---|
| Runtime | Node |
| Region | Singapore if available |
| Instance | Free initially |
| Build command | npm ci --omit=dev |
| Start command | npm start |
| Health check path | /health |
| NODE_VERSION | 24 (must resolve to 24.7 or newer) |
| NODE_ENV | production |
| MONGODB_URI | Atlas mongodb+srv connection string |
| MONGODB_DB | gate_lab |
| ADMIN_USERNAME | Initial administrator name |
| ADMIN_PASSWORD | Unique password of 16–128 characters |
| GATE_PROXY_SECRET | Random 64-character hex string (openssl rand -hex 32) |

Do not set PORT manually on Render. Store all secrets in Render environment settings. The same proxy secret must be configured on the frontend relay. Never put it in browser JS or a public repository.

4. Deploy. Open the actual backend HTTPS URL plus /health; expect {"ok":true}. Startup seeds 1,999 questions and 24 paper references if the initial-import marker is absent. This does not migrate existing local accounts or edits. For migration, back up the local database and restore separately before first startup. Existing database admin credentials are not reset by environment changes. The original backend requires 12-character user passwords and 16-character initial admin passwords; existing local six-character accounts are not supported by this build.
5. Configure the frontend with the backend origin and same proxy secret. After verifying the initial admin, remove ADMIN_USERNAME and ADMIN_PASSWORD from Render if desired; preserve the account password privately. Test the frontend before sharing the link.

Node 24.7+ is required for built-in Argon2. Syntax checks and seed grading checks were run; the full MongoDB integration test requires a local MongoDB and Node 24.7+ and has not been run here. See README.md for operations.
