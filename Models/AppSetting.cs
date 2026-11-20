using System;

namespace projectproof.Models;

public partial class AppSetting
{
    public string EngineMode { get; set; } = "Standard";

    public string ClaudeModel { get; set; } = "sonnet-4.6";

    public int BatchPdf { get; set; } = 5;

    public int MaxToken { get; set; } = 250000;

    public bool RawJson { get; set; } = true;

    public bool AutocheckClient { get; set; } = true;

    public string ApiEndpoint { get; set; } = "http://localhost:5102";
}