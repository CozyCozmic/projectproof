using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Models;
using projectproof.Helpers;
namespace projectproof.Endpoints;

public static class SettingsEndpoints
{
    public static void MapSettingsEndpoints(this WebApplication app)
    {
        app.MapGet("/api/users", async (AppDbContext db) =>
        {
            var users = await db.AppUsers
                .Include(u => u.ProofRuns)
                    .ThenInclude(r => r.ProofItems)
                .ToListAsync();

            var mapped = users.Select(u =>
            {
                var latestRun = u.ProofRuns.OrderByDescending(r => r.CreatedAtUtc).FirstOrDefault();
                return new
                {
                    id = u.UserId.ToString(),
                    name = u.DisplayName,
                    email = u.Email,
                    role = u.IsAdmin ? "Admin" : "Proofreader",
                    active = true,
                    createdAtUtc = DateTime.UtcNow,
                    lastActiveUtc = latestRun != null ? HelperMethods.AsUtc(latestRun.CreatedAtUtc) : (DateTime?)null,
                    proofsRun = u.ProofRuns.Count,
                    inputTokens = u.ProofRuns.Sum(r => r.InputTokens ?? 0),
                    outputTokens = u.ProofRuns.Sum(r => r.OutputTokens ?? 0),
                    itemsChecked = u.ProofRuns.SelectMany(r => r.ProofItems).Count(i => i.IsDone)
                };
            });

            return Results.Ok(mapped);
        });

        // Add new user + default USER_SETTINGS row to database
        app.MapPost("/api/users", async (CreateUserDto body, AppDbContext db) =>
        {
            int nextId = (await db.AppUsers.MaxAsync(u => (int?)u.UserId) ?? 0) + 1;
            string cleanName = body.Name.Trim();
            string email = string.IsNullOrWhiteSpace(body.Email)
                ? $"{cleanName.ToLowerInvariant().Replace(" ", ".")}.{nextId}@clevelandmenu.local"
                : body.Email.Trim();

            var newUser = new AppUser
            {
                UserId = nextId,
                DisplayName = HelperMethods.Truncate(cleanName, 50)!,
                Email = HelperMethods.Truncate(email, 50)!,
                IsAdmin = string.Equals(body.Role, "Admin", StringComparison.OrdinalIgnoreCase)
            };

            db.AppUsers.Add(newUser);
            db.UserSettings.Add(new UserSetting
            {
                UserId = nextId,
                NotificationsEnabled = true,
                SoundEnabled = true,
                Theme = "Dark",
                HideOtherUsersProofs = false,
                TimezoneId = "America/New_York",
                DefaultProofMode = "standard",
                UpdatedAtUtc = DateTime.UtcNow
            });

            await db.SaveChangesAsync();

            return Results.Created($"/api/users/{newUser.UserId}", new
            {
                id = newUser.UserId.ToString(),
                name = newUser.DisplayName,
                role = newUser.IsAdmin ? "Admin" : (body.Role ?? "Proofreader"),
                active = true,
                createdAtUtc = DateTime.UtcNow,
                proofsRun = 0,
                inputTokens = 0,
                outputTokens = 0,
                itemsChecked = 0
            });
        }).DisableAntiforgery();

        app.MapPut("/api/users/{id:int}", async (int id, UpdateUserDto body, AppDbContext db) =>
        {
            var existing = await db.AppUsers.FirstOrDefaultAsync(u => u.UserId == id);
            if (existing is null) return Results.NotFound();

            if (!string.IsNullOrWhiteSpace(body.Name))
                existing.DisplayName = HelperMethods.Truncate(body.Name.Trim(), 50)!;

            if (!string.IsNullOrWhiteSpace(body.Role))
                existing.IsAdmin = string.Equals(body.Role, "Admin", StringComparison.OrdinalIgnoreCase);

            await db.SaveChangesAsync();
            return Results.Ok();
        }).DisableAntiforgery();

        app.MapDelete("/api/users/{id:int}", async (int id, AppDbContext db) =>
        {
            var existing = await db.AppUsers.FirstOrDefaultAsync(u => u.UserId == id);
            if (existing is null) return Results.NotFound();

            var fallbackId = await db.AppUsers
                .Where(u => u.UserId != id)
                .Select(u => u.UserId)
                .FirstOrDefaultAsync();

            var userRuns = await db.ProofRuns.Where(r => r.SubmittingUserId == id).ToListAsync();
            foreach (var r in userRuns) r.SubmittingUserId = fallbackId;

            var userQueues = await db.ProofQueues.Where(q => q.UserId == id).ToListAsync();
            db.ProofQueues.RemoveRange(userQueues);

            db.AppUsers.Remove(existing);
            await db.SaveChangesAsync();
            return Results.NoContent();
        }).DisableAntiforgery();

        //restore missing endpoint to view proofruns created by a specific user
        app.MapGet("/api/proofruns/user_{id:int}", async (int id, AppDbContext db) =>
        {
            var run = await db.ProofRuns.Where(p => p.SubmittingUserId == id).ToListAsync();
            return run == null ? Results.NotFound() : Results.Ok(run);
        });

        app.MapGet("/api/users/{id:int}/settings", async (int id, AppDbContext db) =>
        {
            var userExists = await db.AppUsers.AnyAsync(u => u.UserId == id);
            if (!userExists) return Results.NotFound();

            var settings = await db.UserSettings.FirstOrDefaultAsync(s => s.UserId == id);
            if (settings is null)
            {
                settings = new UserSetting
                {
                    UserId = id,
                    NotificationsEnabled = true,
                    SoundEnabled = true,
                    Theme = "Dark",
                    HideOtherUsersProofs = false,
                    TimezoneId = "America/New_York",
                    DefaultProofMode = "standard",
                    UpdatedAtUtc = DateTime.UtcNow
                };
                db.UserSettings.Add(settings);
                await db.SaveChangesAsync();
            }

            return Results.Ok(new
            {
                userId = settings.UserId.ToString(),
                notificationsEnabled = settings.NotificationsEnabled ?? true,
                soundEnabled = settings.SoundEnabled ?? true,
                theme = settings.Theme,
                hideOtherUsersProofs = settings.HideOtherUsersProofs,
                timezoneId = settings.TimezoneId,
                defaultProofMode = settings.DefaultProofMode
            });
        });

        app.MapPut("/api/users/{id:int}/settings", async (int id, UserSettingsDto body, AppDbContext db) =>
        {
            var userExists = await db.AppUsers.AnyAsync(u => u.UserId == id);
            if (!userExists) return Results.NotFound();

            var settings = await db.UserSettings.FirstOrDefaultAsync(s => s.UserId == id);
            if (settings is null)
            {
                settings = new UserSetting { UserId = id };
                db.UserSettings.Add(settings);
            }

            settings.NotificationsEnabled = body.NotificationsEnabled;
            settings.SoundEnabled = body.SoundEnabled;
            settings.Theme = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.Theme) ? "Dark" : body.Theme.Trim(), 25)!;
            settings.HideOtherUsersProofs = body.HideOtherUsersProofs;
            settings.TimezoneId = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.TimezoneId) ? "America/New_York" : body.TimezoneId.Trim(), 64)!;
            settings.DefaultProofMode = body.DefaultProofMode is "standard" or "prepress" or "compare" or "initial"
                ? body.DefaultProofMode
                : "standard";
            settings.UpdatedAtUtc = DateTime.UtcNow;

            await db.SaveChangesAsync();
            return Results.Ok();
        }).DisableAntiforgery();
        app.MapGet("/api/settings", async (AppDbContext db) =>
        {
            var existing = await db.AppSettings.AsNoTracking().FirstOrDefaultAsync();
            if (existing is null)
            {
                await db.Database.ExecuteSqlRawAsync(
                    """
            INSERT INTO APP_SETTINGS (ENGINE_MODE, CLAUDE_MODEL, BATCH_PDF, MAX_TOKEN, RAW_JSON, AUTOCHECK_CLIENT, API_ENDPOINT)
            VALUES ('Standard', 'sonnet-4.6', 5, 250000, 1, 1, 'http://localhost:5102')
            """);
                existing = await db.AppSettings.AsNoTracking().FirstOrDefaultAsync();
            }

            return Results.Ok(new
            {
                pipelinePhase = string.Equals(existing?.EngineMode, "Phase2", StringComparison.OrdinalIgnoreCase) ? 2 : 1,
                modelPricingTier = existing?.ClaudeModel ?? "sonnet-4.6",
                maxPdfsPerBatch = existing?.BatchPdf ?? 5,
                maxTokensPerUser = existing?.MaxToken ?? 250000,
                enableRawDrawer = existing?.RawJson ?? true,
                autoFlagClientConfirm = existing?.AutocheckClient ?? true,
                apiEndpoint = existing?.ApiEndpoint ?? "http://localhost:5102"
            });
        });

        app.MapPut("/api/settings", async (AppSettingsDto body, AppDbContext db) =>
        {
            string engineMode = body.PipelinePhase == 2 ? "Phase2" : "Standard";
            string claudeModel = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.ModelPricingTier) ? "sonnet-4.6" : body.ModelPricingTier, 25)!;
            string endpoint = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.ApiEndpoint) ? "http://localhost:5102" : body.ApiEndpoint.Trim(), 50)!;

            int updated = await db.Database.ExecuteSqlInterpolatedAsync(
                $"""
        UPDATE APP_SETTINGS
        SET ENGINE_MODE = {engineMode},
            CLAUDE_MODEL = {claudeModel},
            BATCH_PDF = {body.MaxPdfsPerBatch},
            MAX_TOKEN = {body.MaxTokensPerUser},
            RAW_JSON = {body.EnableRawDrawer},
            AUTOCHECK_CLIENT = {body.AutoFlagClientConfirm},
            API_ENDPOINT = {endpoint}
        """);

            if (updated == 0)
            {
                await db.Database.ExecuteSqlInterpolatedAsync(
                    $"""
            INSERT INTO APP_SETTINGS (ENGINE_MODE, CLAUDE_MODEL, BATCH_PDF, MAX_TOKEN, RAW_JSON, AUTOCHECK_CLIENT, API_ENDPOINT)
            VALUES ({engineMode}, {claudeModel}, {body.MaxPdfsPerBatch}, {body.MaxTokensPerUser}, {body.EnableRawDrawer}, {body.AutoFlagClientConfirm}, {endpoint})
            """);
            }

            return Results.Ok();
        }).DisableAntiforgery();

    }
}