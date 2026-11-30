using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Hubs;
using projectproof.Models;
using projectproof.Services;
using projectproof.Helpers;

namespace projectproof.Endpoints;

public static class QueueEndpoints
{
    public static void MapQueueEndpoints(this WebApplication app)
    {
        // all queue related endpoints

        app.MapGet("/api/queue", async (AppDbContext db, UploadedProofStorage storage) =>
        {
            var queues = await db.ProofQueues
                .Include(q => q.User)
                .OrderByDescending(q => q.QueuedAtUtc)
                .Take(50)
                .ToListAsync();

            var runs = await db.ProofRuns
                .OrderByDescending(r => r.CreatedAtUtc)
                .Take(100)
                .ToListAsync();

            var mapped = queues.Select(q =>
            {
                string status = q.RunStatus switch
                {
                    "Waiting" => "queued",
                    "Running" => "analyzing",
                    "Completed" => "completed",
                    "Failed" or "TimedOut" => "failed",
                    _ => "queued"
                };

                ProofRun? matchedRun = null;
                if (q.RunStatus == "Completed")
                {
                    var anchor = q.EndedAtUtc ?? q.StartedAtUtc ?? q.QueuedAtUtc;
                    matchedRun = runs
                        .Where(r => r.SubmittingUserId == q.UserId && Math.Abs((r.CreatedAtUtc - anchor).TotalMinutes) <= 5)
                        .OrderBy(r => Math.Abs((r.CreatedAtUtc - anchor).TotalSeconds))
                        .FirstOrDefault();
                }

                string? fileSizeMb = HelperMethods.FormatBytesToMb(q.FileSizeBytes ?? matchedRun?.FileSizeBytes);
                if (fileSizeMb is null)
                {
                    try
                    {
                        if (!string.IsNullOrWhiteSpace(q.Filepath))
                        {
                            var fullPath = storage.get_full_path(q.Filepath);
                            if (File.Exists(fullPath))
                            {
                                var bytes = new FileInfo(fullPath).Length;
                                fileSizeMb = HelperMethods.FormatBytesToMb(bytes);
                            }
                        }
                    }
                    catch { }
                }

                string? errorMsg = status == "failed"
                    ? $"Worker failed processing '{q.OriginalFilename}' (Phase {q.ProcessingPhase}). Click Retry to re-queue."
                    : null;

                return new
                {
                    id = $"db-q-{q.QueueId}",
                    fileName = string.IsNullOrWhiteSpace(q.OriginalFilename) ? $"Queue Job #{q.QueueId}" : q.OriginalFilename,
                    fileSizeMb,
                    mode = "standard",
                    status,
                    stageLabel = q.RunStatus,
                    progressPct = status == "completed" ? 100 : status == "analyzing" ? 65 : 15,
                    submittedBy = q.User?.DisplayName ?? "Team",
                    createdAtUtc = HelperMethods.AsUtc(q.QueuedAtUtc),
                    proofId = matchedRun?.RunId.ToString(),
                    jobNumber = matchedRun?.JobNum?.ToString(),
                    clientName = matchedRun?.ClientName,
                    projectName = matchedRun?.ProjectName ?? q.OriginalFilename,
                    errorMessage = errorMsg
                };
            });

            return Results.Ok(mapped);
        });

        app.MapPost("/api/queue", async (
            IFormFile file,
            UploadedProofStorage storage,
            AppDbContext db,
            IHubContext<ProofSyncHub> hubContext,
            [FromForm] int? userId,
            [FromForm] int? phase
        ) =>
        {
            if (file is null || file.Length == 0)
                return Results.BadRequest("No PDF uploaded.");

            int resolvedUserId = (userId.HasValue && userId.Value > 0)
                ? userId.Value
                : await db.AppUsers.Select(u => u.UserId).FirstOrDefaultAsync();

            if (resolvedUserId == 0)
                return Results.BadRequest("No user found in APP_USER. Add a user first.");

            long fileSizeBytes = file.Length;
            string storageKey = await storage.SaveAsync(file);

            var entry = new ProofQueue
            {
                UserId = resolvedUserId,
                RunStatus = "Waiting",
                QueuedAtUtc = DateTime.UtcNow,
                Filepath = storageKey,
                OriginalFilename = HelperMethods.Truncate(file.FileName, 256) ?? "upload.pdf",
                FileSizeBytes = fileSizeBytes,
                ProcessingPhase = phase ?? 1
            };

            db.ProofQueues.Add(entry);
            await db.SaveChangesAsync();

            await hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                queueId = entry.QueueId,
                id = $"db-q-{entry.QueueId}",
                status = "queued",
                stageLabel = "Waiting",
                fileSizeMb = HelperMethods.FormatBytesToMb(fileSizeBytes)
            });

            return Results.Created($"/api/queue/{entry.QueueId}", new
            {
                id = $"db-q-{entry.QueueId}",
                queueId = entry.QueueId,
                status = "queued",
                stageLabel = "Waiting",
                fileSizeMb = HelperMethods.FormatBytesToMb(fileSizeBytes)
            });
        }).DisableAntiforgery();

        app.MapPost("/api/queue/{id:int}/retry", async (int id, AppDbContext db, IHubContext<ProofSyncHub> hubContext) =>
        {
            var entry = await db.ProofQueues.FirstOrDefaultAsync(q => q.QueueId == id);
            if (entry is null) return Results.NotFound();

            entry.RunStatus = "Waiting";
            entry.StartedAtUtc = null;
            entry.EndedAtUtc = null;

            await db.SaveChangesAsync();

            await hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                queueId = entry.QueueId,
                id = $"db-q-{entry.QueueId}",
                status = "queued",
                stageLabel = "Waiting"
            });

            return Results.Ok();
        }).DisableAntiforgery();

        app.MapDelete("/api/queue/{id:int}", async (int id, AppDbContext db, IHubContext<ProofSyncHub> hubContext) =>
        {
            var entry = await db.ProofQueues.FirstOrDefaultAsync(q => q.QueueId == id);
            if (entry is null) return Results.NotFound();

            db.ProofQueues.Remove(entry);
            await db.SaveChangesAsync();

            await hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                queueId = id,
                id = $"db-q-{id}",
                status = "deleted"
            });

            return Results.NoContent();
        }).DisableAntiforgery();

        app.MapDelete("/api/queue", async (AppDbContext db, IHubContext<ProofSyncHub> hubContext) =>
        {
            var all = await db.ProofQueues.ToListAsync();
            if (all.Count > 0)
            {
                db.ProofQueues.RemoveRange(all);
                await db.SaveChangesAsync();
            }

            await hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                status = "cleared"
            });

            return Results.NoContent();
        }).DisableAntiforgery();
    }
}