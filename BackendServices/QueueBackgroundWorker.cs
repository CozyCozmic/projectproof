using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Models;
using projectproof.Services;

namespace projectproof.BackendServices;

public class QueueBackgroundWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<QueueBackgroundWorker> _logger;

    public QueueBackgroundWorker(
        IServiceScopeFactory scopeFactory,
        ILogger<QueueBackgroundWorker> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(
        CancellationToken cancellationToken)
    {
        _logger.LogInformation("Proof queue worker started.");

        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                bool job_found = await ProcessNextJobAsync(cancellationToken);

                if (!job_found)
                {
                    await Task.Delay(
                        TimeSpan.FromSeconds(2),
                        cancellationToken);
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) {
                    break;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Unexpected error in proof queue worker");

                await Task.Delay(TimeSpan.FromSeconds(5),  cancellationToken);
            }
        }
        _logger.LogInformation("Proof queue worker stopped.");
    }
    
    private async Task<bool> ProcessNextJobAsync(CancellationToken cancellationToken)
    {
        //dependency scope injection
        await using var scope = _scopeFactory.CreateAsyncScope();

        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var storage = scope.ServiceProvider.GetRequiredService<UploadedProofStorage>();
        var processor = scope.ServiceProvider.GetRequiredService<ProofProcessor>();

        //search for oldest currently waiting job in the database (ordered by time of creation, and then by id)
        var queue_entry = await db.ProofQueues.Where(q => q.RunStatus == "Waiting").OrderBy(q => q.QueuedAtUtc).ThenBy(q => q.QueueId).FirstOrDefaultAsync(cancellationToken);

        //if theres no waiting jobs
        if (queue_entry == null) { return false; }

        //claim oldest job to process
        queue_entry.RunStatus = "Running";
        queue_entry.StartedAtUtc = DateTime.UtcNow;

        await db.SaveChangesAsync(cancellationToken);

        //log
        _logger.LogInformation($"Starting job {queue_entry.QueueId} for file {queue_entry.OriginalFilename}");

        try
        {
            string pdf_path = storage.get_full_path(queue_entry.Filepath);

            if (!File.Exists(pdf_path))
            {
                throw new FileNotFoundException("Queued PDF could not be found.", pdf_path);
            }

            //convert to byte array in mem
            byte[] pdfBytes = await File.ReadAllBytesAsync(pdf_path, cancellationToken);

            _logger.LogInformation($"Loaded PDF for queue job {queue_entry.QueueId}");

            //process through clod
            var result = await processor.ProcessAsync(
                pdfBytes,
                queue_entry.OriginalFilename,
                queue_entry.ProcessingPhase,
                cancellationToken);

            _logger.LogInformation($"Proof processing finished for queued job {queue_entry.QueueId}\n\tElapsed Time: {result.time_elapsed_ms}ms.\n\tInput tokens: {result.input_tokens}\n\tOutput tokens: {result.output_tokens}");

            //wip save 2 db

            var proof_data = result.result;

            var proof_run = new ProofRun
            {
                SubmittingUserId = queue_entry.UserId,
                JobNum = int.TryParse(proof_data.job, out var job_num) ? job_num : null,
                ClientName = proof_data.client,
                ProjectName = proof_data.project,
                ProofNum = int.TryParse(proof_data.proof, out var proof_num) ? proof_num : null,
                //default for now...
                ProofType = "standard",
                Status = "Completed",
                TimeElapsed = result.time_elapsed_ms,
                InputTokens = (int)result.input_tokens,
                OutputTokens = (int)result.output_tokens,
                CreatedAtUtc = DateTime.UtcNow
            };

            AddReviewItems(proof_run, "mustFix", proof_data.mustFix);
            AddReviewItems(proof_run, "consistency", proof_data.consistency);

            AddTextItems(proof_run, "clientReview", proof_data.clientReview);
            AddTextItems(proof_run, "coverPage", proof_data.coverPage);

            //add it all to db
            db.ProofRuns.Add(proof_run);

            //mark completed
            queue_entry.RunStatus = "Completed";
            queue_entry.EndedAtUtc = DateTime.UtcNow;

            await db.SaveChangesAsync(cancellationToken);

            _logger.LogInformation($"Successfully saved ProofRun {proof_run.RunId} for queued job {queue_entry.QueueId}");

        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            //blow up
            throw;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to process queued job {QueueId}", queue_entry.QueueId);

            //mark as failed
            try
            {
                db.ChangeTracker.Clear();

                var failed_entry = await db.ProofQueues.FirstOrDefaultAsync(q => q.QueueId == queue_entry.QueueId);
                if (failed_entry != null)
                {
                    queue_entry.RunStatus = "Failed";
                    queue_entry.EndedAtUtc = DateTime.UtcNow;

                    await db.SaveChangesAsync(cancellationToken);
                }
            }
            catch (Exception status_exception)
            {
                _logger.LogError(status_exception, $"Could not update failed status for queued job {queue_entry.QueueId}");
            }
        }
        return true;
    }

    //helper method for proofitems table
    //for mustfix and consistency
    private static void AddReviewItems(
        ProofRun proof_run,
        string section,
        List<ReviewItem> items)
    {
        for (int i = 0; i < items.Count; i++)
        {
            var item = items[i];

            proof_run.ProofItems.Add(new ProofItem
            {
                Section = section,
                ItemIndex = i,
                WhereLocation = item.where,
                Problem = item.problem,
                Correction = item.correction,
                IsDone = false,
                IsHallucinated = false,
                IsSentToClient = false
            });
        }
    }
    //for client review and coverpage
    private static void AddTextItems(
        ProofRun proof_run,
        string section,
        List<string> items)
    {
        for (int i = 0; i < items.Count; i++)
        {
            var item = items[i];

            proof_run.ProofItems.Add(new ProofItem
            {
                Section = section,
                ItemIndex = i,
                Problem = items[i],
                IsDone = false,
                IsHallucinated = false,
                IsSentToClient = false
            });
        }
    }
}