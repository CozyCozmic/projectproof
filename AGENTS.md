# Project Proof

## Run and verify

- From the repo root, use `.\scripts\run.ps1` (PowerShell) or `bash scripts/run.sh` for the full app at `http://localhost:5102`. They restore from lockfiles, build Angular, and replace the generated `wwwroot` bundle from `ClientApp/dist/ClientApp/browser` before starting ASP.NET. `dotnet run` alone doesn't rebuild the UI. The PowerShell script's cleanup force-stops all `node` and `projectproof` processes by name.
- To iterate on the UI, use `npm --prefix ClientApp start` and run the backend separately on port 5102. HTTP and SignalR default to `http://localhost:5102`; check `pd_api_endpoint` in browser local storage and the server's app settings if the client targets another URL.
- Backend startup needs `ANTHROPIC_API_KEY` and `ConnectionStrings:DefaultConnection` (`ConnectionStrings__DefaultConnection` as an environment variable). Use Development user secrets or environment variables. The app expects an existing MySQL schema mapped in `Data/AppDbContext.cs`; startup doesn't create or migrate it.
- Backend-only check (.NET 10): `dotnet restore --locked-mode`, then `dotnet build projectproof.csproj --no-restore`. The solution has no .NET test project.
- Frontend setup/check: `npm --prefix ClientApp ci`, then `npm --prefix ClientApp run build`. The locked Angular CLI requires Node `^22.22.3 || ^24.15.0 || >=26.0.0`. Use `npm.cmd` if PowerShell blocks `npm.ps1`.
- Frontend tests use Vitest through Angular CLI: `npm --prefix ClientApp test -- --watch=false`. Add `--include src/app/app.spec.ts` to select one spec. The app shell spec stubs the proof desk to avoid API and SignalR calls.

## Entry points

- `Program.cs` wires the minimal API modules in `Endpoints/` and SignalR at `/hubs/proofsync`. The Angular root renders `ProofDeskComponent` directly (the route table is empty); `proof-state.service.ts` coordinates UI state, and `proof-api.service.ts`, `proof-sync.service.ts`, and `models/api-contracts.ts` are the client-side API boundary under `ClientApp/src/app/`.
- The desk submits PDFs through `POST /api/queue`; `POST /api/proof` also enqueues. PDFs live under `App_Data/UploadedProofs`, and `QueueBackgroundWorker` reads the MySQL queue and calls `ProofProcessor`. The live Claude prompt and response schema are inline in `Services/ProofProcessor.cs`; editing `Rules.txt` doesn't change runtime behavior.

## Source descriptions and comments

- Give each hand-maintained source file a short `PURPOSE:` comment near the top. Describe what the file owns and name any component or service it delegates to when that helps a reader follow the flow. For example, [`proof-desk.component.ts`](ClientApp/src/app/proof-desk/proof-desk.component.ts) handles UI presentation, delegates shared state and API work to `ProofStateService`, and delegates exports to `ExportService`.
- In longer files, group related code under searchable section headings such as `EXPOSED STATE SIGNALS FOR TEMPLATE BINDING` or `DELEGATED STATE, CHANGELOG & EXPORT ACTIONS`. Match the surrounding file's heading style.
- Use a short doc comment above a method when its contract isn't obvious: explain priority, side effects, or arguments with special meanings. For example, document which overlay closes first or what `-1` and `1` mean for keyboard navigation. Use inline comments for the reason behind a surprising branch or workaround.
- Use the file's supported comment syntax (`//` or `/** … */` in TypeScript, `<!-- … -->` in HTML, `/* … */` in CSS). Leave generated files and formats that disallow comments alone. Keep descriptions current when changing behavior, and skip comments that merely repeat a name or statement.

## Guardrails

- **Shell & OS**: This is Windows with PowerShell (`pwsh` / Windows PowerShell 5.1). Use PowerShell-compatible commands; never assume bash syntax (`export`, `rm -rf`, `&&` in PS 5.1).
- **No Long-Running Processes**: Never start `dotnet run`, `.\scripts\run.ps1`, `.\scripts\run.sh\`, or `npm start` inside agent tool calls; run one-shot verification builds (`dotnet build projectproof.csproj --no-restore` and `npm --prefix ClientApp run build`) instead.
- **Secrets & Data**: Never read, print, or commit user secrets, connection strings, `ANTHROPIC_API_KEY`, or files under `App_Data/UploadedProofs/`.
- **Database**: Never alter `Data/AppDbContext.cs` or generate/run EF Core migrations unless explicitly asked.
