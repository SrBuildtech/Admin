# SR Build Tech sample workspace

Run `npm ci` followed by `node demo/server.mjs` and open `http://localhost:3000/admin`. Set `DEMO_PORT` to use another port. The server uses an in-memory PostgreSQL database and runs the repository's migrations before creating synthetic records. It seeds dates around the current time in India so recent activity appears in the default dashboard period.

The demo opens as a sample Super Admin and is intended for localhost or a private preview. The demo banner links to an inventory import workbook and a workbook with vertical and horizontal lookup examples. You can create and edit demo records. Restart the server for a fresh dataset. Invitation email delivery is disabled.

The regular Vite build and Vercel deployment use the production entry point. The demo needs no Supabase, Resend, or Cloudflare credentials.

## Sample records in the live portal

Run `node demo/production-seed.mjs /path/to/sample.sql --verify` to generate and test the one-time SQL batch. Apply the generated file in the SR Build Tech Supabase SQL Editor. It opens one transaction, verifies stock balances, and refuses to install the same batch twice.

The batch uses `DEMO-` SKUs and separate document numbers. Names use the ordinary title and add a demo qualifier where needed to distinguish an existing warehouse. The cleanup migration removes the old wording from previously seeded rows using their recorded keys. It stores the exact primary keys inserted into each table in `erp_demo.records`, available to the database administrator. Portal users, permissions, invitations, company settings and the production invoice sequence are excluded. Before removing the batch, check for records created later that reference sample data. Remove approved sample records in dependency order using their tracked keys.
