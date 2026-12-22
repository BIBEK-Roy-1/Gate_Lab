# GATE Practice Lab · MongoDB API

This is the standalone Express service for the existing GATE Practice Lab site. The site contains the UI, PDF files, original question scans and same-origin API relay. Run this service on a Node host with HTTPS and outbound MongoDB connectivity. Keep this archive private because the seed includes solutions. No credentials are included.

## Deploy

1. Create an empty MongoDB database and a dedicated user with read and write permissions for that database. Allow connections from your API host. For a managed database use TLS and keep the connection string in the host's secret manager.
2. Deploy the unzipped folder as a private service project with a public HTTPS endpoint. Use the included Dockerfile or Node 24.7+ with build command `npm ci --omit=dev` and start command `npm start`. Expose the service on the port provided by the host, default 3000. Configure the following environment settings before the first launch.

| Node host setting | Value |
| --- | --- |
| MONGODB_URI | Private MongoDB connection string |
| MONGODB_DB | Database name, defaults to gate_lab |
| ADMIN_USERNAME | Initial administrator, 3–30 letters, digits or underscores |
| ADMIN_PASSWORD | Unique password of 16–128 characters |
| GATE_PROXY_SECRET | Random shared secret generated below |

Generate a fresh value in a private terminal and store it privately on both hosts.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

3. Start the API. Check that `GET /health` returns `{"ok":true}`. First startup creates the administrator and loads 1,999 question records and 24 paper references. A marker prevents restarts from undoing edits or restoring deletions. Remove the two ADMIN settings after successful seeding. Changing them later does not reset the account. Keep your admin password in a password manager.
4. In the GATE Practice Lab site's server environment, set `GATE_API_URL` to the HTTPS origin of this service without a path. Set `GATE_PROXY_SECRET` to the same secret as above, marked secret. Redeploy the site to apply both together. Keep the MongoDB URI and admin credentials only on the Node host. Never put secrets in client JS, a public repository, or chat.
5. Open the site. Choose Sign in, enter the seeded account, then open your username and Admin panel. Register a separate student through Create an account to test scoring. The site requires a connected API and a signed-in account. Until deployment and configuration are complete, the sign-in page is unavailable for registration and practice remains locked. Keep the service private behind the relay secret. Disable request body and credential logging.

## Operations

- Passwords use salted Argon2id. The API stores only hashes of session tokens, keeps server sessions until logout or administrator revocation, renews the persistent cookie on app entry (up to 400 days of inactivity, subject to browser behavior), and sends a Secure, HttpOnly, SameSite=Strict cookie through the relay. Account names are lowercase and public on the leaderboard. There is no email or self-service recovery.
- Sign-in and signup accept passwords of 6–128 characters. Use long unique passwords. New admin seeds require 16–128 characters.
- Each student earns one solve per unique correct graded question across topic practice and all submitted tests. Bonuses are excluded. A retry never removes an earned solve. Ties use distinct attempts then username. Disabled accounts and admins are excluded. The top 100 appear.
- Test drafts save on navigation. An expired submission uses the last answers received before timeout. Unfinished drafts expire 24 hours after the deadline. Finished tests stay in MongoDB and history displays the latest 30. Reset scores removes test history and drafts while preserving overall progress.
- Admin can edit questions, change answer keys and solution links, rename or merge categories, manage PDF links and moderate students. New categories are created by assigning questions to them. Removing the last question removes an empty category. Editing a scan's transcription changes the text version. Select the replacement option to show text instead of the scan. Removing an archive entry does not delete the original static PDF. Historical scores are retained until reset. Back up MongoDB before bulk edits.
- Auth throttling is per process. For multiple instances configure a shared rate limiter at the HTTPS gateway. Do not cache API traffic. The service requires the relay header for every API request.
- The API includes a local integration test. With Node 24.7+ and a local MongoDB instance, run `npm ci` followed by `TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test`. The test creates and drops a unique temporary database and uses port 38919. Never run it against production.
