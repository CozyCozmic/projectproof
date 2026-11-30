using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Models;
using projectproof.Helpers;
namespace projectproof.Endpoints;

public static class ChangelogEndpoints
{
    public static void MapChangelogEndpoints(this WebApplication app)
    {
        // all changelog related endpoints
        app.MapGet("/api/changelog", async (AppDbContext db) =>
        {
            var entries = await db.Changelogs
                .AsNoTracking()
                .OrderByDescending(c => c.ChangelogId)
                .Take(50)
                .ToListAsync();

            var mapped = entries.Select(c => new
            {
                id = c.ChangelogId,
                versionTag = c.VersionTag,
                title = c.Title,
                category = c.Category,
                summaryNotes = c.SummaryNotes,
                createdBy = c.CreatedBy,
                createdAtUtc = HelperMethods.AsUtc(c.CreatedAtUtc)
            });

            return Results.Ok(mapped);
        });

        app.MapPost("/api/changelog", async (ChangelogUpsertDto body, AppDbContext db) =>
        {
            if (string.IsNullOrWhiteSpace(body.Title) || string.IsNullOrWhiteSpace(body.SummaryNotes))
                return Results.BadRequest("Title and summary notes are required.");

            string cleanCategory = body.Category is "Feature" or "Improvement" or "Bug Fix" or "Infrastructure"
                ? body.Category
                : "Feature";

            var entry = new Changelog
            {
                VersionTag = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.VersionTag) ? "v1.0.1" : body.VersionTag.Trim(), 25)!,
                Title = HelperMethods.Truncate(body.Title.Trim(), 120)!,
                Category = cleanCategory,
                SummaryNotes = body.SummaryNotes.Trim(),
                CreatedBy = HelperMethods.Truncate(string.IsNullOrWhiteSpace(body.CreatedBy) ? "Admin" : body.CreatedBy.Trim(), 50)!,
                CreatedAtUtc = DateTime.UtcNow
            };

            db.Changelogs.Add(entry);
            await db.SaveChangesAsync();

            return Results.Created($"/api/changelog/{entry.ChangelogId}", new
            {
                id = entry.ChangelogId,
                versionTag = entry.VersionTag,
                title = entry.Title,
                category = entry.Category,
                summaryNotes = entry.SummaryNotes,
                createdBy = entry.CreatedBy,
                createdAtUtc = HelperMethods.AsUtc(entry.CreatedAtUtc)
            });
        }).DisableAntiforgery();

        app.MapPut("/api/changelog/{id:int}", async (int id, ChangelogUpsertDto body, AppDbContext db) =>
        {
            var existing = await db.Changelogs.FirstOrDefaultAsync(c => c.ChangelogId == id);
            if (existing is null) return Results.NotFound();

            if (!string.IsNullOrWhiteSpace(body.VersionTag))
                existing.VersionTag = HelperMethods.Truncate(body.VersionTag.Trim(), 25)!;
            if (!string.IsNullOrWhiteSpace(body.Title))
                existing.Title = HelperMethods.Truncate(body.Title.Trim(), 120)!;
            if (body.Category is "Feature" or "Improvement" or "Bug Fix" or "Infrastructure")
                existing.Category = body.Category;
            if (!string.IsNullOrWhiteSpace(body.SummaryNotes))
                existing.SummaryNotes = body.SummaryNotes.Trim();

            await db.SaveChangesAsync();
            return Results.Ok();
        }).DisableAntiforgery();

        app.MapDelete("/api/changelog/{id:int}", async (int id, AppDbContext db) =>
        {
            var existing = await db.Changelogs.FirstOrDefaultAsync(c => c.ChangelogId == id);
            if (existing is null) return Results.NotFound();

            db.Changelogs.Remove(existing);
            await db.SaveChangesAsync();
            return Results.NoContent();
        }).DisableAntiforgery();

        app.MapGet("/api/changelog/git-commits", async () =>
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "git",
                    Arguments = "log -n 12 --pretty=format:\"%h|%s|%an|%ad\" --date=short",
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };

                using var proc = Process.Start(psi);
                if (proc is null) return Results.Ok(Array.Empty<object>());

                string stdout = await proc.StandardOutput.ReadToEndAsync();
                await proc.WaitForExitAsync();

                if (proc.ExitCode != 0 || string.IsNullOrWhiteSpace(stdout))
                    return Results.Ok(Array.Empty<object>());

                var commits = stdout
                    .Split('\n', StringSplitOptions.RemoveEmptyEntries)
                    .Select(line => line.Split('|'))
                    .Where(parts => parts.Length >= 4)
                    .Select(parts => new
                    {
                        hash = parts[0].Trim(),
                        subject = parts[1].Trim(),
                        author = parts[2].Trim(),
                        date = parts[3].Trim()
                    });

                return Results.Ok(commits);
            }
            catch
            {
                return Results.Ok(Array.Empty<object>());
            }
        });
    }
}