// Workspace membership takes priority over a project grant, as in getProjectAccess.
export function pageAccessHooks(pool, verifyJwt) {
  async function grants(pageId, userIds) {
    const { rows } = await pool.query(
      `SELECT participant.uid, wm.role::text AS workspace_role, pm.role::text AS project_role
         FROM pages p
         JOIN projects pr ON pr.id = p.project_id
         CROSS JOIN unnest($2::text[]) AS participant(uid)
         LEFT JOIN workspace_members wm ON wm.workspace_id = pr.workspace_id AND wm.user_id = participant.uid
         LEFT JOIN project_members pm ON pm.project_id = pr.id AND pm.user_id = participant.uid
        WHERE p.id = $1 AND p.is_deleted = false AND pr.trashed_at IS NULL`,
      [pageId, userIds],
    )
    return new Map(rows.map(row => [row.uid, row.workspace_role ?? row.project_role]))
  }

  return {
    async onAuthenticate({ documentName, token, connectionConfig }) {
      const payload = verifyJwt(token)
      if (!payload?.id) throw new Error('Unauthorized: valid token required')
      const role = (await grants(documentName, [payload.id])).get(payload.id)
      if (!role) throw new Error('Forbidden: no access to this page')
      connectionConfig.readOnly = role === 'VIEWER'
      return { user: { id: payload.id, name: payload.name } }
    },

    async beforeSync({ documentName, document, connection, context, type }) {
      // SyncStep1 requests data. Step2 and update can both broadcast edits.
      // Check the sender and recipients in one query before applying the update.
      const sender = context.user.id
      const peers = type === 0 || connection.readOnly ? [] : document.getConnections()
      const ids = new Set([sender])
      for (const peer of peers) ids.add(peer.context.user.id)
      const roles = await grants(documentName, [...ids])
      for (const peer of peers) {
        if (peer === connection) continue
        const role = roles.get(peer.context.user.id)
        if (!role || (!peer.readOnly && role === 'VIEWER')) {
          peer.readOnly = true
          peer.close({ code: 4403, reason: 'Page access changed' })
        }
      }
      const role = roles.get(sender)
      if (!role || (!connection.readOnly && role === 'VIEWER')) {
        connection.readOnly = true
        throw new Error('Forbidden: page access changed')
      }
    },
  }
}
