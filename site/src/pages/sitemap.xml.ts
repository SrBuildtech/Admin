import { navigation } from '../content'

export function GET() {
  const urls = navigation.map(({ path }) => `<url><loc>https://srbuildtech.com${path}</loc></url>`).join('')
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  })
}
