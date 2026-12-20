import { dirname } from 'node:path'
import { webcrypto } from 'node:crypto'
import { providerCatalogReader } from './startup-observation-api-fixture'
import { configOwnerFixture } from './config-owner-fixture'
import { SpaceObjectAvatarOwner } from '../../src/main/space-object-avatar'
import { SpaceObjectImages } from '../../src/main/space-object-images'
import { controlledNativeImage } from '../fixtures/mote-identity-image'
import { vi } from 'vitest'
import { api } from '../../src/renderer/src/lib/api'
import type { AppConfig } from '../../src/shared/contracts'

export async function installSpaceIconOwner(config: AppConfig) {
  vi.stubGlobal('crypto', webcrypto)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  const { owner, store } = await configOwnerFixture(config)
  const resolve = async () => ({ hostId: 'local', directoryPath: dirname(store.filePath) })
  const avatars = new SpaceObjectAvatarOwner(owner, store, new SpaceObjectImages(resolve, controlledNativeImage), resolve)
  vi.spyOn(api.objectAvatars, 'call').mockImplementation((method, value) =>
    avatars.call(method, value, { actor: { kind: 'user', id: 'icon-editor' }, async assertCurrent() {} }))
  vi.spyOn(api.ui, 'readObjectAvatarRequests').mockResolvedValue([])
  vi.spyOn(api.config, 'get').mockImplementation(async () => owner.current)
  vi.spyOn(api.config, 'save').mockImplementation((next, before) => owner.edit(before, next))
  return owner
}
