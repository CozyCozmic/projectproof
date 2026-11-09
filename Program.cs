using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Messages;
using Anthropic.Services;

//config (api key, schema, json options)
var builder = WebApplication.CreateBuilder(args);
var API_Key = builder.Configuration["ANTHROPIC_API_KEY"];
if (string.IsNullOrWhiteSpace(API_Key))
{
    throw new NullReferenceException("ANTHROPIC_API_KEY is empty.");
}
//string rulesPath = Path.Combine(builder.Environment.ContentRootPath, "RulesTest.txt");
//no
//string rules = "";
//test schema
/*var schema = new Dictionary<string, JsonElement>
{
    ["type"] = JsonSerializer.SerializeToElement("object"),
    ["properties"] = JsonSerializer.SerializeToElement(new
    {
        modelName = new { type = "string" },
        question = new { type = "string" },
        answer = new { type = "string" },
        wordCount = new { type = "integer" },
        isCertain = new { type = "boolean" },
        tags = new { type = "array", items = new { type = "string" } },
        keyPoints = new
        {
            type = "array",
            items = new
            {
                type = "object",
                properties = new
                {
                    point = new { type = "string" },
                    important = new { type = "boolean" },
                },
                required = new[] { "point", "important" },
                additionalProperties = false,
            },
        },
    }),
    ["required"] = JsonSerializer.SerializeToElement(
        new[] { "modelName", "question", "answer", "wordCount", "isCertain", "tags", "keyPoints" }),
    ["additionalProperties"] = JsonSerializer.SerializeToElement(false),
};
*/
var reviewItem = new
{
    type = "object",
    properties = new
    {
        where = new { type = "string" },
        problem = new { type = "string" },
        correction = new { type = "string" },
        why = new { type = "string" },
        confirm = new { type = "boolean" }
    },
    required = new[] { "where", "problem", "correction", "why", "confirm" },
    additionalProperties = false,
};

var schema = new Dictionary<string, JsonElement>
{
    ["type"] = JsonSerializer.SerializeToElement("object"),
    ["properties"] = JsonSerializer.SerializeToElement(new
    {
        job = new { type = "string" },
        client = new { type = "string" },
        project = new { type = "string" },
        proof = new { type = "string" },

        mustFix = new { type = "array", items = reviewItem },
        consistency = new { type = "array", items = reviewItem },

        clientReview = new
        {
            type = "array",
            items = new { type = "string" }
        },
        coverPage = new
        {
            type = "array",
            items = new { type = "string" }
        },
        @checked = new { type = "string" },
    }),
    ["required"] = JsonSerializer.SerializeToElement(
        new[] { "job", "client", "project", "proof", "checked" }),
    ["additionalProperties"] = JsonSerializer.SerializeToElement(false),
};


var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);


//set env var using user-secrets
if (!string.IsNullOrWhiteSpace(API_Key))
{
    Environment.SetEnvironmentVariable("ANTHROPIC_API_KEY", API_Key);
} else
{
    Console.WriteLine("Missing API key in user-secrets");
}
//make sure rules file is findable
//if (!File.Exists(rulesPath))
//{
  //  throw new FileNotFoundException($"File could not be found at path: {rulesPath}.");
//}
//deciding against this because how will this work at all for multiple people
//rules = File.ReadAllText(rulesPath);


//add client
builder.Services.AddSingleton(new AnthropicClient { ApiKey = API_Key});
builder.Services.AddCors(); //Cross Origin Resource Sharing

//build app
var app = builder.Build();

//localhost html page
app.UseDefaultFiles();
app.UseStaticFiles();

app.UseCors(policy => policy.WithOrigins("http://localhost:4200").AllowAnyHeader().AllowAnyMethod());

//post endpoint (make request)
app.MapPost("/api/proof", async (ProofRequest req, AnthropicClient client, ILogger<Program> log) => 
{
    //define rules and limits
    const string rules = """
                You are a senior menu proofreader at Cleveland Menu, a menu printing and design company. Proofread this menu proof the way a menu editor would, not a book editor, and produce a corrections list a designer can work through line by line.

            DO NOT FLAG (menu conventions): all-lowercase descriptions or ALL-CAPS item names when applied consistently; sentence fragments; missing periods; missing "and" or Oxford comma in ingredient lists; prices without $ or decimals; abbreviations (oz, BTL, ml, n/a, ca, wa, ita, fra, nzl, MKT); brand stylings that look odd but are correct (Chateau Ste. Michelle has no accent, Mr Black has no period, Espolòn has ò).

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

            PDF INPUT INSTRUCTIONS:

The user message contains the original PDF document.

You must inspect the entire PDF, including every page.

Use both the document's readable text and its visual appearance.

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

IMPORTANT:
Do not assume separately extracted text or individual page images
are being supplied. The original PDF is the document you must inspect.

Review every page before producing your final JSON response.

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
   // Build the user message payload cleanly for the Anthropic SDK
   // Build parameters natively using verified SDK types
    MessageCreateParams parameters;

    if (!string.IsNullOrWhiteSpace(req.fileBase64))
    {
        string promptText = !string.IsNullOrWhiteSpace(req.question)
            ? req.question
            : "Please proofread the attached menu PDF.";

        parameters = new()
        {
            MaxTokens = 20000,
            System = rules,

            Messages =
            [
                new UserMessageParam
                {
                    Content = new List<ContentBlockParam>
                    {
                        new DocumentBlockParam
                        {
                            Source = new Base64PdfSource
                            {
                                Data = req.fileBase64
                            }
                        },

                        new TextBlockParam
                        {
                            Text = promptText
                        }
                    }
                }
            ],

            Model = Model.ClaudeHaiku5_5,

            OutputConfig = new OutputConfig
            {
                Format = new JsonOutputFormat { Schema = schema }
            }
        };
    }
    else
    {
        // Fallback to text prompt if no file was attached
        string promptText = !string.IsNullOrWhiteSpace(req.question) ? req.question : "Please proof this document.";
        parameters = new()
        {
            MaxTokens = 20000,
            System = rules,
            Messages = [new UserMessageParam {
                Content = promptText
            }],
            Model = Model.ClaudeHaiku5_5,
            OutputConfig = new OutputConfig
            {
                Format = new JsonOutputFormat { Schema = schema }
            }
        };
    }
    //send out message
    try 
    {
        var response = await client.Messages.Create(parameters);

        log.LogInformation("stop reason: {Stop}", response.StopReason);

        //message string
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
        //tokens used
        var tokens_used = response.Usage;
        return Results.Ok(new
        {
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
});
app.Run();

public record ProofRequest(string question, string fileBase64, string fileName);

//testing
/*
public record TestAnswer
{
    public string ModelName { get; set; } = "";
    public string Question { get; set; } = "";
    public string Answer { get; set; } = "";
    public int WordCount { get; set; }
    public bool IsCertain { get; set; }
    public List<string> Tags { get; set; } = [];
    public List<KeyPoint> KeyPoints { get; set; } = [];
}

public record KeyPoint
{
    public string Point { get; set; } = "";
    public bool Important { get; set; }
}
*/


public record ProofFormat
{
    public string job { get; init; } = "";
    public string client { get; init; } = "";
    public string project { get; init; } = "";
    public string proof { get; init; } = "";

    public List<ReviewItem> mustFix { get; init; } = [];
    public List<ReviewItem> consistency { get; init; } = [];

    public List<string> clientReview { get; init; } = [];
    public List<string> coverPage { get; init; } = [];

    public string Checked { get; init; } = "";
}

public record ReviewItem
{
    public string where { get; init; } = "";
    public string problem { get; init; } = "";
    public string correction { get; init; } = "";
    public string why { get; init; } = "";
    public bool confirm { get; init; } = false;
}