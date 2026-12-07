#if canImport(AuthenticationServices)
import AuthenticationServices
import Foundation
#if os(iOS) && canImport(UIKit)
import UIKit
#endif
import YunleAuth

/// App-only browser session presenter wrapping `ASWebAuthenticationSession` for iOS & macOS.
/// Keep this in `YunleAuthBrowser` (separate from `YunleAuth`) so App Extensions stay `APPLICATION_EXTENSION_API_ONLY` clean.
@MainActor
public final class YunleWebAuthSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var activeSession: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, Error>?
    private var timeoutTask: Task<Void, Never>?
    private var anchor: ASPresentationAnchor?
    private var activeAttemptID: UUID?

    public override init() {
        super.init()
    }

    #if os(iOS) && canImport(UIKit)
    public static func defaultPresentationAnchor() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive && $0.keyWindow != nil }?.keyWindow
            ?? scenes.first { $0.activationState == .foregroundInactive && $0.keyWindow != nil }?.keyWindow
    }
    #endif

    public func authenticate(
        request: PendingSignInRequest,
        anchor: ASPresentationAnchor,
        prefersEphemeralSession: Bool = false,
        timeoutSeconds: TimeInterval = 600
    ) async throws -> URL {
        try await performAuthenticate(
            url: request.authorizationURL,
            redirect: request.redirect,
            anchor: anchor,
            prefersEphemeralSession: prefersEphemeralSession,
            timeoutSeconds: timeoutSeconds,
            attemptID: request.attemptID
        )
    }

    public func authenticate(
        url: URL,
        redirect: AuthRedirect,
        anchor: ASPresentationAnchor,
        prefersEphemeralSession: Bool = false,
        timeoutSeconds: TimeInterval = 600
    ) async throws -> URL {
        try await performAuthenticate(
            url: url,
            redirect: redirect,
            anchor: anchor,
            prefersEphemeralSession: prefersEphemeralSession,
            timeoutSeconds: timeoutSeconds,
            attemptID: UUID()
        )
    }

    private func performAuthenticate(
        url: URL,
        redirect: AuthRedirect,
        anchor: ASPresentationAnchor,
        prefersEphemeralSession: Bool,
        timeoutSeconds: TimeInterval,
        attemptID: UUID
    ) async throws -> URL {
        guard activeSession == nil, activeAttemptID == nil else {
            throw YunleAuthError.sessionSwitched
        }

        switch redirect {
        case .customScheme(let scheme, _):
            return try await startSession(
                attemptID: attemptID,
                anchor: anchor,
                prefersEphemeralSession: prefersEphemeralSession,
                timeoutSeconds: timeoutSeconds
            ) { handler in
                ASWebAuthenticationSession(
                    url: url,
                    callbackURLScheme: scheme,
                    completionHandler: handler
                )
            }

        case .https(let redirectURL):
            #if compiler(>=5.10)
            if #available(iOS 17.4, macOS 14.4, *) {
                guard let host = redirectURL.host, !host.isEmpty else {
                    throw YunleAuthError.invalidConfiguration("HTTPS redirect requires a valid host")
                }
                return try await startSession(
                    attemptID: attemptID,
                    anchor: anchor,
                    prefersEphemeralSession: prefersEphemeralSession,
                    timeoutSeconds: timeoutSeconds
                ) { handler in
                    ASWebAuthenticationSession(
                        url: url,
                        callback: .https(host: host, path: redirectURL.path),
                        completionHandler: handler
                    )
                }
            }
            #endif
            throw YunleAuthError.unsupportedPlatformForHTTPSCallback
        }
    }

    public func cancel() {
        guard let attemptID = activeAttemptID else { return }
        let currentSession = activeSession
        finish(.failure(YunleAuthError.cancelled), attemptID: attemptID)
        currentSession?.cancel()
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor ?? ASPresentationAnchor()
    }

    private func startSession(
        attemptID: UUID,
        anchor: ASPresentationAnchor,
        prefersEphemeralSession: Bool,
        timeoutSeconds: TimeInterval,
        makeSession: @escaping (@escaping ASWebAuthenticationSession.CompletionHandler) -> ASWebAuthenticationSession
    ) async throws -> URL {
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                self.anchor = anchor
                self.activeAttemptID = attemptID
                self.continuation = continuation

                let session = makeSession { [weak self] callbackURL, error in
                    Task { @MainActor in
                        guard let self else { return }
                        if let callbackURL {
                            self.finish(.success(callbackURL), attemptID: attemptID)
                        } else if let authError = error as? ASWebAuthenticationSessionError,
                                  authError.code == .canceledLogin
                        {
                            self.finish(.failure(YunleAuthError.cancelled), attemptID: attemptID)
                        } else if let error {
                            self.finish(.failure(error), attemptID: attemptID)
                        } else {
                            self.finish(.failure(YunleAuthError.cancelled), attemptID: attemptID)
                        }
                    }
                }

                session.presentationContextProvider = self
                session.prefersEphemeralWebBrowserSession = prefersEphemeralSession
                self.activeSession = session

                guard session.start() else {
                    self.finish(.failure(YunleAuthError.browserStartFailed), attemptID: attemptID)
                    return
                }

                if timeoutSeconds > 0 {
                    let sleepNs = UInt64(timeoutSeconds * 1_000_000_000)
                    self.timeoutTask = Task { [weak self] in
                        try? await Task.sleep(nanoseconds: sleepNs)
                        guard !Task.isCancelled, let self, self.activeAttemptID == attemptID else { return }
                        let currentSession = self.activeSession
                        self.finish(.failure(YunleAuthError.timeout), attemptID: attemptID)
                        currentSession?.cancel()
                    }
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self, self.activeAttemptID == attemptID else { return }
                self.cancel()
            }
        }
    }

    private func finish(_ result: Result<URL, Error>, attemptID: UUID) {
        guard activeAttemptID == attemptID else { return }
        activeAttemptID = nil
        let pendingContinuation = continuation
        continuation = nil
        timeoutTask?.cancel()
        timeoutTask = nil
        activeSession = nil
        anchor = nil
        pendingContinuation?.resume(with: result)
    }
}
#endif
