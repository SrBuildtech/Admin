# SR Build Tech public website

Run `npm ci` from the repository root, then `npm run dev:site`. Run `npm run build` to assemble both applications in `dist` for Vercel. Astro handles the public brochure pages. The React portal continues to use `/admin` and `/admin/assets/`.

## Update services and materials

Edit the lists in `src/content.ts`. Maintain existing slugs to preserve links to each service or category. The homepage and listing pages use the same records. Update location and contact details there and add confirmed directions and opening hours to `src/pages/contact.astro`.

## Replace sample photos and video

1. Select approved photos and keep the originals separately. For each photo, export a 3:2 WebP at 1440 × 960 and a matching 640px version using the `-small.webp` suffix. Save both in `public/media/`.
2. Update the matching gallery record in `src/content.ts` with the large photo path, alt text, title, and an accurate caption. Check the homepage, relevant landing pages, and gallery, which reuse these records.
3. Export a web-ready H.264 MP4 and matching English WebVTT captions. Update the video path, poster, captions, and title in `src/content.ts`, and update the text description in `src/pages/gallery.astro`.
4. Run `npm run dev:site` and check image crops, video playback and captions, and the layout at phone and desktop widths. Run `npm run build` before deploying.
