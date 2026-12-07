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
using System.Threading.Tasks.Dataflow;

namespace projectproof.Services
{
    public class ProofProcessor
    {
        private readonly AnthropicClient _client;
        private readonly PDFPageReader _reader;
        private readonly ILogger<ProofProcessor> _log;

        private readonly JsonSerializerOptions _jsonOptions = new(JsonSerializerDefaults.Web);
        private readonly IWebHostEnvironment _envir;

        public ProofProcessor(
            AnthropicClient client,
            PDFPageReader reader,
            ILogger<ProofProcessor> log,
            IWebHostEnvironment envir)
        {
            _client = client;
            _reader = reader;
            _log = log;
            _envir = envir;
        }

        public async Task<ProofProcessorResult> ProcessAsync(
            byte[] pdfBytes,
            string file_name,
            int? phase,
            string mode,
            CancellationToken cancellationToken = default
            )
        {

            cancellationToken.ThrowIfCancellationRequested();
            var stopwatch = Stopwatch.StartNew();

            string rules = "";

            switch (mode) {
                case "standard":
                    Console.WriteLine("Selected mode: standard");
                    rules = File.ReadAllText(Path.Combine(_envir.ContentRootPath, "Models", "Rules_Standard_Optimized.txt"));
                    
                    break;
                case "prepress":
                    Console.WriteLine("Selected mode: prepress");
                    rules = File.ReadAllText(Path.Combine(_envir.ContentRootPath, "Models", "Rules_PrePress.txt"));
                    break;
                case "initial":
                    Console.WriteLine("Selected mode: initial");
                    rules = File.ReadAllText(Path.Combine(_envir.ContentRootPath, "Models", "Rules_InitialProofread.txt"));
                    break;
                case "compare":
                    Console.WriteLine("Selected mode: compare\nNote: No compare functionality as of this moment, defaulting to standard.");
                    //just do a standard for now
                    rules = File.ReadAllText(Path.Combine(_envir.ContentRootPath, "Models", "Rules_Standard_Optimized.txt"));
                    break;
                default:
                    //goujnbugsofnsjkgbndoasmoikfgljnosiljmgdoijhoskg
                    Console.WriteLine($"Invalid mode found: {mode}\nDefaulting to standard.");
                    rules = File.ReadAllText(Path.Combine(_envir.ContentRootPath, "Models", "Rules_Standard_Optimized.txt"));
                    break;
                        }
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
                    dpi: 60
                    );

                foreach (var page in renderedPages)
                {
                    _log.LogInformation(
                        "Page {PageNumber}: {Width}x{Height}", page.pageNum, page.width, page.height);
                    string path = Path.Combine(_envir.ContentRootPath, "Images", $"{page.pageNum}.png");
                    File.WriteAllBytes(path, page.pngBytes);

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
