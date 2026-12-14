using System.Diagnostics;
using Yunle.Auth;

namespace Yunle.Auth.WinUI;

/// <summary>
/// Launches the system default browser for OAuth2 PKCE authorization and awaits
/// the protocol-activated callback URI forwarded from the single-instance WinUI host.
/// </summary>
public sealed class WinUiProtocolAuthBroker
{
    private readonly Lock _lock = new();
    private TaskCompletionSource<Uri>? _pendingWaiter;

    public async Task<Uri> AuthenticateAsync(
        Uri authorizationUri,
        TimeSpan? timeout = null,
        CancellationToken cancellationToken = default)
    {
        var tcs = new TaskCompletionSource<Uri>(TaskCreationOptions.RunContinuationsAsynchronously);

        lock (_lock)
        {
            _pendingWaiter?.TrySetCanceled();
            _pendingWaiter = tcs;
        }

        try
        {
            var startInfo = new ProcessStartInfo(authorizationUri.AbsoluteUri)
            {
                UseShellExecute = true,
            };
            Process.Start(startInfo);

            using var timeoutCts = timeout.HasValue
                ? new CancellationTokenSource(timeout.Value)
                : new CancellationTokenSource(TimeSpan.FromMinutes(10));
            using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, timeoutCts.Token);

            await using var registration = linkedCts.Token.Register(() =>
            {
                tcs.TrySetCanceled(linkedCts.Token);
            });

            return await tcs.Task.ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new YunleAuthException(YunleAuthErrorCode.FlowExpired, "浏览器登录超时，请重试");
        }
        catch (OperationCanceledException)
        {
            throw new YunleAuthException(YunleAuthErrorCode.Canceled, "登录已取消");
        }
        finally
        {
            lock (_lock)
            {
                if (ReferenceEquals(_pendingWaiter, tcs))
                    _pendingWaiter = null;
            }
        }
    }

    public bool TryDeliverActivationUri(Uri callbackUri)
    {
        TaskCompletionSource<Uri>? waiter;
        lock (_lock)
        {
            waiter = _pendingWaiter;
        }

        return waiter is not null && waiter.TrySetResult(callbackUri);
    }

    public void CancelPending()
    {
        lock (_lock)
        {
            _pendingWaiter?.TrySetCanceled();
            _pendingWaiter = null;
        }
    }
}
