// PURPOSE: Stores personal Proof Desk preferences and provides their default theme.
using System;
using System.Collections.Generic;

namespace projectproof.Models;

public partial class UserSetting
{
    public const string DefaultTheme = "platinum-feel";

    public int UserId { get; set; }

    public bool? NotificationsEnabled { get; set; }

    public bool? SoundEnabled { get; set; }

    public string Theme { get; set; } = DefaultTheme;

    public bool HideOtherUsersProofs { get; set; }

    public string TimezoneId { get; set; } = null!;

    public string DefaultProofMode { get; set; } = null!;

    public DateTime UpdatedAtUtc { get; set; }

    public virtual AppUser User { get; set; } = null!;
}
