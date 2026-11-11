using System.ComponentModel.DataAnnotations;

namespace projectproof.Models;

public class ProofRecord
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    [MaxLength(50)]
    public string JobNumber { get; set; } = string.Empty;

    [MaxLength(100)]
    public string ClientName { get; set; } = string.Empty;

    [MaxLength(150)]
    public string ProjectName { get; set; } = string.Empty;

    public string OriginalFileName { get; set; } = string.Empty;
    public string StoragePath { get; set; } = string.Empty;

    public string Status { get; set; } = "Completed";

    public long TimeElapsedMs { get; set; }
    public long InputTokens { get; set; }
    public long OutputTokens { get; set; }

    public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;

    // Full structured output from Claude serialized as JSON string
    public string ResultJson { get; set; } = "{}";

    public string CreatedByUserId { get; set; } = string.Empty;
}