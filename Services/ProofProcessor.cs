// PURPOSE: Builds multi-provider AI proof requests from PDFs using configured prompts and schemas.
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using projectproof.Models;
using UglyToad.PdfPig;

namespace projectproof.Services;

public class ProofProcessor
{
    private readonly AiConfigurationService _aiConfig;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly PDFPageReader _reader;
    private readonly ILogger<ProofProcessor> _log;
    private readonly IWebHostEnvironment _envir;
    private readonly JsonSerializerOptions _jsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true
    };

    public ProofProcessor(
        AiConfigurationService aiConfig,
        IHttpClientFactory httpClientFactory,
        PDFPageReader reader,
        ILogger<ProofProcessor> log,
        IWebHostEnvironment envir)
    {
        _aiConfig = aiConfig;
        _httpClientFactory = httpClientFactory;
        _reader = reader;
        _log = log;
        _envir = envir;
    }

    public async Task<ProofProcessorResult> ProcessAsync(
        byte[] pdfBytes,
        string file_name,
        int? phase,
        string mode,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var stopwatch = Stopwatch.StartNew();

        var runtime = _aiConfig.GetRuntimeSnapshot();
        if (AiProviders.RequiresApiKey(runtime.Provider) && string.IsNullOrWhiteSpace(runtime.ApiKey))
        {
            throw new InvalidOperationException(
                $"No API key is configured for '{runtime.Provider}'. Open Admin -> AI Configuration to configure your model API key.");
        }

        if (string.IsNullOrWhiteSpace(runtime.ModelId))
        {
            throw new InvalidOperationException(
                "No AI model ID is configured. Open Admin -> AI Configuration to select or enter a model.");
        }

        var basePrompt = _aiConfig.GetPromptForMode(mode);
        var systemPrompt = $"{basePrompt}\n\nACTIVE OUTPUT JSON SCHEMA (reply with ONLY valid JSON matching this schema):\n{runtime.ActiveSchemaJson}";
        int activePhase = phase ?? 1;

        _log.LogInformation(
            "Processing {FileName} with provider={Provider}, model={Model}, phase={Phase}, mode={Mode}, schema={Schema}",
            file_name, runtime.Provider, runtime.ModelId, activePhase, mode, runtime.ActiveSchemaPresetId);

        ModelCallResult modelResponse = runtime.Provider switch
        {
            AiProviders.Anthropic => await ExecuteAnthropicAsync(runtime, systemPrompt, pdfBytes, activePhase, cancellationToken),
            AiProviders.Gemini => await ExecuteGeminiAsync(runtime, systemPrompt, pdfBytes, activePhase, cancellationToken),
            _ => await ExecuteOpenAiCompatibleAsync(runtime, systemPrompt, pdfBytes, file_name, activePhase, cancellationToken)
        };

        var extractedJson = ExtractJsonPayload(modelResponse.RawText);
        var parsed = DeserializeNormalizedProof(extractedJson);

        stopwatch.Stop();
        _log.LogInformation(
            "Model {Model} completed in {ElapsedMs}ms (Input: {InTokens}, Output: {OutTokens})",
            runtime.ModelId, stopwatch.ElapsedMilliseconds, modelResponse.InputTokens, modelResponse.OutputTokens);

        return new ProofProcessorResult
        {
            result = parsed,
            result_json = extractedJson,
            time_elapsed_ms = stopwatch.ElapsedMilliseconds,
            input_tokens = modelResponse.InputTokens,
            output_tokens = modelResponse.OutputTokens,
            provider = runtime.Provider,
            model_id = runtime.ModelId,
            input_cost_per_million = runtime.InputCostPerMillion,
            output_cost_per_million = runtime.OutputCostPerMillion
        };
    }

    // =========================================================================
    // PHASE 2 PAGE RENDERING + TEXT EXTRACTION
    // =========================================================================

    private (string ExtractedText, IReadOnlyList<RenderedPdfPage> Pages) PreparePhase2Content(
        byte[] pdfBytes,
        CancellationToken ct)
    {
        using var document = PdfDocument.Open(new MemoryStream(pdfBytes));
        var extractedText = string.Join("\n\n", document.GetPages().Select(page => $"Page {page.Number}\n{page.Text}"));

        ct.ThrowIfCancellationRequested();
        var renderedPages = _reader.Render(pdfBytes, dpi: 60);

        var imagesDir = Path.Combine(_envir.ContentRootPath, "Images");
        Directory.CreateDirectory(imagesDir);
        foreach (var page in renderedPages)
        {
            _log.LogInformation("Page {PageNumber}: {Width}x{Height}", page.pageNum, page.width, page.height);
            string path = Path.Combine(imagesDir, $"{page.pageNum}.png");
            File.WriteAllBytes(path, page.pngBytes);
        }

        return (extractedText, renderedPages);
    }

    // =========================================================================
    // ANTHROPIC MESSAGES ADAPTER
    // =========================================================================

    private async Task<ModelCallResult> ExecuteAnthropicAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        byte[] pdfBytes,
        int activePhase,
        CancellationToken ct)
    {
        var contentBlocks = new List<object>();

        if (activePhase == 1)
        {
            contentBlocks.Add(new
            {
                type = "document",
                source = new
                {
                    type = "base64",
                    media_type = "application/pdf",
                    data = Convert.ToBase64String(pdfBytes)
                }
            });
            contentBlocks.Add(new
            {
                type = "text",
                text = "You are receiving the original PDF document. Review its text and visual layout directly."
            });
        }
        else
        {
            var (extractedText, pages) = PreparePhase2Content(pdfBytes, ct);
            foreach (var page in pages)
            {
                ct.ThrowIfCancellationRequested();
                contentBlocks.Add(new { type = "text", text = $"Rendered PDF page {page.pageNum}" });
                contentBlocks.Add(new
                {
                    type = "image",
                    source = new
                    {
                        type = "base64",
                        media_type = "image/png",
                        data = Convert.ToBase64String(page.pngBytes)
                    }
                });
            }

            contentBlocks.Add(new
            {
                type = "text",
                text = !string.IsNullOrWhiteSpace(extractedText) ? extractedText : "Please proof this document."
            });
        }

        var responseBody = await SendAnthropicRequestAsync(runtime, systemPrompt, contentBlocks, includeOutputConfig: true, ct);
        using var doc = JsonDocument.Parse(responseBody);
        var root = doc.RootElement;

        var sb = new StringBuilder();
        if (root.TryGetProperty("content", out var contentArr) && contentArr.ValueKind == JsonValueKind.Array)
        {
            foreach (var block in contentArr.EnumerateArray())
            {
                if (block.TryGetProperty("type", out var t) && t.GetString() == "text" &&
                    block.TryGetProperty("text", out var textVal))
                {
                    sb.Append(textVal.GetString());
                }
            }
        }

        long inTokens = 0;
        long outTokens = 0;
        if (root.TryGetProperty("usage", out var usage))
        {
            if (usage.TryGetProperty("input_tokens", out var inp)) inTokens = inp.GetInt64();
            if (usage.TryGetProperty("output_tokens", out var outp)) outTokens = outp.GetInt64();
        }

        return new ModelCallResult(sb.ToString(), inTokens, outTokens);
    }

    private async Task<string> SendAnthropicRequestAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        List<object> contentBlocks,
        bool includeOutputConfig,
        CancellationToken ct)
    {
        var payload = new Dictionary<string, object?>
        {
            ["model"] = runtime.ModelId,
            ["max_tokens"] = runtime.MaxOutputTokens,
            ["system"] = systemPrompt,
            ["messages"] = new[] { new { role = "user", content = contentBlocks } }
        };
        if (runtime.Temperature.HasValue)
        {
            payload["temperature"] = runtime.Temperature.Value;
        }
        if (includeOutputConfig)
        {
            payload["output_config"] = new
            {
                format = new
                {
                    type = "json_schema",
                    schema = runtime.ActiveSchemaElement
                }
            };
        }

        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromMinutes(14);
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{runtime.BaseUrl}/v1/messages");
        req.Headers.Add("x-api-key", runtime.ApiKey);
        req.Headers.Add("anthropic-version", "2023-06-01");
        req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

        using var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (resp.StatusCode == HttpStatusCode.BadRequest && includeOutputConfig &&
            body.Contains("output_config", StringComparison.OrdinalIgnoreCase))
        {
            _log.LogWarning("Anthropic endpoint rejected output_config; retrying with prompt-guided JSON.");
            return await SendAnthropicRequestAsync(runtime, systemPrompt, contentBlocks, includeOutputConfig: false, ct);
        }

        if (!resp.IsSuccessStatusCode)
        {
            throw new HttpRequestException($"Anthropic API error ({(int)resp.StatusCode}): {ExtractErrorMessage(body)}");
        }

        return body;
    }

    // =========================================================================
    // GOOGLE GEMINI GENERATECONTENT ADAPTER
    // =========================================================================

    private async Task<ModelCallResult> ExecuteGeminiAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        byte[] pdfBytes,
        int activePhase,
        CancellationToken ct)
    {
        var parts = new List<object>();

        if (activePhase == 1)
        {
            parts.Add(new
            {
                inlineData = new
                {
                    mimeType = "application/pdf",
                    data = Convert.ToBase64String(pdfBytes)
                }
            });
            parts.Add(new
            {
                text = "You are receiving the original PDF document. Review its text and visual layout directly."
            });
        }
        else
        {
            var (extractedText, pages) = PreparePhase2Content(pdfBytes, ct);
            foreach (var page in pages)
            {
                ct.ThrowIfCancellationRequested();
                parts.Add(new { text = $"Rendered PDF page {page.pageNum}" });
                parts.Add(new
                {
                    inlineData = new
                    {
                        mimeType = "image/png",
                        data = Convert.ToBase64String(page.pngBytes)
                    }
                });
            }

            parts.Add(new
            {
                text = !string.IsNullOrWhiteSpace(extractedText) ? extractedText : "Please proof this document."
            });
        }

        var responseBody = await SendGeminiRequestAsync(runtime, systemPrompt, parts, includeSchema: true, ct);
        using var doc = JsonDocument.Parse(responseBody);
        var root = doc.RootElement;

        var sb = new StringBuilder();
        if (root.TryGetProperty("candidates", out var candidates) && candidates.ValueKind == JsonValueKind.Array)
        {
            foreach (var candidate in candidates.EnumerateArray())
            {
                if (candidate.TryGetProperty("content", out var content) &&
                    content.TryGetProperty("parts", out var respParts) &&
                    respParts.ValueKind == JsonValueKind.Array)
                {
                    foreach (var part in respParts.EnumerateArray())
                    {
                        if (part.TryGetProperty("thought", out var isThought) && isThought.ValueKind == JsonValueKind.True)
                        {
                            continue;
                        }
                        if (part.TryGetProperty("text", out var txt))
                        {
                            sb.Append(txt.GetString());
                        }
                    }
                }
                break;
            }
        }

        long inTokens = 0;
        long outTokens = 0;
        if (root.TryGetProperty("usageMetadata", out var usage))
        {
            if (usage.TryGetProperty("promptTokenCount", out var inp)) inTokens = inp.GetInt64();
            if (usage.TryGetProperty("candidatesTokenCount", out var outp)) outTokens = outp.GetInt64();
        }

        return new ModelCallResult(sb.ToString(), inTokens, outTokens);
    }

    private async Task<string> SendGeminiRequestAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        List<object> parts,
        bool includeSchema,
        CancellationToken ct)
    {
        var modelPath = runtime.ModelId.StartsWith("models/", StringComparison.OrdinalIgnoreCase)
            ? runtime.ModelId["models/".Length..]
            : runtime.ModelId;

        var generationConfig = new Dictionary<string, object?>
        {
            ["maxOutputTokens"] = runtime.MaxOutputTokens,
            ["responseMimeType"] = "application/json"
        };
        if (runtime.Temperature.HasValue)
        {
            generationConfig["temperature"] = runtime.Temperature.Value;
        }
        if (includeSchema)
        {
            generationConfig["responseJsonSchema"] = runtime.ActiveSchemaElement;
        }

        var payload = new
        {
            systemInstruction = new { parts = new[] { new { text = systemPrompt } } },
            contents = new[] { new { role = "user", parts } },
            generationConfig
        };

        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromMinutes(14);
        using var req = new HttpRequestMessage(
            HttpMethod.Post,
            $"{runtime.BaseUrl}/v1beta/models/{Uri.EscapeDataString(modelPath)}:generateContent");
        req.Headers.Add("x-goog-api-key", runtime.ApiKey);
        req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

        using var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (resp.StatusCode == HttpStatusCode.BadRequest && includeSchema)
        {
            _log.LogWarning("Gemini endpoint rejected responseJsonSchema; retrying with responseMimeType=application/json only.");
            return await SendGeminiRequestAsync(runtime, systemPrompt, parts, includeSchema: false, ct);
        }

        if (!resp.IsSuccessStatusCode)
        {
            throw new HttpRequestException($"Gemini API error ({(int)resp.StatusCode}): {ExtractErrorMessage(body)}");
        }

        return body;
    }

    // =========================================================================
    // OPENAI & OPENAI-COMPATIBLE ADAPTER
    // =========================================================================

    private async Task<ModelCallResult> ExecuteOpenAiCompatibleAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        byte[] pdfBytes,
        string fileName,
        int activePhase,
        CancellationToken ct)
    {
        var userContent = BuildOpenAiUserContent(pdfBytes, fileName, activePhase, ct);

        try
        {
            return await SendOpenAiWithFallbacksAsync(runtime, systemPrompt, userContent, ct);
        }
        catch (HttpRequestException ex) when (activePhase == 1 && ex.Message.Contains("400", StringComparison.Ordinal))
        {
            // Many OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter models) do not accept raw PDF file blocks.
            _log.LogWarning(ex, "Phase 1 PDF block failed on {BaseUrl}; automatically falling back to Phase 2 rendered page images.", runtime.BaseUrl);
            var phase2Content = BuildOpenAiUserContent(pdfBytes, fileName, activePhase: 2, ct);
            return await SendOpenAiWithFallbacksAsync(runtime, systemPrompt, phase2Content, ct);
        }
    }

    private List<object> BuildOpenAiUserContent(
        byte[] pdfBytes,
        string fileName,
        int activePhase,
        CancellationToken ct)
    {
        var parts = new List<object>();

        if (activePhase == 1)
        {
            parts.Add(new
            {
                type = "file",
                file = new
                {
                    filename = string.IsNullOrWhiteSpace(fileName) ? "proof.pdf" : fileName,
                    file_data = $"data:application/pdf;base64,{Convert.ToBase64String(pdfBytes)}"
                }
            });
            parts.Add(new
            {
                type = "text",
                text = "You are receiving the original PDF document. Review its text and visual layout directly."
            });
        }
        else
        {
            var (extractedText, pages) = PreparePhase2Content(pdfBytes, ct);
            foreach (var page in pages)
            {
                ct.ThrowIfCancellationRequested();
                parts.Add(new { type = "text", text = $"Rendered PDF page {page.pageNum}" });
                parts.Add(new
                {
                    type = "image_url",
                    image_url = new
                    {
                        url = $"data:image/png;base64,{Convert.ToBase64String(page.pngBytes)}"
                    }
                });
            }

            parts.Add(new
            {
                type = "text",
                text = !string.IsNullOrWhiteSpace(extractedText) ? extractedText : "Please proof this document."
            });
        }

        return parts;
    }

    private async Task<ModelCallResult> SendOpenAiWithFallbacksAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        List<object> userContent,
        CancellationToken ct)
    {
        var formatModes = new[] { OpenAiResponseFormatMode.JsonSchema, OpenAiResponseFormatMode.JsonObject, OpenAiResponseFormatMode.None };
        bool useMaxCompletionTokens = false;

        foreach (var formatMode in formatModes)
        {
            var (resp, body) = await PostOpenAiChatAsync(runtime, systemPrompt, userContent, formatMode, useMaxCompletionTokens, ct);

            if (resp.StatusCode == HttpStatusCode.BadRequest && !useMaxCompletionTokens &&
                body.Contains("max_completion_tokens", StringComparison.OrdinalIgnoreCase))
            {
                useMaxCompletionTokens = true;
                (resp, body) = await PostOpenAiChatAsync(runtime, systemPrompt, userContent, formatMode, useMaxCompletionTokens, ct);
            }

            if (resp.IsSuccessStatusCode)
            {
                return ParseOpenAiResponse(body);
            }

            // Retry with a simpler response_format if the provider rejected json_schema or json_object.
            if (resp.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.UnprocessableEntity &&
                formatMode != OpenAiResponseFormatMode.None &&
                (body.Contains("response_format", StringComparison.OrdinalIgnoreCase) ||
                 body.Contains("json_schema", StringComparison.OrdinalIgnoreCase) ||
                 body.Contains("schema", StringComparison.OrdinalIgnoreCase)))
            {
                _log.LogWarning("Provider rejected response_format={Mode}; falling back.", formatMode);
                continue;
            }

            throw new HttpRequestException($"Model API error ({(int)resp.StatusCode}): {ExtractErrorMessage(body)}");
        }

        throw new HttpRequestException("Model API rejected all request formats.");
    }

    private async Task<(HttpResponseMessage Response, string Body)> PostOpenAiChatAsync(
        AiRuntimeSnapshot runtime,
        string systemPrompt,
        List<object> userContent,
        OpenAiResponseFormatMode formatMode,
        bool useMaxCompletionTokens,
        CancellationToken ct)
    {
        var payload = new Dictionary<string, object?>
        {
            ["model"] = runtime.ModelId,
            ["messages"] = new object[]
            {
                new { role = "system", content = systemPrompt },
                new { role = "user", content = userContent }
            }
        };

        payload[useMaxCompletionTokens ? "max_completion_tokens" : "max_tokens"] = runtime.MaxOutputTokens;
        if (runtime.Temperature.HasValue)
        {
            payload["temperature"] = runtime.Temperature.Value;
        }

        if (formatMode == OpenAiResponseFormatMode.JsonSchema)
        {
            bool strict = IsStrictJsonSchema(runtime.ActiveSchemaElement);
            payload["response_format"] = new
            {
                type = "json_schema",
                json_schema = new
                {
                    name = "proof_result",
                    strict,
                    schema = runtime.ActiveSchemaElement
                }
            };
        }
        else if (formatMode == OpenAiResponseFormatMode.JsonObject)
        {
            payload["response_format"] = new { type = "json_object" };
        }

        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromMinutes(14);
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{runtime.BaseUrl}/chat/completions");
        if (!string.IsNullOrWhiteSpace(runtime.ApiKey))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", runtime.ApiKey);
        }
        req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

        var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        return (resp, body);
    }

    private static ModelCallResult ParseOpenAiResponse(string body)
    {
        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;

        var sb = new StringBuilder();
        if (root.TryGetProperty("choices", out var choices) && choices.ValueKind == JsonValueKind.Array)
        {
            foreach (var choice in choices.EnumerateArray())
            {
                if (choice.TryGetProperty("message", out var msg) && msg.TryGetProperty("content", out var content))
                {
                    if (content.ValueKind == JsonValueKind.String)
                    {
                        sb.Append(content.GetString());
                    }
                    else if (content.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var part in content.EnumerateArray())
                        {
                            if (part.TryGetProperty("text", out var txt))
                            {
                                sb.Append(txt.GetString());
                            }
                        }
                    }
                }
                break;
            }
        }

        long inTokens = 0;
        long outTokens = 0;
        if (root.TryGetProperty("usage", out var usage))
        {
            if (usage.TryGetProperty("prompt_tokens", out var inp)) inTokens = inp.GetInt64();
            if (usage.TryGetProperty("completion_tokens", out var outp)) outTokens = outp.GetInt64();
        }

        return new ModelCallResult(sb.ToString(), inTokens, outTokens);
    }

    // =========================================================================
    // JSON EXTRACTION & NORMALIZATION
    // =========================================================================

    private static bool IsStrictJsonSchema(JsonElement schema)
    {
        return schema.TryGetProperty("additionalProperties", out var ap) && ap.ValueKind == JsonValueKind.False;
    }

    internal static string ExtractJsonPayload(string raw)
    {
        var trimmed = (raw ?? "").Trim();
        if (trimmed.StartsWith("```", StringComparison.Ordinal))
        {
            var firstNewLine = trimmed.IndexOf('\n');
            if (firstNewLine >= 0)
            {
                trimmed = trimmed[(firstNewLine + 1)..];
            }
            var lastFence = trimmed.LastIndexOf("```", StringComparison.Ordinal);
            if (lastFence >= 0)
            {
                trimmed = trimmed[..lastFence];
            }
            trimmed = trimmed.Trim();
        }

        if (!trimmed.StartsWith('{') || !trimmed.EndsWith('}'))
        {
            var start = trimmed.IndexOf('{');
            var end = trimmed.LastIndexOf('}');
            if (start >= 0 && end > start)
            {
                trimmed = trimmed[start..(end + 1)];
            }
        }

        return trimmed;
    }

    private ProofFormat DeserializeNormalizedProof(string json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            throw new JsonException("The AI model returned an empty response.");
        }

        var parsed = JsonSerializer.Deserialize<ProofFormat>(json, _jsonOptions);
        if (parsed is null)
        {
            throw new JsonException("The AI model returned an invalid JSON structure.");
        }

        return parsed with
        {
            job = parsed.job ?? "",
            client = parsed.client ?? "",
            project = parsed.project ?? "",
            proof = parsed.proof ?? "",
            mustFix = (parsed.mustFix ?? []).Where(i => i is not null).ToList(),
            consistency = (parsed.consistency ?? []).Where(i => i is not null).ToList(),
            clientReview = (parsed.clientReview ?? []).Where(s => s is not null).ToList(),
            coverPage = (parsed.coverPage ?? []).Where(s => s is not null).ToList(),
            Checked = parsed.Checked ?? ""
        };
    }

    private static string ExtractErrorMessage(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err))
            {
                if (err.ValueKind == JsonValueKind.String) return err.GetString() ?? body;
                if (err.TryGetProperty("message", out var msg)) return msg.GetString() ?? body;
            }
            if (doc.RootElement.TryGetProperty("message", out var topMsg))
            {
                return topMsg.GetString() ?? body;
            }
        }
        catch { }

        return body.Length > 300 ? body[..300] + "…" : body;
    }

    private enum OpenAiResponseFormatMode
    {
        JsonSchema,
        JsonObject,
        None
    }

    private sealed record ModelCallResult(string RawText, long InputTokens, long OutputTokens);
}
