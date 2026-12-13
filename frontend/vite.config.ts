import { defineConfig } from 'vite'

export default defineConfig({
  appType: 'mpa',
  build: {
    rolldownOptions: {
      input: ['add/index.html', 'album/index.html'],
    },
  },
  server: {
    proxy: { '/api': process.env.API_ORIGIN ?? 'http://127.0.0.1:8080' },
    fs: { allow: ['.', '../interactive-mockups/friends-form/fonts'] },
  },
  plugins: [{
    name: 'album-pages',
    configureServer(server) {
      server.middlewares.use((request, _, next) => {
        const path = request.url?.split('?')[0] ?? ''
        if (path === '/') request.url = '/add/index.html'
        const page = path.match(/^\/(add|album)\/[^/]+\/?$/)
        if (page) request.url = `/${page[1]}/index.html`
        next()
      })
    },
  }],
})
