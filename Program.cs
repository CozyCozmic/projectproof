// PURPOSE: Configures the ProofDesk web host, API modules, and background services.
using Anthropic;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Hubs;
using projectproof.Services;
using projectproof.Endpoints;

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
builder.Services.AddHostedService<TemporaryStorageCleaner>();
builder.Services.AddCors();
builder.Services.AddSignalR();
var microsoftSignIn = builder.AddProofAdminAccess();
builder.Services.AddSingleton<PDFPageReader>();
builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseMySql(connectionString, ServerVersion.AutoDetect(connectionString)));
//finally silencing the info logs for dbcommand select polls to the database from the background worker
builder.Logging.AddFilter("Microsoft.EntityFrameworkCore.Database.Command", LogLevel.Warning);
builder.Logging.AddFilter("Microsoft.EntityFrameworkCore.Database.Warning", LogLevel.Warning);

var app = builder.Build();

app.UseDefaultFiles();
app.UseStaticFiles();
app.UseCors(policy =>
{
    if (microsoftSignIn)
    {
        var origins = app.Configuration.GetSection("Authentication:AllowedOrigins").Get<string[]>() ?? [];
        policy.WithOrigins(origins);
    }
    else
    {
        policy.SetIsOriginAllowed(_ => true);
    }

    policy.AllowAnyHeader().AllowAnyMethod().AllowCredentials();
});
app.UseAuthentication();
app.UseAuthorization();
app.UseAntiforgery();
app.MapHub<ProofSyncHub>("/hubs/proofsync");

//register /api/proof and all /api/proofrun endpoints
app.MapProofEndpoints();
//register all /api/queue endpoints
app.MapQueueEndpoints();
//register all dev and user settings endpoints
app.MapSettingsEndpoints();
//register main /user/ endpoints.
app.MapUserEndpoints();
app.MapProofAdminAccess(microsoftSignIn);
//register all /api/changelog endpoints
app.MapChangelogEndpoints();

app.Run();
