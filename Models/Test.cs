using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class Test
{
    public int JobId { get; set; }

    public string ClientName { get; set; } = null!;

    public string UserName { get; set; } = null!;
}
