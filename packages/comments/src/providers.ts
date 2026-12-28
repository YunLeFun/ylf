import type { YunleCommentsClient } from './client.js'
import type { CommentProvider, CommentProviderCapabilities, ReportStatus } from './types.js'

export const YUNLE_COMMENTS_CAPABILITIES: CommentProviderCapabilities = Object.freeze({
  spaces: true,
  moderation: true,
  batchModeration: true,
  reports: true,
  reactions: true,
  threads: true,
  pinning: true,
  aliases: true,
  importExport: true,
})

export function createYunleCommentsProvider(client: YunleCommentsClient): CommentProvider {
  return {
    kind: 'yunle-comments',
    capabilities: YUNLE_COMMENTS_CAPABILITIES,
    listManageSpaces: () => client.listManageSpaces(),
    listInbox: (query, signal) => client.listInbox(query, signal),
    updateComment: (id, patch) => client.moderateComment(id, patch),
    batchUpdateComments: async (ids, patch) => {
      await client.batchModerateComments(ids, patch)
    },
    replyComment: async (id, contentMd) => {
      await client.replyComment(id, contentMd)
    },
    deleteComment: id => client.moderateComment(id, { status: 'deleted' }),
    listReports: (status: ReportStatus | 'all' = 'open', page = 1, pageSize = 20) => client.listReports(status, page, pageSize),
    resolveReport: (id, status, action = 'none') => client.resolveReport(id, status, action),
  }
}
