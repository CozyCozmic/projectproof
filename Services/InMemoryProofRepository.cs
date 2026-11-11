using System.Collections.Concurrent;
using projectproof.Models;

namespace projectproof.Services;

public class InMemoryProofRepository : IProofRepository
{
    private readonly ConcurrentDictionary<Guid, ProofRecord> _store = new();

    public Task<ProofRecord> SaveAsync(ProofRecord record)
    {
        _store[record.Id] = record;
        return Task.FromResult(record);
    }

    public Task<ProofRecord?> GetByIdAsync(Guid id)
    {
        _store.TryGetValue(id, out var record);
        return Task.FromResult(record);
    }

    public Task<IEnumerable<ProofRecord>> GetHistoryAsync(string? searchQuery, int limit = 25)
    {
        var query = _store.Values.AsQueryable();

        if (!string.IsNullOrWhiteSpace(searchQuery))
        {
            var q = searchQuery.Trim().ToLowerInvariant();
            query = query.Where(p =>
                p.JobNumber.ToLowerInvariant().Contains(q) ||
                p.ClientName.ToLowerInvariant().Contains(q) ||
                p.ProjectName.ToLowerInvariant().Contains(q));
        }

        var results = query
            .OrderByDescending(p => p.CreatedAtUtc)
            .Take(limit)
            .AsEnumerable();

        return Task.FromResult(results);
    }
}