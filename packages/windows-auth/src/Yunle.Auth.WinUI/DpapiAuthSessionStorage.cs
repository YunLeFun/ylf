using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Yunle.Auth;

namespace Yunle.Auth.WinUI;

/// <summary>
/// Device-local credential storage using Windows CurrentUser DPAPI under %LOCALAPPDATA%.
/// Avoids Windows Credential Locker (PasswordVault) roaming so rotated refresh tokens
/// cannot be replayed across devices.
/// </summary>
public sealed class DpapiAuthSessionStorage : IAuthSessionStorage
{
    private static readonly byte[] SessionEntropy = "YunLeFun.Auth.Session.v1"u8.ToArray();
    private static readonly byte[] PendingEntropy = "YunLeFun.Auth.Pending.v1"u8.ToArray();

    private readonly string _rootDirectory;
    private readonly SemaphoreSlim _ioLock = new(1, 1);

    public DpapiAuthSessionStorage(string? rootDirectory = null)
    {
        var baseDir = rootDirectory
            ?? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "YunLeFun",
                "Auth");
        _rootDirectory = baseDir;
    }

    public Task<PersistedAuthSession?> LoadSessionAsync(string storageNamespace, CancellationToken cancellationToken = default) =>
        ReadEncryptedJsonAsync<PersistedAuthSession>(GetSessionPath(storageNamespace), SessionEntropy, cancellationToken);

    public Task SaveSessionAsync(PersistedAuthSession session, CancellationToken cancellationToken = default) =>
        WriteEncryptedJsonAtomicAsync(GetSessionPath(session.Namespace), session, SessionEntropy, cancellationToken);

    public Task DeleteSessionAsync(string storageNamespace, CancellationToken cancellationToken = default) =>
        DeleteFileAsync(GetSessionPath(storageNamespace), cancellationToken);

    public Task<PersistedPendingFlow?> LoadPendingFlowAsync(string storageNamespace, CancellationToken cancellationToken = default) =>
        ReadEncryptedJsonAsync<PersistedPendingFlow>(GetPendingPath(storageNamespace), PendingEntropy, cancellationToken);

    public Task SavePendingFlowAsync(PersistedPendingFlow flow, CancellationToken cancellationToken = default) =>
        WriteEncryptedJsonAtomicAsync(GetPendingPath(flow.Namespace), flow, PendingEntropy, cancellationToken);

    public Task DeletePendingFlowAsync(string storageNamespace, CancellationToken cancellationToken = default) =>
        DeleteFileAsync(GetPendingPath(storageNamespace), cancellationToken);

    private string GetSessionPath(string storageNamespace) =>
        Path.Combine(_rootDirectory, $"{HashNamespace(storageNamespace)}.session.dat");

    private string GetPendingPath(string storageNamespace) =>
        Path.Combine(_rootDirectory, $"{HashNamespace(storageNamespace)}.pending.dat");

    private static string HashNamespace(string storageNamespace)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(storageNamespace));
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private async Task<T?> ReadEncryptedJsonAsync<T>(string path, byte[] entropy, CancellationToken cancellationToken)
    {
        await _ioLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (!File.Exists(path))
                return default;

            var encrypted = await File.ReadAllBytesAsync(path, cancellationToken).ConfigureAwait(false);
            var plaintext = ProtectedData.Unprotect(encrypted, entropy, DataProtectionScope.CurrentUser);
            return JsonSerializer.Deserialize<T>(plaintext);
        }
        catch (CryptographicException ex)
        {
            throw new YunleAuthException(YunleAuthErrorCode.StorageError, "无法解密本地认证凭据", innerException: ex);
        }
        catch (JsonException ex)
        {
            throw new YunleAuthException(YunleAuthErrorCode.StorageError, "本地认证凭据格式损坏", innerException: ex);
        }
        finally
        {
            _ioLock.Release();
        }
    }

    private async Task WriteEncryptedJsonAtomicAsync<T>(string path, T value, byte[] entropy, CancellationToken cancellationToken)
    {
        await _ioLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            Directory.CreateDirectory(_rootDirectory);
            var plaintext = JsonSerializer.SerializeToUtf8Bytes(value);
            var encrypted = ProtectedData.Protect(plaintext, entropy, DataProtectionScope.CurrentUser);

            var tempPath = $"{path}.{Guid.NewGuid():N}.tmp";
            try
            {
                await File.WriteAllBytesAsync(tempPath, encrypted, cancellationToken).ConfigureAwait(false);
                File.Move(tempPath, path, overwrite: true);
            }
            catch
            {
                try
                {
                    if (File.Exists(tempPath))
                        File.Delete(tempPath);
                }
                catch
                {
                    // Best-effort cleanup so failed retries do not leave encrypted temp files behind.
                }
                throw;
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new YunleAuthException(YunleAuthErrorCode.StorageError, "无法保存本地认证凭据", innerException: ex);
        }
        finally
        {
            _ioLock.Release();
        }
    }

    private async Task DeleteFileAsync(string path, CancellationToken cancellationToken)
    {
        await _ioLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (File.Exists(path))
                File.Delete(path);
        }
        finally
        {
            _ioLock.Release();
        }
    }
}
