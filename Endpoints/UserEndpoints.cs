// PURPOSE: Serves user administration and user-scoped saved proof summaries.
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Models;
using projectproof.Helpers;
namespace projectproof.Endpoints;

public static class UserEndpoints
{
    public static void MapUserEndpoints(this WebApplication app)
    {
        // all app_user related database endpoints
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
                    role = u.IsAdmin ? "Admin" : (string.Equals(u.GroupType, "Executive", StringComparison.OrdinalIgnoreCase) ? "Executive" : "Proofreader"),
                    group = u.GroupType,
                    active = true,
                    createdAtUtc = DateTime.UtcNow,
                    lastActiveUtc = latestRun != null ? HelperMethods.AsUtc(latestRun.CreatedAtUtc) : (DateTime?)null,
                    proofsRun = u.ProofRuns.Count,
                    inputTokens = u.ProofRuns.Sum(r => r.InputTokens ?? 0),
                    outputTokens = u.ProofRuns.Sum(r => r.OutputTokens ?? 0),
                    itemsChecked = u.ProofRuns.SelectMany(r => r.ProofItems)
                        .Count(i => i.IsDone && (i.Section is "mustFix" or "consistency"))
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
                IsAdmin = string.Equals(body.Role, "Admin", StringComparison.OrdinalIgnoreCase),
                GroupType = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.Group) ? (string.Equals(body.Role, "Executive", StringComparison.OrdinalIgnoreCase) ? "Executive" : (string.Equals(body.Role, "Admin", StringComparison.OrdinalIgnoreCase) ? "Admin" : (body.Role ?? "Proofreader"))) : body.Group.Trim(), 20)!
            };

            db.AppUsers.Add(newUser);
            db.UserSettings.Add(new UserSetting
            {
                UserId = nextId,
                NotificationsEnabled = true,
                SoundEnabled = true,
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
                group = newUser.GroupType,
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
            {
                existing.IsAdmin = string.Equals(body.Role, "Admin", StringComparison.OrdinalIgnoreCase);
                existing.GroupType = body.Role.Trim();
            }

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
            var runs = await db.ProofRuns.AsNoTracking()
                .Where(p => p.SubmittingUserId == id)
                .Include(p => p.SubmittingUser)
                .Include(p => p.ProofItems)
                .OrderByDescending(p => p.CreatedAtUtc)
                .ToListAsync();
            return Results.Ok(runs.Select(HelperMethods.MapProofSummary));
        });

        // User-scoped telemetry + company token totals for the User Dashboard
        app.MapGet("/api/users/{id:int}/telemetry", async (int id, DateTime? from, DateTime? to, AppDbContext db) =>
        {
            var userExists = await db.AppUsers.AsNoTracking().AnyAsync(u => u.UserId == id);
            if (!userExists) return Results.NotFound();

            var allRunsQuery = db.ProofRuns.AsNoTracking().AsQueryable();
            if (from.HasValue) allRunsQuery = allRunsQuery.Where(r => r.CreatedAtUtc >= from.Value);
            if (to.HasValue) allRunsQuery = allRunsQuery.Where(r => r.CreatedAtUtc <= to.Value);

            var companyTotals = await allRunsQuery
                .GroupBy(_ => 1)
                .Select(g => new
                {
                    proofsCount = g.Count(),
                    inputTokens = g.Sum(r => (long)(r.InputTokens ?? 0)),
                    outputTokens = g.Sum(r => (long)(r.OutputTokens ?? 0)),
                })
                .FirstOrDefaultAsync();

            var userRuns = await allRunsQuery
                .Where(r => r.SubmittingUserId == id)
                .Include(r => r.ProofItems)
                .OrderBy(r => r.CreatedAtUtc)
                .ToListAsync();

            long userInputTokens = userRuns.Sum(r => (long)(r.InputTokens ?? 0));
            long userOutputTokens = userRuns.Sum(r => (long)(r.OutputTokens ?? 0));
            long userTotalTokens = userInputTokens + userOutputTokens;

            long companyInputTokens = companyTotals?.inputTokens ?? 0;
            long companyOutputTokens = companyTotals?.outputTokens ?? 0;
            long companyTotalTokens = companyInputTokens + companyOutputTokens;

            var reviewItems = userRuns
                .SelectMany(r => r.ProofItems)
                .Where(i => i.Section is "mustFix" or "consistency")
                .ToList();

            int totalItems = reviewItems.Count;
            int fixedItems = reviewItems.Count(i => i.IsDone);
            int mustFixCount = reviewItems.Count(i => i.Section == "mustFix");
            int consistencyCount = reviewItems.Count(i => i.Section == "consistency");
            int sendToClientCount = reviewItems.Count(i => i.IsSentToClient);
            int hallucinatedCount = reviewItems.Count(i => i.IsHallucinated);

            double fixCompletionPct = totalItems > 0 ? Math.Round((fixedItems * 100.0) / totalItems, 1) : 0;
            double tokenSharePct = companyTotalTokens > 0 ? Math.Round((userTotalTokens * 100.0) / companyTotalTokens, 1) : 0;

            var dailyActivity = userRuns
                .GroupBy(r => HelperMethods.AsUtc(r.CreatedAtUtc).ToString("yyyy-MM-dd"))
                .OrderBy(g => g.Key)
                .Select(g => new
                {
                    day = g.Key,
                    proofsCount = g.Count(),
                    tokensUsed = g.Sum(r => (long)(r.InputTokens ?? 0) + (long)(r.OutputTokens ?? 0)),
                    mustFixCount = g.SelectMany(r => r.ProofItems).Count(i => i.Section == "mustFix"),
                    consistencyCount = g.SelectMany(r => r.ProofItems).Count(i => i.Section == "consistency"),
                    sendToClientCount = g.SelectMany(r => r.ProofItems).Count(i => (i.Section is "mustFix" or "consistency") && i.IsSentToClient),
                })
                .ToList();

            return Results.Ok(new
            {
                userId = id.ToString(),
                userProofsCount = userRuns.Count,
                companyProofsCount = companyTotals?.proofsCount ?? 0,
                userTotalItems = totalItems,
                userFixedItems = fixedItems,
                userFixCompletionPct = fixCompletionPct,
                userInputTokens,
                userOutputTokens,
                userTotalTokens,
                companyInputTokens,
                companyOutputTokens,
                companyTotalTokens,
                userTokenSharePct = tokenSharePct,
                mustFixCount,
                consistencyCount,
                sendToClientCount,
                hallucinatedCount,
                dailyActivity
            });
        });

    }
}
