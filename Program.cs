// PURPOSE: Configures the ProofDesk web host, API modules, and background services.
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Hubs;
using projectproof.Services;
using projectproof.Endpoints;

var builder = WebApplication.CreateBuilder(args);

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.ReferenceHandler =
        System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles;
});

var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");

var dataProtectionDir = Path.Combine(builder.Environment.ContentRootPath, "App_Data", "DataProtectionKeys");
Directory.CreateDirectory(dataProtectionDir);
builder.Services.AddDataProtection()
    .PersistKeysToFileSystem(new DirectoryInfo(dataProtectionDir));

builder.Services.AddHttpClient();
builder.Services.AddSingleton<AiConfigurationService>();
builder.Services.AddSingleton<UploadedProofStorage>();
builder.Services.AddScoped<ProofProcessor>();
builder.Services.AddHostedService<QueueBackgroundWorker>();
builder.Services.AddHostedService<TemporaryStorageCleaner>();
builder.Services.AddCors();
builder.Services.AddSignalR();
builder.Services.AddAntiforgery();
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
    policy
        .SetIsOriginAllowed(_ => true)
        .AllowAnyHeader()
        .AllowAnyMethod()
        .AllowCredentials());
app.UseAntiforgery();
app.MapHub<ProofSyncHub>("/hubs/proofsync");

//register /api/proof and all /api/proofrun endpoints
app.MapProofEndpoints();
//register all /api/queue endpoints
app.MapQueueEndpoints();
//register all dev and user settings endpoints
app.MapSettingsEndpoints();
//register AI configuration, key verification, prompts, and schema preset endpoints
app.MapAiConfigEndpoints();
//register main /user/ endpoints.
app.MapUserEndpoints();
//register all /api/changelog endpoints
app.MapChangelogEndpoints();

app.MapFallbackToFile("index.html");

app.Run();
