using System.ComponentModel.DataAnnotations;
using System.Diagnostics;
using System.Text.Json;
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Messages;
using Anthropic.Services;
using projectproof.Models;
using projectproof.Services;
using UglyToad.PdfPig;
using System.Linq;

using projectproof.Data;

using projectproof.BackendServices;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

// Configuration (API key, schema, JSON options, db connection string)
var API_Key = builder.Configuration["ANTHROPIC_API_KEY"];
if (string.IsNullOrWhiteSpace(API_Key))
{
    throw new NullReferenceException("ANTHROPIC_API_KEY is empty.");
}

// ignore cycles to resolve an issue with certain database endpoints which pull proof_run and proof_item information (cyclical)
builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.ReferenceHandler =
        System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles;
});

var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");

var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);

// Set environment variable using user-secrets
if (!string.IsNullOrWhiteSpace(API_Key))
{
    Environment.SetEnvironmentVariable("ANTHROPIC_API_KEY", API_Key);
}
else
{
    Console.WriteLine("Missing API key in user-secrets");
}

// Register services
builder.Services.AddSingleton(new AnthropicClient { ApiKey = API_Key });
builder.Services.AddSingleton<UploadedProofStorage>();
builder.Services.AddScoped<ProofProcessor>();
builder.Services.AddHostedService<QueueBackgroundWorker>();
builder.Services.AddCors();
builder.Services.AddAntiforgery();
builder.Services.AddSingleton<PDFPageReader>();
builder.Services.AddDbContext<AppDbContext>(options => options.UseMySql(connectionString, ServerVersion.AutoDetect(connectionString)));

// build
var app = builder.Build();

//settings
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseAntiforgery();
app.UseCors(policy => policy.WithOrigins("http://localhost:4200").AllowAnyHeader().AllowAnyMethod());

//main proof endpoint
app.MapPost("/api/proof", async (
    IFormFile file, 
    ProofProcessor processor,
    [FromForm] int user_id,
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
        UserId = user_id,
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
    //move to background worker
    //read pdf into memory
    /*
    using var stream = new MemoryStream();
    await file.CopyToAsync(stream);

    byte[] pdfBytes = stream.ToArray();

    try
    {
        var processing_result = await processor.ProcessAsync(
            pdfBytes,
            file.FileName,
            phase ?? 1
            );
        var parsed = processing_result.result;
        return Results.Ok(new
        {
            result = parsed,
            time_elapsed_ms = processing_result.time_elapsed_ms,
            input_tokens = processing_result.input_tokens,
            output_tokens = processing_result.output_tokens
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
        return Results.Problem(ex.Message, statusCode: 502);
    }
    */
}).DisableAntiforgery();





// database junk


// view runs from db
app.MapGet("/api/proofruns", async (AppDbContext db) =>
{
    var runs = await db.ProofRuns.ToListAsync();
    return Results.Ok(runs);
});
// view all users
app.MapGet("/api/users", async (AppDbContext db) =>
{
    var users = await db.AppUsers.ToListAsync();
    return Results.Ok(users);
});
// view all runs from user
app.MapGet("/api/proofruns/user_{id:int}", async (int id, AppDbContext db) =>
{
    var run = await db.ProofRuns.Where(p => p.SubmittingUserId == id).ToListAsync();

    return run == null ? Results.NotFound() : Results.Ok(run);
});
// view all runs from timeframe
app.MapGet("/api/proofruns/time", async (DateTime? start, DateTime? end, AppDbContext db) =>
{
    IQueryable<ProofRun> query = db.ProofRuns;
    if (start.HasValue)
    {
        query = query.Where(p => p.CreatedAtUtc >= start.Value);
    }

    if (end.HasValue)
    {
        query = query.Where(p => p.CreatedAtUtc < end.Value);
    }
    var runs = await query.OrderByDescending(p => p.CreatedAtUtc).ToListAsync();
    return runs == null ? Results.NotFound() : Results.Ok(runs);
});
// filter specific runs from db
app.MapGet("/api/proofruns/{id:int}", async (int id, AppDbContext db) =>
{
    var run = await db.ProofRuns.Include(p => p.ProofItems).FirstOrDefaultAsync(p => p.RunId == id);

    return run == null ? Results.NotFound() : Results.Ok(run);
});
//add run to db
app.MapPost("/api/proofruns", async (ProofRun run, AppDbContext db) =>
{
    run.CreatedAtUtc = DateTime.UtcNow;
    db.ProofRuns.Add(run);
    await db.SaveChangesAsync();

    return Results.Created($"/api/proofruns/{run.RunId}", run);
});
//view all users
app.MapPost("/api/users", async (AppUser user, AppDbContext db) =>
{
    //any user created through the frontend will always have permissions dropped for the time being.
    user.IsAdmin = false;
    db.AppUsers.Add(user);
    await db.SaveChangesAsync();

    return Results.Created($"/api/proofruns/{user.UserId}", user);
});
//update existing run
app.MapPut("/api/proofruns", async (int id, ProofRun run, AppDbContext db) =>
{
    var existing_run = await db.ProofRuns.FirstOrDefaultAsync(p => p.RunId == id);

    if (existing_run == null)
    {
        return Results.NotFound();
    }

    existing_run.JobNum = run.JobNum;
    existing_run.ClientName = run.ClientName;
    existing_run.ProjectName = run.ProjectName;
    existing_run.ProofNum = run.ProofNum;
    existing_run.ProofNum = run.ProofNum;
    existing_run.ProofType = run.ProofType;
    existing_run.Status = run.Status;
    existing_run.TimeElapsed = run.TimeElapsed;
    existing_run.InputTokens = run.InputTokens;
    existing_run.OutputTokens = run.OutputTokens;
    existing_run.VerifiedTermsJson = run.VerifiedTermsJson;

    await db.SaveChangesAsync();

    return Results.Ok(existing_run);
});
//update existing user
app.MapPut("/api/users", async (int id, AppUser user, AppDbContext db) =>
{
    var existing_user = await db.AppUsers.FirstOrDefaultAsync(p => p.UserId == id);

    if (existing_user == null)
    {
        return Results.NotFound();
    }

    existing_user.DisplayName = user.DisplayName;
    existing_user.Email = user.Email;

    await db.SaveChangesAsync();

    return Results.Ok(existing_user);
});

// queue table
// request entry to the queue (not allowed if not logged in/already have request)
/*
app.MapPost("/api/queue", async (int user_id, AppDbContext db) =>
{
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

    var queue_entry = new ProofQueue
    {
        UserId = user_id,
        RunStatus = "Waiting",
        QueuedAtUtc = DateTime.UtcNow
    };

    db.ProofQueues.Add(queue_entry);
    await db.SaveChangesAsync();

    //make new queue entry
    return Results.Created(
        $"/api/queue/{queue_entry.QueueId}",
        new
        {
            queue_entry.QueueId,
            queue_entry.UserId,
            queue_entry.RunStatus,
            queue_entry.QueuedAtUtc
        });
});
*/
// check queue position
// will be phased out
app.MapGet("/api/queue/{id:int}", async (int id, AppDbContext db) =>
{
    var queue_entry = await db.ProofQueues.FirstOrDefaultAsync(q => q.QueueId == id);

    if (queue_entry == null)
    {
        return Results.NotFound("Queue entry not found. Did you submit a proof?");
    }

    int position = 0;

    if (queue_entry.RunStatus.CompareTo("Waiting") == 0)
    {
        position = await db.ProofQueues.CountAsync(q => q.RunStatus == "Waiting" && (
        q.QueuedAtUtc < queue_entry.QueuedAtUtc || (q.QueuedAtUtc == queue_entry.QueuedAtUtc && q.QueueId < queue_entry.QueueId))) + 1;
    }

    return Results.Ok(new
    {
        queue_entry.QueueId,
        queue_entry.UserId,
        queue_entry.RunStatus,
        queue_entry.QueuedAtUtc,
        queue_entry.StartedAtUtc,
        queue_entry.EndedAtUtc,
        queue_position = position
    });
});
// Start the server
app.Run();

// Data Transfer Records
public record ProofRequest(string question, string fileBase64, string fileName);