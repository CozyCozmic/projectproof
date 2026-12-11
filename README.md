# Project Proof

Project Proof is an AI-assisted proofreading workspace for restaurant menus and other print proofs. Upload a PDF exported from Adobe InDesign, track it through a review queue, and turn the model's findings into a shared corrections sheet. Proofreaders decide which suggestions are valid, designers track what they've fixed, and the team can prepare client questions from the same proof.

The application is called **Proof Desk** in the UI. It is designed for trusted local use. The profile picker identifies whose work is displayed or recorded; it does not sign users in or authorize API requests.

## What you can do

- **Submit proofs:** Upload one PDF or queue several at once. Follow each job from upload through processing, then reopen the saved result from Queue / History.
- **Review a structured corrections sheet:** See required fixes, consistency suggestions, client-review notes, and cover-page findings. Mark actionable items **Done**, **Hallucinated**, or **Send to Client**. Changes are saved and shared with other open sessions.
- **Hand off approved changes:** Copy individual corrections or a client approval email, export a CSV, print a PDF report, or generate an Adobe InDesign ExtendScript (`.jsx`) for find-and-replace. Review the script's proposed replacements before applying it to an InDesign document.
- **Track work and model usage:** The Dashboard shows proof activity and token usage. The Admin view manages profiles, queue jobs, saved proofs, AI connections, and application settings.

### Proof modes

| Mode | Intended use |
| --- | --- |
| **Standard proof** | Routine editorial review of a menu proof, including copy and consistency. |
| **Pre-press (client files)** | Review a client-supplied PDF for issues visible in the file before production. This does not replace native preflight checks in design software. |
| **Initial proofread** | First-pass proofreading with its own review instructions. |
| **Compare menus** | Listed in the UI but disabled. Comparing two menu versions is not available through the upload workflow. |

## Run locally

### Prerequisites

- [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)
- Node.js and npm. The locked Angular CLI requires Node `^22.22.3 || ^24.15.0 || >=26.0.0`.
- A reachable **MySQL 8.0 database with the existing Project Proof schema**. Its table, key, and column mappings are in [`Data/AppDbContext.cs`](Data/AppDbContext.cs). An empty database is insufficient: the repository does not ship a schema dump, setup SQL, or migrations, and startup does not create tables. For a fresh setup, obtain a compatible schema or provision it from the EF Core mappings before launching.
- An AI provider and model for running proofs. The app can start without an AI key; configure a connection before submitting a proof. Use a model that can handle the chosen PDF or page-image input and return structured JSON.

### Configure the database and optional default AI key

From the repository root, set the database connection string using .NET user secrets. The second command is optional and seeds the default Anthropic connection when there is no saved AI configuration.

```sh
dotnet user-secrets set "ConnectionStrings:DefaultConnection" "Server=localhost;Port=3306;Database=projectproof;User ID=YOUR_USER;Password=YOUR_PASSWORD;"
dotnet user-secrets set "ANTHROPIC_API_KEY" "YOUR_ANTHROPIC_KEY"
```

For environment-based configuration, use `ConnectionStrings__DefaultConnection` and, if applicable, `ANTHROPIC_API_KEY`. Once AI configuration has been saved, use **Admin → AI Configuration** to change the active connection.

### Build and start

Run one of these commands from the repository root:

```powershell
.\scripts\run.ps1
```

```bash
bash scripts/run.sh
```

The scripts install dependencies from the lockfiles as needed, build Angular, copy the generated bundle into `wwwroot`, and start ASP.NET Core. Open **[http://localhost:5102](http://localhost:5102)**. On Windows, the PowerShell script force-stops all processes named `node` or `projectproof` when it exits, including ones started elsewhere.

### Create the first local profile

If the database already contains an Admin profile, select it from the user picker. If `APP_USER` is empty, create the first Admin from a second terminal while the app is running. In PowerShell:

```powershell
Invoke-RestMethod -Method Post -Uri 'http://localhost:5102/api/users' `
  -ContentType 'application/json' `
  -Body '{"name":"Local Admin","role":"Admin","group":"Admin"}'
```

In Bash:

```bash
curl --fail-with-body http://localhost:5102/api/users \
  -H 'Content-Type: application/json' \
  --data '{"name":"Local Admin","role":"Admin","group":"Admin"}'
```

Refresh the browser and select **Local Admin**. The Admin view can add additional profiles.

### Run your first proof

1. Open **Admin → AI Configuration**. Select or add a provider connection, verify it, and make it active. Project Proof supports Anthropic, Google Gemini, OpenAI, and OpenAI-compatible endpoints such as OpenRouter or a compatible local model server.
2. On **Dashboard**, choose **Standard proof**, upload a small sample PDF, and click **Run Proof**. PDFs are the supported end-to-end input; the current file picker also lists JPG and PNG, but it does not convert them to PDFs before submission.
3. Watch **Queue / History** for the result. Open the completed run in **Workbench**, review the suggested corrections against the source PDF, and mark or export the items you want to act on.

## How it works

1. **Upload and queue.** Angular sends each document as multipart form data to `POST /api/queue` with the selected profile, mode, and processing phase. ASP.NET saves the file under `App_Data/UploadedProofs/` and creates a `Waiting` row in MySQL's `PROOF_QUEUE`. The `/api/proof` endpoint also enqueues jobs.
2. **Claim and process.** [`QueueBackgroundWorker`](Services/QueueBackgroundWorker.cs) polls MySQL and claims the oldest waiting job. Each attempt has a 15-minute deadline. Failed or timed-out jobs can be retried while the temporary upload still exists.
3. **Build the model request.** [`ProofProcessor`](Services/ProofProcessor.cs) combines the selected mode's prompt, the active JSON output schema, and the configured model connection. Phase 1 sends the original PDF. Phase 2 extracts text with PdfPig and renders page images with PDFtoImage. Provider adapters format the request for the selected API. The default rule files live in [`Models/`](Models/); the Admin UI can override prompts and select or edit schema presets.
4. **Save the result.** The processor parses the model's JSON into the Proof Desk format. The worker saves the run, its categorized findings, and usage data in MySQL, and commits the completed queue status in the same transaction. Saved findings and their review flags can be reopened independently of the uploaded PDF.
5. **Synchronize the workbench.** SignalR at `/hubs/proofsync` broadcasts queue changes, completed proofs, and edits to review flags. The Angular state service coordinates API calls and live updates; exports are generated in the browser.

### Where data lives

| Location | Contents |
| --- | --- |
| MySQL | Profiles, user and application settings, queue metadata, proof runs, correction items, and changelog entries. |
| `App_Data/UploadedProofs/` | Temporary PDFs. The worker attempts to delete an upload after successful processing. A background cleaner removes files older than a day. |
| `App_Data/ai-config.json` and `App_Data/DataProtectionKeys/` | Saved provider profiles, prompts, and schema presets; provider credentials are protected using the local ASP.NET Core Data Protection keys. |
| `Images/` | The page-rendering pipeline writes numbered PNGs here. These can contain document content and are outside the temporary PDF cleanup. |
| Browser local storage | Local preferences and overrides, including the selected profile and API endpoint. |

Proof requests include the uploaded PDF or its rendered pages and extracted text. With a hosted connection, that content leaves the machine for the configured provider. Use test documents for initial setup and check your provider's data handling before submitting client files.

## Developer guide

| Area | Entry point |
| --- | --- |
| Angular 22 + TypeScript UI | [`ClientApp/src/app/app.routes.ts`](ClientApp/src/app/app.routes.ts) defines Dashboard, Workbench, Queue / History, and Admin routes. |
| Frontend integration | [`proof-state.service.ts`](ClientApp/src/app/services/proof-state.service.ts) coordinates shared state, [`proof-api.service.ts`](ClientApp/src/app/services/proof-api.service.ts) wraps HTTP, and [`proof-sync.service.ts`](ClientApp/src/app/services/proof-sync.service.ts) connects to SignalR. |
| ASP.NET Core minimal API | [`Program.cs`](Program.cs) wires the API modules, background services, SignalR, and static Angular files. [`Endpoints/`](Endpoints/) contains the HTTP handlers. |
| Persistence | [`Data/AppDbContext.cs`](Data/AppDbContext.cs) maps the existing MySQL schema through EF Core. |
| AI processing and storage | [`Services/`](Services/) handles queue processing, provider configuration, PDF extraction and rendering, and file cleanup. |

The main API groups are `/api/queue` for submissions and retries, `/api/proofruns` for saved results and edits, `/api/users` and `/api/settings` for profiles and preferences, `/api/ai-config` for provider and prompt configuration, and `/api/changelog` for release notes.

For hot reload, run the backend in one terminal and Angular in another:

```sh
dotnet run --project projectproof.csproj --launch-profile http
```

```sh
npm --prefix ClientApp ci
npm --prefix ClientApp start
```

Open [http://localhost:4200](http://localhost:4200). The Angular dev server on port 4200 targets `http://localhost:5102` by default; when served by ASP.NET, the UI defaults to its own origin. If HTTP or live updates go to the wrong host, check the `pd_api_endpoint` browser local storage value and the API target in application settings. `dotnet run` alone does not rebuild the Angular bundle.

### Build and test

```sh
dotnet restore --locked-mode
dotnet build projectproof.csproj --no-restore
npm --prefix ClientApp ci
npm --prefix ClientApp run build
npm --prefix ClientApp test -- --watch=false
```

Frontend tests use Vitest through Angular CLI. Append `--include src/app/app.spec.ts` to run just the app shell spec. The repository has no .NET test project. On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`.

## Public release and license

**Publishing the source and hosting the application are separate decisions.** Keep the current app on a trusted machine: it has no server-side authentication or authorization, including for Admin APIs, and the host currently allows cross-origin requests from any origin.

Before making the repository public, review tracked configuration, rule files, brand assets, rendered images, and Git history for credentials or client material. The `Images/` directory is especially important because the app can write proof pages there and it already contains tracked files.

The repository does not currently include a project-wide license. Open-source reuse terms will need to be established by the project owner. The bundled fonts have separate license notices under [`ClientApp/public/licenses/`](ClientApp/public/licenses/).
