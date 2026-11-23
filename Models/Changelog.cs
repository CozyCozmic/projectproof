using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class Changelog
{
    public int ChangelogId { get; set; }

    public string VersionTag { get; set; } = null!;

    public string Title { get; set; } = null!;

    public string Category { get; set; } = "Feature";

    public string SummaryNotes { get; set; } = null!;

    public string CreatedBy { get; set; } = null!;

    public DateTime CreatedAtUtc { get; set; }
}
