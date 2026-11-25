using Microsoft.AspNetCore.Hosting;
using projectproof.Helpers;
using projectproof.Endpoints;

namespace projectproof.Services;

public class UploadedProofStorage
{
    private readonly string _storage_directory;

    public UploadedProofStorage(IWebHostEnvironment envir)
    {
        _storage_directory = Path.Combine(envir.ContentRootPath, "App_Data", "UploadedProofs");
        Directory.CreateDirectory(_storage_directory);
    }

    public async Task<String> SaveAsync(
        IFormFile file,
        CancellationToken cancellationToken = default)
    {
        string storage_key = $"{Guid.NewGuid():N}.pdf";

        string full_path = Path.Combine(_storage_directory, storage_key);

        await using var output = new FileStream(
            full_path,
            FileMode.CreateNew,
            FileAccess.Write,
            FileShare.None,
            81920,
            useAsync: true
            );
        await file.CopyToAsync( output, cancellationToken );
        return storage_key;
    }

    public string get_full_path(string storage_key) { 
        if (Path.GetFileName(storage_key) != storage_key)
        {
            throw new ArgumentException("Invalid storage key.");
        }

        return Path.Combine(_storage_directory, storage_key);
    }
}
