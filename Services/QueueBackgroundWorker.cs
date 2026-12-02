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
            .Where(q => q.RunStatus == "Waiting")
            .OrderBy(q => q.QueuedAtUtc)
            .ThenBy(q => q.QueueId)
            .FirstOrDefaultAsync(cancellationToken);

        if (queueEntry == null) return false;

        queueEntry.RunStatus = "Running";
        queueEntry.StartedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(cancellationToken);

        await _hubContext.Clients.All.SendAsync("QueueUpdated", new
        {
            queueId = queueEntry.QueueId,
            id = $"db-q-{queueEntry.QueueId}",
            status = "analyzing",
            stageLabel = "Running"
        }, cancellationToken);

        _logger.LogInformation("Starting job {QueueId} for file {File}", queueEntry.QueueId, queueEntry.OriginalFilename);

        string pdfPath = "";
        try
        {
            if (queueEntry.Filepath != null)
            {
                pdfPath = storage.get_full_path(queueEntry.Filepath);
            }

            if (!File.Exists(pdfPath))
            {
                throw new FileNotFoundException("Queued PDF could not be found on disk.", pdfPath);
            }

            byte[] pdfBytes = await File.ReadAllBytesAsync(pdfPath, cancellationToken);
            long resolvedBytes = queueEntry.FileSizeBytes is > 0
                ? queueEntry.FileSizeBytes.Value
                : pdfBytes.LongLength;

            var result = await processor.ProcessAsync(
                pdfBytes,
                queueEntry.OriginalFilename,
                queueEntry.ProcessingPhase,
                cancellationToken);

            var proofData = result.result;
            string clientName = string.IsNullOrWhiteSpace(proofData.client) ? "Unknown Client" : proofData.client;
            string projectName = string.IsNullOrWhiteSpace(proofData.project) ? queueEntry.OriginalFilename : proofData.project;

            string verifiedTermsJson = JsonSerializer.Serialize(new
            {
                checkedSummary = proofData.Checked ?? "",
                whyMap = new
                {
                    mustFix = proofData.mustFix.Select(m => m.why ?? "").ToList(),
                    consistency = proofData.consistency.Select(c => c.why ?? "").ToList()
                }
            });

            var proofRun = new ProofRun
            {
                SubmittingUserId = queueEntry.UserId,
                JobNum = int.TryParse(proofData.job, out var jobNum) ? jobNum : null,
                ClientName = clientName.Length <= 50 ? clientName : clientName[..50],
                ProjectName = projectName.Length <= 50 ? projectName : projectName[..50],
                ProofNum = int.TryParse(proofData.proof, out var proofNum) ? proofNum : 1,
                ProofType = "standard",
                Status = "Completed",
                TimeElapsed = Math.Round((decimal)result.time_elapsed_ms, 2),
                InputTokens = (int)result.input_tokens,
                OutputTokens = (int)result.output_tokens,
                FileSizeBytes = resolvedBytes,
                VerifiedTermsJson = verifiedTermsJson,
                CreatedAtUtc = DateTime.UtcNow
            };

            AddReviewItems(proofRun, "mustFix", proofData.mustFix);
            AddReviewItems(proofRun, "consistency", proofData.consistency);
            AddTextItems(proofRun, "clientReview", proofData.clientReview);
            AddTextItems(proofRun, "coverPage", proofData.coverPage);

            db.ProofRuns.Add(proofRun);

            queueEntry.RunStatus = "Completed";
            queueEntry.EndedAtUtc = DateTime.UtcNow;

            await db.SaveChangesAsync(cancellationToken);
            _logger.LogInformation("Successfully saved ProofRun {RunId} for queued job {QueueId}", proofRun.RunId, queueEntry.QueueId);

            await _hubContext.Clients.All.SendAsync("QueueUpdated", new
            {
                queueId = queueEntry.QueueId,
                id = $"db-q-{queueEntry.QueueId}",
                status = "completed",
                stageLabel = "Completed",
                proofId = proofRun.RunId.ToString()
            }, cancellationToken);

            await _hubContext.Clients.All.SendAsync("ProofCompleted", new
            {
                proofId = proofRun.RunId.ToString(),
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
            _logger.LogError(ex, "Failed to process queued job {QueueId}", queueEntry.QueueId);

            try
            {
                db.ChangeTracker.Clear();
                var failedEntry = await db.ProofQueues.FirstOrDefaultAsync(q => q.QueueId == queueEntry.QueueId);
                if (failedEntry != null)
                {
                    failedEntry.RunStatus = "Failed";
                    failedEntry.EndedAtUtc = DateTime.UtcNow;
                    await db.SaveChangesAsync(cancellationToken);
                }

                await _hubContext.Clients.All.SendAsync("QueueUpdated", new
                {
                    queueId = queueEntry.QueueId,
                    id = $"db-q-{queueEntry.QueueId}",
                    status = "failed",
                    stageLabel = "Failed"
                }, cancellationToken);
            }
            catch (Exception statusEx)
            {
                _logger.LogError(statusEx, "Could not update failed status for queued job {QueueId}", queueEntry.QueueId);
            }
        }
        finally 
        {
            Console.Write(pdfPath);
            //delete temporary pdf from storage if a proof run is completed
            if (
                File.Exists(pdfPath)) { File.Delete(pdfPath); }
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
