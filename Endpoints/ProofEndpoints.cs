using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Helpers;
using projectproof.Hubs;
using projectproof.Models;
using projectproof.Services;
using static Microsoft.EntityFrameworkCore.DbLoggerCategory;

namespace projectproof.Endpoints;

public static class ProofEndpoints
{
    public static void MapProofEndpoints(this WebApplication app)
    {
        // ============================================================================
        // 1. DIRECT PROOF ENDPOINT (Immediate processing + Saves PROOF_RUN & PROOF_ITEM)
        // ============================================================================
        app.MapPost("/api/proof", async (
            IFormFile file,
            //ProofProcessor processor,
            [FromForm] int? user_id,
            [FromForm] int? phase,
            [FromForm] string? mode,
            AppDbContext db,
            UploadedProofStorage storage,
            CancellationToken cancellationToken
            ) =>
        {
            if (file is null || file.Length == 0)
            {
                return Results.BadRequest("No PDF uploaded.");
            }

            var user_exists = await db.AppUsers.AnyAsync(u => u.UserId == user_id);

            if (!user_exists)
            {
                return Results.NotFound("User not found. Are you logged in?");
            }

            var existing_request = await db.ProofQueues.AnyAsync(q => q.UserId == user_id && (q.RunStatus == "Running" || q.RunStatus == "Waiting"));

            if (existing_request)
            {
                return Results.Conflict("You already have an active queue request. Please wait.");
            }

            string storage_key = await storage.SaveAsync(file, cancellationToken);
            //create new entry to queue
            var queue_entry = new ProofQueue
            {
                UserId = user_id ?? 1,
                RunStatus = "Waiting",
                QueuedAtUtc = DateTime.UtcNow,
                Filepath = storage_key,
                ProcessingPhase = phase ?? 1,
                OriginalFilename = Path.GetFileName(file.FileName)
            };
            //add entry to table
            db.ProofQueues.Add(queue_entry);

            await db.SaveChangesAsync(cancellationToken);
            //get position in queue
            int position = await db.ProofQueues.CountAsync(q => q.RunStatus == "Waiting" && (q.QueuedAtUtc < queue_entry.QueuedAtUtc || (q.QueuedAtUtc == queue_entry.QueuedAtUtc && q.QueueId < queue_entry.QueueId)), cancellationToken) + 1;
            //make new queue entry
            return Results.Created(
                $"/api/queue/{queue_entry.QueueId}",
                new
                {
                    queue_entry.QueueId,
                    queue_entry.UserId,
                    queue_entry.RunStatus,
                    queue_entry.QueuedAtUtc,
                    queue_position = position
                });
        }).DisableAntiforgery();

        // ============================================================================
        // 2. PROOF RUNS (LIST, DETAIL, LIVE CHECKBOX PATCH, OWNER REASSIGN, DELETE)
        // ============================================================================

        //view all runs
        app.MapGet("/api/proofruns", async (DateTime? from, DateTime? to, AppDbContext db) =>
        {
            var query = db.ProofRuns
                .Include(p => p.SubmittingUser)
                .Include(p => p.ProofItems)
                .AsQueryable();

            if (from.HasValue) query = query.Where(p => p.CreatedAtUtc >= from.Value);
            if (to.HasValue) query = query.Where(p => p.CreatedAtUtc <= to.Value);

            var runs = await query.OrderByDescending(p => p.CreatedAtUtc).ToListAsync();

            var summaries = runs.Select(r =>
            {
                var actionable = r.ProofItems
                    .Where(i => i.Section == "mustFix" || i.Section == "consistency")
                    .ToList();
                int total = actionable.Count;
                int fixedCount = actionable.Count(i => i.IsDone);
                int hallucinatedCount = actionable.Count(i => i.IsHallucinated);

                return new
                {
                    id = r.RunId.ToString(),
                    jobNumber = r.JobNum?.ToString() ?? "N/A",
                    clientName = r.ClientName ?? "Unknown Client",
                    projectName = r.ProjectName ?? "Untitled Proof",
                    proofNumber = r.ProofNum?.ToString() ?? "1",
                    fileSizeMb = HelperMethods.FormatBytesToMb(r.FileSizeBytes),
                    createdAtUtc = HelperMethods.AsUtc(r.CreatedAtUtc),
                    createdByUser = r.SubmittingUser?.DisplayName ?? "Unassigned",
                    timeElapsedMs = (long)(r.TimeElapsed ?? 0),
                    status = total > 0 && fixedCount == total ? "Done" : "In Progress",
                    fixedCount,
                    hallucinatedCount,
                    totalCount = total,
                    inputTokens = r.InputTokens ?? 0,
                    outputTokens = r.OutputTokens ?? 0
                };
            });

            return Results.Ok(summaries);
        });

        //view specific run in detail
        app.MapGet("/api/proofruns/{id:int}", async (int id, AppDbContext db) =>
        {
            var run = await db.ProofRuns
                .Include(p => p.ProofItems)
                .FirstOrDefaultAsync(p => p.RunId == id);

            if (run is null) return Results.NotFound();

            var items = run.ProofItems.OrderBy(i => i.ItemIndex).ToList();

            return Results.Ok(new
            {
                id = run.RunId.ToString(),
                createdAtUtc = HelperMethods.AsUtc(run.CreatedAtUtc),
                timeElapsedMs = (long)(run.TimeElapsed ?? 0),
                inputTokens = run.InputTokens ?? 0,
                outputTokens = run.OutputTokens ?? 0,
                fileSizeMb = HelperMethods.FormatBytesToMb(run.FileSizeBytes),
                result = HelperMethods.MapRunToProofFormat(run, items)
            });
        });

        //view runs from a specific group
        app.MapGet("/api/proofruns/{group}", async (string group, AppDbContext db) =>
        {
            var runs = await db.ProofRuns
                        .AsNoTracking()
                        .Where(p => p.SubmittingUser.GroupType == group)
                        .Select(p => new
                        {
                            id = p.RunId.ToString(),
                            jobNumber = p.JobNum,
                            clientName = p.ClientName,
                            projectName = p.ProjectName,
                            proofNumber = p.ProofNum,
                            fileSizeMb = HelperMethods.FormatBytesToMb(p.FileSizeBytes),
                            createdAtUtc = HelperMethods.AsUtc(p.CreatedAtUtc),
                            createdByUser = p.SubmittingUser,
                            timeElapsedMs = (long)(p.TimeElapsed),
                            inputTokens = p.InputTokens,
                            outputTokens = p.OutputTokens
                        })
                        .ToListAsync();

            return Results.Ok(runs);
        });

        //update items of a run (checkbox)
        app.MapPatch("/api/proofruns/{id:int}/items", async (
            int id,
            PatchProofItemDto body,
            AppDbContext db,
            IHubContext<ProofSyncHub> hubContext
        ) =>
        {
            ProofItem? item = null;
            if (body.ItemId.HasValue)
            {
                item = await db.ProofItems.FirstOrDefaultAsync(i => i.ProofRunId == id && i.ItemId == body.ItemId.Value);
            }
            item ??= await db.ProofItems.FirstOrDefaultAsync(i =>
                i.ProofRunId == id && i.Section == body.Section && i.ItemIndex == body.Index);

            if (item is null) return Results.NotFound();

            item.IsDone = body.Check1;
            item.IsHallucinated = body.Check2;
            item.IsSentToClient = body.Check3;

            await db.SaveChangesAsync();

            // Push live checkbox update to all connected clients watching this Job #
            await hubContext.Clients.All.SendAsync("ItemPatched", new
            {
                proofId = id.ToString(),
                section = body.Section,
                index = body.Index,
                itemId = item.ItemId,
                check1 = item.IsDone,
                check2 = item.IsHallucinated,
                check3 = item.IsSentToClient,
                updatedByUser = body.UpdatedByUser ?? "Team"
            });

            await hubContext.Clients.All.SendAsync("AnalyticsUpdated", new
            {
                reason = "ItemPatched",
                proofId = id.ToString()
            });

            return Results.Ok();
        }).DisableAntiforgery();

        app.MapPatch("/api/proofruns/{id:int}/owner", async (
            int id,
            ReassignOwnerDto body,
            AppDbContext db,
            IHubContext<ProofSyncHub> hubContext
        ) =>
        {
            var run = await db.ProofRuns.FirstOrDefaultAsync(p => p.RunId == id);
            if (run is null) return Results.NotFound();

            if (int.TryParse(body.NewOwnerUserId, out var newUid))
            {
                run.SubmittingUserId = newUid;
                await db.SaveChangesAsync();

                await hubContext.Clients.All.SendAsync("AnalyticsUpdated", new
                {
                    reason = "OwnerReassigned",
                    proofId = id.ToString()
                });
            }

            return Results.Ok();
        }).DisableAntiforgery();

        app.MapDelete("/api/proofruns/{id:int}", async (int id, AppDbContext db, IHubContext<ProofSyncHub> hubContext) =>
        {
            var run = await db.ProofRuns
                .Include(p => p.ProofItems)
                .FirstOrDefaultAsync(p => p.RunId == id);

            if (run is null) return Results.NotFound();

            db.ProofItems.RemoveRange(run.ProofItems);
            db.ProofRuns.Remove(run);
            await db.SaveChangesAsync();

            await hubContext.Clients.All.SendAsync("ProofDeleted", id.ToString());
            await hubContext.Clients.All.SendAsync("AnalyticsUpdated", new
            {
                reason = "ProofDeleted",
                proofId = id.ToString()
            });

            return Results.NoContent();
        }).DisableAntiforgery();
    }
}