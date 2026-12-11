// PURPOSE: Defines DTOs and storage records for multi-provider AI connections, OAuth PKCE linking, prompts, and schema presets.
using System.Text.Json;

namespace projectproof.Models;

public static class AiProviders
{
    public const string Anthropic = "anthropic";
    public const string OpenAi = "openai";
    public const string Gemini = "gemini";
    public const string OpenAiCompatible = "openai-compatible";

    public static string Normalize(string? provider) =>
        (provider ?? "").Trim().ToLowerInvariant() switch
        {
            "anthropic" or "claude" => Anthropic,
            "openai" => OpenAi,
            "gemini" or "google" => Gemini,
            "openai-compatible" or "custom" or "ollama" or "openrouter" => OpenAiCompatible,
            _ => Anthropic
        };

    public static string DefaultBaseUrl(string provider) => Normalize(provider) switch
    {
        Anthropic => "https://api.anthropic.com",
        OpenAi => "https://api.openai.com/v1",
        Gemini => "https://generativelanguage.googleapis.com",
        OpenAiCompatible => "http://localhost:11434/v1",
        _ => "https://api.anthropic.com"
    };

    public static string DefaultModel(string provider) => Normalize(provider) switch
    {
        Anthropic => "claude-sonnet-4-6",
        OpenAi => "gpt-4.1",
        Gemini => "gemini-2.5-flash",
        OpenAiCompatible => "llama3.2-vision",
        _ => "claude-sonnet-4-6"
    };

    public static bool RequiresApiKey(string provider) =>
        Normalize(provider) is Anthropic or OpenAi or Gemini;
}

public sealed class AiConnectionProfile
{
    public string Id { get; set; } = "default";
    public string Name { get; set; } = "Primary Connection";
    public string Provider { get; set; } = AiProviders.Anthropic;
    public string BaseUrl { get; set; } = AiProviders.DefaultBaseUrl(AiProviders.Anthropic);
    public string ModelId { get; set; } = AiProviders.DefaultModel(AiProviders.Anthropic);
    public string AuthType { get; set; } = "api-key";
    public string? ProtectedApiKey { get; set; }
    public string? ApiKeyMask { get; set; }
    public int MaxOutputTokens { get; set; } = 16384;
    public double? Temperature { get; set; }
    public decimal InputCostPerMillion { get; set; } = 3.00m;
    public decimal OutputCostPerMillion { get; set; } = 15.00m;
    public DateTime? LastVerifiedAtUtc { get; set; }
    public string LastVerifyStatus { get; set; } = "no-key";
    public string? LastVerifyMessage { get; set; }
    public List<string> AvailableModels { get; set; } = [];
}

public sealed class StoredAiConfig
{
    public string Provider { get; set; } = AiProviders.Anthropic;
    public string BaseUrl { get; set; } = AiProviders.DefaultBaseUrl(AiProviders.Anthropic);
    public string ModelId { get; set; } = AiProviders.DefaultModel(AiProviders.Anthropic);
    public string? ProtectedApiKey { get; set; }
    public string? ApiKeyMask { get; set; }
    public int MaxOutputTokens { get; set; } = 16384;
    public double? Temperature { get; set; }
    public decimal InputCostPerMillion { get; set; } = 3.00m;
    public decimal OutputCostPerMillion { get; set; } = 15.00m;
    public DateTime? LastVerifiedAtUtc { get; set; }
    public string LastVerifyStatus { get; set; } = "no-key";
    public string? LastVerifyMessage { get; set; }
    public List<string> AvailableModels { get; set; } = [];
    public string ActiveConnectionId { get; set; } = "default";
    public List<AiConnectionProfile> Connections { get; set; } = [];
    public string ActiveSchemaPresetId { get; set; } = "standard-proof";
    public string? ActiveSchemaJson { get; set; }
    public Dictionary<string, string> CustomPrompts { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<SchemaPresetRecord> CustomSchemaPresets { get; set; } = [];
}

public sealed class SchemaPresetRecord
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public bool IsBuiltIn { get; set; }
    public string SchemaJson { get; set; } = "";
}

public sealed record PromptModeInfoDto(
    string Mode,
    string Label,
    string EffectivePrompt,
    string DefaultPrompt,
    bool IsCustomized
);

public sealed record AiConnectionProfileDto(
    string Id,
    string Name,
    string Provider,
    string BaseUrl,
    string ModelId,
    string AuthType,
    bool HasApiKey,
    string ApiKeyMask,
    bool RequiresApiKey,
    int MaxOutputTokens,
    double? Temperature,
    decimal InputCostPerMillion,
    decimal OutputCostPerMillion,
    DateTime? LastVerifiedAtUtc,
    string LastVerifyStatus,
    string LastVerifyMessage,
    List<string> AvailableModels,
    bool IsActive
);

public sealed record AiConfigResponseDto(
    string ActiveConnectionId,
    string Provider,
    string BaseUrl,
    string ModelId,
    bool HasApiKey,
    string ApiKeyMask,
    bool RequiresApiKey,
    int MaxOutputTokens,
    double? Temperature,
    decimal InputCostPerMillion,
    decimal OutputCostPerMillion,
    DateTime? LastVerifiedAtUtc,
    string LastVerifyStatus,
    string LastVerifyMessage,
    List<string> AvailableModels,
    List<AiConnectionProfileDto> Connections,
    string ActiveSchemaPresetId,
    string ActiveSchemaJson,
    List<PromptModeInfoDto> Prompts,
    List<SchemaPresetRecord> SchemaPresets
);

public sealed record UpdateAiConfigDto(
    string Provider,
    string BaseUrl,
    string ModelId,
    string? ApiKey,
    bool ClearApiKey,
    int MaxOutputTokens,
    double? Temperature,
    decimal InputCostPerMillion,
    decimal OutputCostPerMillion,
    string? ActiveSchemaPresetId,
    string? ActiveSchemaJson,
    string? ConnectionId = null,
    string? ConnectionName = null
);

public sealed record UpsertConnectionProfileDto(
    string? Id,
    string Name,
    string Provider,
    string BaseUrl,
    string ModelId,
    string? ApiKey,
    int MaxOutputTokens,
    double? Temperature,
    decimal InputCostPerMillion,
    decimal OutputCostPerMillion,
    bool Activate = true
);

public sealed record OpenRouterExchangeDto(
    string Code,
    string CodeVerifier,
    string CodeChallengeMethod = "S256",
    string? ConnectionName = null
);

public sealed record TestAiConnectionDto(
    string? Provider,
    string? BaseUrl,
    string? ModelId,
    string? ApiKey,
    bool UseSavedKey = true
);

public sealed record AiConnectionTestResult(
    bool Valid,
    string Status,
    string Message,
    DateTime CheckedAtUtc,
    long LatencyMs,
    List<string> Models
);

public sealed record UpdatePromptDto(
    string? PromptText,
    bool ResetToDefault = false
);

public sealed record UpsertSchemaPresetDto(
    string? Id,
    string Name,
    string? Description,
    string SchemaJson
);

public sealed record AiRuntimeSnapshot(
    string Provider,
    string BaseUrl,
    string ModelId,
    string ApiKey,
    int MaxOutputTokens,
    double? Temperature,
    decimal InputCostPerMillion,
    decimal OutputCostPerMillion,
    string ActiveSchemaPresetId,
    JsonElement ActiveSchemaElement,
    string ActiveSchemaJson
);
