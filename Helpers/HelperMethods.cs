using System.Text.Json;
using projectproof.Models;

namespace projectproof.Helpers;

public static class HelperMethods
{
    public static DateTime AsUtc(DateTime dt) => DateTime.SpecifyKind(dt, DateTimeKind.Utc);

    public static string? Truncate(string? value, int maxLen) =>
        string.IsNullOrEmpty(value) ? value : (value.Length <= maxLen ? value : value[..maxLen]);

    public static string? FormatBytesToMb(long? bytes) =>
        bytes.HasValue && bytes.Value > 0 ? (bytes.Value / 1024.0 / 1024.0).ToString("0.00") : null;

    public static object MapRunToProofFormat(ProofRun run, List<ProofItem> items)
    {
        string checkedSummary = "";
        List<string> mustFixWhys = [];
        List<string> consistencyWhys = [];

        if (!string.IsNullOrWhiteSpace(run.VerifiedTermsJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(run.VerifiedTermsJson);
                if (doc.RootElement.TryGetProperty("checkedSummary", out var cs))
                    checkedSummary = cs.GetString() ?? "";
                if (doc.RootElement.TryGetProperty("whyMap", out var wm))
                {
                    if (wm.TryGetProperty("mustFix", out var mf))
                        mustFixWhys = mf.EnumerateArray().Select(x => x.GetString() ?? "").ToList();
                    if (wm.TryGetProperty("consistency", out var co))
                        consistencyWhys = co.EnumerateArray().Select(x => x.GetString() ?? "").ToList();
                }
            }
            catch { }
        }

        var mustFix = items.Where(i => i.Section == "mustFix").Select((i, idx) => new
        {
            id = i.ItemId,
            where = i.WhereLocation ?? "",
            problem = i.Problem ?? "",
            correction = i.Correction ?? "",
            why = idx < mustFixWhys.Count ? mustFixWhys[idx] : "",
            confirm = i.IsSentToClient,
            check1 = i.IsDone,
            check2 = i.IsHallucinated,
            check3 = i.IsSentToClient
        }).ToList();

        var consistency = items.Where(i => i.Section == "consistency").Select((i, idx) => new
        {
            id = i.ItemId,
            where = i.WhereLocation ?? "",
            problem = i.Problem ?? "",
            correction = i.Correction ?? "",
            why = idx < consistencyWhys.Count ? consistencyWhys[idx] : "",
            confirm = i.IsSentToClient,
            check1 = i.IsDone,
            check2 = i.IsHallucinated,
            check3 = i.IsSentToClient
        }).ToList();

        return new
        {
            job = run.JobNum?.ToString() ?? "N/A",
            client = run.ClientName ?? "Unknown Client",
            project = run.ProjectName ?? "Untitled Project",
            proof = run.ProofNum?.ToString() ?? "1",
            mustFix,
            consistency,
            clientReview = items.Where(i => i.Section == "clientReview").Select(i => i.Problem ?? "").ToList(),
            coverPage = items.Where(i => i.Section == "coverPage").Select(i => i.Problem ?? "").ToList(),
            @checked = checkedSummary
        };
    }
}