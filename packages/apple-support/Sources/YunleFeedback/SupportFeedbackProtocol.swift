import Foundation

public struct SupportFeedbackReceipt: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let productId: String
    public let ticketId: String?
    public let ticketUrl: String?

    public init(id: String, productId: String, ticketId: String?, ticketUrl: String?) {
        self.id = id
        self.productId = productId
        self.ticketId = ticketId
        self.ticketUrl = ticketUrl
    }
}

public struct SupportFeedbackAccess: Sendable {
    @_spi(Host) public let csrfToken: String
    @_spi(Host) public let cookies: [HTTPCookie]

    public init(csrfToken: String, cookies: [HTTPCookie]) {
        self.csrfToken = csrfToken
        self.cookies = cookies.filter {
            $0.domain == SupportFeedbackClient.origin.host && $0.isSecure && $0.isHTTPOnly && $0.path == "/" &&
            [SupportFeedbackClient.userCookieName, SupportFeedbackClient.guestCookieName].contains($0.name)
        }
    }
}

/// An immutable, reviewed payload; no filenames, account credentials or photo metadata.
public struct SupportFeedbackSubmission: Equatable, Sendable, Encodable {
    public struct Contact: Equatable, Sendable, Encodable {
        public static let allowedChannels = ["email", "wechat", "phone", "other"]
        public let channel: String
        public let value: String

        public init(channel: String, value: String) {
            self.channel = channel.trimmingCharacters(in: .whitespacesAndNewlines)
            self.value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    public struct Context: Equatable, Sendable, Encodable {
        public let source: String
        public let version: String
        public init(source: String, version: String) { self.source = source; self.version = version }
    }
    public let productId: String
    public let category: String
    public let description: String
    public let images: [Data]
    public let contact: Contact?
    public let context: Context?

    public init(product: String, category: String, description: String, screenshots: [FeedbackScreenshot] = [], contact: Contact? = nil, context: Context? = nil) {
        productId = product; self.category = category
        self.description = description.trimmingCharacters(in: .whitespacesAndNewlines)
        images = screenshots.map(\.data); self.contact = contact; self.context = context
    }

    public func encode(to encoder: Encoder) throws {
        enum Keys: String, CodingKey { case productId, category, description, screenshots, contact, context }
        struct ImageInput: Encodable { let mimeType = "image/jpeg"; let data: String }
        var values = encoder.container(keyedBy: Keys.self)
        try values.encode(productId, forKey: .productId)
        try values.encode(category, forKey: .category)
        try values.encode(description, forKey: .description)
        if !images.isEmpty { try values.encode(images.map { ImageInput(data: $0.base64EncodedString()) }, forKey: .screenshots) }
        try values.encodeIfPresent(contact, forKey: .contact)
        try values.encodeIfPresent(context, forKey: .context)
    }

    public func validate() throws {
        guard productId.range(of: #"^[a-z][a-z0-9_-]{0,63}\z"#, options: .regularExpression) != nil, ["problem", "suggestion", "other"].contains(category),
              (5...4000).contains(description.utf16.count) else { throw SupportFeedbackError.invalidInput }
        if let contact {
            guard Contact.allowedChannels.contains(contact.channel),
                  !contact.value.isEmpty,
                  contact.value.utf16.count <= 200 else {
                throw SupportFeedbackError.invalidInput
            }
        }
        guard images.count <= FeedbackScreenshot.maximumCount,
              images.allSatisfy({ !$0.isEmpty && $0.count <= FeedbackScreenshot.maximumBytes }) else {
            throw SupportFeedbackError.invalidScreenshot
        }
    }
}

public protocol SupportFeedbackSubmitting: Sendable {
    func connectGuest() async throws -> SupportFeedbackAccess
    func submit(_ submission: SupportFeedbackSubmission, key: String, access: SupportFeedbackAccess) async throws -> SupportFeedbackReceipt
    func attachDiagnosticsJSON(_ data: Data, ticketID: String, access: SupportFeedbackAccess) async throws
}

public enum SupportFeedbackError: Error, LocalizedError, Equatable {
    case invalidResponse, unavailable, throttled, unauthorized, forbidden, invalidInput, invalidScreenshot
    public var message: String {
        switch self {
        case .invalidInput: return "请填写 5 至 4000 个字符的问题描述。"
        case .invalidScreenshot: return "截图未能提交。最多 3 张，压缩后每张不超过 1 MB，请检查后重试。"
        case .unauthorized, .forbidden: return "反馈会话校验失败，请稍后重新打开分享菜单。"
        case .throttled: return "操作有些频繁，请稍后再试。"
        case .invalidResponse: return "提交结果尚未确认。请重试，未修改的内容会使用同一提交编号。"
        case .unavailable: return "暂时无法连接支持中心。内容已保留，可以重试。"
        }
    }

    public var errorDescription: String? { message }
}
