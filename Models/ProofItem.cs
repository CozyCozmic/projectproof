using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class ProofItem
{
    public int ItemId { get; set; }

    public int ProofRunId { get; set; }

    public string Section { get; set; } = null!;

    public int ItemIndex { get; set; }

    public string? WhereLocation { get; set; }

    public string? Problem { get; set; }

    public string? Correction { get; set; }

    public bool IsDone { get; set; }

    public bool IsHallucinated { get; set; }

    public bool IsSentToClient { get; set; }

    public virtual ProofRun ProofRun { get; set; } = null!;
}
