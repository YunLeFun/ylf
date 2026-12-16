import SwiftUI
import YunleDiagnostics

/// Immutable configuration. Keep one value per product rather than changing process-wide state.
public struct YunleSupport: Equatable, Sendable {
    public let product: String
    public let appName: String

    public static func configure(product: String, appName: String) -> Self? {
        let name = appName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard product.range(of: #"^[a-z][a-z0-9-]{0,47}\z"#, options: .regularExpression) != nil,
              !name.isEmpty else { return nil }
        return Self(product: product, appName: name)
    }

    public var supportsIncidentReporting: Bool { IncidentProduct(rawValue: product) != nil }

    #if os(iOS)
    /// Restores existing consent only. New installations remain opted out.
    @available(iOSApplicationExtension, unavailable)
    @MainActor @discardableResult
    public func startIncidents() -> Bool {
        guard let registered = IncidentProduct(rawValue: product) else { return false }
        AutomaticIncidents.shared.start(registered)
        return true
    }
    #endif

    func draft(_ text: String, category: String) -> SupportFeedbackSubmission {
        #if os(iOS)
        let source = product + "-ios"
        #else
        let source = product + "-macos"
        #endif
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        return .init(product: product, category: category, description: text,
                     context: .init(source: source, version: version ?? "0"))
    }
}

/// Guest feedback for a settings destination. Use a new view identity when changing accounts.
public struct YunleFeedbackView: View {
    private let config: YunleSupport
    private let capture: (() -> FeedbackDiagnostics?)?

    public init(_ config: YunleSupport, capture: (() -> FeedbackDiagnostics?)? = nil) {
        self.config = config
        self.capture = capture
    }

    public var body: some View {
        GuestForm(config: config, capture: capture).id(config.product)
    }
}

private struct GuestForm: View {
    let config: YunleSupport
    let capture: (() -> FeedbackDiagnostics?)?
    @State private var text = ""
    @State private var category = "problem"
    @State private var snapshot: FeedbackDiagnostics?
    @State private var access: SupportFeedbackAccess?
    @State private var receipt: SupportFeedbackReceipt?
    @State private var key = UUID()
    @State private var sending = false
    @State private var errorText: String?
    private static let client = SupportFeedbackClient()

    var body: some View {
        Form {
            if let receipt {
                Section("反馈已提交") {
                    Text("编号 " + receipt.id).textSelection(.enabled)
                    if let url = SupportFeedbackClient.ticketURL(receipt, requiringGuestAccess: true) {
                        Link("查看私密工单", destination: url)
                        Text("请自行保存工单链接，勿转发给他人。").font(.footnote)
                    }
                    if snapshot != nil, receipt.ticketId != nil, !sending {
                        Button("重试上传诊断信息") { sending = true }
                    }
                }
            } else {
                Section {
                    Picker("类型", selection: $category) {
                        Text("遇到问题").tag("problem")
                        Text("功能建议").tag("suggestion")
                        Text("其他").tag("other")
                    }
                    .onChange(of: category) { _ in snapshot = nil; reset() }
                    TextField("描述操作步骤和实际结果", text: $text, axis: .vertical)
                        .lineLimit(4...10)
                        .onChange(of: text) { _ in reset() }
                } footer: {
                    Text("以访客身份提交给云乐坊支持团队。请填写 5 至 4000 个字符，避免包含密码或验证码。")
                }
                if let capture, category == "problem" {
                    FeedbackDiagnosticsSection(appName: config.appName, snapshot: $snapshot, capture: capture)
                }
                Button("提交反馈") { sending = true }
                    .disabled(!(5...4000).contains(text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count))
            }
            if sending { ProgressView(receipt == nil ? "提交中" : "正在上传诊断信息") }
            if let errorText { Text(errorText).foregroundStyle(.red) }
        }
        .formStyle(.grouped)
        .navigationTitle("意见反馈")
        .disabled(sending)
        .task(id: sending) { if sending { await send() } }
    }

    private func reset() {
        key = UUID()
        errorText = nil
    }

    @MainActor private func send() async {
        defer { sending = false }
        errorText = nil
        do {
            if access == nil { access = try await Self.client.connectGuest() }
            guard let access else { return }
            if receipt == nil {
                let draft = config.draft(text, category: category)
                receipt = try await Self.client.submit(draft, key: key.uuidString, access: access)
            }
            if let snapshot {
                guard let id = receipt?.ticketId else {
                    errorText = "本次反馈没有可附加诊断信息的工单。"
                    return
                }
                try Task.checkCancellation()
                try await Self.client.attach(snapshot, ticketID: id, access: access)
                self.snapshot = nil
            }
        } catch {
            if receipt != nil {
                errorText = "诊断信息上传未确认，无需重新提交反馈。"
            } else if let failure = error as? SupportFeedbackError, [.unauthorized, .forbidden].contains(failure) {
                errorText = "访客会话已失效，请重新打开反馈页面。"
            } else {
                errorText = (error as? SupportFeedbackError ?? .unavailable).message
            }
        }
    }
}
