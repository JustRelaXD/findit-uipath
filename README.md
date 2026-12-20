# FindIt

A campus lost-and-found website with UiPath automation. New Gmail notices are downloaded, read with local OCR, converted to item listings, and submitted to a shared API. The website displays actual workflow progress and flags listings that need review.

## Components

- `workflow/` — Windows UiPath project. Its main workflow checks Gmail once per minute and processes PDF messages received after startup.
- `deploy/vps/` — dependency-free Python API, SQLite persistence, optional Groq extraction, and systemd service.
- `deploy/vercel/` — static website configured to read listings and workflow status through Vercel's API rewrites.

## Deploy the frontend

Import this GitHub repository in Vercel. Keep the **Root Directory** at the repository root, set **Framework Preset** to **Other**, and leave the build command empty. The root `vercel.json` selects `deploy/vercel` as the static output directory. If you selected `deploy/vercel` as the root already, its local configuration works as well. The included configuration routes public reads to the hosted NetBird API.

## Run UiPath on a Windows laptop

1. Install UiPath Studio and sign in to the authorized UiPath tenant.
2. Open `workflow/project.json`. Restore the pinned package dependencies.
3. Open `GmailPolling.xaml` and select the authorized test Gmail connection in the Get Email List, Download Email Attachments, and Mark as Read activities. Confirm the Inbox or the dedicated notice label.
4. In PowerShell, from the repository root, run:

   ```powershell
   .\CONFIGURE-REMOTE.ps1 -ApiUrl "https://findit.eu1.netbird.services"
   ```

   Enter the API token supplied privately by the project owner. It is stored in your local Windows user profile.
5. Start the workflow and then send a new PDF notice to the connected test account. Wait up to one minute for detection. OCR, extraction and publishing progress will appear on the website.

The account binding must be selected in Studio on a new laptop. Source PDFs, OCR output, SQLite snapshots, API tokens, and Google connection data are excluded from Git.

## VPS API

The deployed backend needs Python 3 and a persistent SQLite directory. Install the service file under systemd and copy `findit.env.example` to a private service environment file. Set the VPS NetBird address, port 8767, database path, and a strong randomly generated API token. Restrict the environment file to the service administrator. Start the service and use `/api/health` to check that it is available.

The optional Groq API key belongs only in the backend configuration. The UiPath workflow falls back to local extraction rules if the AI service is unavailable. The live VPS uses GPT-OSS 20B through Groq, with the tested local rules as a fallback.
## Admin management

For the presentation, the website checks the public demo password in the browser immediately. It obtains a backend-authenticated session when the admin first saves a database change. Admins can create reports, edit item details and Lost/Found status, and delete listings from the shared SQLite database. Deleting an item removes it from the database. A newly received copy of its PDF can add it again; an already-present item is deduplicated.

Set `FINDIT_ADMIN_PASSWORD_HASH` in the private VPS environment as `salt_hex:pbkdf2_sha256_hex`, using PBKDF2-HMAC-SHA256 with 200,000 iterations. Restart the service after changing the password. The presentation password is public in the frontend source. Keep private API tokens and hashes out of Git.
## Live AI inspector

Sign in to the website as the presentation admin and select **AI Inspector**. The updated polling workflow publishes each downloaded PDF, its actual local Tesseract OCR text, and the final structured items as they become available. The inspector shows matching extracted phrases in the raw text and reports the actual extraction method, model and provider response time when AI succeeds. PDF previews (up to 4 MiB) and OCR text are kept only in the VPS process's latest short-lived inspector snapshot; the frontend reads them through an admin session. Groq receives text for semantic extraction only. The PDF preview is the unmodified original.

Deploy `inspector.py` with `backend.py` and `ai_extract.py` on the VPS.
