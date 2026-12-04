// PURPOSE: Verifies Microsoft Entra sign-in and protects privileged ProofDesk writes.
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;

namespace projectproof.Services;

public static class ProofAdminAccess
{
    private const string AdminRole = "ProofDesk.Admin";
    private const string AdminPolicy = "ProofDeskAdmin";
    private const string MicrosoftScheme = "Microsoft";

    public static bool AddProofAdminAccess(this WebApplicationBuilder builder)
    {
        var microsoft = builder.Configuration.GetSection("Authentication:Microsoft");
        var enabled = Guid.TryParse(microsoft["TenantId"], out var tenantId)
            && Guid.TryParse(microsoft["ClientId"], out _)
            && !string.IsNullOrWhiteSpace(microsoft["ClientSecret"]);

        var authentication = builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(options =>
            {
                options.Cookie.Name = "__Host-ProofDesk";
                options.Cookie.Path = "/";
                options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
                options.Cookie.SameSite = SameSiteMode.Lax;
                options.ExpireTimeSpan = TimeSpan.FromHours(8);
                options.SlidingExpiration = false;
                options.Events.OnRedirectToLogin = context =>
                {
                    context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                    return Task.CompletedTask;
                };
                options.Events.OnRedirectToAccessDenied = context =>
                {
                    context.Response.StatusCode = StatusCodes.Status403Forbidden;
                    return Task.CompletedTask;
                };
            });

        if (enabled)
        {
            authentication.AddOpenIdConnect(MicrosoftScheme, options =>
            {
                options.Authority = $"https://login.microsoftonline.com/{tenantId:D}/v2.0";
                options.ClientId = microsoft["ClientId"]!;
                options.ClientSecret = microsoft["ClientSecret"]!;
                options.ResponseType = "code";
                options.MapInboundClaims = false;
                options.TokenValidationParameters.RoleClaimType = "roles";
            });
        }

        builder.Services.AddAuthorization(options =>
            options.AddPolicy(AdminPolicy, policy => policy.RequireAuthenticatedUser()
                .RequireAssertion(context => enabled && context.User.IsInRole(AdminRole))));
        builder.Services.AddAntiforgery(options =>
        {
            options.HeaderName = "X-ProofDesk-CSRF";
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
        });

        return enabled;
    }

    public static void MapProofAdminAccess(this WebApplication app, bool enabled)
    {
        app.MapGet("/api/session", (HttpContext context, IAntiforgery antiforgery) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var signedIn = enabled && context.User.Identity?.IsAuthenticated == true;
            return Results.Ok(new
            {
                microsoftSignInAvailable = enabled && context.Request.IsHttps,
                signedIn,
                isAdmin = signedIn && context.User.IsInRole(AdminRole),
                requestToken = signedIn ? antiforgery.GetAndStoreTokens(context).RequestToken : null
            });
        });

        app.MapGet("/api/session/sign-in", IResult (HttpContext context) =>
        {
            if (!enabled) return Results.NotFound();
            if (!context.Request.IsHttps) return Results.BadRequest("Microsoft sign-in requires HTTPS.");
            return Results.Challenge(new AuthenticationProperties
            {
                RedirectUri = $"{context.Request.PathBase}/"
            }, [MicrosoftScheme]);
        });

        app.MapPost("/api/session/sign-out", async (HttpContext context) =>
        {
            await context.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.NoContent();
        }).RequireAuthorization().RequireProofDeskAntiforgery();
    }

    public static RouteHandlerBuilder RequireProofAdmin(this RouteHandlerBuilder endpoint) =>
        endpoint.RequireAuthorization(AdminPolicy).RequireProofDeskAntiforgery();

    private static RouteHandlerBuilder RequireProofDeskAntiforgery(this RouteHandlerBuilder endpoint) =>
        endpoint.AddEndpointFilter(async (invocation, next) =>
        {
            var context = invocation.HttpContext;
            var antiforgery = context.RequestServices.GetRequiredService<IAntiforgery>();
            try
            {
                await antiforgery.ValidateRequestAsync(context);
            }
            catch (AntiforgeryValidationException)
            {
                return Results.BadRequest("The session could not be verified. Refresh and try again.");
            }

            return await next(invocation);
        });
}
