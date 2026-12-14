using System.Collections.Concurrent;

namespace Yunle.Auth;

public sealed class InMemoryAuthSessionStorage : IAuthSessionStorage
{
    private readonly ConcurrentDictionary<string, PersistedAuthSession> _sessions = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, PersistedPendingFlow> _pendingFlows = new(StringComparer.Ordinal);

    public Task<PersistedAuthSession?> LoadSessionAsync(string storageNamespace, CancellationToken cancellationToken = default)
    {
        _sessions.TryGetValue(storageNamespace, out var session);
        return Task.FromResult(session);
    }

    public Task SaveSessionAsync(PersistedAuthSession session, CancellationToken cancellationToken = default)
    {
        _sessions[session.Namespace] = session;
        return Task.CompletedTask;
    }

    public Task DeleteSessionAsync(string storageNamespace, CancellationToken cancellationToken = default)
    {
        _sessions.TryRemove(storageNamespace, out _);
        return Task.CompletedTask;
    }

    public Task<PersistedPendingFlow?> LoadPendingFlowAsync(string storageNamespace, CancellationToken cancellationToken = default)
    {
        _pendingFlows.TryGetValue(storageNamespace, out var flow);
        return Task.FromResult(flow);
    }

    public Task SavePendingFlowAsync(PersistedPendingFlow flow, CancellationToken cancellationToken = default)
    {
        _pendingFlows[flow.Namespace] = flow;
        return Task.CompletedTask;
    }

    public Task DeletePendingFlowAsync(string storageNamespace, CancellationToken cancellationToken = default)
    {
        _pendingFlows.TryRemove(storageNamespace, out _);
        return Task.CompletedTask;
    }
}
