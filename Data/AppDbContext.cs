using Microsoft.EntityFrameworkCore;
using projectproof.Models;

namespace projectproof.Data;

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) {}

    public DbSet<ProofRecord> Proofs => Set<ProofRecord>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        // Fast lookups for search and chronological sorting
        modelBuilder.Entity<ProofRecord>()
            .HasIndex(p => p.JobNumber);

        modelBuilder.Entity<ProofRecord>()
            .HasIndex(p => p.CreatedAtUtc);
    }
}