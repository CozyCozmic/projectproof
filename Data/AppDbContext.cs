using System;
using System.Collections.Generic;
using Microsoft.EntityFrameworkCore;
using Microting.EntityFrameworkCore.MySql.Scaffolding.Internal;
using projectproof.Models;

namespace projectproof.Data;

/// <summary>
/// Entity Framework Core database context mapped strictly to the 'menuchecker' MySQL schema.
/// </summary>
public partial class AppDbContext : DbContext
{
    public AppDbContext()
    {
    }

    public AppDbContext(DbContextOptions<AppDbContext> options)
        : base(options)
    {
    }

    // =========================================================================
    // DBSETS (Mapped 1:1 to UPPERCASE_UNDERSCORE tables in menuchecker)
    // =========================================================================

    /// <summary>Global application and AI pipeline settings (APP_SETTINGS).</summary>
    public virtual DbSet<AppSetting> AppSettings { get; set; }

    /// <summary>Registered Proof Desk users and Admin role flags (APP_USER).</summary>
    public virtual DbSet<AppUser> AppUsers { get; set; }

    /// <summary>Release notes and update history entries (CHANGELOG).</summary>
    public virtual DbSet<ChangelogEntry> ChangelogEntries { get; set; }

    /// <summary>Individual menu issues, corrections, and review flags per run (PROOF_ITEM).</summary>
    public virtual DbSet<ProofItem> ProofItems { get; set; }

    /// <summary>Background PDF processing queue entries (PROOF_QUEUE).</summary>
    public virtual DbSet<ProofQueue> ProofQueues { get; set; }

    /// <summary>Completed or active menu proof run metadata and token metrics (PROOF_RUN).</summary>
    public virtual DbSet<ProofRun> ProofRuns { get; set; }

    /// <summary>Legacy/diagnostic test table (TEST).</summary>
    public virtual DbSet<Test> Tests { get; set; }

    // =========================================================================
    // CONNECTION FALLBACK
    // =========================================================================
    protected override void OnConfiguring(DbContextOptionsBuilder optionsBuilder)
        => optionsBuilder.UseMySql(
            "name=ConnectionStrings:DefaultConnection",
            Microsoft.EntityFrameworkCore.ServerVersion.Parse("8.0.46-mysql"));

    // =========================================================================
    // FLUENT API SCHEMA & COLUMN MAPPINGS
    // =========================================================================
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        // Match existing menuchecker schema character set and collation
        modelBuilder
            .UseCollation("utf8mb4_0900_ai_ci")
            .HasCharSet("utf8mb4");

        // ---------------------------------------------------------------------
        // 1. APP_SETTINGS (Keyless single-row global configuration table)
        // ---------------------------------------------------------------------
        modelBuilder.Entity<AppSetting>(entity =>
        {
            entity
                .HasNoKey()
                .ToTable("APP_SETTINGS");

            entity.Property(e => e.ApiEndpoint)
                .HasMaxLength(50)
                .HasColumnName("API_ENDPOINT");
            entity.Property(e => e.AutocheckClient).HasColumnName("AUTOCHECK_CLIENT");
            entity.Property(e => e.BatchPdf).HasColumnName("BATCH_PDF");
            entity.Property(e => e.ClaudeModel)
                .HasMaxLength(25)
                .HasColumnName("CLAUDE_MODEL");
            entity.Property(e => e.EngineMode)
                .HasMaxLength(35)
                .HasColumnName("ENGINE_MODE");
            entity.Property(e => e.MaxToken).HasColumnName("MAX_TOKEN");
            entity.Property(e => e.RawJson).HasColumnName("RAW_JSON");
        });

        // ---------------------------------------------------------------------
        // 2. APP_USER (Team accounts & permissions)
        // ---------------------------------------------------------------------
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
            entity.Property(e => e.IsAdmin).HasColumnName("IS_ADMIN");
        });

        // ---------------------------------------------------------------------
        // 3. CHANGELOG (System-wide release notes & update history)
        // ---------------------------------------------------------------------
        modelBuilder.Entity<ChangelogEntry>(entity =>
        {
            entity.HasKey(e => e.ChangelogId).HasName("PRIMARY");

            entity.ToTable("CHANGELOG");

            entity.Property(e => e.ChangelogId).HasColumnName("CHANGELOG_ID");
            entity.Property(e => e.VersionTag)
                .HasMaxLength(25)
                .HasColumnName("VERSION_TAG");
            entity.Property(e => e.Title)
                .HasMaxLength(120)
                .HasColumnName("TITLE");
            entity.Property(e => e.Category)
                .HasDefaultValueSql("'Feature'")
                .HasColumnType("enum('Feature','Improvement','Bug Fix','Infrastructure')")
                .HasColumnName("CATEGORY");
            entity.Property(e => e.SummaryNotes)
                .HasColumnType("text")
                .HasColumnName("SUMMARY_NOTES");
            entity.Property(e => e.CreatedBy)
                .HasMaxLength(50)
                .HasColumnName("CREATED_BY");
            entity.Property(e => e.CreatedAtUtc)
                .HasColumnType("datetime")
                .HasDefaultValueSql("CURRENT_TIMESTAMP")
                .HasColumnName("CREATED_AT_UTC");
        });

        // ---------------------------------------------------------------------
        // 4. PROOF_ITEM (Line-item corrections & checklist states per proof run)
        // ---------------------------------------------------------------------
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

        // ---------------------------------------------------------------------
        // 5. PROOF_QUEUE (Background worker PDF queue & status tracking)
        // ---------------------------------------------------------------------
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
            entity.Property(e => e.Filepath)
                .HasMaxLength(150)
                .HasColumnName("FILEPATH");
            entity.Property(e => e.OriginalFilename)
                .HasMaxLength(256)
                .HasColumnName("ORIGINAL_FILENAME");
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

        // ---------------------------------------------------------------------
        // 6. PROOF_RUN (Top-level proof runs, job metadata & token counts)
        // ---------------------------------------------------------------------
        modelBuilder.Entity<ProofRun>(entity =>
        {
            entity.HasKey(e => e.RunId).HasName("PRIMARY");

            entity.ToTable("PROOF_RUN");

            entity.HasIndex(e => e.SubmittingUserId, "FK_USER");

            entity.Property(e => e.RunId).HasColumnName("RUN_ID");
            entity.Property(e => e.ClientName)
                .HasMaxLength(50)
                .HasColumnName("CLIENT_NAME");
            entity.Property(e => e.CreatedAtUtc)
                .HasMaxLength(6)
                .HasDefaultValueSql("CURRENT_TIMESTAMP(6)")
                .HasColumnName("CREATED_AT_UTC");
            entity.Property(e => e.InputTokens).HasColumnName("INPUT_TOKENS");
            entity.Property(e => e.JobNum).HasColumnName("JOB_NUM");
            entity.Property(e => e.OutputTokens).HasColumnName("OUTPUT_TOKENS");
            entity.Property(e => e.ProjectName)
                .HasMaxLength(50)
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

        // ---------------------------------------------------------------------
        // 7. TEST (Legacy/diagnostic test table)
        // ---------------------------------------------------------------------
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

        OnModelCreatingPartial(modelBuilder);
    }

    partial void OnModelCreatingPartial(ModelBuilder modelBuilder);
}