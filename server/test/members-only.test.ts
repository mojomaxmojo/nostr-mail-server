import { expect, test } from 'vitest'
import { buildApp } from '../src/app.js'
import {
  apiConfig,
  connectDomain,
  FakeDns,
  FakeRelayNetwork,
  MemoryDomainRepository,
  request,
  settingsStore,
  signer,
} from './helpers.js'

async function setup() {
  const repo = new MemoryDomainRepository()
  const admin = signer()
  const config = { ...apiConfig, adminPubkeys: [admin.pubkey], membersOnlyAddresses: true }
  const app = buildApp(repo, config, new FakeDns(), new FakeRelayNetwork(), settingsStore(repo))
  await connectDomain(repo, 'example.com')
  await repo.setShared('example.com', true)
  return { repo, app, admin, member: signer(), outsider: signer() }
}

test('with MEMBERS_ONLY_ADDRESSES only a member or an admin creates addresses on a shared domain', async () => {
  const { repo, app, admin, member, outsider } = await setup()
  await repo.addMember(member.pubkey, admin.pubkey, 5)

  const refused = await request(app, outsider, 'PUT', '/domains/example.com/addresses/alice', {})
  const random = await request(app, outsider, 'POST', '/domains/example.com/addresses', {})
  const allowed = await request(app, member, 'PUT', '/domains/example.com/addresses/alice', {})
  const byAdmin = await request(app, admin, 'PUT', '/domains/example.com/addresses/bob', {})

  expect(refused.statusCode).toBe(403)
  expect(refused.json()).toEqual({ error: 'members_only' })
  expect(random.statusCode).toBe(403)
  expect(random.json()).toEqual({ error: 'members_only' })
  expect(allowed.statusCode).toBe(201)
  expect(allowed.json().address.localPart).toBe('alice')
  expect(byAdmin.statusCode).toBe(201)

  await app.close()
})

test('a member keeps managing its address once it no longer is one', async () => {
  const { repo, app, admin, member } = await setup()
  await repo.addMember(member.pubkey, admin.pubkey, 5)
  await request(app, member, 'PUT', '/domains/example.com/addresses/alice', {})
  repo.members.delete(member.pubkey)

  const updated = await request(app, member, 'PUT', '/domains/example.com/addresses/alice', { private: true })

  expect(updated.statusCode).toBe(200)
  expect(updated.json().address.private).toBe(true)

  await app.close()
})
