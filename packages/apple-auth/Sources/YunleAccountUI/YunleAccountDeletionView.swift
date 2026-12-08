import AuthenticationServices
import SwiftUI
#if os(iOS) && canImport(UIKit)
import UIKit
#elseif os(macOS) && canImport(AppKit)
import AppKit
#endif
import YunleAuth
import YunleAuthBrowser

public struct YunleAccountDeletionConfiguration: Sendable, Equatable {
    public let appName: String
    public let currentUID: String
    public let displayName: String?
    public let ecosystemAppsDescription: String
    public let localDataNote: String?
    public let supportURL: URL?

    public init(
        appName: String,
        currentUID: String,
        displayName: String? = nil,
        ecosystemAppsDescription: String = "云待办、云食册、云栈、云生及云乐坊网页版（www.yunle.fun）",
        localDataNote: String? = nil,
        supportURL: URL? = URL(string: "https://www.yunle.fun/docs/contact")
    ) {
        self.appName = appName
        self.currentUID = currentUID
        self.displayName = displayName
        self.ecosystemAppsDescription = ecosystemAppsDescription
        self.localDataNote = localDataNote
        self.supportURL = supportURL
    }
}

/// Reusable self-service YunLeFun ID deletion flow compliant with Apple Guideline 5.1.1(v).
/// Requires fresh in-app OAuth Step-Up re-authentication of the same account before deletion submission.
public struct YunleAccountDeletionView: View {
    public typealias WebAuthAuthenticateHandler = @MainActor (_ url: URL, _ redirect: AuthRedirect) async throws -> URL

    private enum Stage: Equatable {
        case disclosure
        case verified(YunleStepUpAccessToken, YunleAccountDeletionStatus)
        case submitted(YunleAccountDeletionStatus)
    }

    private let client: YunleAccountClient
    private let configuration: YunleAccountDeletionConfiguration
    private let webAuthAuthenticate: WebAuthAuthenticateHandler?
    private let onSignOutInstead: (() -> Void)?
    private let onDeletionSubmitted: @MainActor (YunleAccountDeletionStatus) -> Void
    private let onDeletionCanceled: (@MainActor (YunleAccountDeletionStatus) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    @State private var stage: Stage = .disclosure
    @State private var acknowledgedEcosystemImpact = false
    @State private var confirmationText = ""
    @State private var isWorking = false
    @State private var errorMessage: String?

    public init(
        client: YunleAccountClient,
        configuration: YunleAccountDeletionConfiguration,
        webAuthAuthenticate: WebAuthAuthenticateHandler? = nil,
        onSignOutInstead: (() -> Void)? = nil,
        onDeletionSubmitted: @escaping @MainActor (YunleAccountDeletionStatus) -> Void,
        onDeletionCanceled: (@MainActor (YunleAccountDeletionStatus) -> Void)? = nil
    ) {
        self.client = client
        self.configuration = configuration
        self.webAuthAuthenticate = webAuthAuthenticate
        self.onSignOutInstead = onSignOutInstead
        self.onDeletionSubmitted = onDeletionSubmitted
        self.onDeletionCanceled = onDeletionCanceled
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                switch stage {
                case .disclosure:
                    disclosureStageView
                case .verified(let stepUpToken, let status):
                    verifiedStageView(stepUpToken: stepUpToken, status: status)
                case .submitted(let status):
                    submittedStageView(status: status)
                }

                if let errorMessage, !errorMessage.isEmpty {
                    noticeCard(
                        systemImage: "exclamationmark.triangle.fill",
                        tint: .red,
                        title: "操作未完成",
                        message: errorMessage
                    )
                }
            }
            .padding(20)
        }
        .navigationTitle("注销云乐坊账号")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    @ViewBuilder
    private var disclosureStageView: some View {
        noticeCard(
            systemImage: "exclamationmark.shield.fill",
            tint: .red,
            title: "注意：将注销整个云乐坊统一账号",
            message: "此操作不仅限于「\(configuration.appName)」，而是注销你的整个云乐坊账号。30 天冷静期结束后，你的\(configuration.ecosystemAppsDescription)账号身份、登录绑定（手机、邮箱、微信、通行密钥等）与关联云端数据将被永久删除并无法恢复。"
        )

        cardContainer {
            VStack(alignment: .leading, spacing: 12) {
                Text("当前账号信息")
                    .font(.headline)

                if let name = configuration.displayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
                    labeledRow(title: "账号名称", value: name)
                }
                labeledRow(title: "用户 UID", value: configuration.currentUID, monospaced: true)
            }
        }

        cardContainer {
            VStack(alignment: .leading, spacing: 12) {
                Text("注销规则与影响说明")
                    .font(.headline)

                ruleRow(
                    systemImage: "clock.badge.exclamationmark",
                    tint: .orange,
                    title: "30 天冷静期与功能冻结",
                    detail: "提交申请后账号将进入 30 天冷静期。期间所有云乐坊应用同步与会员/云币服务将立即冻结，但可在到期前撤回注销以恢复账号。"
                )

                ruleRow(
                    systemImage: "trash.slash.fill",
                    tint: .red,
                    title: "全生态账号与绑定清除",
                    detail: "冷静期届满后将清理个人资料、关系、通知及云端应用数据，并释放手机、邮箱与第三方登录绑定。"
                )

                ruleRow(
                    systemImage: "doc.text.fill",
                    tint: .secondary,
                    title: "依法保留与订阅提醒",
                    detail: "订单与交易流水将按法规保留用于合规核查；若你在苹果 App Store 开通了自动续费会员，请记得在系统设置「Apple ID 订阅」中手动取消。"
                )

                if let localDataNote = configuration.localDataNote?.trimmingCharacters(in: .whitespacesAndNewlines), !localDataNote.isEmpty {
                    ruleRow(
                        systemImage: "internaldrive.fill",
                        tint: .blue,
                        title: "本机离线数据说明",
                        detail: localDataNote
                    )
                }
            }
        }

        if let onSignOutInstead {
            cardContainer {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("只想断开当前设备？")
                            .font(.subheadline.weight(.semibold))
                        Text("「退出登录」仅移除本机登录态，不会删除云乐坊账号与云端数据。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("退出登录") {
                        dismiss()
                        onSignOutInstead()
                    }
                    .buttonStyle(.bordered)
                    .disabled(isWorking)
                }
            }
        }

        Toggle(isOn: $acknowledgedEcosystemImpact) {
            Text("我已知晓注销将删除整个云乐坊统一账号，影响全部云乐坊应用及云端数据")
                .font(.subheadline)
        }
        #if os(iOS)
        .toggleStyle(SwitchToggleStyle(tint: .red))
        #endif
        .disabled(isWorking)

        Button {
            Task { await performStepUpAndLoadStatus() }
        } label: {
            HStack {
                Spacer()
                if isWorking {
                    ProgressView()
                        .controlSize(.small)
                } else {
                    Text("验证身份并继续")
                        .fontWeight(.semibold)
                }
                Spacer()
            }
            .padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
        .tint(.red)
        .disabled(!acknowledgedEcosystemImpact || isWorking)
    }

    @ViewBuilder
    private func verifiedStageView(
        stepUpToken: YunleStepUpAccessToken,
        status: YunleAccountDeletionStatus
    ) -> some View {
        noticeCard(
            systemImage: "checkmark.shield.fill",
            tint: .green,
            title: "已完成当前账号安全验证",
            message: "已核验登录身份为 UID \(configuration.currentUID)。此验证仅在当前页面短期有效。"
        )

        switch status.status {
        case .none:
            cardContainer {
                VStack(alignment: .leading, spacing: 12) {
                    Text("最终确认")
                        .font(.headline)
                    Text("请在下方输入「注销」两个字，以确认将整个云乐坊统一账号提交进入 30 天冷静期。")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    TextField("请输入「注销」", text: $confirmationText)
                        .textFieldStyle(.roundedBorder)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        #endif
                        .disabled(isWorking)

                    Button(role: .destructive) {
                        Task { await submitDeletion(stepUpToken: stepUpToken) }
                    } label: {
                        HStack {
                            Spacer()
                            if isWorking {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Text("确认注销云乐坊账号")
                                    .fontWeight(.semibold)
                            }
                            Spacer()
                        }
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.red)
                    .disabled(confirmationText.trimmingCharacters(in: .whitespacesAndNewlines) != "注销" || isWorking)
                }
            }

        case .pending:
            cardContainer {
                VStack(alignment: .leading, spacing: 12) {
                    Text("账号正处于 30 天注销冷静期")
                        .font(.headline)
                    Text("预计将于 \(formattedChinaTime(status.scheduledAt)) 自动完成清理。在冷静期结束前，你可以随时撤销注销并恢复所有云乐坊账号功能。")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    if status.canCancel {
                        Button {
                            Task { await cancelDeletion(stepUpToken: stepUpToken) }
                        } label: {
                            HStack {
                                Spacer()
                                if isWorking {
                                    ProgressView()
                                        .controlSize(.small)
                                } else {
                                    Text("撤销注销申请并恢复账号")
                                        .fontWeight(.semibold)
                                }
                                Spacer()
                            }
                            .padding(.vertical, 6)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(isWorking)
                    }
                }
            }

        case .finalizing, .completed, .attentionRequired:
            cardContainer {
                VStack(alignment: .leading, spacing: 10) {
                    Text(statusTitle(status.status))
                        .font(.headline)
                    Text(statusDescription(status.status))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    if let supportURL = configuration.supportURL {
                        Button("联系客服核对状态") {
                            openURL(supportURL)
                        }
                        .buttonStyle(.bordered)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func submittedStageView(status: YunleAccountDeletionStatus) -> some View {
        noticeCard(
            systemImage: "hourglass.circle.fill",
            tint: .orange,
            title: "已提交云乐坊账号注销申请",
            message: "你的云乐坊统一账号已进入 30 天冷静期，所有云端功能现已冻结。预计于 \(formattedChinaTime(status.scheduledAt)) 正式清理。如需反悔恢复，请在截止前登录 yunle.fun/account-status 撤销申请。"
        )

        if status.canCancel {
            cardContainer {
                VStack(alignment: .leading, spacing: 10) {
                    Text("若刚才是误操作？")
                        .font(.subheadline.weight(.semibold))
                    Text("你仍可立即点击下方按钮撤销申请并恢复账号；否则点击「完成并退出当前账号」返回本地离线模式。")
                        .font(.caption)
                        .foregroundStyle(.secondary)

                    Button("撤销刚才的注销申请") {
                        Task { await performStepUpAndCancelFromSubmitted() }
                    }
                    .buttonStyle(.bordered)
                    .disabled(isWorking)
                }
            }
        }

        Button {
            onDeletionSubmitted(status)
            dismiss()
        } label: {
            HStack {
                Spacer()
                Text("完成并退出当前账号")
                    .fontWeight(.semibold)
                Spacer()
            }
            .padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
    }

    @MainActor
    private func performStepUpAndLoadStatus() async {
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let token = try await authenticateStepUp()
            let status = try await client.fetchDeletionStatus(stepUpToken: token)
            confirmationText = ""
            stage = .verified(token, status)
        } catch let deletionError as YunleAccountDeletionError {
            if deletionError != .canceled {
                errorMessage = deletionError.localizedDescription
            }
        } catch let authError as YunleAuthError {
            if authError != .cancelled {
                errorMessage = authError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func submitDeletion(stepUpToken: YunleStepUpAccessToken) async {
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let updated = try await client.requestAccountDeletion(stepUpToken: stepUpToken)
            stage = .submitted(updated)
        } catch let deletionError as YunleAccountDeletionError {
            if case .stepUpRequired = deletionError {
                stage = .disclosure
            }
            errorMessage = deletionError.localizedDescription
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func cancelDeletion(stepUpToken: YunleStepUpAccessToken) async {
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let updated = try await client.cancelAccountDeletion(stepUpToken: stepUpToken)
            onDeletionCanceled?(updated)
            dismiss()
        } catch let deletionError as YunleAccountDeletionError {
            if case .stepUpRequired = deletionError {
                stage = .disclosure
            }
            errorMessage = deletionError.localizedDescription
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func performStepUpAndCancelFromSubmitted() async {
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let token = try await authenticateStepUp()
            let updated = try await client.cancelAccountDeletion(stepUpToken: token)
            onDeletionCanceled?(updated)
            dismiss()
        } catch let deletionError as YunleAccountDeletionError {
            if deletionError != .canceled {
                errorMessage = deletionError.localizedDescription
            }
        } catch let authError as YunleAuthError {
            if authError != .cancelled {
                errorMessage = authError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func authenticateStepUp() async throws -> YunleStepUpAccessToken {
        let pending = try client.beginStepUpAuthorization()
        let callbackURL: URL
        if let webAuthAuthenticate {
            callbackURL = try await webAuthAuthenticate(pending.authorizationURL, pending.redirect)
        } else {
            guard let anchor = Self.defaultAnchor() else {
                throw YunleAuthError.browserStartFailed
            }
            let session = YunleWebAuthSession()
            callbackURL = try await session.authenticate(
                url: pending.authorizationURL,
                redirect: pending.redirect,
                anchor: anchor,
                prefersEphemeralSession: false
            )
        }
        return try await client.completeStepUpAuthorization(
            callbackURL: callbackURL,
            pending: pending,
            expectedUID: configuration.currentUID
        )
    }

    @MainActor
    private static func defaultAnchor() -> ASPresentationAnchor? {
        #if os(iOS) && canImport(UIKit)
        return YunleWebAuthSession.defaultPresentationAnchor()
        #elseif os(macOS) && canImport(AppKit)
        return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first
        #else
        return nil
        #endif
    }

    private func cardContainer<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func noticeCard(
        systemImage: String,
        tint: Color,
        title: String,
        message: String
    ) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: systemImage)
                .foregroundStyle(tint)
                .font(.title3)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(tint.opacity(0.1), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func labeledRow(title: String, value: String, monospaced: Bool = false) -> some View {
        HStack {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .font(monospaced ? .caption.monospacedDigit() : .subheadline.weight(.medium))
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    private func ruleRow(
        systemImage: String,
        tint: Color,
        title: String,
        detail: String
    ) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: systemImage)
                .foregroundStyle(tint)
                .frame(width: 20)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func statusTitle(_ status: YunleAccountDeletionStatus.Status) -> String {
        switch status {
        case .finalizing: return "账号正在完成注销"
        case .completed: return "账号注销已完成"
        case .attentionRequired: return "注销状态需要人工核对"
        case .none, .pending: return "账号状态"
        }
    }

    private func statusDescription(_ status: YunleAccountDeletionStatus.Status) -> String {
        switch status {
        case .finalizing:
            return "30 天冷静期已结束，系统正在清理云端资料并释放登录绑定，此阶段不可撤销。"
        case .completed:
            return "你的云乐坊账号与登录绑定已删除，依法需保留的订单记录将继续受访问控制。"
        case .attentionRequired:
            return "检测到注销状态需要人工核对，系统不会误删你的认证身份，请联系云乐坊客服。"
        case .none, .pending:
            return ""
        }
    }

    private func formattedChinaTime(_ epochMs: Int64?) -> String {
        guard let epochMs, epochMs > 0 else { return "待定" }
        let date = Date(timeIntervalSince1970: TimeInterval(epochMs) / 1000)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.timeZone = TimeZone(identifier: "Asia/Shanghai")
        formatter.dateFormat = "yyyy 年 M 月 d 日 HH:mm"
        return formatter.string(from: date)
    }
}
