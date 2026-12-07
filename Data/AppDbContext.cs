using System;
using System.Collections.Generic;
using Microsoft.EntityFrameworkCore;
using Microting.EntityFrameworkCore.MySql.Scaffolding.Internal;
using projectproof.Models;

namespace projectproof.Data;

public partial class AppDbContext : DbContext
{
    public AppDbContext()
    {
    }

    public AppDbContext(DbContextOptions<AppDbContext> options)
        : base(options)
    {
    }

    public virtual DbSet<AppSetting> AppSettings { get; set; }

    public virtual DbSet<AppUser> AppUsers { get; set; }

    public virtual DbSet<Changelog> Changelogs { get; set; }

    public virtual DbSet<ProofItem> ProofItems { get; set; }

    public virtual DbSet<ProofQueue> ProofQueues { get; set; }

    public virtual DbSet<ProofRun> ProofRuns { get; set; }

    public virtual DbSet<Test> Tests { get; set; }

    public virtual DbSet<UserSetting> UserSettings { get; set; }

    protected override void OnConfiguring(DbContextOptionsBuilder optionsBuilder)
        => optionsBuilder.UseMySql("name=ConnectionStrings:DefaultConnection", Microsoft.EntityFrameworkCore.ServerVersion.Parse("8.0.46-mysql"));

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder
            .UseCollation("utf8mb4_0900_ai_ci")
            .HasCharSet("utf8mb4");

        modelBuilder.Entity<AppSetting>(entity =>
        {
            entity
                .HasNoKey()
                .ToTable("APP_SETTINGS");

            entity.Property(e => e.ApiEndpoint)
                .HasColumnType("text")
                .HasColumnName("API_ENDPOINT");
            entity.Property(e => e.AutocheckClient).HasColumnName("AUTOCHECK_CLIENT");
            entity.Property(e => e.BatchPdf).HasColumnName("BATCH_PDF");
            entity.Property(e => e.ClaudeModel)
                .HasColumnType("text")
                .HasColumnName("CLAUDE_MODEL");
            entity.Property(e => e.EngineMode)
                .HasColumnType("text")
                .HasColumnName("ENGINE_MODE");
            entity.Property(e => e.MaxToken).HasColumnName("MAX_TOKEN");
            entity.Property(e => e.PageCountMax).HasColumnName("PAGE_COUNT_MAX");
            entity.Property(e => e.PdfSizeMaxMb).HasColumnName("PDF_SIZE_MAX_MB");
            entity.Property(e => e.RawJson).HasColumnName("RAW_JSON");
        });

        modelBuilder.Entity<AppUser>(entity =>
        {
            entity.HasKey(e => e.UserId).HasName("PRIMARY");

            entity.ToTable("APP_USER");

            entity.HasIndex(e => e.DisplayName, "DISPLAY_NAME").IsUnique();

            entity.HasIndex(e => e.Email, "EMAIL").IsUnique();

            entity.Property(e => e.UserId)
                .ValueGeneratedNever()
                .HasColumnName("USER_ID");
            entity.Property(e => e.DisplayName)
                .HasMaxLength(50)
                .HasColumnName("DISPLAY_NAME");
            entity.Property(e => e.Email)
                .HasMaxLength(50)
                .HasColumnName("EMAIL");
            entity.Property(e => e.GroupType)
                .HasColumnType("enum('Designer','Proofreader','Admin','Viewer','Executive')")
                .HasColumnName("GROUP_TYPE");
            entity.Property(e => e.IsAdmin).HasColumnName("IS_ADMIN");
        });

        modelBuilder.Entity<Changelog>(entity =>
        {
            entity.HasKey(e => e.ChangelogId).HasName("PRIMARY");

            entity.ToTable("CHANGELOG");

            entity.Property(e => e.ChangelogId).HasColumnName("CHANGELOG_ID");
            entity.Property(e => e.Category)
                .HasDefaultValueSql("'Feature'")
                .HasColumnType("enum('Feature','Improvement','Bug Fix','Infrastructure')")
                .HasColumnName("CATEGORY");
            entity.Property(e => e.CreatedAtUtc)
                .HasDefaultValueSql("CURRENT_TIMESTAMP")
                .HasColumnType("datetime")
                .HasColumnName("CREATED_AT_UTC");
            entity.Property(e => e.CreatedBy)
                .HasMaxLength(50)
                .HasColumnName("CREATED_BY");
            entity.Property(e => e.SummaryNotes)
                .HasColumnType("text")
                .HasColumnName("SUMMARY_NOTES");
            entity.Property(e => e.Title)
                .HasMaxLength(120)
                .HasColumnName("TITLE");
            entity.Property(e => e.VersionTag)
                .HasMaxLength(25)
                .HasColumnName("VERSION_TAG");
        });

        modelBuilder.Entity<ProofItem>(entity =>
        {
            entity.HasKey(e => e.ItemId).HasName("PRIMARY");

            entity.ToTable("PROOF_ITEM");

            entity.HasIndex(e => e.ProofRunId, "FK_PROOF_ITEM_PROOF_RUN");

            entity.Property(e => e.ItemId).HasColumnName("ITEM_ID");
            entity.Property(e => e.Correction)
                .HasColumnType("text")
                .HasColumnName("CORRECTION");
            entity.Property(e => e.IsDone).HasColumnName("IS_DONE");
            entity.Property(e => e.IsHallucinated).HasColumnName("IS_HALLUCINATED");
            entity.Property(e => e.IsSentToClient).HasColumnName("IS_SENT_TO_CLIENT");
            entity.Property(e => e.ItemIndex).HasColumnName("ITEM_INDEX");
            entity.Property(e => e.Problem)
                .HasColumnType("text")
                .HasColumnName("PROBLEM");
            entity.Property(e => e.ProofRunId).HasColumnName("PROOF_RUN_ID");
            entity.Property(e => e.Section)
                .HasColumnType("enum('mustFix','consistency','clientReview','coverPage')")
                .HasColumnName("SECTION");
            entity.Property(e => e.WhereLocation)
                .HasMaxLength(255)
                .HasColumnName("WHERE_LOCATION");

            entity.HasOne(d => d.ProofRun).WithMany(p => p.ProofItems)
                .HasForeignKey(d => d.ProofRunId)
                .HasConstraintName("FK_PROOF_ITEM_PROOF_RUN");
        });

        modelBuilder.Entity<ProofQueue>(entity =>
        {
            entity.HasKey(e => e.QueueId).HasName("PRIMARY");

            entity.ToTable("PROOF_QUEUE");

            entity.HasIndex(e => e.Filepath, "FILEPATH").IsUnique();

            entity.HasIndex(e => e.UserId, "USER_ID");

            entity.Property(e => e.QueueId).HasColumnName("QUEUE_ID");
            entity.Property(e => e.EndedAtUtc)
                .HasColumnType("datetime")
                .HasColumnName("ENDED_AT_UTC");
            entity.Property(e => e.FileSizeBytes).HasColumnName("FILE_SIZE_BYTES");
            entity.Property(e => e.Filepath)
                .HasMaxLength(500)
                .HasColumnName("FILEPATH");
            entity.Property(e => e.OriginalFilename)
                .HasMaxLength(500)
                .HasColumnName("ORIGINAL_FILENAME");
            entity.Property(e => e.ProcessingMode)
                .HasDefaultValueSql("'standard'")
                .HasColumnType("enum('standard','prepress','compare','initial')")
                .HasColumnName("PROCESSING_MODE");
            entity.Property(e => e.ProcessingPhase)
                .HasDefaultValueSql("'1'")
                .HasColumnName("PROCESSING_PHASE");
            entity.Property(e => e.QueuedAtUtc)
                .HasColumnType("datetime")
                .HasColumnName("QUEUED_AT_UTC");
            entity.Property(e => e.RunStatus)
                .HasDefaultValueSql("'Waiting'")
                .HasColumnType("enum('Completed','Waiting','Running','TimedOut','Failed')")
                .HasColumnName("RUN_STATUS");
            entity.Property(e => e.StartedAtUtc)
                .HasColumnType("datetime")
                .HasColumnName("STARTED_AT_UTC");
            entity.Property(e => e.UserId).HasColumnName("USER_ID");

            entity.HasOne(d => d.User).WithMany(p => p.ProofQueues)
                .HasForeignKey(d => d.UserId)
                .OnDelete(DeleteBehavior.ClientSetNull)
                .HasConstraintName("PROOF_QUEUE_ibfk_1");
        });

        modelBuilder.Entity<ProofRun>(entity =>
        {
            entity.HasKey(e => e.RunId).HasName("PRIMARY");

            entity.ToTable("PROOF_RUN");

            entity.HasIndex(e => e.SubmittingUserId, "FK_USER");

            entity.Property(e => e.RunId).HasColumnName("RUN_ID");
            entity.Property(e => e.ClientName)
                .HasColumnType("text")
                .HasColumnName("CLIENT_NAME");
            entity.Property(e => e.CreatedAtUtc)
                .HasMaxLength(6)
                .HasDefaultValueSql("CURRENT_TIMESTAMP(6)")
                .HasColumnName("CREATED_AT_UTC");
            entity.Property(e => e.FileSizeBytes).HasColumnName("FILE_SIZE_BYTES");
            entity.Property(e => e.InputTokens).HasColumnName("INPUT_TOKENS");
            entity.Property(e => e.JobNum).HasColumnName("JOB_NUM");
            entity.Property(e => e.OutputTokens).HasColumnName("OUTPUT_TOKENS");
            entity.Property(e => e.ProjectName)
                .HasColumnType("text")
                .HasColumnName("PROJECT_NAME");
            entity.Property(e => e.ProofNum).HasColumnName("PROOF_NUM");
            entity.Property(e => e.ProofType)
                .HasColumnType("enum('standard','prepress','compare','initial')")
                .HasColumnName("PROOF_TYPE");
            entity.Property(e => e.Status)
                .HasDefaultValueSql("'Pending'")
                .HasColumnType("enum('Pending','Processing','Completed','Failed')")
                .HasColumnName("STATUS");
            entity.Property(e => e.SubmittingUserId).HasColumnName("SUBMITTING_USER_ID");
            entity.Property(e => e.TimeElapsed)
                .HasPrecision(10, 2)
                .HasColumnName("TIME_ELAPSED");
            entity.Property(e => e.VerifiedTermsJson)
                .HasColumnType("json")
                .HasColumnName("VERIFIED_TERMS_JSON");

            entity.HasOne(d => d.SubmittingUser).WithMany(p => p.ProofRuns)
                .HasForeignKey(d => d.SubmittingUserId)
                .HasConstraintName("FK_USER");
        });

        modelBuilder.Entity<Test>(entity =>
        {
            entity.HasKey(e => e.JobId).HasName("PRIMARY");

            entity.ToTable("TEST");

            entity.Property(e => e.JobId)
                .ValueGeneratedNever()
                .HasColumnName("job_id");
            entity.Property(e => e.ClientName)
                .HasMaxLength(50)
                .HasColumnName("client_name");
            entity.Property(e => e.UserName)
                .HasMaxLength(50)
                .HasColumnName("user_name");
        });

        modelBuilder.Entity<UserSetting>(entity =>
        {
            entity.HasKey(e => e.UserId).HasName("PRIMARY");

            entity.ToTable("USER_SETTINGS");

            entity.Property(e => e.UserId)
                .ValueGeneratedNever()
                .HasColumnName("USER_ID");
            entity.Property(e => e.DefaultProofMode)
                .HasMaxLength(20)
                .HasDefaultValueSql("'standard'")
                .HasColumnName("DEFAULT_PROOF_MODE");
            entity.Property(e => e.HideOtherUsersProofs).HasColumnName("HIDE_OTHER_USERS_PROOFS");
            entity.Property(e => e.NotificationsEnabled)
                .IsRequired()
                .HasDefaultValueSql("'1'")
                .HasColumnName("NOTIFICATIONS_ENABLED");
            entity.Property(e => e.SoundEnabled)
                .IsRequired()
                .HasDefaultValueSql("'1'")
                .HasColumnName("SOUND_ENABLED");
            entity.Property(e => e.Theme)
                .HasMaxLength(25)
                .HasDefaultValueSql("'Dark'")
                .HasColumnName("THEME");
            entity.Property(e => e.TimezoneId)
                .HasMaxLength(64)
                .HasDefaultValueSql("'America/New_York'")
                .HasColumnName("TIMEZONE_ID");
            entity.Property(e => e.UpdatedAtUtc)
                .ValueGeneratedOnAddOrUpdate()
                .HasDefaultValueSql("CURRENT_TIMESTAMP")
                .HasColumnType("datetime")
                .HasColumnName("UPDATED_AT_UTC");

            entity.HasOne(d => d.User).WithOne(p => p.UserSetting)
                .HasForeignKey<UserSetting>(d => d.UserId)
                .HasConstraintName("FK_USER_SETTINGS_APP_USER");
        });

        OnModelCreatingPartial(modelBuilder);
    }

    partial void OnModelCreatingPartial(ModelBuilder modelBuilder);
}
