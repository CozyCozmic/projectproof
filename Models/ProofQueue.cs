using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class ProofQueue
{
    public int QueueId { get; set; }

    public int UserId { get; set; }

    public string RunStatus { get; set; } = null!;

    public DateTime QueuedAtUtc { get; set; }

    public DateTime? StartedAtUtc { get; set; }

    public DateTime? EndedAtUtc { get; set; }

    public string Filepath { get; set; } = null!;

    public string OriginalFilename { get; set; } = null!;

    public int ProcessingPhase { get; set; }

    public long? FileSize { get; set; }

    public virtual AppUser User { get; set; } = null!;
}
