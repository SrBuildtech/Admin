# SR Build Tech sample workspace

Run `npm ci` followed by `node demo/server.mjs` and open `http://localhost:3000/admin`. Set `DEMO_PORT` to use another port. The server uses an in-memory PostgreSQL database and runs the repository's migrations before creating synthetic records. It seeds dates around the current time in India so recent activity appears in the default dashboard period.

The demo opens as a sample Super Admin and is intended for localhost or a private preview. The demo banner links to an inventory import workbook and a workbook with vertical and horizontal lookup examples. You can create and edit demo records. Restart the server for a fresh dataset. Invitation email delivery is disabled.

The regular Vite build and Vercel deployment use the production entry point. The demo needs no Supabase, Resend, or Cloudflare credentials.
