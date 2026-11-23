using System.Diagnostics;
using System.Text.Json;
using Anthropic;
using Anthropic.Exceptions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Hubs;
using projectproof.Models;
using projectproof.Services;

var builder = WebApplication.CreateBuilder(args);

var API_Key = builder.Configuration["ANTHROPIC_API_KEY"];
if (string.IsNullOrWhiteSpace(API_Key))
{
    throw new NullReferenceException("ANTHROPIC_API_KEY is empty.");
}

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.ReferenceHandler =
        System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles;
});

var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");

if (!string.IsNullOrWhiteSpace(API_Key))
{
    Environment.SetEnvironmentVariable("ANTHROPIC_API_KEY", API_Key);
}

// Register services + Dani's background queue worker + SignalR
builder.Services.AddSingleton(new AnthropicClient { ApiKey = API_Key });
builder.Services.AddSingleton<UploadedProofStorage>();
builder.Services.AddScoped<ProofProcessor>();
builder.Services.AddHostedService<QueueBackgroundWorker>();
builder.Services.AddCors();
builder.Services.AddSignalR();
builder.Services.AddAntiforgery();
builder.Services.AddSingleton<PDFPageReader>();
builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseMySql(connectionString, ServerVersion.AutoDetect(connectionString)));

var app = builder.Build();

app.UseDefaultFiles();
app.UseStaticFiles();
app.UseCors(policy =>
    policy
        .SetIsOriginAllowed(_ => true)
        .AllowAnyHeader()
        .AllowAnyMethod()
        .AllowCredentials());

app.UseAntiforgery();
app.MapHub<ProofSyncHub>("/hubs/proofsync");

// ============================================================================
// 1. DIRECT PROOF ENDPOINT (Immediate processing + Saves PROOF_RUN & PROOF_ITEM)
// ============================================================================
app.MapPost("/api/proof", async (
    IFormFile file,
    ProofProcessor processor,
    AppDbContext db,
    IHubContext<ProofSyncHub> hubContext,
    [FromForm] int? phase,
    [FromForm] string? mode,
    [FromForm] string? userId
) =>
{
    if (file is null || file.Length == 0)
    {
        return Results.BadRequest("No PDF uploaded.");
    }

    using var stream = new MemoryStream();
    await file.CopyToAsync(stream);
    byte[] pdfBytes = stream.ToArray();
    long fileSizeBytes = pdfBytes.LongLength;

    int resolvedUserId = int.TryParse(userId, out var uid) && uid > 0
        ? uid
        : (await db.AppUsers.Select(u => u.UserId).FirstOrDefaultAsync());

    if (resolvedUserId == 0)
    {
        var fallbackUser = new AppUser
        {
            UserId = 1,
            DisplayName = "Team Admin",
            Email = "admin@clevelandmenu.local",
            IsAdmin = true
        };
        db.AppUsers.Add(fallbackUser);
        await db.SaveChangesAsync();
        resolvedUserId = fallbackUser.UserId;
    }

    string cleanMode = (mode ?? "standard").ToLowerInvariant();
    if (cleanMode is not ("standard" or "prepress" or "compare" or "initial"))
    {
        cleanMode = "standard";
    }

    try
    {
        var processingResult = await processor.ProcessAsync(
            pdfBytes,
            file.FileName,
            phase ?? 1
        );
        var parsed = processingResult.result;

        int? parsedJobNum = int.TryParse(parsed.job, out var jn) ? jn : null;
        int? parsedProofNum = int.TryParse(parsed.proof, out var pn) ? pn : null;

        var proofRun = new ProofRun
        {
            JobNum = parsedJobNum,
            ClientName = Truncate(parsed.client, 50),
            ProjectName = Truncate(string.IsNullOrWhiteSpace(parsed.project) ? file.FileName : parsed.project, 50),
            ProofNum = parsedProofNum ?? 1,
            FileSizeBytes = fileSizeBytes,
            ProofType = cleanMode,
            Status = "Completed",
            SubmittingUserId = resolvedUserId,
            CreatedAtUtc = DateTime.UtcNow,
            TimeElapsed = Math.Round((decimal)processingResult.time_elapsed_ms, 2),
            InputTokens = (int)processingResult.input_tokens,
            OutputTokens = (int)processingResult.output_tokens,
            VerifiedTermsJson = JsonSerializer.Serialize(new
            {
                checkedSummary = parsed.Checked,
                whyMap = new
                {
                    mustFix = parsed.mustFix.Select(m => m.why).ToList(),
                    consistency = parsed.consistency.Select(c => c.why).ToList()
                }
            })
        };

        for (int i = 0; i < parsed.mustFix.Count; i++)
        {
            var m = parsed.mustFix[i];
            proofRun.ProofItems.Add(new ProofItem
            {
                Section = "mustFix",
                ItemIndex = i,
                WhereLocation = Truncate(m.where, 255),
                Problem = m.problem,
                Correction = m.correction,
                IsDone = false,
                IsHallucinated = false,
                IsSentToClient = m.confirm
            });
        }

        for (int i = 0; i < parsed.consistency.Count; i++)
        {
            var c = parsed.consistency[i];
            proofRun.ProofItems.Add(new ProofItem
            {
                Section = "consistency",
                ItemIndex = i,
                WhereLocation = Truncate(c.where, 255),
                Problem = c.problem,
                Correction = c.correction,
                IsDone = false,
                IsHallucinated = false,
                IsSentToClient = c.confirm
            });
        }

        for (int i = 0; i < parsed.clientReview.Count; i++)
        {
            proofRun.ProofItems.Add(new ProofItem
            {
                Section = "clientReview",
                ItemIndex = i,
                Problem = parsed.clientReview[i],
                IsSentToClient = true
            });
        }

        for (int i = 0; i < parsed.coverPage.Count; i++)
        {
            proofRun.ProofItems.Add(new ProofItem
            {
                Section = "coverPage",
                ItemIndex = i,
                Problem = parsed.coverPage[i]
            });
        }

        db.ProofRuns.Add(proofRun);
        await db.SaveChangesAsync();

        var orderedItems = proofRun.ProofItems.OrderBy(x => x.ItemIndex).ToList();

        await hubContext.Clients.All.SendAsync("ProofCompleted", new
        {
            proofId = proofRun.RunId.ToString(),
            jobNumber = proofRun.JobNum?.ToString() ?? "N/A",
            clientName = proofRun.ClientName,
            projectName = proofRun.ProjectName,
            fileSizeMb = FormatBytesToMb(fileSizeBytes)
        });

        await hubContext.Clients.All.SendAsync("AnalyticsUpdated", new
        {
            reason = "DirectProofCompleted",
            proofId = proofRun.RunId.ToString()
        });

        return Results.Ok(new
        {
            id = proofRun.RunId.ToString(),
            createdAtUtc = AsUtc(proofRun.CreatedAtUtc),
            timeElapsedMs = processingResult.time_elapsed_ms,
            inputTokens = processingResult.input_tokens,
            outputTokens = processingResult.output_tokens,
            fileSizeMb = FormatBytesToMb(fileSizeBytes),
            result = MapRunToProofFormat(proofRun, orderedItems)
        });
    }
    catch (AnthropicException ex)
    {
        return Results.Problem(ex.Message, statusCode: 502);
    }
    catch (JsonException ex)
    {
        return Results.Problem($"invalid_json {ex}", statusCode: 502);
    }
    catch (Exception ex)
    {
        return Results.Problem(ex.InnerException?.Message ?? ex.Message, statusCode: 500);
    }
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
            fileSizeMb = FormatBytesToMb(r.FileSizeBytes),
            createdAtUtc = AsUtc(r.CreatedAtUtc),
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
        createdAtUtc = AsUtc(run.CreatedAtUtc),
        timeElapsedMs = (long)(run.TimeElapsed ?? 0),
        inputTokens = run.InputTokens ?? 0,
        outputTokens = run.OutputTokens ?? 0,
        fileSizeMb = FormatBytesToMb(run.FileSizeBytes),
        result = MapRunToProofFormat(run, items)
    });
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

// ============================================================================
// 3. USERS & PER-USER SETTINGS ENDPOINTS (APP_USER + USER_SETTINGS)
// ============================================================================

//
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
            lastActiveUtc = latestRun != null ? AsUtc(latestRun.CreatedAtUtc) : (DateTime?)null,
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
        DisplayName = Truncate(cleanName, 50)!,
        Email = Truncate(email, 50)!,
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
        existing.DisplayName = Truncate(body.Name.Trim(), 50)!;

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
    settings.Theme = Truncate(string.IsNullOrWhiteSpace(body.Theme) ? "Dark" : body.Theme.Trim(), 25)!;
    settings.HideOtherUsersProofs = body.HideOtherUsersProofs;
    settings.TimezoneId = Truncate(string.IsNullOrWhiteSpace(body.TimezoneId) ? "America/New_York" : body.TimezoneId.Trim(), 64)!;
    settings.DefaultProofMode = body.DefaultProofMode is "standard" or "prepress" or "compare" or "initial"
        ? body.DefaultProofMode
        : "standard";
    settings.UpdatedAtUtc = DateTime.UtcNow;

    await db.SaveChangesAsync();
    return Results.Ok();
}).DisableAntiforgery();

// ============================================================================
// 4. QUEUE ENDPOINTS (Preserves Dani's PROOF_QUEUE + QueueBackgroundWorker)
// ============================================================================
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

        string? fileSizeMb = FormatBytesToMb(q.FileSizeBytes ?? matchedRun?.FileSizeBytes);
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
                        fileSizeMb = FormatBytesToMb(bytes);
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
            createdAtUtc = AsUtc(q.QueuedAtUtc),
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
        OriginalFilename = Truncate(file.FileName, 256) ?? "upload.pdf",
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
        fileSizeMb = FormatBytesToMb(fileSizeBytes)
    });

    return Results.Created($"/api/queue/{entry.QueueId}", new
    {
        id = $"db-q-{entry.QueueId}",
        queueId = entry.QueueId,
        status = "queued",
        stageLabel = "Waiting",
        fileSizeMb = FormatBytesToMb(fileSizeBytes)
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

// ============================================================================
// 5. GLOBAL APP SETTINGS ENDPOINTS (Backed by menuchecker.APP_SETTINGS)
// ============================================================================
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
    string claudeModel = Truncate(string.IsNullOrWhiteSpace(body.ModelPricingTier) ? "sonnet-4.6" : body.ModelPricingTier, 25)!;
    string endpoint = Truncate(string.IsNullOrWhiteSpace(body.ApiEndpoint) ? "http://localhost:5102" : body.ApiEndpoint.Trim(), 50)!;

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

// ============================================================================
// 6. SYSTEM CHANGELOG ENDPOINTS (Backed by menuchecker.CHANGELOG + Git Log)
// ============================================================================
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
        createdAtUtc = AsUtc(c.CreatedAtUtc)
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
        VersionTag = Truncate(string.IsNullOrWhiteSpace(body.VersionTag) ? "v1.0.1" : body.VersionTag.Trim(), 25)!,
        Title = Truncate(body.Title.Trim(), 120)!,
        Category = cleanCategory,
        SummaryNotes = body.SummaryNotes.Trim(),
        CreatedBy = Truncate(string.IsNullOrWhiteSpace(body.CreatedBy) ? "Admin" : body.CreatedBy.Trim(), 50)!,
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
        createdAtUtc = AsUtc(entry.CreatedAtUtc)
    });
}).DisableAntiforgery();

app.MapPut("/api/changelog/{id:int}", async (int id, ChangelogUpsertDto body, AppDbContext db) =>
{
    var existing = await db.Changelogs.FirstOrDefaultAsync(c => c.ChangelogId == id);
    if (existing is null) return Results.NotFound();

    if (!string.IsNullOrWhiteSpace(body.VersionTag))
        existing.VersionTag = Truncate(body.VersionTag.Trim(), 25)!;
    if (!string.IsNullOrWhiteSpace(body.Title))
        existing.Title = Truncate(body.Title.Trim(), 120)!;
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

app.Run();

// ============================================================================
// HELPER METHODS & DTO RECORDS
// ============================================================================
static DateTime AsUtc(DateTime dt) => DateTime.SpecifyKind(dt, DateTimeKind.Utc);

static string? Truncate(string? value, int maxLen) =>
    string.IsNullOrEmpty(value) ? value : (value.Length <= maxLen ? value : value[..maxLen]);

static string? FormatBytesToMb(long? bytes) =>
    bytes.HasValue && bytes.Value > 0 ? (bytes.Value / 1024.0 / 1024.0).ToString("0.00") : null;

static object MapRunToProofFormat(ProofRun run, List<ProofItem> items)
{
    string checkedSummary = "";
    List<string> mustFixWhys = [];
    List<string> consistencyWhys = [];

    if (!string.IsNullOrWhiteSpace(run.VerifiedTermsJson))
    {
        try
        {
            using var doc = JsonDocument.Parse(run.VerifiedTermsJson);
            if (doc.RootElement.TryGetProperty("checkedSummary", out var cs))
                checkedSummary = cs.GetString() ?? "";
            if (doc.RootElement.TryGetProperty("whyMap", out var wm))
            {
                if (wm.TryGetProperty("mustFix", out var mf))
                    mustFixWhys = mf.EnumerateArray().Select(x => x.GetString() ?? "").ToList();
                if (wm.TryGetProperty("consistency", out var co))
                    consistencyWhys = co.EnumerateArray().Select(x => x.GetString() ?? "").ToList();
            }
        }
        catch { }
    }

    var mustFix = items.Where(i => i.Section == "mustFix").Select((i, idx) => new
    {
        id = i.ItemId,
        where = i.WhereLocation ?? "",
        problem = i.Problem ?? "",
        correction = i.Correction ?? "",
        why = idx < mustFixWhys.Count ? mustFixWhys[idx] : "",
        confirm = i.IsSentToClient,
        check1 = i.IsDone,
        check2 = i.IsHallucinated,
        check3 = i.IsSentToClient
    }).ToList();

    var consistency = items.Where(i => i.Section == "consistency").Select((i, idx) => new
    {
        id = i.ItemId,
        where = i.WhereLocation ?? "",
        problem = i.Problem ?? "",
        correction = i.Correction ?? "",
        why = idx < consistencyWhys.Count ? consistencyWhys[idx] : "",
        confirm = i.IsSentToClient,
        check1 = i.IsDone,
        check2 = i.IsHallucinated,
        check3 = i.IsSentToClient
    }).ToList();

    return new
    {
        job = run.JobNum?.ToString() ?? "N/A",
        client = run.ClientName ?? "Unknown Client",
        project = run.ProjectName ?? "Untitled Project",
        proof = run.ProofNum?.ToString() ?? "1",
        mustFix,
        consistency,
        clientReview = items.Where(i => i.Section == "clientReview").Select(i => i.Problem ?? "").ToList(),
        coverPage = items.Where(i => i.Section == "coverPage").Select(i => i.Problem ?? "").ToList(),
        @checked = checkedSummary
    };
}

public record PatchProofItemDto(
    string Section,
    int Index,
    int? ItemId,
    bool Check1,
    bool Check2,
    bool Check3,
    string? UpdatedByUser,
    string? UpdatedByRole
);
public record ReassignOwnerDto(string ProofId, string? JobId, string NewOwnerUserId, string NewOwnerName, string? ReassignedByAdmin);
public record CreateUserDto(string Name, string? Role, string? Email);
public record UpdateUserDto(string? Name, string? Role);
public record UserSettingsDto(
    bool NotificationsEnabled,
    bool SoundEnabled,
    string Theme,
    bool HideOtherUsersProofs,
    string TimezoneId,
    string DefaultProofMode
);
public record AppSettingsDto(
    int PipelinePhase,
    string ModelPricingTier,
    int MaxPdfsPerBatch,
    int MaxTokensPerUser,
    bool EnableRawDrawer,
    bool AutoFlagClientConfirm,
    string ApiEndpoint
);
public record ChangelogUpsertDto(
    string VersionTag,
    string Title,
    string Category,
    string SummaryNotes,
    string? CreatedBy
);