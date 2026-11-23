using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class ProofRun
{
    public int RunId { get; set; }

    public int SubmittingUserId { get; set; }

    public int? JobNum { get; set; }

    public string? ClientName { get; set; }

    public string? ProjectName { get; set; }

    public int? ProofNum { get; set; }

    public string ProofType { get; set; } = null!;

    public string Status { get; set; } = null!;

    public decimal? TimeElapsed { get; set; }

    public int? InputTokens { get; set; }

    public int? OutputTokens { get; set; }

    public string? VerifiedTermsJson { get; set; }

    public DateTime CreatedAtUtc { get; set; }

    public long? FileSizeBytes { get; set; }

    public virtual ICollection<ProofItem> ProofItems { get; set; } = new List<ProofItem>();

    public virtual AppUser SubmittingUser { get; set; } = null!;
}
