import SwiftUI

/// Captures on explicit opt-in. Reset the binding when the account or product changes.
public struct FeedbackDiagnosticsSection: View {
    @Binding private var snapshot: FeedbackDiagnostics?
    @State private var emptySnapshot = false
    private let appName: String
    private let capture: () -> FeedbackDiagnostics?

    public init(appName: String, snapshot: Binding<FeedbackDiagnostics?>, capture: @escaping () -> FeedbackDiagnostics?) {
        self.appName = appName
        _snapshot = snapshot
        self.capture = capture
    }

    public var body: some View {
        Section {
            Toggle("附带诊断信息", isOn: Binding(get: { snapshot != nil }, set: { enabled in
                snapshot = enabled ? capture() : nil
                emptySnapshot = enabled && snapshot == nil
            }))
            .accessibilityIdentifier("feedback.attach")
            if let snapshot {
                DisclosureGroup("预览 \(snapshot.events.count) 条事件") {
                    Text("\(appName) \(snapshot.version) (\(snapshot.build))")
                    ForEach(Array(snapshot.events.enumerated()), id: \.offset) { _, item in
                        Text("\(Date(timeIntervalSince1970: Double(item.time) / 1000).formatted(date: .abbreviated, time: .standard)) · \(item.code)")
                            .font(.caption).textSelection(.enabled)
                        if let status = item.status, let id = item.requestId {
                            Text("HTTP \(status) · \(id)").font(.caption).textSelection(.enabled)
                        }
                    }
                }
            } else if emptySnapshot {
                Text("最近 15 分钟没有可附带的记录，可直接提交反馈。").font(.footnote)
            }
        } footer: {
            Text("仅发送开启前 15 分钟内的应用事件和版本，最多 64 条（含最多 4 个失败请求编号和状态码），在线保留 7 天。仅供支持人员排查，不会自动交给 AI。")
        }
    }
}

#if os(iOS)
import YunleDiagnostics

@available(iOSApplicationExtension, unavailable)
public typealias AutomaticIncidents = YunleDiagnostics.IncidentMonitor

@available(iOSApplicationExtension, unavailable)
@MainActor
public struct IncidentConsentSection: View {
    @ObservedObject private var monitor = AutomaticIncidents.shared

    public init() {}

    public var body: some View {
        Section {
            Toggle("自动发送异常摘要", isOn: Binding(get: { monitor.enabled }, set: { monitor.setEnabled($0) }))
                .accessibilityIdentifier("diagnostics.automatic")
        } footer: {
            Text("开启后，本设备会向云乐坊发送崩溃、卡顿和严重故障的类别、应用名称、版本、构建号及随机事件编号。崩溃或卡顿可包含构建 UUID 和最多 3 个应用代码位置，用于定位故障。无账号、业务内容或完整堆栈。离线最多暂存 24 小时，服务端保留 14 天。关闭会清除待发摘要并停止发送。")
        }
    }
}
#endif
