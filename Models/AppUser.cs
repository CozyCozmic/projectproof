using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class AppUser
{
    public int UserId { get; set; }

    public string DisplayName { get; set; } = null!;

    public string Email { get; set; } = null!;

    public bool IsAdmin { get; set; }

    public string GroupType { get; set; } = null!;

    public virtual ICollection<ProofQueue> ProofQueues { get; set; } = new List<ProofQueue>();

    public virtual ICollection<ProofRun> ProofRuns { get; set; } = new List<ProofRun>();

    public virtual UserSetting? UserSetting { get; set; }
}
