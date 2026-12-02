// exists for the sole purpose of occasionally culling temp pdf files that are a day or older that werent deleted (i.e. if a run is halted or the machine breaks)

namespace projectproof.Services
{
    public class TemporaryStorageCleaner : BackgroundService
    {
        private readonly ILogger<TemporaryStorageCleaner> _logger;
        private readonly string _storage_directory;
      

        public TemporaryStorageCleaner (
            ILogger<TemporaryStorageCleaner> logger,
            IWebHostEnvironment envir)
        {
            _storage_directory = Path.Combine(envir.ContentRootPath, "App_Data", "UploadedProofs");
            _logger = logger;
        }

        protected override async Task ExecuteAsync(CancellationToken cancellationToken)
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                try
                {
                    _logger.LogInformation("Starting daily temporary file cleanup.");
                    CleanupOldFiles();
                    _logger.LogInformation("Daily temporary file cleanup completed.");
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Temporary file cleanup failed");
                }

                await Task.Delay(
                    TimeSpan.FromHours(24),
                    cancellationToken
                    );
            }
        }

        private void CleanupOldFiles() {
            var tempRoot = _storage_directory.ToString();

            if (string.IsNullOrWhiteSpace(tempRoot))
            {
                return;
            }

            // set the old file cutoff to created/used 1 day ago (-1 day)
            var cutoff = DateTime.UtcNow.AddDays(-1);

            foreach (var file in Directory.EnumerateFiles(tempRoot))
            {
                var lastUsed = File.GetLastWriteTimeUtc(file);

                if (lastUsed < cutoff) 
                {
                    File.Delete(file);
                    _logger.LogInformation($"Temporary file deleted: {file}");
                }
            }
        }
    }
}
