import { existsSync, mkdirSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { compareRelayMeshDirectories, parseRelayMeshDirectory, signRelayMeshAdmissionReceipt, signRelayMeshDirectory } from '@agentmux/relay/gateway'
import type { RelayMeshAdmissionRequest, RelayMeshAdmissionReceipt, RelayMeshDirectory, RelayMeshIdentity } from '@agentmux/relay'
import { parseMeshNetworkParams, type MeshNetworkParams } from './mesh-network.js'
import { AgentMuxError } from './errors.js'

export type MeshGroupAuthority = { networkId: string; authorityPublicKey: string }
export type MeshGroupPending = { operationId: string; peerId: string; publicKey: string }

const failure = (message: string, code: string): never => { throw new AgentMuxError(message, code) }

export function assertOriginalMeshJoinInput(original: MeshNetworkParams['mesh.group.join'], input: MeshNetworkParams['mesh.group.join']): void {
  if (original.operationId !== input.operationId || original.expectedRevision !== input.expectedRevision ||
      !isDeepStrictEqual(original.configuration, input.configuration) || original.invitation.authorityPublicKey !== input.invitation.authorityPublicKey)
    failure('Preserve the original local Mesh admission and its operation ID.', 'MESH_GROUP_OPERATION_MISMATCH')
}

/** One directory and indexed admission decisions, owned by the original Core writer. */
export class MeshGroupStore {
  private db: DatabaseSync | undefined

  constructor(private readonly directory: string, private readonly runtimeId: string) {}

  private database(): DatabaseSync {
    if (this.db) return this.db
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const directory = join(this.directory, 'mesh-group')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(join(directory, 'state.sqlite'))
    try {
      db.exec(`
        PRAGMA trusted_schema=OFF;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS owner(runtime_id TEXT PRIMARY KEY) STRICT;
        CREATE TABLE IF NOT EXISTS directory(singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
          network_id TEXT NOT NULL, authority_key TEXT NOT NULL, body TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS admission(peer_id TEXT PRIMARY KEY, operation_id TEXT UNIQUE NOT NULL,
          public_key TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending', 'approved', 'revoked'))) STRICT;
        CREATE INDEX IF NOT EXISTS admission_state ON admission(state, peer_id);
        CREATE TABLE IF NOT EXISTS local_join(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
          body TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('pending', 'approved', 'revoked'))) STRICT;
      `)
      const recordedOwner = db.prepare('SELECT runtime_id AS id FROM owner').get()
      if (!recordedOwner) db.prepare('INSERT INTO owner VALUES (?)').run(this.runtimeId)
      else if (recordedOwner.id !== this.runtimeId) failure('This group store belongs to another original Core.', 'MESH_GROUP_OWNER_MISMATCH')
      this.db = db
      return db
    } catch (error) { db.close(); throw error }
  }

  private transaction<T>(action: (db: DatabaseSync) => T): T {
    const db = this.database()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action(db)
      db.exec('COMMIT')
      return result
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  private read(db: DatabaseSync, group: MeshGroupAuthority): RelayMeshDirectory | null {
    const row = db.prepare('SELECT network_id, authority_key, body FROM directory WHERE singleton=1').get()
    if (!row) return null
    if (row.network_id !== group.networkId || row.authority_key !== group.authorityPublicKey)
      return failure('The original local Mesh group and authority must be preserved.', 'MESH_GROUP_MISMATCH')
    return parseRelayMeshDirectory(JSON.parse(String(row.body)), group.networkId, group.authorityPublicKey)
  }

  private store(db: DatabaseSync, group: MeshGroupAuthority, directory: RelayMeshDirectory) {
    db.prepare(`INSERT INTO directory VALUES (1, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET body=excluded.body`).run(group.networkId, group.authorityPublicKey, JSON.stringify(directory))
  }

  localJoin(): { input: MeshNetworkParams['mesh.group.join']; outcome: 'pending' | 'approved' | 'revoked' } | undefined {
    if (!this.db && !existsSync(join(this.directory, 'mesh-group', 'state.sqlite'))) return undefined
    const row = this.database().prepare('SELECT body, outcome FROM local_join WHERE singleton=1').get()
    if (!row) return undefined
    return { input: parseMeshNetworkParams('mesh.group.join', JSON.parse(String(row.body))),
      outcome: row.outcome as 'pending' | 'approved' | 'revoked' }
  }

  recordedDirectoryDomain(): string | undefined {
    if (!this.db && !existsSync(join(this.directory, 'mesh-group', 'state.sqlite'))) return undefined
    const row = this.database().prepare('SELECT network_id, authority_key, body FROM directory WHERE singleton=1').get()
    return row ? parseRelayMeshDirectory(JSON.parse(String(row.body)), String(row.network_id), String(row.authority_key)).networkId : undefined
  }

  originalJoin(input: MeshNetworkParams['mesh.group.join']) {
    const saved = this.localJoin()
    if (saved) assertOriginalMeshJoinInput(saved.input, input)
    return saved
  }

  rememberJoin(input: MeshNetworkParams['mesh.group.join'], outcome: 'pending' | 'approved' | 'revoked') {
    const saved = this.originalJoin(input)
    const previous = saved && JSON.stringify(saved.input), next = JSON.stringify(input)
    if (previous === next && saved?.outcome === outcome) return
    this.database().prepare(`INSERT INTO local_join VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET body=excluded.body, outcome=excluded.outcome`).run(next, outcome)
  }

  readDirectory(group: MeshGroupAuthority): RelayMeshDirectory {
    if (!this.db && !existsSync(join(this.directory, 'mesh-group', 'state.sqlite')))
      return failure('This original Core has no confirmed group directory.', 'MESH_GROUP_DIRECTORY_UNAVAILABLE')
    return this.read(this.database(), group) ?? failure('This original Core has no confirmed group directory.', 'MESH_GROUP_DIRECTORY_UNAVAILABLE')
  }

  adopt(group: MeshGroupAuthority, value: RelayMeshDirectory): void {
    const directory = parseRelayMeshDirectory(value, group.networkId, group.authorityPublicKey)
    this.transaction(db => {
      const prior = this.read(db, group)
      const change = prior ? compareRelayMeshDirectories(prior, directory) : 'newer'
      if (change === 'older') failure('The original group directory is newer than this receipt.', 'MESH_GROUP_DIRECTORY_STALE')
      if (change === 'newer') this.store(db, group, directory)
    })
  }

  create(group: MeshGroupAuthority, authority: RelayMeshIdentity, validUntil: number): RelayMeshDirectory {
    return this.transaction(db => {
      const prior = this.read(db, group)
      if (prior) return prior
      const directory = signRelayMeshDirectory({ networkId: group.networkId, revision: 1, validUntil,
        members: [{ peerId: authority.peerId, publicKey: authority.publicKey }] }, authority)
      this.store(db, group, directory)
      return directory
    })
  }

  receive(group: MeshGroupAuthority, authority: RelayMeshIdentity, request: RelayMeshAdmissionRequest): RelayMeshAdmissionReceipt {
    return this.transaction(db => {
      const { member, operationId } = request
      const prior = db.prepare('SELECT operation_id, public_key, state FROM admission WHERE peer_id=?').get(member.peerId)
      if (prior?.state === 'revoked') return signRelayMeshAdmissionReceipt(request, 'revoked', authority)
      if (prior && (prior.operation_id !== operationId || prior.public_key !== member.publicKey))
        return failure('The original applicant already has a different operation. Inspect that operation.', 'MESH_GROUP_OPERATION_MISMATCH')
      if (prior?.state === 'approved') return signRelayMeshAdmissionReceipt(request, 'approved', authority, this.readDirectory(group))
      if (!prior) {
        // Bound unsolicited requests. Approved members can still query continuously.
        if (db.prepare("SELECT 1 FROM admission WHERE state='pending' LIMIT 1 OFFSET 255").get())
          return failure('The original management Core is at its pending admission limit.', 'MESH_GROUP_PENDING_LIMIT')
        db.prepare("INSERT INTO admission VALUES (?, ?, ?, 'pending')").run(member.peerId, operationId, member.publicKey)
      }
      return signRelayMeshAdmissionReceipt(request, 'pending', authority)
    })
  }

  applicants(state: 'pending' | 'approved'): MeshGroupPending[] {
    return this.database().prepare(`SELECT operation_id AS operationId, peer_id AS peerId, public_key AS publicKey
      FROM admission WHERE state=? ORDER BY peer_id`).all(state) as MeshGroupPending[]
  }

  decide(group: MeshGroupAuthority, authority: RelayMeshIdentity, operationId: string, peerId: string,
    state: 'approved' | 'revoked'): RelayMeshDirectory {
    return this.transaction(db => {
      const prior = this.read(db, group) ?? failure('The original group directory is unavailable.', 'MESH_GROUP_DIRECTORY_UNAVAILABLE')
      const request = db.prepare('SELECT operation_id, public_key, state FROM admission WHERE peer_id=?').get(peerId)
      if (!request || request.operation_id !== operationId || typeof request.public_key !== 'string')
        return failure('Select the exact original applicant and operation.', 'MESH_GROUP_OPERATION_MISMATCH')
      if (request.state === state) return prior
      if (request.state === 'revoked') return failure('The original membership was revoked.', 'MESH_GROUP_MEMBER_REVOKED')
      const members = state === 'approved' ? [...prior.members, { peerId, publicKey: request.public_key }] : prior.members.filter(member => member.peerId !== peerId)
      const directory = signRelayMeshDirectory({ networkId: group.networkId, revision: prior.revision + 1, validUntil: prior.validUntil, members }, authority)
      db.prepare('UPDATE admission SET state=? WHERE peer_id=?').run(state, peerId)
      this.store(db, group, directory)
      return directory
    })
  }

  renew(group: MeshGroupAuthority, authority: RelayMeshIdentity, validUntil: number): RelayMeshDirectory {
    return this.transaction(db => {
      const prior = this.read(db, group) ?? failure('The original group directory is unavailable.', 'MESH_GROUP_DIRECTORY_UNAVAILABLE')
      if (validUntil <= prior.validUntil) {
        if (validUntil === prior.validUntil) return prior
        return failure('A renewal must extend the original signed validity.', 'MESH_GROUP_VALIDITY_CHANGED')
      }
      const directory = signRelayMeshDirectory({ networkId: group.networkId, revision: prior.revision + 1, validUntil, members: prior.members }, authority)
      this.store(db, group, directory)
      return directory
    })
  }

  close() { this.db?.close(); this.db = undefined }
}
