namespace Yunle.Auth;

public interface IAuthSessionStorage
{
    Task<PersistedAuthSession?> LoadSessionAsync(string storageNamespace, CancellationToken cancellationToken = default);
    Task SaveSessionAsync(PersistedAuthSession session, CancellationToken cancellationToken = default);
    Task DeleteSessionAsync(string storageNamespace, CancellationToken cancellationToken = default);

    Task<PersistedPendingFlow?> LoadPendingFlowAsync(string storageNamespace, CancellationToken cancellationToken = default);
    Task SavePendingFlowAsync(PersistedPendingFlow flow, CancellationToken cancellationToken = default);
    Task DeletePendingFlowAsync(string storageNamespace, CancellationToken cancellationToken = default);
}
