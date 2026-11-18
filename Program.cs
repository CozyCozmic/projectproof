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

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.ReferenceHandler =
        System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles;
});

var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");
//int activePhase = 1;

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
    [FromForm] int? phase,
    [FromForm] string? mode
    ) =>
{
    if (file is null || file.Length == 0)
    {
        return Results.BadRequest("No PDF uploaded.");
    }

    //read pdf into memory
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
    /*

    var stopwatch = Stopwatch.StartNew();

    const string rules = """
            You are a senior menu proofreader at Cleveland Menu, a menu printing and design company. Proofread this menu proof the way a menu editor would, not a book editor, and produce a corrections list a designer can work through line by line.

            DO NOT FLAG (menu conventions): all-lowercase descriptions or ALL-CAPS item names when applied consistently; sentence fragments; missing periods; missing "and" or Oxford comma in ingredient lists; prices without $ or decimals; abbreviations (oz, BTL, ml, n/a, ca, wa, ita, fra, nzl, MKT); brand stylings that look odd but are correct (Chateau Ste. Michelle has no accent, Mr Black has no period, Espolòn has ò).
            DO NOT FLAG: Any artwork.
            MUST FIX (errors that would print):
            - Typos and misspellings, including dish terms, brands, spirits, beers, wines, producers and regions. Only flag a name as wrong when you are confident; if unsure, say "Verify:" in the change text.
            - Stray or missing spaces (e.g. "st- germain"), stray colons or apostrophes, doubled words, wrong characters.
            - Bad line breaks that split a name (e.g. "sauvignon / blanc").
            - Missing or wrong accents (purée, rosé, crudité, pavé, sautéed, façade, côtes, château, crème, déjeuner, curaçao, Rémy).
            - Layout problems visible in the page images: masks or "NOT PRINTING" boxes covering too much or too little, boxes or rules crossing text, overlapping or duplicated items, text running into edges, items cut off, missing prices, "?" placeholders, prices in the wrong column, stock-photo watermarks.
            - Suspicious prices: a line copying the line above exactly, a glass price above the bottle price, missing columns.

            CONSISTENCY (recommended): punctuation patterns within a section; capitalization of descriptions (sentence case vs Title Case); ingredient wording; the same dish spelled or described differently in different sections; "&" vs "and"; curly vs straight quotes; price order when most of a section follows one. Item names that differ from common spelling (e.g. Bluebonnet): flag for client confirmation rather than correcting.

            The first page is often Cleveland Menu's "Proofing Guide" cover with job #, client, project and proof number. It does not print. Read job/client/project/proof from it, and note only spelling issues in the client or project name under coverPage. Ignore pricing/disclaimer text on it.

            Items covered by a "NOT PRINTING" mask: still proofread any visible parts, and put notes about them in clientReview.
            
            IMPORTANT:
            Review every page of the supplied PDF.

            Use the available document content to identify text errors and visual layout problems.
            Do not invent text or visual problems that cannot be confidently identified.

            Review every page before producing your final JSON response.
            
            TEXT REVIEW:
            - Carefully inspect spelling, punctuation, spacing, accents, prices and wording.
            - Quote the EXACT text as it appears in the PDF.
            - Preserve capitalization and punctuation when quoting errors.
            - Never invent text that cannot be confidently read.

            VISUAL REVIEW:
            - Inspect the actual page layouts.
            - Identify overlapping text, clipped content, incorrect line breaks,
              misplaced prices, masks, watermarks and layout inconsistencies.
            - Pay attention to columns, spacing and alignment.
            - Review both left and right pages of spreads.

            PAGE REFERENCES:
            - Reference the physical PDF page number.
            - Use the section heading and item name to identify the location.
            - The first page may be a non-printing Proofing Guide cover.
            - Follow the existing coverPage instructions for identifying job,
              client, project and proof information.

            Every item has three parts that a designer reads side by side:
            - "problem": the EXACT text as printed on the proof, copied character for character (keep the error in it), short enough to search for: just the word or phrase plus a few words of context, not the whole description. For a layout issue with no single text, name the element briefly (e.g. "Adobe Stock watermark on cocktail photo").
            - "correction": the EXACT text the designer should type to replace "problem", covering the same span so the two can be compared word for word (e.g. problem "st- germain elderflower" → correction "st-germain elderflower"). No instructions or explanations here. For a layout issue, a short action (e.g. "Replace with licensed image"). When a value is unknown (a missing price), write what is needed (e.g. "Add price").
            - "why": one short plain sentence saying what is wrong and why (e.g. "Stray space after the hyphen." / "Rillettes is spelled with two l's." / "Matches the Chablis line exactly; likely copy-paste."). Put any extra instruction here.
            Example: {"where":"p4 right – Lunch","problem":"Salmon Rilettes","correction":"Salmon Rillettes","why":"Rillettes is spelled with two l's.","confirm":false}
            For consistency items, "problem" quotes one printed instance, "correction" is how it should read, and "why" names the other places it differs.

            Reply with ONLY one JSON object, no other text, in exactly this shape:
            {"job":"416395","client":"…","project":"…","proof":"1",
             "mustFix":[{"where":"p2 – Cocktails – Garden Gimlet","problem":"…","correction":"…","why":"…","confirm":false}],
             "consistency":[{"where":"…","problem":"…","correction":"…","why":"…","confirm":false}],
             "clientReview":["…"],
             "coverPage":["…"],
             "checked":"One short paragraph listing tricky names and accents you verified as correct."}

            Rules: "problem" must quote the menu text exactly so the designer can search for it. Set "confirm":true when a client decision is needed (a price, a name, a missing value). Order the items in each list by page, first page to last (left page before right page on spreads), so the designer works through the proof front to back. Leave arrays empty when nothing applies. Be thorough but do not invent problems.
""";

    //initialize content block(s)
    var contentBlocks = new List<ContentBlockParam>();

    //read pdf into memory
    using var stream = new MemoryStream();
    await file.CopyToAsync(stream);

    byte[] pdfBytes = stream.ToArray();

    //direct pdf to claude (phase 1)
    int activePhase = phase ?? 1;
    if (activePhase == 1)
    {
        string pdfBase64 = Convert.ToBase64String(pdfBytes);

        contentBlocks.Add(
            new DocumentBlockParam
            {
                Source = new Base64PdfSource
                {
                    Data = pdfBase64
                }
            }
        );

        contentBlocks.Add(
            new TextBlockParam(
                "You are receiving the original PDF document. " +
                "Review its text and visual layout directly."
            )
        );
    }
    //in development logic branch (currently functional, but not great efficiency-wise)
    else if (activePhase == 2)
    {
        //text extract
        using var document = PdfDocument.Open(new MemoryStream(pdfBytes));
        var extractedText = string.Join("\n\n", document.GetPages().Select(page => $"Page {page.Number}\n{page.Text}"));

        //render pdf
        var renderedPages = reader.Render(
            pdfBytes,
            dpi: 150
            );

        foreach (var page in renderedPages)
        {
            log.LogInformation(
                "Page {PageNumber}: {Width}x{Height}", page.pageNum, page.width, page.height);
        }

        foreach (var page in renderedPages)
        {
            //attach pg num to request
            contentBlocks.Add(
                new ContentBlockParam(
                    new TextBlockParam($"Rendered PDF page {page.pageNum}")
                    )
                );

            //img -> base64
            string imageData = Convert.ToBase64String(page.pngBytes);

            //attach to request
            contentBlocks.Add(
                new ContentBlockParam(
                    new ImageBlockParam(
                            new ImageBlockParamSource(
                            new Base64ImageSource
                            {
                                Data = imageData,
                                MediaType = MediaType.ImagePng
                            }
                        )
                    )
                )
            );
        }
        //extracted text
        string promptText = !string.IsNullOrWhiteSpace(extractedText) ? extractedText : "Please proof this document.";

        contentBlocks.Add(
            new ContentBlockParam(
                new TextBlockParam(promptText)
            )
        );
    }


    //create message parameters
    MessageCreateParams parameters = new()
    {
        MaxTokens = 50000,
        System = rules,
        Messages = [new UserMessageParam {
            Content = contentBlocks
        }],
        Model = Model.ClaudeSonnet5_5,
        OutputConfig = new OutputConfig
        {
            Format = new JsonOutputFormat { Schema = schema }
        }
    };

    try 
    {
        var response = await client.Messages.Create(parameters);
        log.LogInformation("stop reason: {Stop}", response.StopReason);

        string json = "";
        foreach (var block in response.Content)
        {
            if (block.TryPickText(out var textBlock))
            {
                json += textBlock.Text;
            }
        }
        log.LogInformation("raw response: {Json}", json);

        var parsed = JsonSerializer.Deserialize<ProofFormat>(json, jsonOptions);
        if (parsed is null)
        {
            return Results.Problem("no_structured_result", statusCode: 502);
        }

        stopwatch.Stop();
        var tokens_used = response.Usage;
        log.LogInformation($"num tokens used: \n\t\tInput: {tokens_used.InputTokens}\n\t\tOutput: {tokens_used.OutputTokens}");

        // Persist run metrics and results into repository
        var record = new ProofRecord
        {
            JobNumber = parsed.job ?? "N/A",
            ClientName = parsed.client ?? "Unknown",
            ProjectName = parsed.project ?? "Untitled",
            OriginalFileName = file.FileName,
            Status = "Completed",
            TimeElapsedMs = stopwatch.ElapsedMilliseconds,
            InputTokens = tokens_used.InputTokens,
            OutputTokens = tokens_used.OutputTokens,
            ResultJson = json,
            CreatedByUserId = "Alex"
        };

        //await repo.SaveAsync(record);

        return Results.Ok(new
        {
            id = record.Id,
            time_elapsed_ms = record.TimeElapsedMs,
            result = parsed,
            input_tokens = tokens_used.InputTokens,
            output_tokens = tokens_used.OutputTokens
        });
    }
    catch (AnthropicException ex)
    {
        Console.WriteLine($"\n--> ANTHROPIC API ERROR: {ex.Message}");
        return Results.Problem(ex.Message, statusCode: 502);
    }
    catch (JsonException ex)
    {
        Console.WriteLine($"\n--> JSON PARSING ERROR: {ex.Message}");
        return Results.Problem("invalid_json", statusCode: 502);
    }
    catch (Exception ex)
    {
        Console.WriteLine($"\n--> GENERAL CRASH: {ex.Message}");
        return Results.Problem(ex.Message, statusCode: 502);
    }
    */
}).DisableAntiforgery();





// database junk


// pull runs from db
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
    var run = db.ProofRuns.Where(p => p.SubmittingUserId == id).ToListAsync();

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

// check queue position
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