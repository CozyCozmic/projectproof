// PURPOSE: Serves saved proof summaries, detail, and correction edits.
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
        //main pipeline endpoint, first point of entry for normal queue process

        app.MapPost("/api/proof", async(
            IFormFile file,
            IFormFile? file2, //if using compare, expect a 2nd file in the input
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
            
            if (mode == "compare")
            {
                file = PDFMerger.Merge(file, file2!);
            }
            var filename = Path.GetFileName(file.FileName);
            string storage_key = await storage.SaveAsync(file, cancellationToken);
            //create new entry to queue
            var queue_entry = new ProofQueue
            {
                UserId = user_id ?? 1,
                RunStatus = "Waiting",
                QueuedAtUtc = DateTime.UtcNow,
                Filepath = storage_key,
                ProcessingPhase = phase ?? 1,
                OriginalFilename = Path.GetFileName(file.FileName),
                ProcessingMode = mode ?? "standard"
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

        // /proofruns/ endpoints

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

            return Results.Ok(runs.Select(HelperMethods.MapProofSummary));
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
                mode = string.IsNullOrWhiteSpace(run.ProofType) ? "standard" : run.ProofType,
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
                        .Include(p => p.SubmittingUser)
                        .Include(p => p.ProofItems)
                        .OrderByDescending(p => p.CreatedAtUtc)
                        .ToListAsync();

            return Results.Ok(runs.Select(HelperMethods.MapProofSummary));
        });

        //update items of a run (checkbox)
        app.MapPatch("/api/proofruns/{id:int}/items", async (
            int id,
            PatchProofItemDto body,
            AppDbContext db,
            IHubContext<ProofSyncHub> hubContext,
            ILoggerFactory loggerFactory
        ) =>
        {
            if (body.Section is not ("mustFix" or "consistency") || body.Index < 0)
                return Results.BadRequest("Invalid correction section or index.");

            ProofItem? item = null;
            if (body.ItemId.HasValue)
            {
                item = await db.ProofItems.FirstOrDefaultAsync(i =>
                    i.ProofRunId == id && i.Section == body.Section && i.ItemId == body.ItemId.Value);
            }
            item ??= await db.ProofItems.FirstOrDefaultAsync(i =>
                i.ProofRunId == id && i.Section == body.Section && i.ItemIndex == body.Index);

            if (item is null) return Results.NotFound();

            if (!body.Check1.HasValue && !body.Check2.HasValue && !body.Check3.HasValue)
                return Results.BadRequest("No checkbox changes were supplied.");

            // Only write the supplied boxes so concurrent editors do not overwrite each other's changes.
            if (body.Check1 is bool done)
            {
                item.IsDone = done;
                db.Entry(item).Property(i => i.IsDone).IsModified = true;
            }
            if (body.Check2 is bool hallucinated)
            {
                item.IsHallucinated = hallucinated;
                db.Entry(item).Property(i => i.IsHallucinated).IsModified = true;
            }
            if (body.Check3 is bool sendToClient)
            {
                item.IsSentToClient = sendToClient;
                db.Entry(item).Property(i => i.IsSentToClient).IsModified = true;
            }

            await db.SaveChangesAsync();

            try
            {
                await hubContext.Clients.All.SendAsync("ItemPatched", new
                {
                    proofId = id.ToString(),
                    section = body.Section,
                    index = body.Index,
                    itemId = item.ItemId,
                    check1 = item.IsDone,
                    check2 = item.IsHallucinated,
                    check3 = item.IsSentToClient,
                    changes = new { check1 = body.Check1, check2 = body.Check2, check3 = body.Check3 },
                    updatedByUser = body.UpdatedByUser ?? "Team"
                });

                await hubContext.Clients.All.SendAsync("AnalyticsUpdated", new
                {
                    reason = "ItemPatched",
                    proofId = id.ToString()
                });
            }
            catch (Exception ex)
            {
                // The edit is already saved. A broadcast failure must not trigger a client rollback.
                loggerFactory.CreateLogger(nameof(ProofEndpoints))
                    .LogWarning(ex, "Could not broadcast the saved checkbox edit for proof {ProofId}", id);
            }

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
