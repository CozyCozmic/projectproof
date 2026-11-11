using projectproof.Models;

namespace projectproof.Services;

public interface IProofRepository
{
    Task<ProofRecord> SaveAsync(ProofRecord record);
    Task<ProofRecord?> GetByIdAsync(Guid id);
    Task<IEnumerable<ProofRecord>> GetHistoryAsync(string? searchQuery, int limit = 25);
}