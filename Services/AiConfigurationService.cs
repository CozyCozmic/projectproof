// PURPOSE: Manages encrypted AI provider keys, live connection verification, customizable prompts, and schema presets.
using System.Diagnostics;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.DataProtection;
using projectproof.Models;

namespace projectproof.Services;

public sealed class AiConfigurationService
{
    private const string ProtectorPurpose = "ProjectProof.AiConfig.ApiKey.v1";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    private static readonly (string Mode, string Label, string RulesFile)[] ModeDefinitions =
    [
        ("standard", "Standard Proof", "Rules_Standard_Optimized.txt"),
        ("prepress", "Pre-Press", "Rules_PrePress.txt"),
        ("initial", "Initial Proofread", "Rules_InitialProofread.txt"),
        ("compare", "Compare Menus", "Rules_Standard_Optimized.txt")
    ];

    private readonly string _configPath;
    private readonly string _modelsDir;
    private readonly IDataProtector _protector;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<AiConfigurationService> _logger;
    private readonly SemaphoreSlim _gate = new(1, 1);

    private StoredAiConfig _config;
    private readonly List<SchemaPresetRecord> _builtInPresets;

    public AiConfigurationService(
        IWebHostEnvironment env,
        IConfiguration configuration,
        IDataProtectionProvider dataProtectionProvider,
        IHttpClientFactory httpClientFactory,
        ILogger<AiConfigurationService> logger)
    {
        _modelsDir = Path.Combine(env.ContentRootPath, "Models");
        var appDataDir = Path.Combine(env.ContentRootPath, "App_Data");
        Directory.CreateDirectory(appDataDir);
        _configPath = Path.Combine(appDataDir, "ai-config.json");

        _protector = dataProtectionProvider.CreateProtector(ProtectorPurpose);
        _httpClientFactory = httpClientFactory;
        _logger = logger;
        _builtInPresets = BuildBuiltInPresets();
        _config = LoadOrInitializeConfig(configuration);
    }

    // =========================================================================
    // RUNTIME RESOLUTION FOR PROOF PROCESSING
    // =========================================================================

    public AiRuntimeSnapshot GetRuntimeSnapshot()
    {
        _gate.Wait();
        try
        {
            var active = GetActiveProfile(_config);
            var provider = AiProviders.Normalize(active.Provider);
            var baseUrl = NormalizeBaseUrl(provider, active.BaseUrl);
            var modelId = string.IsNullOrWhiteSpace(active.ModelId)
                ? AiProviders.DefaultModel(provider)
                : active.ModelId.Trim();
            var apiKey = UnprotectApiKey(active.ProtectedApiKey);
            var schemaJson = ResolveActiveSchemaJson(_config);
            using var doc = JsonDocument.Parse(schemaJson);
            var schemaElement = doc.RootElement.Clone();

            return new AiRuntimeSnapshot(
                provider,
                baseUrl,
                modelId,
                apiKey,
                Math.Clamp(active.MaxOutputTokens > 0 ? active.MaxOutputTokens : 16384, 256, 128000),
                active.Temperature,
                active.InputCostPerMillion,
                active.OutputCostPerMillion,
                _config.ActiveSchemaPresetId,
                schemaElement,
                schemaJson
            );
        }
        finally
        {
            _gate.Release();
        }
    }

    public string GetPromptForMode(string? mode)
    {
        var normalized = NormalizeMode(mode);
        _gate.Wait();
        try
        {
            if (_config.CustomPrompts.TryGetValue(normalized, out var custom) &&
                !string.IsNullOrWhiteSpace(custom))
            {
                return custom;
            }
        }
        finally
        {
            _gate.Release();
        }

        return LoadDefaultPromptText(normalized);
    }

    // =========================================================================
    // CONFIGURATION READ / WRITE
    // =========================================================================

    public async Task<AiConfigResponseDto> GetConfigAsync(CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<AiConfigResponseDto> UpdateConfigAsync(UpdateAiConfigDto dto, CancellationToken ct = default)
    {
        var provider = AiProviders.Normalize(dto.Provider);
        var baseUrl = NormalizeBaseUrl(provider, dto.BaseUrl);
        var modelId = string.IsNullOrWhiteSpace(dto.ModelId)
            ? AiProviders.DefaultModel(provider)
            : dto.ModelId.Trim();

        string? validatedSchemaJson = null;
        if (!string.IsNullOrWhiteSpace(dto.ActiveSchemaJson))
        {
            validatedSchemaJson = ValidateAndFormatJsonObject(dto.ActiveSchemaJson);
        }

        await _gate.WaitAsync(ct);
        try
        {
            var active = !string.IsNullOrWhiteSpace(dto.ConnectionId)
                ? _config.Connections.FirstOrDefault(c => string.Equals(c.Id, dto.ConnectionId, StringComparison.OrdinalIgnoreCase)) ?? GetActiveProfile(_config)
                : GetActiveProfile(_config);
            _config.ActiveConnectionId = active.Id;

            if (!string.IsNullOrWhiteSpace(dto.ConnectionName))
            {
                active.Name = dto.ConnectionName.Trim();
            }

            active.Provider = provider;
            active.BaseUrl = baseUrl;
            active.ModelId = modelId;
            active.MaxOutputTokens = Math.Clamp(dto.MaxOutputTokens > 0 ? dto.MaxOutputTokens : 16384, 256, 128000);
            active.Temperature = dto.Temperature is >= 0 and <= 2 ? Math.Round(dto.Temperature.Value, 2) : null;
            active.InputCostPerMillion = Math.Max(0m, dto.InputCostPerMillion);
            active.OutputCostPerMillion = Math.Max(0m, dto.OutputCostPerMillion);

            if (dto.ClearApiKey)
            {
                active.AuthType = AiProviders.RequiresApiKey(provider) ? "api-key" : "none";
                active.ProtectedApiKey = null;
                active.ApiKeyMask = "";
                active.LastVerifyStatus = AiProviders.RequiresApiKey(provider) ? "no-key" : "unverified";
                active.LastVerifyMessage = AiProviders.RequiresApiKey(provider)
                    ? "API key cleared. Enter a key to connect."
                    : "No API key stored.";
                active.LastVerifiedAtUtc = null;
            }
            else if (!string.IsNullOrWhiteSpace(dto.ApiKey))
            {
                var trimmedKey = dto.ApiKey.Trim();
                active.AuthType = "api-key";
                active.ProtectedApiKey = _protector.Protect(trimmedKey);
                active.ApiKeyMask = MaskApiKey(trimmedKey);
                active.LastVerifyStatus = "unverified";
                active.LastVerifyMessage = "API key saved. Click Refresh to verify connection.";
            }
            else if (string.IsNullOrWhiteSpace(active.ProtectedApiKey))
            {
                active.LastVerifyStatus = AiProviders.RequiresApiKey(provider) ? "no-key" : "unverified";
            }

            if (!string.IsNullOrWhiteSpace(dto.ActiveSchemaPresetId))
            {
                _config.ActiveSchemaPresetId = dto.ActiveSchemaPresetId.Trim();
            }
            if (validatedSchemaJson is not null)
            {
                _config.ActiveSchemaJson = validatedSchemaJson;
            }
            else if (!string.IsNullOrWhiteSpace(dto.ActiveSchemaPresetId))
            {
                var preset = FindPreset(_config, dto.ActiveSchemaPresetId.Trim());
                if (preset is not null)
                {
                    _config.ActiveSchemaJson = preset.SchemaJson;
                }
            }

            SyncActiveToRoot(_config);
            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    // =========================================================================
    // MULTI-CONNECTION PROFILES, OAUTH PKCE & RESET
    // =========================================================================

    public async Task<AiConfigResponseDto> UpsertConnectionAsync(UpsertConnectionProfileDto dto, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(dto.Name))
        {
            throw new ArgumentException("Connection name is required.");
        }

        var provider = AiProviders.Normalize(dto.Provider);
        var baseUrl = NormalizeBaseUrl(provider, dto.BaseUrl);
        var modelId = string.IsNullOrWhiteSpace(dto.ModelId) ? AiProviders.DefaultModel(provider) : dto.ModelId.Trim();

        await _gate.WaitAsync(ct);
        try
        {
            EnsureConnections(_config);
            var existing = !string.IsNullOrWhiteSpace(dto.Id)
                ? _config.Connections.FirstOrDefault(c => string.Equals(c.Id, dto.Id, StringComparison.OrdinalIgnoreCase))
                : null;

            if (existing is null)
            {
                var baseId = SlugifyPresetId(dto.Name);
                var id = baseId;
                int suffix = 2;
                while (_config.Connections.Any(c => string.Equals(c.Id, id, StringComparison.OrdinalIgnoreCase)))
                {
                    id = $"{baseId}-{suffix++}";
                }

                existing = new AiConnectionProfile
                {
                    Id = id,
                    Name = dto.Name.Trim(),
                };
                _config.Connections.Add(existing);
            }
            else
            {
                existing.Name = dto.Name.Trim();
            }

            existing.Provider = provider;
            existing.BaseUrl = baseUrl;
            existing.ModelId = modelId;
            existing.MaxOutputTokens = Math.Clamp(dto.MaxOutputTokens > 0 ? dto.MaxOutputTokens : 16384, 256, 128000);
            existing.Temperature = dto.Temperature is >= 0 and <= 2 ? Math.Round(dto.Temperature.Value, 2) : null;
            existing.InputCostPerMillion = Math.Max(0m, dto.InputCostPerMillion);
            existing.OutputCostPerMillion = Math.Max(0m, dto.OutputCostPerMillion);

            if (!string.IsNullOrWhiteSpace(dto.ApiKey))
            {
                var trimmed = dto.ApiKey.Trim();
                existing.AuthType = "api-key";
                existing.ProtectedApiKey = _protector.Protect(trimmed);
                existing.ApiKeyMask = MaskApiKey(trimmed);
                existing.LastVerifyStatus = "unverified";
                existing.LastVerifyMessage = "API key saved. Click Refresh Key to verify.";
            }
            else if (string.IsNullOrWhiteSpace(existing.ProtectedApiKey))
            {
                existing.AuthType = AiProviders.RequiresApiKey(provider) ? "api-key" : "none";
                existing.LastVerifyStatus = AiProviders.RequiresApiKey(provider) ? "no-key" : "unverified";
                existing.LastVerifyMessage = AiProviders.RequiresApiKey(provider)
                    ? "No API key configured yet."
                    : "Endpoint ready.";
            }

            if (dto.Activate)
            {
                _config.ActiveConnectionId = existing.Id;
                SyncActiveToRoot(_config);
            }

            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<AiConfigResponseDto?> ActivateConnectionAsync(string id, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            EnsureConnections(_config);
            var target = _config.Connections.FirstOrDefault(c => string.Equals(c.Id, id, StringComparison.OrdinalIgnoreCase));
            if (target is null) return null;

            _config.ActiveConnectionId = target.Id;
            SyncActiveToRoot(_config);
            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<AiConfigResponseDto?> DeleteConnectionAsync(string id, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            EnsureConnections(_config);
            if (_config.Connections.Count <= 1)
            {
                throw new InvalidOperationException("At least one connection profile must remain.");
            }

            var removed = _config.Connections.RemoveAll(c => string.Equals(c.Id, id, StringComparison.OrdinalIgnoreCase));
            if (removed == 0) return null;

            if (string.Equals(_config.ActiveConnectionId, id, StringComparison.OrdinalIgnoreCase))
            {
                _config.ActiveConnectionId = _config.Connections[0].Id;
            }
            SyncActiveToRoot(_config);
            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<AiConfigResponseDto> ExchangeOpenRouterCodeAsync(OpenRouterExchangeDto dto, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(dto.Code) || string.IsNullOrWhiteSpace(dto.CodeVerifier))
        {
            throw new ArgumentException("Authorization code and PKCE code_verifier are required.");
        }

        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(15);

        var exchangePayload = JsonSerializer.Serialize(new
        {
            code = dto.Code.Trim(),
            code_verifier = dto.CodeVerifier.Trim(),
            code_challenge_method = string.IsNullOrWhiteSpace(dto.CodeChallengeMethod) ? "S256" : dto.CodeChallengeMethod.Trim()
        });

        using var req = new HttpRequestMessage(HttpMethod.Post, "https://openrouter.ai/api/v1/auth/keys");
        req.Content = new StringContent(exchangePayload, Encoding.UTF8, "application/json");
        using var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (!resp.IsSuccessStatusCode)
        {
            throw new InvalidOperationException($"OpenRouter OAuth exchange failed: {ExtractProviderError(resp, body)}");
        }

        string? issuedKey = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("key", out var keyProp))
            {
                issuedKey = keyProp.GetString();
            }
        }
        catch { }

        if (string.IsNullOrWhiteSpace(issuedKey))
        {
            throw new InvalidOperationException("OpenRouter OAuth succeeded but did not return an API key.");
        }

        const string openRouterUrl = "https://openrouter.ai/api/v1";
        const string defaultOpenRouterModel = "openai/gpt-4.1";

        await _gate.WaitAsync(ct);
        try
        {
            EnsureConnections(_config);
            var profile = _config.Connections.FirstOrDefault(c => string.Equals(c.Id, "openrouter-oauth", StringComparison.OrdinalIgnoreCase));
            if (profile is null)
            {
                profile = new AiConnectionProfile
                {
                    Id = "openrouter-oauth",
                    Name = string.IsNullOrWhiteSpace(dto.ConnectionName) ? "OpenRouter (OAuth)" : dto.ConnectionName.Trim(),
                };
                _config.Connections.Add(profile);
            }

            profile.Provider = AiProviders.OpenAiCompatible;
            profile.BaseUrl = openRouterUrl;
            if (string.IsNullOrWhiteSpace(profile.ModelId) || !profile.ModelId.Contains('/'))
            {
                profile.ModelId = defaultOpenRouterModel;
            }
            profile.AuthType = "oauth-pkce";
            profile.ProtectedApiKey = _protector.Protect(issuedKey.Trim());
            profile.ApiKeyMask = MaskApiKey(issuedKey.Trim());
            profile.MaxOutputTokens = profile.MaxOutputTokens > 0 ? profile.MaxOutputTokens : 16384;
            profile.InputCostPerMillion = 2.00m;
            profile.OutputCostPerMillion = 8.00m;
            profile.LastVerifyStatus = "unverified";
            profile.LastVerifyMessage = "Linked via OpenRouter OAuth PKCE.";

            _config.ActiveConnectionId = profile.Id;
            SyncActiveToRoot(_config);
            await PersistLockedAsync(ct);
        }
        finally
        {
            _gate.Release();
        }

        await TestConnectionAsync(new TestAiConnectionDto(null, null, null, null, UseSavedKey: true), ct);
        return await GetConfigAsync(ct);
    }

    public async Task<AiConfigResponseDto> ResetToDefaultsAsync(CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            var active = GetActiveProfile(_config);
            active.Provider = AiProviders.Anthropic;
            active.BaseUrl = AiProviders.DefaultBaseUrl(AiProviders.Anthropic);
            active.ModelId = AiProviders.DefaultModel(AiProviders.Anthropic);
            active.AuthType = "api-key";
            active.ProtectedApiKey = null;
            active.ApiKeyMask = "";
            active.MaxOutputTokens = 16384;
            active.Temperature = null;
            active.InputCostPerMillion = 3.00m;
            active.OutputCostPerMillion = 15.00m;
            active.LastVerifiedAtUtc = null;
            active.LastVerifyStatus = "no-key";
            active.LastVerifyMessage = "Active connection reset to defaults. Enter an API key to connect.";
            active.AvailableModels = [];

            _config.CustomPrompts.Clear();
            _config.ActiveSchemaPresetId = "standard-proof";
            _config.ActiveSchemaJson = _builtInPresets[0].SchemaJson;

            SyncActiveToRoot(_config);
            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    // =========================================================================
    // LIVE CONNECTION & KEY VERIFICATION
    // =========================================================================

    public async Task<AiConnectionTestResult> TestConnectionAsync(TestAiConnectionDto dto, CancellationToken ct = default)
    {
        string provider;
        string baseUrl;
        string modelId;
        string apiKey;
        bool testingSavedConfig;

        await _gate.WaitAsync(ct);
        try
        {
            var active = GetActiveProfile(_config);
            provider = AiProviders.Normalize(string.IsNullOrWhiteSpace(dto.Provider) ? active.Provider : dto.Provider);
            baseUrl = NormalizeBaseUrl(provider, string.IsNullOrWhiteSpace(dto.BaseUrl) ? active.BaseUrl : dto.BaseUrl);
            modelId = string.IsNullOrWhiteSpace(dto.ModelId) ? active.ModelId : dto.ModelId.Trim();

            if (!string.IsNullOrWhiteSpace(dto.ApiKey))
            {
                apiKey = dto.ApiKey.Trim();
                testingSavedConfig = false;
            }
            else if (dto.UseSavedKey)
            {
                apiKey = UnprotectApiKey(active.ProtectedApiKey);
                testingSavedConfig = true;
            }
            else
            {
                apiKey = "";
                testingSavedConfig = false;
            }
        }
        finally
        {
            _gate.Release();
        }

        if (AiProviders.RequiresApiKey(provider) && string.IsNullOrWhiteSpace(apiKey))
        {
            var noKeyResult = new AiConnectionTestResult(
                false,
                "no-key",
                $"No API key is configured for {provider}. Enter an API key first.",
                DateTime.UtcNow,
                0,
                []);
            if (testingSavedConfig)
            {
                await RecordVerificationResultAsync(noKeyResult, ct);
            }
            return noKeyResult;
        }

        var sw = Stopwatch.StartNew();
        AiConnectionTestResult result;
        try
        {
            result = provider switch
            {
                AiProviders.Anthropic => await VerifyAnthropicAsync(baseUrl, modelId, apiKey, sw, ct),
                AiProviders.Gemini => await VerifyGeminiAsync(baseUrl, modelId, apiKey, sw, ct),
                _ => await VerifyOpenAiCompatibleAsync(baseUrl, modelId, apiKey, sw, ct)
            };
        }
        catch (TaskCanceledException)
        {
            sw.Stop();
            result = new AiConnectionTestResult(
                false,
                "invalid",
                "Connection timed out after 15 seconds. Verify the base URL is reachable.",
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }
        catch (HttpRequestException ex)
        {
            sw.Stop();
            result = new AiConnectionTestResult(
                false,
                "invalid",
                $"Network error reaching endpoint: {ex.Message}",
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }
        catch (Exception ex)
        {
            sw.Stop();
            result = new AiConnectionTestResult(
                false,
                "invalid",
                $"Verification failed: {ex.Message}",
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }

        if (testingSavedConfig)
        {
            await RecordVerificationResultAsync(result, ct);
        }

        return result;
    }

    private async Task RecordVerificationResultAsync(AiConnectionTestResult result, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            var active = GetActiveProfile(_config);
            active.LastVerifiedAtUtc = result.CheckedAtUtc;
            active.LastVerifyStatus = result.Status;
            active.LastVerifyMessage = result.Message;
            if (result.Models.Count > 0)
            {
                active.AvailableModels = result.Models;
            }
            SyncActiveToRoot(_config);
            await PersistLockedAsync(ct);
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<AiConnectionTestResult> VerifyAnthropicAsync(
        string baseUrl, string modelId, string apiKey, Stopwatch sw, CancellationToken ct)
    {
        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(15);

        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/v1/models");
        req.Headers.Add("x-api-key", apiKey);
        req.Headers.Add("anthropic-version", "2023-06-01");

        using var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        sw.Stop();

        if (!resp.IsSuccessStatusCode)
        {
            return new AiConnectionTestResult(
                false,
                "invalid",
                ExtractProviderError(resp, body),
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }

        var models = ParseIdList(body, "data", "id");
        var modelNote = models.Count > 0 && !string.IsNullOrWhiteSpace(modelId) && !models.Contains(modelId, StringComparer.OrdinalIgnoreCase)
            ? $" (Note: '{modelId}' was not in /v1/models; verify model ID if calls fail.)"
            : "";

        return new AiConnectionTestResult(
            true,
            "valid",
            $"Connected to Anthropic API · {models.Count} model(s) available.{modelNote}",
            DateTime.UtcNow,
            sw.ElapsedMilliseconds,
            models);
    }

    private async Task<AiConnectionTestResult> VerifyGeminiAsync(
        string baseUrl, string modelId, string apiKey, Stopwatch sw, CancellationToken ct)
    {
        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(15);

        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/v1beta/models");
        req.Headers.Add("x-goog-api-key", apiKey);

        using var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        sw.Stop();

        if (!resp.IsSuccessStatusCode)
        {
            return new AiConnectionTestResult(
                false,
                "invalid",
                ExtractProviderError(resp, body),
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }

        var models = ParseGeminiModels(body);
        return new AiConnectionTestResult(
            true,
            "valid",
            $"Connected to Google Gemini API · {models.Count} model(s) available.",
            DateTime.UtcNow,
            sw.ElapsedMilliseconds,
            models);
    }

    private async Task<AiConnectionTestResult> VerifyOpenAiCompatibleAsync(
        string baseUrl, string modelId, string apiKey, Stopwatch sw, CancellationToken ct)
    {
        using var client = _httpClientFactory.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(15);

        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/models");
        if (!string.IsNullOrWhiteSpace(apiKey))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        }

        using var resp = await client.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        // Some custom OpenAI-compatible proxies do not expose GET /models; try a 1-token chat ping on 404/405.
        if (resp.StatusCode is System.Net.HttpStatusCode.NotFound or System.Net.HttpStatusCode.MethodNotAllowed)
        {
            using var pingReq = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/chat/completions");
            if (!string.IsNullOrWhiteSpace(apiKey))
            {
                pingReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
            }
            var pingPayload = JsonSerializer.Serialize(new
            {
                model = modelId,
                max_tokens = 1,
                messages = new[] { new { role = "user", content = "hi" } }
            });
            pingReq.Content = new StringContent(pingPayload, Encoding.UTF8, "application/json");
            using var pingResp = await client.SendAsync(pingReq, ct);
            var pingBody = await pingResp.Content.ReadAsStringAsync(ct);
            sw.Stop();

            if (!pingResp.IsSuccessStatusCode)
            {
                return new AiConnectionTestResult(
                    false,
                    "invalid",
                    ExtractProviderError(pingResp, pingBody),
                    DateTime.UtcNow,
                    sw.ElapsedMilliseconds,
                    []);
            }

            return new AiConnectionTestResult(
                true,
                "valid",
                $"Connected to endpoint ({modelId}).",
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }

        sw.Stop();
        if (!resp.IsSuccessStatusCode)
        {
            return new AiConnectionTestResult(
                false,
                "invalid",
                ExtractProviderError(resp, body),
                DateTime.UtcNow,
                sw.ElapsedMilliseconds,
                []);
        }

        var models = ParseIdList(body, "data", "id");
        if (models.Count == 0)
        {
            models = ParseIdList(body, "models", "name");
        }

        return new AiConnectionTestResult(
            true,
            "valid",
            models.Count > 0
                ? $"Connected · {models.Count} model(s) discovered."
                : "Connected · API key accepted.",
            DateTime.UtcNow,
            sw.ElapsedMilliseconds,
            models);
    }

    // =========================================================================
    // CUSTOMIZABLE PROMPTS
    // =========================================================================

    public async Task<List<PromptModeInfoDto>> UpdatePromptAsync(string mode, UpdatePromptDto dto, CancellationToken ct = default)
    {
        var normalized = NormalizeMode(mode);
        await _gate.WaitAsync(ct);
        try
        {
            if (dto.ResetToDefault || string.IsNullOrWhiteSpace(dto.PromptText))
            {
                _config.CustomPrompts.Remove(normalized);
            }
            else
            {
                _config.CustomPrompts[normalized] = dto.PromptText;
            }

            await PersistLockedAsync(ct);
            return BuildPromptDtos(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    // =========================================================================
    // SCHEMA PRESETS
    // =========================================================================

    public async Task<AiConfigResponseDto> UpsertSchemaPresetAsync(UpsertSchemaPresetDto dto, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(dto.Name))
        {
            throw new ArgumentException("Preset name is required.");
        }

        var formattedSchema = ValidateAndFormatJsonObject(dto.SchemaJson);

        await _gate.WaitAsync(ct);
        try
        {
            var id = string.IsNullOrWhiteSpace(dto.Id)
                ? SlugifyPresetId(dto.Name)
                : dto.Id.Trim();

            if (_builtInPresets.Any(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase)))
            {
                id = $"{id}-custom";
            }

            var existing = _config.CustomSchemaPresets
                .FirstOrDefault(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));

            if (existing is null)
            {
                // Avoid ID collision when creating a new preset with a duplicate name.
                if (string.IsNullOrWhiteSpace(dto.Id))
                {
                    var baseId = id;
                    int suffix = 2;
                    while (_config.CustomSchemaPresets.Any(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase)))
                    {
                        id = $"{baseId}-{suffix++}";
                    }
                }

                _config.CustomSchemaPresets.Add(new SchemaPresetRecord
                {
                    Id = id,
                    Name = dto.Name.Trim(),
                    Description = (dto.Description ?? "").Trim(),
                    IsBuiltIn = false,
                    SchemaJson = formattedSchema
                });
            }
            else
            {
                existing.Name = dto.Name.Trim();
                existing.Description = (dto.Description ?? "").Trim();
                existing.SchemaJson = formattedSchema;
            }

            _config.ActiveSchemaPresetId = id;
            _config.ActiveSchemaJson = formattedSchema;

            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<AiConfigResponseDto?> DeleteSchemaPresetAsync(string id, CancellationToken ct = default)
    {
        if (_builtInPresets.Any(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase)))
        {
            throw new InvalidOperationException("Built-in schema presets cannot be deleted.");
        }

        await _gate.WaitAsync(ct);
        try
        {
            var removed = _config.CustomSchemaPresets
                .RemoveAll(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));
            if (removed == 0)
            {
                return null;
            }

            if (string.Equals(_config.ActiveSchemaPresetId, id, StringComparison.OrdinalIgnoreCase))
            {
                _config.ActiveSchemaPresetId = "standard-proof";
                _config.ActiveSchemaJson = _builtInPresets[0].SchemaJson;
            }

            await PersistLockedAsync(ct);
            return BuildResponseDto(_config);
        }
        finally
        {
            _gate.Release();
        }
    }

    // =========================================================================
    // INTERNAL HELPERS
    // =========================================================================

    private StoredAiConfig LoadOrInitializeConfig(IConfiguration configuration)
    {
        if (File.Exists(_configPath))
        {
            try
            {
                var json = File.ReadAllText(_configPath);
                var loaded = JsonSerializer.Deserialize<StoredAiConfig>(json, JsonOptions);
                if (loaded is not null)
                {
                    loaded.Provider = AiProviders.Normalize(loaded.Provider);
                    loaded.BaseUrl = NormalizeBaseUrl(loaded.Provider, loaded.BaseUrl);
                    loaded.CustomPrompts ??= new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    loaded.CustomSchemaPresets ??= [];
                    loaded.AvailableModels ??= [];
                    loaded.Connections ??= [];
                    EnsureConnections(loaded);
                    return loaded;
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Could not parse {ConfigPath}; falling back to defaults.", _configPath);
            }
        }

        var initial = new StoredAiConfig();
        var envKey = configuration["ANTHROPIC_API_KEY"];
        if (!string.IsNullOrWhiteSpace(envKey))
        {
            var trimmed = envKey.Trim();
            initial.ProtectedApiKey = _protector.Protect(trimmed);
            initial.ApiKeyMask = MaskApiKey(trimmed);
            initial.LastVerifyStatus = "unverified";
            initial.LastVerifyMessage = "Loaded from ANTHROPIC_API_KEY configuration. Click Refresh to verify.";
        }
        else
        {
            initial.LastVerifyStatus = "no-key";
            initial.LastVerifyMessage = "No API key configured yet.";
        }

        initial.ActiveSchemaJson = _builtInPresets[0].SchemaJson;
        EnsureConnections(initial);
        return initial;
    }

    private static void EnsureConnections(StoredAiConfig cfg)
    {
        if (cfg.Connections.Count == 0)
        {
            var provider = AiProviders.Normalize(cfg.Provider);
            cfg.Connections.Add(new AiConnectionProfile
            {
                Id = "default",
                Name = "Primary Connection",
                Provider = provider,
                BaseUrl = NormalizeBaseUrl(provider, cfg.BaseUrl),
                ModelId = string.IsNullOrWhiteSpace(cfg.ModelId) ? AiProviders.DefaultModel(provider) : cfg.ModelId.Trim(),
                AuthType = AiProviders.RequiresApiKey(provider) ? "api-key" : "none",
                ProtectedApiKey = cfg.ProtectedApiKey,
                ApiKeyMask = cfg.ApiKeyMask,
                MaxOutputTokens = cfg.MaxOutputTokens > 0 ? cfg.MaxOutputTokens : 16384,
                Temperature = cfg.Temperature,
                InputCostPerMillion = cfg.InputCostPerMillion,
                OutputCostPerMillion = cfg.OutputCostPerMillion,
                LastVerifiedAtUtc = cfg.LastVerifiedAtUtc,
                LastVerifyStatus = cfg.LastVerifyStatus,
                LastVerifyMessage = cfg.LastVerifyMessage,
                AvailableModels = cfg.AvailableModels?.ToList() ?? []
            });
            cfg.ActiveConnectionId = "default";
        }
        else
        {
            foreach (var profile in cfg.Connections)
            {
                profile.Provider = AiProviders.Normalize(profile.Provider);
                profile.BaseUrl = NormalizeBaseUrl(profile.Provider, profile.BaseUrl);
                profile.AvailableModels ??= [];
            }

            if (string.IsNullOrWhiteSpace(cfg.ActiveConnectionId) ||
                !cfg.Connections.Any(c => string.Equals(c.Id, cfg.ActiveConnectionId, StringComparison.OrdinalIgnoreCase)))
            {
                cfg.ActiveConnectionId = cfg.Connections[0].Id;
            }
        }

        SyncActiveToRoot(cfg);
    }

    private static AiConnectionProfile GetActiveProfile(StoredAiConfig cfg)
    {
        EnsureConnections(cfg);
        return cfg.Connections.FirstOrDefault(c => string.Equals(c.Id, cfg.ActiveConnectionId, StringComparison.OrdinalIgnoreCase))
            ?? cfg.Connections[0];
    }

    private static void SyncActiveToRoot(StoredAiConfig cfg)
    {
        var active = cfg.Connections.FirstOrDefault(c => string.Equals(c.Id, cfg.ActiveConnectionId, StringComparison.OrdinalIgnoreCase))
            ?? cfg.Connections.FirstOrDefault();
        if (active is null) return;

        cfg.Provider = active.Provider;
        cfg.BaseUrl = active.BaseUrl;
        cfg.ModelId = active.ModelId;
        cfg.ProtectedApiKey = active.ProtectedApiKey;
        cfg.ApiKeyMask = active.ApiKeyMask;
        cfg.MaxOutputTokens = active.MaxOutputTokens;
        cfg.Temperature = active.Temperature;
        cfg.InputCostPerMillion = active.InputCostPerMillion;
        cfg.OutputCostPerMillion = active.OutputCostPerMillion;
        cfg.LastVerifiedAtUtc = active.LastVerifiedAtUtc;
        cfg.LastVerifyStatus = active.LastVerifyStatus;
        cfg.LastVerifyMessage = active.LastVerifyMessage;
        cfg.AvailableModels = active.AvailableModels.ToList();
    }

    private async Task PersistLockedAsync(CancellationToken ct)
    {
        var tempPath = $"{_configPath}.tmp";
        var json = JsonSerializer.Serialize(_config, JsonOptions);
        await File.WriteAllTextAsync(tempPath, json, Encoding.UTF8, ct);
        File.Move(tempPath, _configPath, overwrite: true);
    }

    private string UnprotectApiKey(string? protectedKey)
    {
        if (string.IsNullOrWhiteSpace(protectedKey))
        {
            return "";
        }

        try
        {
            return _protector.Unprotect(protectedKey);
        }
        catch (CryptographicException ex)
        {
            _logger.LogWarning(ex, "Stored API key could not be decrypted with the current DataProtection keyring.");
            return "";
        }
    }

    private AiConfigResponseDto BuildResponseDto(StoredAiConfig cfg)
    {
        var active = GetActiveProfile(cfg);
        var provider = AiProviders.Normalize(active.Provider);
        var hasKey = !string.IsNullOrWhiteSpace(active.ProtectedApiKey) && !string.IsNullOrEmpty(UnprotectApiKey(active.ProtectedApiKey));
        var mask = hasKey ? (active.ApiKeyMask ?? "••••") : "";

        var status = active.LastVerifyStatus;
        if (!hasKey && AiProviders.RequiresApiKey(provider))
        {
            status = "no-key";
        }

        var connectionDtos = cfg.Connections.Select(c =>
        {
            var cProvider = AiProviders.Normalize(c.Provider);
            var cHasKey = !string.IsNullOrWhiteSpace(c.ProtectedApiKey) && !string.IsNullOrEmpty(UnprotectApiKey(c.ProtectedApiKey));
            var cStatus = c.LastVerifyStatus;
            if (!cHasKey && AiProviders.RequiresApiKey(cProvider))
            {
                cStatus = "no-key";
            }

            return new AiConnectionProfileDto(
                c.Id,
                c.Name,
                cProvider,
                NormalizeBaseUrl(cProvider, c.BaseUrl),
                string.IsNullOrWhiteSpace(c.ModelId) ? AiProviders.DefaultModel(cProvider) : c.ModelId,
                string.IsNullOrWhiteSpace(c.AuthType) ? "api-key" : c.AuthType,
                cHasKey,
                cHasKey ? (c.ApiKeyMask ?? "••••") : "",
                AiProviders.RequiresApiKey(cProvider),
                c.MaxOutputTokens > 0 ? c.MaxOutputTokens : 16384,
                c.Temperature,
                c.InputCostPerMillion,
                c.OutputCostPerMillion,
                c.LastVerifiedAtUtc,
                cStatus,
                c.LastVerifyMessage ?? "",
                c.AvailableModels.ToList(),
                string.Equals(c.Id, active.Id, StringComparison.OrdinalIgnoreCase)
            );
        }).ToList();

        return new AiConfigResponseDto(
            active.Id,
            provider,
            NormalizeBaseUrl(provider, active.BaseUrl),
            string.IsNullOrWhiteSpace(active.ModelId) ? AiProviders.DefaultModel(provider) : active.ModelId,
            hasKey,
            mask,
            AiProviders.RequiresApiKey(provider),
            active.MaxOutputTokens > 0 ? active.MaxOutputTokens : 16384,
            active.Temperature,
            active.InputCostPerMillion,
            active.OutputCostPerMillion,
            active.LastVerifiedAtUtc,
            status,
            active.LastVerifyMessage ?? "",
            active.AvailableModels.ToList(),
            connectionDtos,
            cfg.ActiveSchemaPresetId,
            ResolveActiveSchemaJson(cfg),
            BuildPromptDtos(cfg),
            [.. _builtInPresets, .. cfg.CustomSchemaPresets]
        );
    }

    private List<PromptModeInfoDto> BuildPromptDtos(StoredAiConfig cfg)
    {
        var result = new List<PromptModeInfoDto>(ModeDefinitions.Length);
        foreach (var (mode, label, _) in ModeDefinitions)
        {
            var defaultText = LoadDefaultPromptText(mode);
            var hasCustom = cfg.CustomPrompts.TryGetValue(mode, out var customText) &&
                            !string.IsNullOrWhiteSpace(customText);
            result.Add(new PromptModeInfoDto(
                mode,
                label,
                hasCustom ? customText! : defaultText,
                defaultText,
                hasCustom
            ));
        }
        return result;
    }

    private string LoadDefaultPromptText(string mode)
    {
        var fileName = ModeDefinitions.FirstOrDefault(m => m.Mode == mode).RulesFile ?? "Rules_Standard_Optimized.txt";
        var fullPath = Path.Combine(_modelsDir, fileName);
        return File.Exists(fullPath)
            ? File.ReadAllText(fullPath)
            : "Proofread the supplied document and return a JSON corrections list.";
    }

    private string ResolveActiveSchemaJson(StoredAiConfig cfg)
    {
        if (!string.IsNullOrWhiteSpace(cfg.ActiveSchemaJson))
        {
            try
            {
                return ValidateAndFormatJsonObject(cfg.ActiveSchemaJson);
            }
            catch
            {
                // Fall back to preset if stored custom schema was malformed.
            }
        }

        var preset = FindPreset(cfg, cfg.ActiveSchemaPresetId) ?? _builtInPresets[0];
        return preset.SchemaJson;
    }

    private SchemaPresetRecord? FindPreset(StoredAiConfig cfg, string? presetId)
    {
        if (string.IsNullOrWhiteSpace(presetId)) return null;
        return _builtInPresets.FirstOrDefault(p => string.Equals(p.Id, presetId, StringComparison.OrdinalIgnoreCase))
            ?? cfg.CustomSchemaPresets.FirstOrDefault(p => string.Equals(p.Id, presetId, StringComparison.OrdinalIgnoreCase));
    }

    private static string NormalizeMode(string? mode) =>
        (mode ?? "").Trim().ToLowerInvariant() switch
        {
            "prepress" => "prepress",
            "initial" => "initial",
            "compare" => "compare",
            _ => "standard"
        };

    private static string NormalizeBaseUrl(string provider, string? baseUrl)
    {
        var trimmed = (baseUrl ?? "").Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(trimmed))
        {
            return AiProviders.DefaultBaseUrl(provider);
        }

        // Allow Anthropic base URLs entered with or without /v1.
        if (provider == AiProviders.Anthropic && trimmed.EndsWith("/v1", StringComparison.OrdinalIgnoreCase))
        {
            trimmed = trimmed[..^3].TrimEnd('/');
        }

        return trimmed;
    }

    private static string MaskApiKey(string key)
    {
        if (string.IsNullOrWhiteSpace(key)) return "";
        if (key.Length <= 8) return "••••••••";
        return $"{key[..4]}...{key[^4..]}";
    }

    public static string ValidateAndFormatJsonObject(string rawJson)
    {
        using var doc = JsonDocument.Parse(rawJson);
        if (doc.RootElement.ValueKind != JsonValueKind.Object)
        {
            throw new JsonException("JSON schema must be a JSON object.");
        }

        return JsonSerializer.Serialize(doc.RootElement, new JsonSerializerOptions { WriteIndented = true });
    }

    private static string SlugifyPresetId(string name)
    {
        var slug = Regex.Replace(name.Trim().ToLowerInvariant(), @"[^a-z0-9]+", "-").Trim('-');
        return string.IsNullOrWhiteSpace(slug) ? $"preset-{Guid.NewGuid():N}"[..15] : slug;
    }

    private static List<string> ParseIdList(string json, string arrayProp, string itemProp)
    {
        var results = new List<string>();
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty(arrayProp, out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                {
                    if (item.TryGetProperty(itemProp, out var idProp))
                    {
                        var val = idProp.GetString();
                        if (!string.IsNullOrWhiteSpace(val)) results.Add(val);
                    }
                }
            }
        }
        catch { }

        // Preserve API ordering (newest releases first on Anthropic/OpenAI) while deduplicating.
        return results.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static List<string> ParseGeminiModels(string json)
    {
        var results = new List<string>();
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("models", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                {
                    if (item.TryGetProperty("name", out var nameProp))
                    {
                        var val = nameProp.GetString() ?? "";
                        if (val.StartsWith("models/", StringComparison.OrdinalIgnoreCase))
                        {
                            val = val["models/".Length..];
                        }
                        if (!string.IsNullOrWhiteSpace(val)) results.Add(val);
                    }
                }
            }
        }
        catch { }

        return results.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static string ExtractProviderError(HttpResponseMessage resp, string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err))
            {
                if (err.ValueKind == JsonValueKind.String)
                    return $"HTTP {(int)resp.StatusCode}: {err.GetString()}";
                if (err.TryGetProperty("message", out var msg))
                    return $"HTTP {(int)resp.StatusCode}: {msg.GetString()}";
            }
            if (doc.RootElement.TryGetProperty("message", out var topMsg))
            {
                return $"HTTP {(int)resp.StatusCode}: {topMsg.GetString()}";
            }
        }
        catch { }

        var snippet = body.Length > 200 ? body[..200] + "…" : body;
        return string.IsNullOrWhiteSpace(snippet)
            ? $"HTTP {(int)resp.StatusCode} ({resp.ReasonPhrase})"
            : $"HTTP {(int)resp.StatusCode}: {snippet}";
    }

    private static List<SchemaPresetRecord> BuildBuiltInPresets()
    {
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
            additionalProperties = false
        };

        var standardSchema = new
        {
            type = "object",
            properties = new
            {
                job = new { type = "string" },
                client = new { type = "string" },
                project = new { type = "string" },
                proof = new { type = "string" },
                mustFix = new { type = "array", items = reviewItem },
                consistency = new { type = "array", items = reviewItem },
                clientReview = new { type = "array", items = new { type = "string" } },
                coverPage = new { type = "array", items = new { type = "string" } },
                @checked = new { type = "string" }
            },
            required = new[] { "job", "client", "project", "proof", "checked", "mustFix", "clientReview", "coverPage", "consistency" },
            additionalProperties = false
        };

        var prepressSchema = new
        {
            type = "object",
            properties = new
            {
                job = new { type = "string" },
                client = new { type = "string" },
                project = new { type = "string" },
                proof = new { type = "string" },
                mustFix = new { type = "array", items = reviewItem },
                consistency = new { type = "array", items = reviewItem },
                clientReview = new { type = "array", items = new { type = "string" } },
                coverPage = new { type = "array", items = new { type = "string" } },
                notVerifiable = new { type = "array", items = new { type = "string" } },
                @checked = new { type = "string" }
            },
            required = new[] { "job", "client", "project", "proof", "checked", "mustFix", "clientReview", "coverPage", "consistency", "notVerifiable" },
            additionalProperties = false
        };

        var compactLocalSchema = new
        {
            type = "object",
            properties = new
            {
                job = new { type = "string" },
                client = new { type = "string" },
                project = new { type = "string" },
                proof = new { type = "string" },
                mustFix = new { type = "array", items = reviewItem },
                consistency = new { type = "array", items = reviewItem },
                clientReview = new { type = "array", items = new { type = "string" } },
                coverPage = new { type = "array", items = new { type = "string" } },
                @checked = new { type = "string" }
            },
            required = new[] { "mustFix", "consistency", "checked" },
            additionalProperties = true
        };

        var minimalSchema = new
        {
            type = "object",
            properties = new
            {
                mustFix = new { type = "array", items = reviewItem },
                consistency = new { type = "array", items = reviewItem },
                @checked = new { type = "string" }
            },
            required = new[] { "mustFix", "consistency", "checked" },
            additionalProperties = false
        };

        var indentOpts = new JsonSerializerOptions { WriteIndented = true };

        return
        [
            new SchemaPresetRecord
            {
                Id = "standard-proof",
                Name = "Standard Menu Proof",
                Description = "Strict full Proof Desk schema (job, client, project, proof, mustFix, consistency, clientReview, coverPage, checked).",
                IsBuiltIn = true,
                SchemaJson = JsonSerializer.Serialize(standardSchema, indentOpts)
            },
            new SchemaPresetRecord
            {
                Id = "prepress-extended",
                Name = "Pre-Press Extended",
                Description = "Adds notVerifiable software preflight checks alongside the standard Proof Desk schema.",
                IsBuiltIn = true,
                SchemaJson = JsonSerializer.Serialize(prepressSchema, indentOpts)
            },
            new SchemaPresetRecord
            {
                Id = "compact-local",
                Name = "Compact / Local Models",
                Description = "Relaxed required fields and additionalProperties=true for local Ollama, LM Studio, or smaller open-weight models.",
                IsBuiltIn = true,
                SchemaJson = JsonSerializer.Serialize(compactLocalSchema, indentOpts)
            },
            new SchemaPresetRecord
            {
                Id = "minimal-checklist",
                Name = "Minimal Corrections Only",
                Description = "Lightweight schema returning only mustFix, consistency, and checked summary for fast triage.",
                IsBuiltIn = true,
                SchemaJson = JsonSerializer.Serialize(minimalSchema, indentOpts)
            }
        ];
    }
}
