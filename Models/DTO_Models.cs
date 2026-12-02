// PURPOSE: Defines request and settings payloads for the API.
namespace projectproof.Models
{

    public record PatchProofItemDto(
        string Section,
        int Index,
        int? ItemId,
        bool? Check1,
        bool? Check2,
        bool? Check3,
        string? UpdatedByUser,
        string? UpdatedByRole
    );
    public record ReassignOwnerDto(string ProofId, string? JobId, string NewOwnerUserId, string NewOwnerName, string? ReassignedByAdmin);
    public record CreateUserDto(string Name, string? Role, string? Email, string? Group);
    public record UpdateUserDto(string? Name, string? Role);
    public record UserSettingsDto(
        bool NotificationsEnabled,
        bool SoundEnabled,
        string Theme,
        bool HideOtherUsersProofs,
        string TimezoneId,
        string DefaultProofMode
    );
    public record AppSettingsDto(
        int PipelinePhase,
        string ModelPricingTier,
        int MaxPdfsPerBatch,
        int MaxTokensPerUser,
        bool EnableRawDrawer,
        bool AutoFlagClientConfirm,
        string ApiEndpoint,
        int PdfSizeMaxMb,
        int PageCountMax
    );
    public record ChangelogUpsertDto(
        string VersionTag,
        string Title,
        string Category,
        string SummaryNotes,
        string? CreatedBy
    );
}
