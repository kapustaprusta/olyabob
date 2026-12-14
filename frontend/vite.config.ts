import { defineConfig } from 'vite'

export default defineConfig({
  appType: 'mpa',
  build: {
    rolldownOptions: {
      input: ['index.html', 'add/index.html', 'album/index.html'],
    },
  },
  server: {
    proxy: { '^/api/': process.env.API_ORIGIN ?? 'http://127.0.0.1:8080' },
    fs: {
      allow: [
        '.',
        '../interactive-mockups/friends-form/fonts',
        '../interactive-mockups/friends-form/arrow-right.svg',
        '../interactive-mockups/album/collage.css',
        '../interactive-mockups/album/assets',
      ],
    },
  },
  plugins: [{
    name: 'album-pages',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] ?? ''
        const page = path.match(/^\/(add|album)\/[^/]+\/?$/)
        if (page) request.url = `/${page[1]}/index.html`
        else if (path !== '/' && !path.startsWith('/api/') && request.headers.accept?.includes('text/html')) {
          response.writeHead(302, { Location: '/' }).end()
          return
        }
        next()
      })
    },
  }],
})
