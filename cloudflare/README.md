# AntiVirtual CMS Worker setup

GitHub Pages is static, so OAuth secrets and GitHub write access are handled by this Cloudflare Worker, not by browser JavaScript.

## GitHub OAuth App
GitHub → Settings → Developer settings → OAuth Apps → New OAuth App:
- Homepage: https://antivartual-cpu.github.io/blog/
- Callback: https://YOUR-WORKER.workers.dev/auth/callback
- Generate and keep the Client Secret private.

## Deploy Worker
Create a Cloudflare Worker and deploy `cloudflare/worker.js`. Configure:
- `GITHUB_CLIENT_ID` (variable)
- `GITHUB_CLIENT_SECRET` (secret)
- `SESSION_SECRET` (secret; generate at least 32 random bytes)
- `CALLBACK_URL` (exact Worker URL + `/auth/callback`)

The Worker requests `public_repo` and verifies the GitHub login is exactly `antivartual-cpu`. It limits writes to Markdown files in `_posts/` and `_drafts/`.

## Configure admin
In `admin/index.html`, replace the placeholder Worker URL with your deployed Worker origin, then commit.

Open https://antivartual-cpu.github.io/blog/admin/ and log in with GitHub.

## Scope / limitations
This first scaffold lists, edits, saves drafts, and publishes English Markdown articles. Image uploads, translation generation, category management, delete, and live Markdown preview are not yet implemented. The Worker and OAuth callback must be deployed and tested before use.