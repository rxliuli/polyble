import { defineConfig, type UserManifest } from 'wxt'

export default defineConfig({
  modules: ['@extport/wxt'],
  manifestVersion: 3,
  extport: {
    extension: 'ext_v8bCQ49BbFc6xz2ELcWB',
    safari: {
      appCategory: 'public.app-category.utilities',
      bundleIdentifier: 'com.rxliuli.polyble',
      developmentTeam: 'N2X78TUUFG',
      issuerId: '48f39427-c063-4e33-98d2-31de80aad0be',
      keyId: '8N27UWG9RG',
      projectPath: './apple/PolyBLE',
    },
  },
  manifest: (env) => {
    const manifest: UserManifest = {
      name: 'PolyBLE',
      short_name: 'PolyBLE',
      description: 'Open-source Web Bluetooth API polyfill for Safari on iOS and macOS.',
      permissions: ['storage', 'tabs'],
      host_permissions: ['<all_urls>'],
      icons: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        96: 'icon/96.png',
        128: 'icon/128.png',
      },
      action: {
        default_title: 'PolyBLE — Web Bluetooth',
        default_icon: {
          16: 'icon/16.png',
          32: 'icon/32.png',
          48: 'icon/48.png',
          96: 'icon/96.png',
          128: 'icon/128.png',
        },
      },
      web_accessible_resources: [
        {
          resources: ['content-scripts/polyfill.js'],
          matches: ['<all_urls>'],
        },
      ],
    }

    if (env.browser === 'safari') {
      manifest.permissions = ['nativeMessaging', 'storage', 'tabs']
    }

    return manifest
  },
  hooks: {
    'build:manifestGenerated': (wxt, manifest) => {
      if (wxt.config.browser === 'safari') {
        // Safari MV3 handles non-persistent event pages reliably for sendNativeMessage
        // and action.openPopup across iOS and macOS.
        if (manifest.background && 'service_worker' in manifest.background) {
          const sw = manifest.background.service_worker
          manifest.background = {
            scripts: [sw],
            persistent: false,
          } as unknown as typeof manifest.background
        }
        // Ensure MAIN-world polyfill executes before the ISOLATED bridge at document_start
        if (Array.isArray(manifest.content_scripts)) {
          manifest.content_scripts.sort((a, b) => {
            const aMain = (a as { world?: string }).world === 'MAIN' ? 0 : 1
            const bMain = (b as { world?: string }).world === 'MAIN' ? 0 : 1
            return aMain - bMain
          })
        }
      }
    },
  },
  webExt: {
    disabled: true,
  },
})
