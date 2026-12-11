// PURPOSE: Claims proof jobs, runs ProofProcessor, and cleans up uploads after saving results.
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using projectproof.Data;
using projectproof.Hubs;
using projectproof.Models;
using projectproof.Helpers;
using projectproof.Endpoints;

namespace projectproof.Services;

public class QueueBackgroundWorker : BackgroundService
{
    internal static readonly TimeSpan JobTimeout = TimeSpan.FromMinutes(15);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IHubContext<ProofSyncHub> _hubContext;
    private readonly ILogger<QueueBackgroundWorker> _logger;

    public QueueBackgroundWorker(
        IServiceScopeFactory scopeFactory,
        IHubContext<ProofSyncHub> hubContext,
        ILogger<QueueBackgroundWorker> logger)
    {
        _scopeFactory = scopeFactory;
        _hubContext = hubContext;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken cancellationToken)
    {
        _logger.LogInformation("Proof queue worker started.");

        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                bool jobFound = await ProcessNextJobAsync(cancellationToken);

                if (!jobFound)
                {
                    await Task.Delay(TimeSpan.FromSeconds(2), cancellationToken);
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Unexpected error in proof queue worker");
                await Task.Delay(TimeSpan.FromSeconds(5), cancellationToken);
            }
        }

        _logger.LogInformation("Proof queue worker stopped.");
    }

    private async Task<bool> ProcessNextJobAsync(CancellationToken cancellationToken)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();

        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var storage = scope.ServiceProvider.GetRequiredService<UploadedProofStorage>();
        var processor = scope.ServiceProvider.GetRequiredService<ProofProcessor>();

        var queueEntry = await db.ProofQueues
            .AsNoTracking()
            .Where(q => q.RunStatus == "Waiting")
            .OrderBy(q => q.QueuedAtUtc)
            .ThenBy(q => q.QueueId)
            .FirstOrDefaultAsync(cancellationToken);

        if (queueEntry == null) return false;

        // MySQL stores StartedAtUtc to the second. Match that precision when identifying this attempt.
        var startedAt = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds()).UtcDateTime;
        var job = db.ProofQueues.Where(q => q.QueueId == queueEntry.QueueId);
        var claimed = await job.Where(q => q.RunStatus == "Waiting")
            .ExecuteUpdateAsync(update => update
                .SetProperty(q => q.RunStatus, "Running")
                .SetProperty(q => q.StartedAtUtc, startedAt), cancellationToken);
        if (claimed == 0) return true;

        var attempt = job.Where(q => q.RunStatus == "Running" && q.StartedAtUtc == startedAt);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(JobTimeout);

        try
        {
            var fileName = queueEntry.OriginalFilename ?? $"Queue Job #{queueEntry.QueueId}";
            await _hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                queueId = queueEntry.QueueId,
                id = $"db-q-{queueEntry.QueueId}",
                status = "analyzing",
                stageLabel = "Running"
            }, deadline.Token);
            _logger.LogInformation("Starting job {QueueId} for file {File}", queueEntry.QueueId, fileName);

            if (string.IsNullOrWhiteSpace(queueEntry.Filepath))
                throw new FileNotFoundException("The queue job has no PDF path.");
            string pdfPath = storage.get_full_path(queueEntry.Filepath);

            if (!File.Exists(pdfPath))
            {
                throw new FileNotFoundException("Queued PDF could not be found on disk.", pdfPath);
            }

            byte[] pdfBytes = await File.ReadAllBytesAsync(pdfPath, deadline.Token);
            long resolvedBytes = queueEntry.FileSizeBytes is > 0
                ? queueEntry.FileSizeBytes.Value
                : pdfBytes.LongLength;

            var result = await processor.ProcessAsync(
                pdfBytes,
                fileName,
                queueEntry.ProcessingPhase,
                queueEntry.ProcessingMode,
                deadline.Token
                );

            var proofData = result.result;
            string clientName = string.IsNullOrWhiteSpace(proofData.client) ? "Unknown Client" : proofData.client;
            string projectName = string.IsNullOrWhiteSpace(proofData.project) ? fileName : proofData.project;

            var mustFixItems = proofData.mustFix ?? [];
            var consistencyItems = proofData.consistency ?? [];
            var clientReviewItems = proofData.clientReview ?? [];
            var coverPageItems = proofData.coverPage ?? [];

            string verifiedTermsJson = JsonSerializer.Serialize(new
            {
                checkedSummary = proofData.Checked ?? "",
                whyMap = new
                {
                    mustFix = mustFixItems.Select(m => m.why ?? "").ToList(),
                    consistency = consistencyItems.Select(c => c.why ?? "").ToList()
                },
                modelTelemetry = new
                {
                    provider = result.provider,
                    modelId = result.model_id,
                    inputCostPerMillion = result.input_cost_per_million,
                    outputCostPerMillion = result.output_cost_per_million
                }
            });

            var proofRun = new ProofRun
            {
                SubmittingUserId = queueEntry.UserId,
                JobNum = int.TryParse(proofData.job, out var jobNum) ? jobNum : null,
                ClientName = clientName.Length <= 50 ? clientName : clientName[..50],
                ProjectName = projectName.Length <= 50 ? projectName : projectName[..50],
                ProofNum = int.TryParse(proofData.proof, out var proofNum) ? proofNum : 1,
                ProofType = queueEntry.ProcessingMode is "prepress" or "initial" or "compare"
                    ? queueEntry.ProcessingMode
                    : "standard",
                Status = "Completed",
                TimeElapsed = Math.Round((decimal)result.time_elapsed_ms, 2),
                InputTokens = (int)result.input_tokens,
                OutputTokens = (int)result.output_tokens,
                FileSizeBytes = resolvedBytes,
                VerifiedTermsJson = verifiedTermsJson,
                CreatedAtUtc = DateTime.UtcNow
            };

            AddReviewItems(proofRun, "mustFix", mustFixItems);
            AddReviewItems(proofRun, "consistency", consistencyItems);
            AddTextItems(proofRun, "clientReview", clientReviewItems);
            AddTextItems(proofRun, "coverPage", coverPageItems);

            // The attempt must still own the job before it can insert a proof. A retry and
            // completion compete for the same queue row, and the proof and status commit together.
            await using (var transaction = await db.Database.BeginTransactionAsync(deadline.Token))
            {
                var completedAt = DateTime.UtcNow;
                var changed = await attempt.ExecuteUpdateAsync(update => update
                    .SetProperty(q => q.RunStatus, "Completed")
                    .SetProperty(q => q.EndedAtUtc, completedAt), deadline.Token);
                if (changed == 0) return true;
                db.ProofRuns.Add(proofRun);
                await db.SaveChangesAsync(deadline.Token);
                await transaction.CommitAsync(deadline.Token);
            }

            // Failed or superseded attempts must leave the upload available for retry.
            try
            {
                File.Delete(pdfPath);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                _logger.LogWarning(ex, "Could not delete the temporary PDF for completed queue job {QueueId}", queueEntry.QueueId);
            }

            _logger.LogInformation("Successfully saved ProofRun {RunId} for queued job {QueueId}", proofRun.RunId, queueEntry.QueueId);

            await _hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                queueId = queueEntry.QueueId,
                id = $"db-q-{queueEntry.QueueId}",
                status = "completed",
                stageLabel = "Completed",
                mode = proofRun.ProofType,
                proofId = proofRun.RunId.ToString()
            }, cancellationToken);

            await _hubContext.Clients.All.SendAsync("ProofCompleted", new
            {
                proofId = proofRun.RunId.ToString(),
                mode = proofRun.ProofType,
                jobNumber = proofRun.JobNum?.ToString(),
                clientName = proofRun.ClientName,
                projectName = proofRun.ProjectName,
                fileSizeMb = resolvedBytes > 0 ? (resolvedBytes / 1024.0 / 1024.0).ToString("0.00") : null
            }, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            var status = deadline.IsCancellationRequested ? "TimedOut" : "Failed";
            _logger.LogError(ex, "Queue job {QueueId} ended with status {Status}", queueEntry.QueueId, status);

            try
            {
                var endedAt = DateTime.UtcNow;
                var changed = await attempt.ExecuteUpdateAsync(update => update
                    .SetProperty(q => q.RunStatus, status)
                    .SetProperty(q => q.EndedAtUtc, endedAt), cancellationToken);
                if (changed == 0) return true;

                await _hubContext.Clients.All.SendAsync("QueueUpdated", new
                {
                    queueId = queueEntry.QueueId,
                    id = $"db-q-{queueEntry.QueueId}",
                    status = "failed",
                    stageLabel = status
                }, cancellationToken);
            }
            catch (Exception statusEx)
            {
                _logger.LogError(statusEx, "Could not update failed status for queued job {QueueId}", queueEntry.QueueId);
            }
        }
        return true;
    }

    private static void AddReviewItems(ProofRun proofRun, string section, List<ReviewItem> items)
    {
        for (int i = 0; i < items.Count; i++)
        {
            var item = items[i];
            proofRun.ProofItems.Add(new ProofItem
            {
                Section = section,
                ItemIndex = i,
                WhereLocation = item.where?.Length > 255 ? item.where[..255] : item.where,
                Problem = item.problem,
                Correction = item.correction,
                IsDone = false,
                IsHallucinated = false,
                IsSentToClient = item.confirm
            });
        }
    }

    private static void AddTextItems(ProofRun proofRun, string section, List<string> items)
    {
        for (int i = 0; i < items.Count; i++)
        {
            proofRun.ProofItems.Add(new ProofItem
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
