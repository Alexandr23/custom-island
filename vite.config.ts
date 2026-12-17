import { defineConfig } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

export default defineConfig({
  define: { CESIUM_BASE_URL: JSON.stringify('/cesium/') },
  plugins: [viteStaticCopy({
    targets: ['Assets', 'ThirdParty', 'Workers', 'Widgets'].map(name => ({
      src: `node_modules/cesium/Build/Cesium/${name}`, dest: 'cesium',
    })),
  })],
  build: { target: 'es2022' },
})
