// PURPOSE: Exposes AI provider connections, OAuth PKCE linking, key verification, prompt, preset, and reset endpoints.
using System.Text.Json;
using projectproof.Models;
using projectproof.Services;

namespace projectproof.Endpoints;

public static class AiConfigEndpoints
{
    public static void MapAiConfigEndpoints(this WebApplication app)
    {
        app.MapGet("/api/ai-config", async (AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            var dto = await aiConfig.GetConfigAsync(ct);
            return Results.Ok(dto);
        });

        app.MapPut("/api/ai-config", async (UpdateAiConfigDto body, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            try
            {
                var updated = await aiConfig.UpdateConfigAsync(body, ct);
                return Results.Ok(updated);
            }
            catch (JsonException ex)
            {
                return Results.BadRequest(new { error = $"Invalid JSON schema: {ex.Message}" });
            }
            catch (ArgumentException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        }).DisableAntiforgery();

        app.MapPost("/api/ai-config/test", async (TestAiConnectionDto body, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            var result = await aiConfig.TestConnectionAsync(body, ct);
            return Results.Ok(result);
        }).DisableAntiforgery();

        app.MapPost("/api/ai-config/connections", async (UpsertConnectionProfileDto body, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            try
            {
                var updated = await aiConfig.UpsertConnectionAsync(body, ct);
                return Results.Ok(updated);
            }
            catch (ArgumentException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        }).DisableAntiforgery();

        app.MapPost("/api/ai-config/connections/{id}/activate", async (string id, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            var updated = await aiConfig.ActivateConnectionAsync(id, ct);
            return updated is null ? Results.NotFound() : Results.Ok(updated);
        }).DisableAntiforgery();

        app.MapDelete("/api/ai-config/connections/{id}", async (string id, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            try
            {
                var updated = await aiConfig.DeleteConnectionAsync(id, ct);
                return updated is null ? Results.NotFound() : Results.Ok(updated);
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        }).DisableAntiforgery();

        app.MapPost("/api/ai-config/oauth/openrouter/exchange", async (OpenRouterExchangeDto body, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            try
            {
                var updated = await aiConfig.ExchangeOpenRouterCodeAsync(body, ct);
                return Results.Ok(updated);
            }
            catch (ArgumentException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        }).DisableAntiforgery();

        app.MapPost("/api/ai-config/reset", async (AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            var updated = await aiConfig.ResetToDefaultsAsync(ct);
            return Results.Ok(updated);
        }).DisableAntiforgery();

        app.MapPut("/api/ai-config/prompts/{mode}", async (string mode, UpdatePromptDto body, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            var prompts = await aiConfig.UpdatePromptAsync(mode, body, ct);
            return Results.Ok(prompts);
        }).DisableAntiforgery();

        app.MapPost("/api/ai-config/presets", async (UpsertSchemaPresetDto body, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            try
            {
                var updated = await aiConfig.UpsertSchemaPresetAsync(body, ct);
                return Results.Ok(updated);
            }
            catch (JsonException ex)
            {
                return Results.BadRequest(new { error = $"Invalid JSON schema: {ex.Message}" });
            }
            catch (ArgumentException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        }).DisableAntiforgery();

        app.MapDelete("/api/ai-config/presets/{id}", async (string id, AiConfigurationService aiConfig, CancellationToken ct) =>
        {
            try
            {
                var updated = await aiConfig.DeleteSchemaPresetAsync(id, ct);
                return updated is null ? Results.NotFound() : Results.Ok(updated);
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        }).DisableAntiforgery();
    }
}
