using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class AppSetting
{
    public string? EngineMode { get; set; }

    public string? ClaudeModel { get; set; }

    public int BatchPdf { get; set; }

    public int MaxToken { get; set; }

    public bool RawJson { get; set; }

    public bool AutocheckClient { get; set; }

    public string? ApiEndpoint { get; set; }

    public int? PdfSizeMaxMb { get; set; }

    public int? PageCountMax { get; set; }
}
