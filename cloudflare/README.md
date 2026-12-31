# AntiVirtual CMS setup

The CMS is a static GitHub Pages admin interface. OAuth secrets and repository writes are handled by a Cloudflare Worker, never by browser JavaScript.

## 1. Create a GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App:

- Homepage URL: https://antivartual-cpu.github.io/blog/
- Authorization callback URL: https://YOUR-WORKER.workers.dev/auth/callback

Generate a Client Secret and keep it private. The Worker requests the `public_repo` scope and only accepts the GitHub login `antivartual-cpu`.

## 2. Deploy the Cloudflare Worker

A Wrangler configuration and GitHub Actions deployment workflow are included. In Cloudflare, enable a `workers.dev` subdomain for the account. Then add these GitHub repository Actions secrets:

- `CLOUDFLARE_API_TOKEN` — API token with Workers Scripts edit permission.
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID.
- `CMS_GITHUB_CLIENT_ID` — GitHub OAuth App client ID.
- `CMS_GITHUB_CLIENT_SECRET` — GitHub OAuth App client secret.
- `CMS_SESSION_SECRET` — random secret with at least 32 bytes of entropy.
- `CMS_CALLBACK_URL` — `https://antivirtual-cms-api.<your-workers-subdomain>.workers.dev/auth/callback`.

The callback URL is based on the account's `workers.dev` subdomain. Use that exact URL in the GitHub OAuth App callback setting too. After adding the secrets, merge the PR and run **Deploy AntiVirtual CMS Worker** from GitHub Actions (or push a change to `cloudflare/worker.js`). The workflow deploys `cloudflare/worker.js` using `wrangler.toml` and provisions the Worker secrets.

The Worker can also be deployed manually with Wrangler if preferred. Configure these Worker variables/secrets:

- `GITHUB_CLIENT_ID` — variable
- `GITHUB_CLIENT_SECRET` — secret
- `SESSION_SECRET` — secret, at least 32 random bytes
- `CALLBACK_URL` — exact Worker URL ending in `/auth/callback`

No R2 bucket is required: images up to 8 MB are committed into `assets/images/` in the GitHub repository. This uses repository storage and contributes to its Git history.

## 3. Configure the admin page

In `admin/index.html`, replace the placeholder Worker URL with your deployed Worker origin (for example, `https://antivirtual-cms-api.<your-workers-subdomain>.workers.dev`). Commit the change to `main`.

Then open https://antivartual-cpu.github.io/blog/admin/ and sign in with the repository owner's GitHub account.

## Features in this branch

- EasyMDE Markdown editor with preview, side-by-side mode, toolbar and fullscreen.
- Article list, edit, publish, draft and scheduled states.
- Image upload to the repository and Markdown insertion.
- Per-article translations using the site's existing JSON translation schema.
- Category listing and creation; article tags are editable as a comma-separated list.
- Fixed-page listing, creation and editing under `pages/`.
- Scheduled publishing: GitHub Actions checks every 15 minutes and moves due `_scheduled/*.md` files into `_posts/`.

## Scheduled publishing

The workflow `.github/workflows/publish-scheduled.yml` runs on GitHub Actions. It requires Actions to be enabled for the repository and the default branch to contain the workflow. The workflow uses the built-in `GITHUB_TOKEN` with `contents: write`; repository Actions settings must permit workflow write permissions.

## Security and limitations

- OAuth client secret and access-token exchange remain server-side.
- Sessions are encrypted by the Worker and expire after eight hours.
- Only the configured repository owner can use the CMS.
- The Worker restricts file operations to approved Markdown, translation, category and image paths.
- Image uploads are limited to PNG/JPEG/WebP/GIF and 8 MB.
- External CDN libraries are used for the editor, Markdown preview and YAML parsing.
- Deleting a page or category is intentionally not exposed in this first CMS version.
- Before production use, deploy the Worker, configure the OAuth app, test login, article saves, image upload, translations and a scheduled publication end-to-end.
