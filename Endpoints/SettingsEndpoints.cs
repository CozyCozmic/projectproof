// PURPOSE: Reads and updates personal preferences and global Proof Desk settings.
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Models;
using projectproof.Helpers;
namespace projectproof.Endpoints;

public static class SettingsEndpoints
{
    public static void MapSettingsEndpoints(this WebApplication app)
    {
        // per-user settings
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
            settings.Theme = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.Theme) ? UserSetting.DefaultTheme : body.Theme.Trim(), 25)!;
            settings.HideOtherUsersProofs = body.HideOtherUsersProofs;
            settings.TimezoneId = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.TimezoneId) ? "America/New_York" : body.TimezoneId.Trim(), 64)!;
            settings.DefaultProofMode = body.DefaultProofMode is "standard" or "prepress" or "compare" or "initial"
                ? body.DefaultProofMode
                : "standard";
            settings.UpdatedAtUtc = DateTime.UtcNow;

            await db.SaveChangesAsync();
            return Results.Ok();
        }).DisableAntiforgery();

        //global application settings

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
                apiEndpoint = existing?.ApiEndpoint ?? "http://localhost:5102",
                pdfSizeMaxMb = existing?.PdfSizeMaxMb ?? 0,
                pageCountMax = existing?.PageCountMax ?? 0,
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
                    API_ENDPOINT = {endpoint},
                    PDF_SIZE_MAX_MB = {body.PdfSizeMaxMb},
                    PAGE_COUNT_MAX = {body.PageCountMax}
                """);

            if (updated == 0)
            {
                await db.Database.ExecuteSqlInterpolatedAsync(
                    $"""
            INSERT INTO APP_SETTINGS (ENGINE_MODE, CLAUDE_MODEL, BATCH_PDF, MAX_TOKEN, RAW_JSON, AUTOCHECK_CLIENT, API_ENDPOINT, PDF_SIZE_MAX_MB, PAGE_COUNT_MAX)
            VALUES ({engineMode}, {claudeModel}, {body.MaxPdfsPerBatch}, {body.MaxTokensPerUser}, {body.EnableRawDrawer}, {body.AutoFlagClientConfirm}, {endpoint}, {body.PdfSizeMaxMb}, {body.PageCountMax})
            """);
            }

            return Results.Ok();
        }).DisableAntiforgery();

    }
}
