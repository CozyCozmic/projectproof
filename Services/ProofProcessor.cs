// PURPOSE: Builds Claude proof requests from PDFs and returns corrections and usage telemetry.
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Messages;
using projectproof.Models;
using System.Diagnostics;
using System.Reflection.PortableExecutable;
using System.Text.Json;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Logging;
using projectproof.Helpers;
using projectproof.Endpoints;

namespace projectproof.Services
{
    public class ProofProcessor
    {
        private readonly AnthropicClient _client;
        private readonly PDFPageReader _reader;
        private readonly ILogger<ProofProcessor> _log;

        private readonly JsonSerializerOptions _jsonOptions = new(JsonSerializerDefaults.Web);

        public ProofProcessor(
            AnthropicClient client,
            PDFPageReader reader,
            ILogger<ProofProcessor> log)
        {
            _client = client;
            _reader = reader;
            _log = log;
        }

        public async Task<ProofProcessorResult> ProcessAsync(
            byte[] pdfBytes,
            string file_name,
            int? phase,
            CancellationToken cancellationToken = default)
        {

            cancellationToken.ThrowIfCancellationRequested();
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
                    new[] { "job", "client", "project", "proof", "checked", "mustFix", "clientReview", "coverPage", "consistency" }),
                ["additionalProperties"] = JsonSerializer.SerializeToElement(false),
            };

            //initialize content block(s)
            var contentBlocks = new List<ContentBlockParam>();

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
                cancellationToken.ThrowIfCancellationRequested();
                var renderedPages = _reader.Render(
                    pdfBytes,
                    dpi: 150
                    );

                foreach (var page in renderedPages)
                {
                    _log.LogInformation(
                        "Page {PageNumber}: {Width}x{Height}", page.pageNum, page.width, page.height);
                }

                foreach (var page in renderedPages)
                {
                    cancellationToken.ThrowIfCancellationRequested();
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
                var response = await _client.Messages.Create(parameters, cancellationToken: cancellationToken);
                _log.LogInformation("stop reason: {Stop}", response.StopReason);

                string json = "";
                foreach (var block in response.Content)
                {
                    if (block.TryPickText(out var textBlock))
                    {
                        json += textBlock.Text;
                    }
                }
                _log.LogInformation("raw response: {Json}", json);

                var parsed = JsonSerializer.Deserialize<ProofFormat>(json, _jsonOptions);
                if (parsed is null)
                {
                    throw new JsonException("Claude returned an invalid JSON structure.");
                }

                stopwatch.Stop();
                var tokens_used = response.Usage;
                _log.LogInformation($"num tokens used: \n\t\tInput: {tokens_used.InputTokens}\n\t\tOutput: {tokens_used.OutputTokens}");

                return new ProofProcessorResult
                {
                    result = parsed,
                    result_json = json,
                    time_elapsed_ms = stopwatch.ElapsedMilliseconds,
                    input_tokens = tokens_used.InputTokens,
                    output_tokens = tokens_used.OutputTokens
                };

            throw new NotImplementedException();
        }
    }
}
