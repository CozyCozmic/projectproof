// PURPOSE: Formats stored proof data for API responses and classifies saved corrections.
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using projectproof.Models;

namespace projectproof.Helpers;

public static class HelperMethods
{
    public static DateTime AsUtc(DateTime dt) => DateTime.SpecifyKind(dt, DateTimeKind.Utc);

    public static string? Truncate(string? value, int maxLen) =>
        string.IsNullOrEmpty(value) ? value : (value.Length <= maxLen ? value : value[..maxLen]);

    public static string? FormatBytesToMb(long? bytes) =>
        bytes.HasValue && bytes.Value > 0 ? (bytes.Value / 1024.0 / 1024.0).ToString("0.00") : null;

    private sealed record ProofRunNotes(
        string CheckedSummary,
        List<string> MustFixWhys,
        List<string> ConsistencyWhys,
        string? Provider,
        string? ModelId,
        decimal? InputCostPerMillion,
        decimal? OutputCostPerMillion
    );

    private static ProofRunNotes ReadProofNotes(ProofRun run)
    {
        string checkedSummary = "";
        List<string> mustFixWhys = [];
        List<string> consistencyWhys = [];
        string? provider = null;
        string? modelId = null;
        decimal? inputCostPerMillion = null;
        decimal? outputCostPerMillion = null;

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
                if (doc.RootElement.TryGetProperty("modelTelemetry", out var mt) && mt.ValueKind == JsonValueKind.Object)
                {
                    if (mt.TryGetProperty("provider", out var pr))
                        provider = pr.GetString();
                    if (mt.TryGetProperty("modelId", out var mid))
                        modelId = mid.GetString();
                    if (mt.TryGetProperty("inputCostPerMillion", out var ic) && ic.TryGetDecimal(out var icVal))
                        inputCostPerMillion = icVal;
                    if (mt.TryGetProperty("outputCostPerMillion", out var oc) && oc.TryGetDecimal(out var ocVal))
                        outputCostPerMillion = ocVal;
                }
            }
            catch { }
        }

        return new ProofRunNotes(checkedSummary, mustFixWhys, consistencyWhys, provider, modelId, inputCostPerMillion, outputCostPerMillion);
    }

    public static object MapProofSummary(ProofRun run)
    {
        var items = run.ProofItems.Where(i => i.Section is "mustFix" or "consistency").ToList();
        var fixedCount = items.Count(i => i.IsDone);
        var mustFixCount = items.Count(i => i.Section == "mustFix");
        var consistencyCount = items.Count(i => i.Section == "consistency");
        var notes = ReadProofNotes(run);
        var issueCategories = items
            .Where(i => !i.IsHallucinated)
            .GroupBy(i => ClassifyCorrection(i, (i.Section == "mustFix" ? notes.MustFixWhys : notes.ConsistencyWhys)
                .ElementAtOrDefault(i.ItemIndex) ?? ""))
            .ToDictionary(group => group.Key, group => group.Count());

        return new
        {
            id = run.RunId.ToString(),
            jobNumber = run.JobNum?.ToString() ?? "N/A",
            clientName = run.ClientName ?? "Unknown Client",
            projectName = run.ProjectName ?? "Untitled Proof",
            proofNumber = run.ProofNum?.ToString() ?? "1",
            mode = string.IsNullOrWhiteSpace(run.ProofType) ? "standard" : run.ProofType,
            fileSizeMb = FormatBytesToMb(run.FileSizeBytes),
            createdAtUtc = AsUtc(run.CreatedAtUtc),
            submittingUserId = run.SubmittingUserId.ToString(),
            createdByUser = run.SubmittingUser?.DisplayName ?? "Unassigned",
            timeElapsedMs = (long)(run.TimeElapsed ?? 0),
            status = items.Count > 0 && fixedCount == items.Count ? "Done" : "In Progress",
            fixedCount,
            mustFixCount,
            consistencyCount,
            hallucinatedCount = items.Count(i => i.IsHallucinated),
            clientEscalationCount = items.Count(i => i.IsSentToClient),
            totalCount = items.Count,
            issueCategories,
            inputTokens = run.InputTokens,
            outputTokens = run.OutputTokens,
            provider = notes.Provider,
            modelId = notes.ModelId,
            inputCostPerMillion = notes.InputCostPerMillion,
            outputCostPerMillion = notes.OutputCostPerMillion
        };
    }

    private static string ClassifyCorrection(ProofItem item, string why)
    {
        var problem = item.Problem ?? "";
        var correction = item.Correction ?? "";
        const RegexOptions ignoreCase = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

        if (Regex.IsMatch(why, @"\b(?:missing|unspecified|omitted|no)\b[^.!?]{0,45}\b(?:price|pricing|cost)\b|\bprice\b[^.!?]{0,30}\b(?:missing|omitted|unspecified|not (?:shown|provided|listed))\b", ignoreCase))
            return "Missing prices";
        if (Regex.IsMatch(why, @"\bplaceholder\b|\bquestion mark\b", ignoreCase)
            || Regex.IsMatch(problem, @"(?:^|\s)\?+(?:\s|$)") && !correction.Contains('?'))
            return "Placeholders";
        if (Regex.IsMatch(why, @"\b(?:accent(?:s|ed)?|diacritics?)\b", ignoreCase)
            || problem.Normalize() != correction.Normalize() && StripAccents(problem) == StripAccents(correction))
            return "Accents";
        if (Regex.IsMatch(why, @"\b(?:line breaks?|line wraps?|broken lines?)\b", ignoreCase)
            || problem.Count(c => c == '\n') != correction.Count(c => c == '\n'))
            return "Line breaks";
        if (Regex.IsMatch(why, @"\b(?:spaces?|spacing|whitespace|indentation)\b", ignoreCase)
            || problem != correction && Regex.Replace(problem, @"\s+", "") == Regex.Replace(correction, @"\s+", ""))
            return "Stray whitespace";
        // Prefer exact text comparisons before relying on the model's explanation.
        if (problem != correction && string.Equals(problem, correction, StringComparison.OrdinalIgnoreCase))
            return "Capitalization";
        if (problem != correction && Regex.Replace(problem, @"\p{P}", "") == Regex.Replace(correction, @"\p{P}", ""))
            return "Punctuation";
        if (Regex.IsMatch(why, @"\b(?:misspell(?:ed|ing|ings)?|spelling (?:error|mistake|correction)|typos?)\b", ignoreCase))
            return "Spelling & typos";
        return "Other corrections";
    }

    private static string StripAccents(string text) =>
        string.Concat(text.Normalize(NormalizationForm.FormD)
            .Where(c => CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark));

    public static object MapRunToProofFormat(ProofRun run, List<ProofItem> items)
    {
        var notes = ReadProofNotes(run);
        var checkedSummary = notes.CheckedSummary;
        var mustFixWhys = notes.MustFixWhys;
        var consistencyWhys = notes.ConsistencyWhys;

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
